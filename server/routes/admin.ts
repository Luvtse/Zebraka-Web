import {
  ADMIN_PERMISSIONS,
  ADMIN_ROLES,
  CREDIT_TRANSACTION_TYPES,
  DEFAULT_ENTITLEMENT_CONFIGS,
  SUPPORTED_CURRENCIES,
  type AdminPermission,
  type AdminRole,
  type AdminUserRecord,
  type PricingPackageRecord,
} from "@zebraka/contracts";
import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { appendAuditLog } from "../audit";
import { getAdminDb, isIamPermissionError, loadFirebaseAppletConfig } from "../firebaseAdmin";
import {
  loadActiveAdminUser,
  requireAnyPermission,
  requirePermission,
  requireStaffSession,
  verifyStaffToken,
} from "../middleware/auth";
import { ROLE_DESCRIPTIONS, ROLE_PERMISSION_MATRIX, resolveEffectivePermissions } from "../rbac";
import { ChapaPaymentAdapter, resolveChapaConfig } from "../zebraka/payments/chapaAdapter";
import { DEFAULT_PRICING_EXPERIMENT_CATALOG } from "../zebraka/pricing/catalog";
import { COLLECTIONS } from "../zebraka/shared/collections";
import { createRequestId, fail, ok } from "../zebraka/shared/envelope";
import { createBusinessRouter } from "./business";
import { createGrowthRouter } from "./growth";

function serializeTimestamp(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "toDate" in value && typeof (value as { toDate: () => Date }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  return "";
}

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function handleRouteError(res: Response, reqId: string, err: unknown, fallbackMsg: string): void {
  if (isIamPermissionError(err)) {
    res.status(503).json(
      fail(
        "PERMISSION_DENIED",
        "Server Firestore access is awaiting IAM configuration on the Firebase project.",
        reqId,
        { setupState: "iam_required" },
      ),
    );
    return;
  }
  res.status(500).json(
    fail("INTERNAL_ERROR", err instanceof Error ? err.message : fallbackMsg, reqId),
  );
}

export function createApiRouter(): Router {
  const router = Router();

  // Assign requestId to every API response
  router.use((req, _res, next) => {
    req.requestId = createRequestId();
    next();
  });

  // Public non-secret health / configuration endpoint
  router.get("/health", (_req, res) => {
    const config = loadFirebaseAppletConfig();
    const chapa = resolveChapaConfig(process.env);
    res.json(
      ok({
        status: "ok",
        projectId: config.projectId,
        hasNamedDatabase: Boolean(
          config.firestoreDatabaseId && config.firestoreDatabaseId !== "(default)",
        ),
        firestoreDatabaseId: config.firestoreDatabaseId ?? "(default)",
        chapaMode: chapa.mode,
        usdEnabled: chapa.usdEnabled,
      }),
    );
  });

  // Auth status endpoint — verifies Firebase ID token & checks adminUsers RBAC
  router.get("/auth/me", verifyStaffToken, async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const user = req.decodedUser!;
    const config = loadFirebaseAppletConfig();

    try {
      const lookup = await loadActiveAdminUser(user.uid);
      if (lookup.status === "iam_required") {
        res.json(
          ok(
            {
              accessStatus: "iam_required" as const,
              uid: user.uid,
              email: user.email,
              displayName: user.displayName,
              photoUrl: user.photoUrl,
              projectId: config.projectId,
              firestoreDatabaseId: config.firestoreDatabaseId ?? "(default)",
              canBootstrapViaEnv: false,
            },
            reqId,
          ),
        );
        return;
      }

      if (lookup.status === "missing" || lookup.status === "inactive") {
        let adminUsersEmpty = false;
        if (lookup.status === "missing") {
          const anyAdmin = await getAdminDb().collection(COLLECTIONS.adminUsers).limit(1).get();
          adminUsersEmpty = anyAdmin.empty;
        }
        const envBootstrapEmail = (process.env.INITIAL_SUPER_ADMIN_EMAIL ?? "").trim().toLowerCase();
        const emailMatches =
          Boolean(envBootstrapEmail) &&
          user.emailVerified &&
          (user.email ?? "").trim().toLowerCase() === envBootstrapEmail;

        res.json(
          ok(
            {
              accessStatus: lookup.status === "inactive" ? ("inactive" as const) : ("not_authorized" as const),
              uid: user.uid,
              email: user.email,
              displayName: user.displayName,
              photoUrl: user.photoUrl,
              projectId: config.projectId,
              firestoreDatabaseId: config.firestoreDatabaseId ?? "(default)",
              adminUsersEmpty,
              canBootstrapViaEnv: adminUsersEmpty && emailMatches,
              bootstrapRequiredEnv: adminUsersEmpty && !envBootstrapEmail,
            },
            reqId,
          ),
        );
        return;
      }

      res.json(
        ok(
          {
            accessStatus: "authorized" as const,
            uid: user.uid,
            email: user.email,
            displayName: user.displayName,
            photoUrl: user.photoUrl,
            projectId: config.projectId,
            firestoreDatabaseId: config.firestoreDatabaseId ?? "(default)",
            adminRecord: lookup.record,
            effectivePermissions: lookup.effectivePermissions ?? [],
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Unable to verify staff account status.");
    }
  });

  // Strictly gated one-time initial SUPER_ADMIN bootstrap (only when adminUsers is empty
  // AND INITIAL_SUPER_ADMIN_EMAIL matches the caller's verified Firebase email).
  router.post("/auth/bootstrap-super-admin", verifyStaffToken, async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const user = req.decodedUser!;
    const envEmail = (process.env.INITIAL_SUPER_ADMIN_EMAIL ?? "").trim().toLowerCase();

    if (!envEmail) {
      res.status(403).json(
        fail(
          "PERMISSION_DENIED",
          "INITIAL_SUPER_ADMIN_EMAIL is not configured. Bootstrap the first adminUsers doc directly via Firebase Console or Admin SDK.",
          reqId,
        ),
      );
      return;
    }
    if (!user.emailVerified || (user.email ?? "").trim().toLowerCase() !== envEmail) {
      res.status(403).json(
        fail(
          "PERMISSION_DENIED",
          "Verified account email does not match INITIAL_SUPER_ADMIN_EMAIL.",
          reqId,
        ),
      );
      return;
    }

    try {
      const db = getAdminDb();
      const created = await db.runTransaction(async (tx) => {
        const existing = await tx.get(db.collection(COLLECTIONS.adminUsers).limit(1));
        if (!existing.empty) {
          return false;
        }
        const now = new Date().toISOString();
        const record: AdminUserRecord = {
          adminId: user.uid,
          email: user.email ?? envEmail,
          roles: ["SUPER_ADMIN"],
          permissions: [...ADMIN_PERMISSIONS],
          active: true,
          updatedAt: now,
        };
        tx.set(db.collection(COLLECTIONS.adminUsers).doc(user.uid), record);
        return true;
      });

      if (!created) {
        res.status(409).json(
          fail(
            "PERMISSION_DENIED",
            "An adminUsers record already exists. Initial bootstrap is locked.",
            reqId,
          ),
        );
        return;
      }

      await appendAuditLog({
        actorAdminId: user.uid,
        permissionUsed: "admin_roles.manage",
        action: "BOOTSTRAP_INITIAL_SUPER_ADMIN",
        targetType: "adminUsers",
        targetId: user.uid,
        reason: "One-time bootstrap matching INITIAL_SUPER_ADMIN_EMAIL",
      });

      res.json(ok({ bootstrapped: true, adminId: user.uid }, reqId));
    } catch (err) {
      handleRouteError(res, reqId, err, "Bootstrap failed.");
    }
  });

  // --- Authenticated & RBAC-protected Admin Routes ---
  const adminRouter = Router();
  adminRouter.use(requireStaffSession);

  // 1. Dashboard overview (privacy-preserving: NEVER reads dream text or story prose)
  adminRouter.get(
    "/dashboard",
    requireAnyPermission(["analytics.read", "users.read", "payments.read"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const rangeDays = Math.min(365, Math.max(1, Number(req.query.days) || 30));
      const langFilter =
        req.query.language === "en" || req.query.language === "am" ? req.query.language : "all";
      const planFilter =
        req.query.plan === "free" || req.query.plan === "premium" ? req.query.plan : "all";
      const countryFilter =
        typeof req.query.country === "string" && /^[A-Z]{2}$/.test(req.query.country.trim().toUpperCase())
          ? req.query.country.trim().toUpperCase()
          : "all";

      const cutoffMs = Date.now() - rangeDays * 86_400_000;

      try {
        const db = getAdminDb();

        const [
          usersSnap,
          storiesSnap,
          walletsSnap,
          ordersSnap,
          generationsSnap,
          reportsSnap,
          auditSnap,
        ] = await Promise.all([
          db.collection(COLLECTIONS.users).limit(500).get(),
          db
            .collection(COLLECTIONS.stories)
            .select("userId", "inputLanguage", "outputLanguage", "status", "sceneCount", "createdAt")
            .limit(500)
            .get(),
          db.collection(COLLECTIONS.creditWallets).limit(500).get(),
          db.collection(COLLECTIONS.paymentOrders).limit(500).get(),
          db.collection(COLLECTIONS.generationRecords).limit(500).get(),
          db.collection(COLLECTIONS.contentReports).where("status", "==", "open").limit(100).get(),
          db
            .collection(COLLECTIONS.adminAuditLogs)
            .orderBy("createdAt", "desc")
            .limit(8)
            .get()
            .catch(() => db.collection(COLLECTIONS.adminAuditLogs).limit(8).get()),
        ]);

        const userPlanById = new Map<string, string>();
        let totalUsers = 0;
        let activeUsers = 0;
        let suspendedUsers = 0;
        let premiumUsers = 0;
        let freeUsers = 0;
        const countrySet = new Set<string>();

        const walletsByUser = new Map<string, { planTier: string; availableCredits: number; purchasedCredits: number; reservedCredits: number }>();
        for (const doc of walletsSnap.docs) {
          const d = doc.data();
          const tier = d.planTier === "premium" ? "premium" : "free";
          userPlanById.set(doc.id, tier);
          walletsByUser.set(doc.id, {
            planTier: tier,
            availableCredits: safeNumber(d.availableCredits),
            purchasedCredits: safeNumber(d.purchasedCreditsAvailable),
            reservedCredits: safeNumber(d.reservedCredits),
          });
        }

        const matchedUserIds = new Set<string>();
        for (const doc of usersSnap.docs) {
          const d = doc.data();
          const country = typeof d.countryCode === "string" ? d.countryCode.toUpperCase() : "";
          if (country) countrySet.add(country);

          const tier = userPlanById.get(doc.id) ?? "free";
          const prefLang = d.preferredLanguage === "am" ? "am" : "en";

          if (countryFilter !== "all" && country !== countryFilter) continue;
          if (planFilter !== "all" && tier !== planFilter) continue;
          if (langFilter !== "all" && prefLang !== langFilter) continue;

          matchedUserIds.add(doc.id);
          totalUsers += 1;
          if (d.accountStatus === "suspended") suspendedUsers += 1;
          else activeUsers += 1;
          if (tier === "premium") premiumUsers += 1;
          else freeUsers += 1;
        }

        let totalStories = 0;
        let completedStories = 0;
        let storiesEn = 0;
        let storiesAm = 0;
        const dailyBuckets = new Map<string, { date: string; stories: number; completed: number; revenueEtb: number }>();

        const ensureBucket = (iso: string) => {
          const day = iso ? iso.slice(0, 10) : "";
          if (!day) return null;
          let b = dailyBuckets.get(day);
          if (!b) {
            b = { date: day, stories: 0, completed: 0, revenueEtb: 0 };
            dailyBuckets.set(day, b);
          }
          return b;
        };

        for (const doc of storiesSnap.docs) {
          const d = doc.data();
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          const outLang = d.outputLanguage === "am" ? "am" : "en";
          if (langFilter !== "all" && outLang !== langFilter) continue;
          if ((countryFilter !== "all" || planFilter !== "all") && typeof d.userId === "string" && !matchedUserIds.has(d.userId)) {
            continue;
          }

          totalStories += 1;
          if (d.status === "completed") completedStories += 1;
          if (outLang === "am") storiesAm += 1;
          else storiesEn += 1;

          const b = ensureBucket(createdAt);
          if (b) {
            b.stories += 1;
            if (d.status === "completed") b.completed += 1;
          }
        }

        let revenueEtbMinor = 0;
        let revenueUsdMinor = 0;
        let succeededOrders = 0;
        let failedOrders = 0;
        let pendingOrders = 0;

        for (const doc of ordersSnap.docs) {
          const d = doc.data();
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          if ((countryFilter !== "all" || planFilter !== "all" || langFilter !== "all") && typeof d.userId === "string" && !matchedUserIds.has(d.userId)) {
            continue;
          }

          const status = String(d.status ?? "");
          const amountMinor = safeNumber(d.amountMinor);
          const currency = String(d.currency ?? "ETB").toUpperCase();

          if (status === "succeeded") {
            succeededOrders += 1;
            if (currency === "USD") revenueUsdMinor += amountMinor;
            else revenueEtbMinor += amountMinor;
            const b = ensureBucket(createdAt);
            if (b && currency === "ETB") b.revenueEtb += amountMinor / 100;
          } else if (status === "failed" || status === "expired") {
            failedOrders += 1;
          } else if (status === "pending" || status === "created") {
            pendingOrders += 1;
          }
        }

        let aiRequests = 0;
        let aiFailures = 0;
        let aiCostUsd = 0;
        let totalInputTokens = 0;
        let totalOutputTokens = 0;

        for (const doc of generationsSnap.docs) {
          const d = doc.data();
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          const outLang = d.outputLanguage === "am" ? "am" : "en";
          if (langFilter !== "all" && outLang !== langFilter) continue;
          if (planFilter !== "all" && d.planTier !== planFilter) continue;

          aiRequests += 1;
          if (d.status === "failed") aiFailures += 1;
          aiCostUsd += safeNumber(d.estimatedCostUsd);
          totalInputTokens += safeNumber(d.inputTokens);
          totalOutputTokens += safeNumber(d.outputTokens);
        }

        const totalAttemptedOrders = succeededOrders + failedOrders;
        const paymentSuccessRate =
          totalAttemptedOrders > 0 ? Math.round((succeededOrders / totalAttemptedOrders) * 1000) / 10 : null;
        const completionRate =
          totalStories > 0 ? Math.round((completedStories / totalStories) * 1000) / 10 : null;
        const errorRate =
          aiRequests > 0 ? Math.round((aiFailures / aiRequests) * 1000) / 10 : null;

        const timeline = Array.from(dailyBuckets.values()).sort((a, b) => a.date.localeCompare(b.date));

        const recentAudit = auditSnap.docs.map((doc) => {
          const d = doc.data();
          return {
            auditId: doc.id,
            actorAdminId: String(d.actorAdminId ?? ""),
            permissionUsed: String(d.permissionUsed ?? ""),
            action: String(d.action ?? ""),
            targetType: String(d.targetType ?? ""),
            targetId: String(d.targetId ?? ""),
            reason: typeof d.reason === "string" ? d.reason : undefined,
            createdAt: serializeTimestamp(d.createdAt),
          };
        });

        res.json(
          ok(
            {
              filters: {
                days: rangeDays,
                language: langFilter,
                plan: planFilter,
                country: countryFilter,
                availableCountries: Array.from(countrySet).sort(),
              },
              kpis: {
                totalUsers,
                activeUsers,
                suspendedUsers,
                premiumUsers,
                freeUsers,
                totalStories,
                completedStories,
                completionRate,
                revenueEtbMinor,
                revenueUsdMinor,
                succeededOrders,
                pendingOrders,
                failedOrders,
                paymentSuccessRate,
                aiRequests,
                aiFailures,
                aiCostUsd: Math.round(aiCostUsd * 10000) / 10000,
                costPerStoryUsd:
                  totalStories > 0 ? Math.round((aiCostUsd / totalStories) * 10000) / 10000 : null,
                totalInputTokens,
                totalOutputTokens,
                errorRate,
                openReports: reportsSnap.size,
              },
              languageSplit: [
                { language: "English", code: "en", count: storiesEn },
                { language: "Amharic", code: "am", count: storiesAm },
              ],
              planSplit: [
                { tier: "Free", count: freeUsers },
                { tier: "Premium", count: premiumUsers },
              ],
              timeline,
              recentAudit,
            },
            reqId,
          ),
        );
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to load dashboard overview.");
      }
    },
  );

  // 2. Users management (NO dream text exposure)
  adminRouter.get("/users", requirePermission("users.read"), async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const search = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
    const statusFilter =
      req.query.status === "active" ||
      req.query.status === "suspended" ||
      req.query.status === "pending_deletion"
        ? req.query.status
        : "all";
    const pageSize = Math.min(100, Math.max(10, Number(req.query.limit) || 50));

    try {
      const db = getAdminDb();
      const [usersSnap, walletsSnap] = await Promise.all([
        db.collection(COLLECTIONS.users).limit(pageSize).get(),
        db.collection(COLLECTIONS.creditWallets).limit(pageSize * 2).get(),
      ]);

      const walletMap = new Map<
        string,
        {
          planTier: string;
          availableCredits: number;
          membershipAllowanceRemaining: number;
          purchasedCreditsAvailable: number;
          reservedCredits: number;
        }
      >();
      for (const w of walletsSnap.docs) {
        const d = w.data();
        walletMap.set(w.id, {
          planTier: d.planTier === "premium" ? "premium" : "free",
          availableCredits: safeNumber(d.availableCredits),
          membershipAllowanceRemaining: safeNumber(d.membershipAllowanceRemaining),
          purchasedCreditsAvailable: safeNumber(d.purchasedCreditsAvailable),
          reservedCredits: safeNumber(d.reservedCredits),
        });
      }

      const items = usersSnap.docs
        .map((doc) => {
          const d = doc.data();
          const w = walletMap.get(doc.id);
          return {
            uid: doc.id,
            displayName: typeof d.displayName === "string" ? d.displayName : null,
            email: typeof d.email === "string" ? d.email : null,
            countryCode: typeof d.countryCode === "string" ? d.countryCode : null,
            preferredLanguage: d.preferredLanguage === "am" ? "am" : "en",
            accountStatus: String(d.accountStatus ?? "active"),
            planTier: w?.planTier ?? "free",
            availableCredits: w?.availableCredits ?? 0,
            membershipAllowanceRemaining: w?.membershipAllowanceRemaining ?? 0,
            purchasedCreditsAvailable: w?.purchasedCreditsAvailable ?? 0,
            reservedCredits: w?.reservedCredits ?? 0,
            createdAt: serializeTimestamp(d.createdAt),
            updatedAt: serializeTimestamp(d.updatedAt),
          };
        })
        .filter((u) => {
          if (statusFilter !== "all" && u.accountStatus !== statusFilter) return false;
          if (!search) return true;
          return (
            u.uid.toLowerCase().includes(search) ||
            (u.email ?? "").toLowerCase().includes(search) ||
            (u.displayName ?? "").toLowerCase().includes(search)
          );
        });

      res.json(ok({ users: items, total: items.length }, reqId));
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load users.");
    }
  });

  adminRouter.get("/users/:uid", requirePermission("users.read"), async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const uid = String(req.params.uid ?? "").trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(uid)) {
      res.status(400).json(fail("VALIDATION_ERROR", "Invalid user ID format.", reqId));
      return;
    }

    try {
      const db = getAdminDb();
      const [userDoc, walletDoc, txSnap, ordersSnap, storiesCountSnap] = await Promise.all([
        db.collection(COLLECTIONS.users).doc(uid).get(),
        db.collection(COLLECTIONS.creditWallets).doc(uid).get(),
        db.collection(COLLECTIONS.creditTransactions).where("userId", "==", uid).limit(25).get(),
        db.collection(COLLECTIONS.paymentOrders).where("userId", "==", uid).limit(25).get(),
        db.collection(COLLECTIONS.stories).where("userId", "==", uid).count().get(),
      ]);

      if (!userDoc.exists) {
        res.status(404).json(fail("RESOURCE_NOT_FOUND", "User not found.", reqId));
        return;
      }

      const ud = userDoc.data() ?? {};
      const wd = walletDoc.exists ? walletDoc.data() ?? {} : null;

      res.json(
        ok(
          {
            profile: {
              uid: userDoc.id,
              displayName: typeof ud.displayName === "string" ? ud.displayName : null,
              email: typeof ud.email === "string" ? ud.email : null,
              countryCode: typeof ud.countryCode === "string" ? ud.countryCode : null,
              preferredLanguage: ud.preferredLanguage === "am" ? "am" : "en",
              accountStatus: String(ud.accountStatus ?? "active"),
              createdAt: serializeTimestamp(ud.createdAt),
              updatedAt: serializeTimestamp(ud.updatedAt),
            },
            storyCount: storiesCountSnap.data().count,
            wallet: wd
              ? {
                  userId: uid,
                  planTier: wd.planTier === "premium" ? "premium" : "free",
                  availableCredits: safeNumber(wd.availableCredits),
                  membershipAllowanceRemaining: safeNumber(wd.membershipAllowanceRemaining),
                  membershipAllowanceLimit: safeNumber(wd.membershipAllowanceLimit),
                  purchasedCreditsAvailable: safeNumber(wd.purchasedCreditsAvailable),
                  reservedCredits: safeNumber(wd.reservedCredits),
                  membershipPeriodEndsAt: serializeTimestamp(wd.membershipPeriodEndsAt) || null,
                  updatedAt: serializeTimestamp(wd.updatedAt),
                }
              : null,
            recentTransactions: txSnap.docs
              .map((doc) => {
                const d = doc.data();
                return {
                  transactionId: doc.id,
                  transactionType: String(d.transactionType ?? ""),
                  creditPool: String(d.creditPool ?? ""),
                  amount: safeNumber(d.amount),
                  status: String(d.status ?? ""),
                  referenceType: String(d.referenceType ?? ""),
                  referenceId: String(d.referenceId ?? ""),
                  reason: typeof d.reason === "string" ? d.reason : undefined,
                  createdAt: serializeTimestamp(d.createdAt),
                };
              })
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
            recentOrders: ordersSnap.docs
              .map((doc) => {
                const d = doc.data();
                return {
                  orderId: doc.id,
                  packageId: String(d.packageId ?? ""),
                  merchantReference: String(d.merchantReference ?? ""),
                  amountMinor: safeNumber(d.amountMinor),
                  currency: String(d.currency ?? "ETB"),
                  status: String(d.status ?? ""),
                  createdAt: serializeTimestamp(d.createdAt),
                };
              })
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load user details.");
    }
  });

  const userStatusSchema = z.object({
    accountStatus: z.enum(["active", "suspended"]),
    reason: z.string().trim().min(5, "Reason must be at least 5 characters.").max(400),
  });

  adminRouter.post(
    "/users/:uid/status",
    requirePermission("users.suspend"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const uid = String(req.params.uid ?? "").trim();
      const parsed = userStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid payload.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.users).doc(uid);
        const snap = await ref.get();
        if (!snap.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "User not found.", reqId));
          return;
        }
        const now = new Date().toISOString();
        await ref.update({
          accountStatus: parsed.data.accountStatus,
          updatedAt: now,
        });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "users.suspend",
          action: parsed.data.accountStatus === "suspended" ? "USER_SUSPENDED" : "USER_REACTIVATED",
          targetType: "users",
          targetId: uid,
          reason: parsed.data.reason,
        });

        res.json(ok({ uid, accountStatus: parsed.data.accountStatus, updatedAt: now }, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to update user status.");
      }
    },
  );

  // 3. Payments & Chapa server-side verification (NO blind mark-successful endpoint)
  adminRouter.get("/payments", requirePermission("payments.read"), async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const statusFilter = typeof req.query.status === "string" ? req.query.status : "all";
    const currencyFilter = typeof req.query.currency === "string" ? req.query.currency.toUpperCase() : "all";
    const search = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";

    try {
      const db = getAdminDb();
      const [ordersSnap, txSnap] = await Promise.all([
        db.collection(COLLECTIONS.paymentOrders).limit(150).get(),
        db.collection(COLLECTIONS.paymentTransactions).limit(150).get(),
      ]);

      const chapa = resolveChapaConfig(process.env);

      const orders = ordersSnap.docs
        .map((doc) => {
          const d = doc.data();
          return {
            orderId: doc.id,
            userId: String(d.userId ?? ""),
            packageId: String(d.packageId ?? ""),
            packageVersion: safeNumber(d.packageVersion, 1),
            provider: String(d.provider ?? "chapa"),
            merchantReference: String(d.merchantReference ?? ""),
            amountMinor: safeNumber(d.amountMinor),
            currency: String(d.currency ?? "ETB"),
            status: String(d.status ?? "pending"),
            createdAt: serializeTimestamp(d.createdAt),
            updatedAt: serializeTimestamp(d.updatedAt),
          };
        })
        .filter((o) => {
          if (statusFilter !== "all" && o.status !== statusFilter) return false;
          if (currencyFilter !== "all" && o.currency !== currencyFilter) return false;
          if (!search) return true;
          return (
            o.orderId.toLowerCase().includes(search) ||
            o.merchantReference.toLowerCase().includes(search) ||
            o.userId.toLowerCase().includes(search)
          );
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      const transactions = txSnap.docs
        .map((doc) => {
          const d = doc.data();
          return {
            transactionId: doc.id,
            orderId: String(d.orderId ?? ""),
            userId: String(d.userId ?? ""),
            providerReference: typeof d.providerReference === "string" ? d.providerReference : null,
            paymentMethod: typeof d.paymentMethod === "string" ? d.paymentMethod : null,
            amountMinor: safeNumber(d.amountMinor),
            currency: String(d.currency ?? "ETB"),
            status: String(d.status ?? ""),
            mode: String(d.mode ?? "sandbox"),
            createdAt: serializeTimestamp(d.createdAt),
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json(
        ok(
          {
            orders,
            transactions,
            gateway: {
              provider: "chapa",
              mode: chapa.mode,
              usdEnabled: chapa.usdEnabled,
              liveApproved: process.env.CHAPA_LIVE_APPROVED?.trim().toLowerCase() === "true",
              secretConfigured: Boolean(chapa.secretKey),
              webhookSecretConfigured: Boolean(chapa.webhookSecret),
              enabledMethods: chapa.enabledMethods,
            },
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load payments.");
    }
  });

  adminRouter.post(
    "/payments/:txRef/verify",
    requirePermission("payments.verify"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const txRef = String(req.params.txRef ?? "").trim();
      if (!/^[a-zA-Z0-9_.-]{4,128}$/.test(txRef)) {
        res.status(400).json(fail("VALIDATION_ERROR", "Invalid merchant transaction reference.", reqId));
        return;
      }

      const chapaConfig = resolveChapaConfig(process.env);
      const adapter = new ChapaPaymentAdapter(chapaConfig);
      const verifyResult = await adapter.verifyTransaction(txRef);

      if (!verifyResult.ok) {
        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "payments.verify",
          action: "PAYMENT_VERIFY_ATTEMPT_FAILED",
          targetType: "paymentOrders",
          targetId: txRef,
          reason: verifyResult.code,
          metadata: { code: verifyResult.code },
        }).catch(() => undefined);

        const httpStatus = verifyResult.code === "CONFIG_MISSING" ? 503 : 502;
        res.status(httpStatus).json(
          fail(
            verifyResult.code === "CONFIG_MISSING" ? "INVALID_PAYMENT" : "PAYMENT_FAILED",
            verifyResult.message,
            reqId,
            { chapaCode: verifyResult.code },
          ),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const matchingOrders = await db
          .collection(COLLECTIONS.paymentOrders)
          .where("merchantReference", "==", txRef)
          .limit(1)
          .get();

        const orderDoc = matchingOrders.docs[0] ?? null;
        let amountCurrencyMatch: boolean | null = null;
        if (orderDoc) {
          const od = orderDoc.data();
          amountCurrencyMatch =
            safeNumber(od.amountMinor) === verifyResult.data.amountMinor &&
            String(od.currency ?? "").toUpperCase() === verifyResult.data.currency;
        }

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "payments.verify",
          action: "PAYMENT_SERVER_VERIFIED",
          targetType: "paymentOrders",
          targetId: orderDoc?.id ?? txRef,
          reason: `Chapa verify status=${verifyResult.data.status}`,
          metadata: {
            txRef,
            providerStatus: verifyResult.data.status,
            currency: verifyResult.data.currency,
            amountMinor: verifyResult.data.amountMinor,
            mode: verifyResult.data.mode,
            amountCurrencyMatch: amountCurrencyMatch ?? false,
          },
        });

        res.json(
          ok(
            {
              verification: verifyResult.data,
              matchedOrderId: orderDoc?.id ?? null,
              amountCurrencyMatch,
            },
            reqId,
          ),
        );
      } catch (err) {
        handleRouteError(res, reqId, err, "Verified with Chapa, but failed to record audit log.");
      }
    },
  );

  // 4. Immutable Credit Ledger & Compensating Adjustments
  adminRouter.get("/wallet/ledger", requirePermission("credits.read"), async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const userIdFilter = typeof req.query.userId === "string" ? req.query.userId.trim() : "";
    const typeFilter = typeof req.query.type === "string" ? req.query.type : "all";

    try {
      const db = getAdminDb();
      let queryRef = db.collection(COLLECTIONS.creditTransactions).limit(150);
      if (userIdFilter) {
        queryRef = db
          .collection(COLLECTIONS.creditTransactions)
          .where("userId", "==", userIdFilter)
          .limit(150);
      }
      const snap = await queryRef.get();

      const transactions = snap.docs
        .map((doc) => {
          const d = doc.data();
          return {
            transactionId: doc.id,
            userId: String(d.userId ?? ""),
            transactionType: String(d.transactionType ?? ""),
            creditPool: String(d.creditPool ?? "purchased_credits"),
            amount: safeNumber(d.amount),
            referenceType: String(d.referenceType ?? ""),
            referenceId: String(d.referenceId ?? ""),
            idempotencyKey: String(d.idempotencyKey ?? ""),
            status: String(d.status ?? ""),
            reason: typeof d.reason === "string" ? d.reason : undefined,
            actorId: typeof d.actorId === "string" ? d.actorId : undefined,
            createdAt: serializeTimestamp(d.createdAt),
          };
        })
        .filter((t) => typeFilter === "all" || t.transactionType === typeFilter)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json(ok({ transactions, types: CREDIT_TRANSACTION_TYPES }, reqId));
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load credit ledger.");
    }
  });

  const adjustCreditsSchema = z.object({
    userId: z.string().trim().min(3).max(128),
    creditPool: z.enum(["purchased_credits", "membership_allowance"]),
    delta: z.number().int().min(-500).max(500).refine((v) => v !== 0, "Adjustment cannot be zero."),
    reason: z.string().trim().min(8, "A clear audit reason (min 8 chars) is required.").max(400),
    idempotencyKey: z.string().trim().min(8).max(128),
  });

  adminRouter.post(
    "/wallet/adjust",
    requirePermission("credits.adjust"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = adjustCreditsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid adjustment.", reqId));
        return;
      }

      const { userId, creditPool, delta, reason, idempotencyKey } = parsed.data;

      try {
        const db = getAdminDb();
        const existingIdem = await db
          .collection(COLLECTIONS.creditTransactions)
          .where("idempotencyKey", "==", idempotencyKey)
          .limit(1)
          .get();

        if (!existingIdem.empty) {
          res.json(
            ok(
              {
                duplicate: true,
                transactionId: existingIdem.docs[0].id,
              },
              reqId,
            ),
          );
          return;
        }

        const walletRef = db.collection(COLLECTIONS.creditWallets).doc(userId);
        const txId = `ctx_adj_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
        const txRef = db.collection(COLLECTIONS.creditTransactions).doc(txId);
        const now = new Date().toISOString();

        const result = await db.runTransaction(async (tx) => {
          const walletSnap = await tx.get(walletRef);
          const wd = walletSnap.exists ? walletSnap.data() ?? {} : {};
          const currentPurchased = safeNumber(wd.purchasedCreditsAvailable);
          const currentAllowance = safeNumber(wd.membershipAllowanceRemaining);
          const currentLimit = safeNumber(wd.membershipAllowanceLimit, DEFAULT_ENTITLEMENT_CONFIGS.free.monthlyStoryGenerations);
          const currentReserved = safeNumber(wd.reservedCredits);
          const planTier = wd.planTier === "premium" ? "premium" : "free";

          const nextPurchased =
            creditPool === "purchased_credits" ? currentPurchased + delta : currentPurchased;
          const nextAllowance =
            creditPool === "membership_allowance" ? currentAllowance + delta : currentAllowance;

          if (nextPurchased < 0 || nextAllowance < 0) {
            return { ok: false as const, message: "Adjustment would result in a negative credit pool balance." };
          }

          const nextAvailable = nextPurchased + nextAllowance;

          tx.set(
            walletRef,
            {
              userId,
              planTier,
              availableCredits: nextAvailable,
              membershipAllowanceRemaining: nextAllowance,
              membershipAllowanceLimit: currentLimit,
              purchasedCreditsAvailable: nextPurchased,
              reservedCredits: currentReserved,
              updatedAt: now,
            },
            { merge: true },
          );

          tx.set(txRef, {
            transactionId: txId,
            userId,
            transactionType: "ADMIN_ADJUSTMENT",
            creditPool,
            amount: delta,
            referenceType: "admin_adjustment",
            referenceId: req.staff!.uid,
            idempotencyKey,
            status: "committed",
            reason,
            actorId: req.staff!.uid,
            createdAt: now,
          });

          return {
            ok: true as const,
            availableCredits: nextAvailable,
            purchasedCreditsAvailable: nextPurchased,
            membershipAllowanceRemaining: nextAllowance,
          };
        });

        if (!result.ok) {
          res.status(400).json(fail("INSUFFICIENT_CREDITS", result.message, reqId));
          return;
        }

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "credits.adjust",
          action: "WALLET_COMPENSATING_ADJUSTMENT",
          targetType: "creditWallets",
          targetId: userId,
          reason,
          metadata: {
            transactionId: txId,
            creditPool,
            delta,
            nextAvailable: result.availableCredits,
          },
        });

        res.json(ok({ transactionId: txId, ...result }, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to apply compensating credit adjustment.");
      }
    },
  );

  // 5. Pricing & Versioned Packages
  adminRouter.get("/pricing", requirePermission("pricing.read"), async (_req, res) => {
    const reqId = _req.requestId ?? createRequestId();
    try {
      const db = getAdminDb();
      const snap = await db.collection(COLLECTIONS.pricingPackages).limit(50).get();
      const packages = snap.docs.map((doc) => {
        const d = doc.data();
        return {
          packageId: doc.id,
          version: safeNumber(d.version, 1),
          active: d.active !== false,
          kind: d.kind === "membership" ? "membership" : "credit_pack",
          nameEn: String(d.nameEn ?? doc.id),
          nameAm: String(d.nameAm ?? ""),
          creditsGranted: safeNumber(d.creditsGranted),
          planTier: d.planTier === "premium" ? "premium" : d.planTier === "free" ? "free" : undefined,
          pricesByCurrency: (d.pricesByCurrency ?? {}) as Record<string, number>,
          updatedAt: serializeTimestamp(d.updatedAt),
        } as PricingPackageRecord;
      });
      const chapa = resolveChapaConfig(process.env);
      res.json(
        ok(
          {
            packages,
            usdApproved: chapa.usdEnabled,
            defaultCatalogAvailable: DEFAULT_PRICING_EXPERIMENT_CATALOG.length,
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load pricing catalog.");
    }
  });

  adminRouter.post(
    "/pricing/seed-defaults",
    requirePermission("pricing.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      try {
        const db = getAdminDb();
        const existing = await db.collection(COLLECTIONS.pricingPackages).limit(1).get();
        if (!existing.empty) {
          res.status(409).json(
            fail("VALIDATION_ERROR", "Pricing catalog already contains packages.", reqId),
          );
          return;
        }
        const batch = db.batch();
        const now = new Date().toISOString();
        for (const pkg of DEFAULT_PRICING_EXPERIMENT_CATALOG) {
          batch.set(db.collection(COLLECTIONS.pricingPackages).doc(pkg.packageId), {
            ...pkg,
            updatedAt: now,
          });
        }
        await batch.commit();

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "pricing.write",
          action: "PRICING_CATALOG_INITIALIZED",
          targetType: "pricingPackages",
          targetId: "default_catalog",
          reason: "Initialized blueprint experiment packages",
          metadata: { count: DEFAULT_PRICING_EXPERIMENT_CATALOG.length },
        });

        res.json(ok({ seeded: DEFAULT_PRICING_EXPERIMENT_CATALOG.length }, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to initialize pricing catalog.");
      }
    },
  );

  const updatePackageSchema = z.object({
    active: z.boolean(),
    nameEn: z.string().trim().min(2).max(80),
    nameAm: z.string().trim().min(1).max(120),
    creditsGranted: z.number().int().min(1).max(5000),
    priceEtbMinor: z.number().int().min(100).max(100_000_000),
    priceUsdMinor: z.number().int().min(50).max(10_000_000).nullable().optional(),
    reason: z.string().trim().min(5).max(300),
  });

  adminRouter.put(
    "/pricing/:packageId",
    requirePermission("pricing.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const packageId = String(req.params.packageId ?? "").trim();
      if (!/^[a-z0-9_]{3,64}$/.test(packageId)) {
        res.status(400).json(fail("VALIDATION_ERROR", "Invalid packageId.", reqId));
        return;
      }
      const parsed = updatePackageSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid package update.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.pricingPackages).doc(packageId);
        const snap = await ref.get();
        if (!snap.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "Pricing package not found.", reqId));
          return;
        }
        const prev = snap.data() ?? {};
        const nextVersion = safeNumber(prev.version, 1) + 1;
        const now = new Date().toISOString();
        const pricesByCurrency: Record<string, number> = {
          ETB: parsed.data.priceEtbMinor,
          ...(typeof parsed.data.priceUsdMinor === "number"
            ? { USD: parsed.data.priceUsdMinor }
            : {}),
        };

        await ref.set(
          {
            packageId,
            version: nextVersion,
            active: parsed.data.active,
            nameEn: parsed.data.nameEn,
            nameAm: parsed.data.nameAm,
            creditsGranted: parsed.data.creditsGranted,
            pricesByCurrency,
            updatedAt: now,
          },
          { merge: true },
        );

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "pricing.write",
          action: "PRICING_PACKAGE_UPDATED",
          targetType: "pricingPackages",
          targetId: packageId,
          reason: parsed.data.reason,
          metadata: {
            version: nextVersion,
            active: parsed.data.active,
            priceEtbMinor: parsed.data.priceEtbMinor,
          },
        });

        res.json(ok({ packageId, version: nextVersion, updatedAt: now }, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to update pricing package.");
      }
    },
  );

  // 6. AI Operations & Model Cost Monitoring
  adminRouter.get("/ai-usage", requirePermission("ai_usage.read"), async (_req, res) => {
    const reqId = _req.requestId ?? createRequestId();
    try {
      const db = getAdminDb();
      const [genSnap, promptSnap] = await Promise.all([
        db.collection(COLLECTIONS.generationRecords).limit(300).get(),
        db.collection(COLLECTIONS.promptVersions).limit(50).get(),
      ]);

      const byModel = new Map<
        string,
        { model: string; requests: number; failures: number; totalCostUsd: number; avgDurationMs: number; totalDurationMs: number; inputTokens: number; outputTokens: number }
      >();
      let totalCostUsd = 0;
      let totalRequests = 0;
      let totalFailures = 0;

      for (const doc of genSnap.docs) {
        const d = doc.data();
        const model = String(d.modelName ?? "unknown");
        const entry = byModel.get(model) ?? {
          model,
          requests: 0,
          failures: 0,
          totalCostUsd: 0,
          avgDurationMs: 0,
          totalDurationMs: 0,
          inputTokens: 0,
          outputTokens: 0,
        };
        entry.requests += 1;
        if (d.status === "failed") {
          entry.failures += 1;
          totalFailures += 1;
        }
        const cost = safeNumber(d.estimatedCostUsd);
        entry.totalCostUsd += cost;
        entry.totalDurationMs += safeNumber(d.durationMs);
        entry.inputTokens += safeNumber(d.inputTokens);
        entry.outputTokens += safeNumber(d.outputTokens);
        byModel.set(model, entry);

        totalRequests += 1;
        totalCostUsd += cost;
      }

      const models = Array.from(byModel.values()).map((m) => ({
        model: m.model,
        requests: m.requests,
        failures: m.failures,
        totalCostUsd: Math.round(m.totalCostUsd * 10000) / 10000,
        avgDurationMs: m.requests > 0 ? Math.round(m.totalDurationMs / m.requests) : 0,
        inputTokens: m.inputTokens,
        outputTokens: m.outputTokens,
      }));

      const prompts = promptSnap.docs.map((doc) => {
        const d = doc.data();
        return {
          promptId: doc.id,
          language: d.language === "am" ? "am" : "en",
          version: String(d.version ?? "1.0"),
          status: String(d.status ?? "draft"),
          updatedBy: String(d.updatedBy ?? ""),
          updatedAt: serializeTimestamp(d.updatedAt),
        };
      });

      res.json(
        ok(
          {
            summary: {
              totalRequests,
              totalFailures,
              totalCostUsd: Math.round(totalCostUsd * 10000) / 10000,
            },
            models,
            prompts,
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load AI operations metrics.");
    }
  });

  // 7. Languages & Prompt Analytics (metadata only — never dream text)
  adminRouter.get("/languages", requirePermission("languages.read"), async (_req, res) => {
    const reqId = _req.requestId ?? createRequestId();
    try {
      const db = getAdminDb();
      const [storiesSnap, usersSnap] = await Promise.all([
        db
          .collection(COLLECTIONS.stories)
          .select("inputLanguage", "outputLanguage", "status")
          .limit(500)
          .get(),
        db.collection(COLLECTIONS.users).select("preferredLanguage").limit(500).get(),
      ]);

      const stats = {
        en: { users: 0, storiesInput: 0, storiesOutput: 0, completed: 0 },
        am: { users: 0, storiesInput: 0, storiesOutput: 0, completed: 0 },
      };

      for (const doc of usersSnap.docs) {
        const lang = doc.data().preferredLanguage === "am" ? "am" : "en";
        stats[lang].users += 1;
      }
      for (const doc of storiesSnap.docs) {
        const d = doc.data();
        const inLang = d.inputLanguage === "am" ? "am" : "en";
        const outLang = d.outputLanguage === "am" ? "am" : "en";
        stats[inLang].storiesInput += 1;
        stats[outLang].storiesOutput += 1;
        if (d.status === "completed") stats[outLang].completed += 1;
      }

      res.json(
        ok(
          {
            languages: [
              { code: "en", name: "English", nativeName: "English", voiceStatus: "Available (device dependent)", ...stats.en },
              { code: "am", name: "Amharic", nativeName: "አማርኛ", voiceStatus: "Pending real-recording validation", ...stats.am },
            ],
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load language analytics.");
    }
  });

  // 8. Moderation Queue (privacy-preserving: report metadata only, no private dream text)
  adminRouter.get("/moderation", requirePermission("moderation.read"), async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const statusFilter = typeof req.query.status === "string" ? req.query.status : "all";
    try {
      const db = getAdminDb();
      const snap = await db.collection(COLLECTIONS.contentReports).limit(100).get();
      const reports = snap.docs
        .map((doc) => {
          const d = doc.data();
          return {
            reportId: doc.id,
            reporterUserId: String(d.reporterUserId ?? ""),
            storyId: String(d.storyId ?? ""),
            reason: String(d.reason ?? ""),
            status: String(d.status ?? "open"),
            reviewedBy: typeof d.reviewedBy === "string" ? d.reviewedBy : undefined,
            resolutionNote: typeof d.resolutionNote === "string" ? d.resolutionNote : undefined,
            createdAt: serializeTimestamp(d.createdAt),
            updatedAt: serializeTimestamp(d.updatedAt),
          };
        })
        .filter((r) => statusFilter === "all" || r.status === statusFilter)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json(ok({ reports }, reqId));
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load moderation queue.");
    }
  });

  const moderationActionSchema = z.object({
    status: z.enum(["in_review", "resolved", "dismissed"]),
    resolutionNote: z.string().trim().min(5).max(500),
  });

  adminRouter.post(
    "/moderation/:reportId/action",
    requirePermission("moderation.action"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const reportId = String(req.params.reportId ?? "").trim();
      const parsed = moderationActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid action.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.contentReports).doc(reportId);
        const snap = await ref.get();
        if (!snap.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "Report not found.", reqId));
          return;
        }
        const now = new Date().toISOString();
        await ref.update({
          status: parsed.data.status,
          resolutionNote: parsed.data.resolutionNote,
          reviewedBy: req.staff!.uid,
          updatedAt: now,
        });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "moderation.action",
          action: `MODERATION_${parsed.data.status.toUpperCase()}`,
          targetType: "contentReports",
          targetId: reportId,
          reason: parsed.data.resolutionNote,
        });

        res.json(ok({ reportId, status: parsed.data.status, updatedAt: now }, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to update moderation report.");
      }
    },
  );

  // 9. Staff Accounts & Role Matrix
  adminRouter.get(
    "/staff",
    requireAnyPermission(["admin_roles.manage", "audit_logs.read"]),
    async (_req, res) => {
      const reqId = _req.requestId ?? createRequestId();
      try {
        const db = getAdminDb();
        const snap = await db.collection(COLLECTIONS.adminUsers).limit(100).get();
        const staff = snap.docs.map((doc) => {
          const d = doc.data();
          const roles = Array.isArray(d.roles)
            ? (d.roles.filter((r: unknown) => typeof r === "string") as AdminRole[])
            : [];
          const explicit = Array.isArray(d.permissions)
            ? (d.permissions.filter((p: unknown) => typeof p === "string") as AdminPermission[])
            : [];
          return {
            adminId: doc.id,
            email: String(d.email ?? ""),
            roles,
            effectivePermissions: resolveEffectivePermissions(roles, explicit),
            active: d.active === true,
            updatedAt: serializeTimestamp(d.updatedAt),
          };
        });

        res.json(
          ok(
            {
              staff,
              roleMatrix: ADMIN_ROLES.map((role) => ({
                role,
                description: ROLE_DESCRIPTIONS[role],
                permissions: ROLE_PERMISSION_MATRIX[role],
              })),
            },
            reqId,
          ),
        );
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to load staff accounts.");
      }
    },
  );

  const upsertStaffSchema = z.object({
    email: z.string().trim().email(),
    roles: z.array(z.enum(["SUPER_ADMIN", "ADMIN", "FINANCE_ADMIN", "CONTENT_MODERATOR", "ANALYST"])).min(1),
    active: z.boolean(),
    reason: z.string().trim().min(5).max(300),
  });

  adminRouter.put(
    "/staff/:adminId",
    requirePermission("admin_roles.manage"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const adminId = String(req.params.adminId ?? "").trim();
      if (!/^[a-zA-Z0-9_-]{3,128}$/.test(adminId)) {
        res.status(400).json(fail("VALIDATION_ERROR", "Invalid admin UID.", reqId));
        return;
      }
      const parsed = upsertStaffSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid staff update.", reqId));
        return;
      }

      if (
        adminId === req.staff!.uid &&
        (!parsed.data.active || !parsed.data.roles.includes("SUPER_ADMIN"))
      ) {
        res.status(400).json(
          fail("VALIDATION_ERROR", "You cannot deactivate or remove SUPER_ADMIN from your own account.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const now = new Date().toISOString();
        const permissions = resolveEffectivePermissions(parsed.data.roles);
        await db.collection(COLLECTIONS.adminUsers).doc(adminId).set(
          {
            adminId,
            email: parsed.data.email,
            roles: parsed.data.roles,
            permissions,
            active: parsed.data.active,
            updatedAt: now,
          },
          { merge: true },
        );

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "admin_roles.manage",
          action: "STAFF_ROLE_UPDATED",
          targetType: "adminUsers",
          targetId: adminId,
          reason: parsed.data.reason,
          metadata: {
            email: parsed.data.email,
            roles: parsed.data.roles.join(","),
            active: parsed.data.active,
          },
        });

        res.json(ok({ adminId, roles: parsed.data.roles, active: parsed.data.active, updatedAt: now }, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to update staff role.");
      }
    },
  );

  // 10. Immutable Audit Logs
  adminRouter.get("/audit-logs", requirePermission("audit_logs.read"), async (req: Request, res: Response) => {
    const reqId = req.requestId ?? createRequestId();
    const actionFilter = typeof req.query.action === "string" ? req.query.action.trim().toLowerCase() : "";
    const actorFilter = typeof req.query.actor === "string" ? req.query.actor.trim().toLowerCase() : "";

    try {
      const db = getAdminDb();
      const snap = await db.collection(COLLECTIONS.adminAuditLogs).limit(200).get();
      const logs = snap.docs
        .map((doc) => {
          const d = doc.data();
          return {
            auditId: doc.id,
            actorAdminId: String(d.actorAdminId ?? ""),
            permissionUsed: String(d.permissionUsed ?? ""),
            action: String(d.action ?? ""),
            targetType: String(d.targetType ?? ""),
            targetId: String(d.targetId ?? ""),
            reason: typeof d.reason === "string" ? d.reason : undefined,
            metadata: d.metadata && typeof d.metadata === "object" ? (d.metadata as Record<string, string | number | boolean>) : undefined,
            createdAt: serializeTimestamp(d.createdAt),
          };
        })
        .filter((l) => {
          if (actionFilter && !l.action.toLowerCase().includes(actionFilter)) return false;
          if (actorFilter && !l.actorAdminId.toLowerCase().includes(actorFilter)) return false;
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json(ok({ logs }, reqId));
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load audit logs.");
    }
  });

  // 11. System Settings (non-secret runtime flags + freemium config)
  adminRouter.get("/settings", requirePermission("settings.read"), async (_req, res) => {
    const reqId = _req.requestId ?? createRequestId();
    try {
      const db = getAdminDb();
      const [freemiumSnap, paymentConfigSnap] = await Promise.all([
        db.collection(COLLECTIONS.systemSettings).doc("freemiumConfig").get(),
        db.collection(COLLECTIONS.systemSettings).doc("paymentConfig").get(),
      ]);
      const chapa = resolveChapaConfig(process.env);
      const fb = loadFirebaseAppletConfig();

      res.json(
        ok(
          {
            firebase: {
              projectId: fb.projectId,
              firestoreDatabaseId: fb.firestoreDatabaseId ?? "(default)",
              storageBucket: fb.storageBucket ?? "",
            },
            freemiumConfig: freemiumSnap.exists
              ? freemiumSnap.data()
              : {
                  free: DEFAULT_ENTITLEMENT_CONFIGS.free,
                  premium: DEFAULT_ENTITLEMENT_CONFIGS.premium,
                  storyCreditCost: 1,
                  rateLimitPerMinute: 6,
                },
            paymentConfig: paymentConfigSnap.exists ? paymentConfigSnap.data() : null,
            chapaRuntime: {
              mode: chapa.mode,
              liveApproved: process.env.CHAPA_LIVE_APPROVED?.trim().toLowerCase() === "true",
              usdEnabled: chapa.usdEnabled,
              internationalCardsEnabled: chapa.internationalCardsEnabled,
              paypalEnabled: chapa.paypalEnabled,
              secretConfigured: Boolean(chapa.secretKey),
              webhookSecretConfigured: Boolean(chapa.webhookSecret),
              enabledMethods: chapa.enabledMethods,
              supportedCurrencies: SUPPORTED_CURRENCIES,
            },
          },
          reqId,
        ),
      );
    } catch (err) {
      handleRouteError(res, reqId, err, "Failed to load system settings.");
    }
  });

  const freemiumSchema = z.object({
    freeMonthlyGenerations: z.number().int().min(0).max(100),
    freeScenesPerStory: z.number().int().min(1).max(10),
    premiumMonthlyGenerations: z.number().int().min(1).max(500),
    premiumScenesPerStory: z.number().int().min(1).max(10),
    storyCreditCost: z.number().int().min(1).max(20),
    rateLimitPerMinute: z.number().int().min(1).max(60),
    reason: z.string().trim().min(5).max(300),
  });

  adminRouter.put(
    "/settings/freemium",
    requirePermission("settings.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = freemiumSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid config.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const now = new Date().toISOString();
        const payload = {
          free: {
            ...DEFAULT_ENTITLEMENT_CONFIGS.free,
            monthlyStoryGenerations: parsed.data.freeMonthlyGenerations,
            scenesPerStory: parsed.data.freeScenesPerStory,
          },
          premium: {
            ...DEFAULT_ENTITLEMENT_CONFIGS.premium,
            monthlyStoryGenerations: parsed.data.premiumMonthlyGenerations,
            scenesPerStory: parsed.data.premiumScenesPerStory,
          },
          storyCreditCost: parsed.data.storyCreditCost,
          rateLimitPerMinute: parsed.data.rateLimitPerMinute,
          updatedAt: now,
          updatedBy: req.staff!.uid,
        };

        await db.collection(COLLECTIONS.systemSettings).doc("freemiumConfig").set(payload, { merge: true });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "settings.write",
          action: "FREEMIUM_CONFIG_UPDATED",
          targetType: "systemSettings",
          targetId: "freemiumConfig",
          reason: parsed.data.reason,
          metadata: {
            freeMonthlyGenerations: parsed.data.freeMonthlyGenerations,
            premiumMonthlyGenerations: parsed.data.premiumMonthlyGenerations,
            storyCreditCost: parsed.data.storyCreditCost,
          },
        });

        res.json(ok(payload, reqId));
      } catch (err) {
        handleRouteError(res, reqId, err, "Failed to update freemium config.");
      }
    },
  );

  // Mount Phase 7 business operations (story analytics, refunds, webhooks, promotions, subscriptions, prompts, language config)
  adminRouter.use(createBusinessRouter());

  // Mount Phase 8 growth, referrals, retention cohorts, country/language analytics, and unit economics
  adminRouter.use(createGrowthRouter());

  router.use("/admin", adminRouter);

  return router;
}
