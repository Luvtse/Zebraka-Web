import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { appendAuditLog } from "../audit";
import { getAdminDb, isIamPermissionError } from "../firebaseAdmin";
import { requireAnyPermission, requirePermission } from "../middleware/auth";
import { COLLECTIONS } from "../zebraka/shared/collections";
import { createRequestId, fail, ok } from "../zebraka/shared/envelope";

function serializeTimestamp(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    value &&
    typeof value === "object" &&
    "toDate" in value &&
    typeof (value as { toDate: () => Date }).toDate === "function"
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  return "";
}

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function handleErr(res: Response, reqId: string, err: unknown, fallbackMsg: string): void {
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

/**
 * Returns the Monday ISO date (YYYY-MM-DD) for a given timestamp string so users
 * can be grouped cleanly into weekly signup retention cohorts.
 */
function getIsoWeekStart(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms);
  const utcDay = d.getUTCDay();
  const diff = utcDay === 0 ? -6 : 1 - utcDay;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

const DEFAULT_REFERRAL_CONFIG = {
  enabled: true,
  rewardCreditsReferrer: 2,
  rewardCreditsReferee: 1,
  minCompletedStoriesForReward: 1,
  maxRewardsPerReferrerPerMonth: 20,
  blockSameDeviceOrIp: true,
  requireDifferentEmailDomainOrVerified: true,
};

const DEFAULT_UNIT_ECONOMICS_CONFIG = {
  etbPerUsdRate: 120,
  chapaEtbFeePercent: 2.5,
  chapaUsdFeePercent: 3.9,
  otherVariableCostPerStoryUsd: 0,
  monthlyFixedOverheadUsd: 0,
};

// Strictly allowlisted metadata keys exposed from analyticsEvents — never raw text/dream prose.
const SAFE_EVENT_META_KEYS = new Set([
  "language",
  "inputLanguage",
  "outputLanguage",
  "planTier",
  "packageId",
  "currency",
  "amountMinor",
  "sceneCount",
  "shareTarget",
  "referralCode",
  "source",
  "platform",
  "appVersion",
]);

function pickSafeEventMetadata(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!SAFE_EVENT_META_KEYS.has(k)) continue;
    if (typeof v === "string") result[k] = v.slice(0, 80);
    else if (typeof v === "number" && Number.isFinite(v)) result[k] = v;
    else if (typeof v === "boolean") result[k] = v;
  }
  return result;
}

/**
 * Phase 8 Growth, Referrals & Business Analytics router.
 * Mounted inside `adminRouter` (already protected by `requireStaffSession`).
 * Strictly privacy-preserving: never reads or returns dreamText, story prose, or scene bodies.
 * Referral rewards are granted exclusively on the server via atomic transactions
 * that append immutable entries to `creditTransactions`.
 */
export function createGrowthRouter(): Router {
  const router = Router();

  // =========================================================================
  // 1. REFERRAL CODES, ATTRIBUTION, ABUSE PREVENTION & LEDGER-RECONCILED REWARDS
  // =========================================================================
  router.get(
    "/referrals",
    requireAnyPermission(["analytics.read", "users.read", "credits.read"]),
    async (_req: Request, res: Response) => {
      const reqId = _req.requestId ?? createRequestId();
      try {
        const db = getAdminDb();
        const [configSnap, codesSnap, eventsSnap] = await Promise.all([
          db.collection(COLLECTIONS.systemSettings).doc("referralConfig").get(),
          db.collection(COLLECTIONS.referralCodes).limit(200).get(),
          db.collection(COLLECTIONS.referralEvents).limit(300).get(),
        ]);

        const config = configSnap.exists
          ? { ...DEFAULT_REFERRAL_CONFIG, ...(configSnap.data() ?? {}) }
          : DEFAULT_REFERRAL_CONFIG;

        const codes = codesSnap.docs
          .map((doc) => {
            const d = doc.data();
            return {
              codeId: doc.id,
              code: String(d.code ?? doc.id).toUpperCase(),
              ownerUserId: String(d.ownerUserId ?? ""),
              status: String(d.status ?? "active"),
              usesCount: safeNumber(d.usesCount, 0),
              rewardedCount: safeNumber(d.rewardedCount, 0),
              maxUses: typeof d.maxUses === "number" ? d.maxUses : null,
              expiresAt: serializeTimestamp(d.expiresAt) || null,
              createdAt: serializeTimestamp(d.createdAt),
              updatedAt: serializeTimestamp(d.updatedAt),
            };
          })
          .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

        const events = eventsSnap.docs
          .map((doc) => {
            const d = doc.data();
            const abuseFlags = Array.isArray(d.abuseFlags)
              ? d.abuseFlags.filter((f): f is string => typeof f === "string")
              : [];
            return {
              eventId: doc.id,
              referralCode: String(d.referralCode ?? ""),
              referrerUserId: String(d.referrerUserId ?? ""),
              refereeUserId: String(d.refereeUserId ?? ""),
              eligibilityStatus: String(d.eligibilityStatus ?? "pending"),
              rewardStatus: String(d.rewardStatus ?? "pending"),
              completedStoriesCount: safeNumber(d.completedStoriesCount, 0),
              abuseFlags,
              rewardCreditsReferrer: safeNumber(d.rewardCreditsReferrer, 0),
              rewardCreditsReferee: safeNumber(d.rewardCreditsReferee, 0),
              rewardTransactionId:
                typeof d.rewardTransactionId === "string" ? d.rewardTransactionId : null,
              refereeRewardTransactionId:
                typeof d.refereeRewardTransactionId === "string"
                  ? d.refereeRewardTransactionId
                  : null,
              rejectionReason: typeof d.rejectionReason === "string" ? d.rejectionReason : null,
              createdAt: serializeTimestamp(d.createdAt),
              rewardedAt: serializeTimestamp(d.rewardedAt) || null,
            };
          })
          .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

        const summary = {
          totalCodes: codes.length,
          activeCodes: codes.filter((c) => c.status === "active").length,
          totalAttributions: events.length,
          pendingEvents: events.filter((e) => e.rewardStatus === "pending").length,
          rewardedEvents: events.filter((e) => e.rewardStatus === "rewarded").length,
          rejectedOrBlockedEvents: events.filter(
            (e) => e.rewardStatus === "rejected" || e.abuseFlags.length > 0,
          ).length,
          totalCreditsGranted: events.reduce(
            (acc, e) =>
              e.rewardStatus === "rewarded"
                ? acc + e.rewardCreditsReferrer + e.rewardCreditsReferee
                : acc,
            0,
          ),
        };

        res.json(ok({ config, summary, codes, events }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load referral data.");
      }
    },
  );

  const referralConfigSchema = z.object({
    enabled: z.boolean(),
    rewardCreditsReferrer: z.number().int().min(0).max(50),
    rewardCreditsReferee: z.number().int().min(0).max(50),
    minCompletedStoriesForReward: z.number().int().min(0).max(20),
    maxRewardsPerReferrerPerMonth: z.number().int().min(1).max(200),
    blockSameDeviceOrIp: z.boolean(),
    requireDifferentEmailDomainOrVerified: z.boolean(),
    reason: z.string().trim().min(5).max(300),
  });

  router.put(
    "/referrals/config",
    requirePermission("settings.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = referralConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid config.", reqId),
        );
        return;
      }
      try {
        const db = getAdminDb();
        const now = new Date().toISOString();
        const { reason, ...settings } = parsed.data;
        const payload = {
          ...settings,
          updatedAt: now,
          updatedBy: req.staff!.uid,
        };
        await db
          .collection(COLLECTIONS.systemSettings)
          .doc("referralConfig")
          .set(payload, { merge: true });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "settings.write",
          action: "REFERRAL_CONFIG_UPDATED",
          targetType: "systemSettings",
          targetId: "referralConfig",
          reason,
          metadata: {
            enabled: settings.enabled,
            rewardCreditsReferrer: settings.rewardCreditsReferrer,
            rewardCreditsReferee: settings.rewardCreditsReferee,
            maxRewardsPerReferrerPerMonth: settings.maxRewardsPerReferrerPerMonth,
          },
        });

        res.json(ok({ config: payload }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to update referral configuration.");
      }
    },
  );

  const createCodeSchema = z.object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_-]{4,20}$/, "Code must be 4–20 uppercase letters, digits, _ or -."),
    ownerUserId: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9_-]{3,128}$/, "Invalid owner user ID."),
    maxUses: z.number().int().min(1).max(100_000).nullable().optional(),
    expiresAt: z.string().trim().max(40).nullable().optional(),
    reason: z.string().trim().min(5).max(300),
  });

  router.post(
    "/referrals/codes",
    requireAnyPermission(["pricing.write", "settings.write"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = createCodeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid referral code.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const codeId = parsed.data.code;
        const ref = db.collection(COLLECTIONS.referralCodes).doc(codeId);
        const existing = await ref.get();
        if (existing.exists) {
          res.status(409).json(
            fail("VALIDATION_ERROR", `Referral code "${codeId}" already exists.`, reqId),
          );
          return;
        }
        const now = new Date().toISOString();
        const record = {
          codeId,
          code: codeId,
          ownerUserId: parsed.data.ownerUserId,
          status: "active",
          usesCount: 0,
          rewardedCount: 0,
          maxUses: parsed.data.maxUses ?? null,
          expiresAt: parsed.data.expiresAt || null,
          createdBy: req.staff!.uid,
          createdAt: now,
          updatedAt: now,
        };
        await ref.set(record);

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: req.staff!.effectivePermissions.includes("pricing.write")
            ? "pricing.write"
            : "settings.write",
          action: "REFERRAL_CODE_CREATED",
          targetType: "referralCodes",
          targetId: codeId,
          reason: parsed.data.reason,
          metadata: {
            ownerUserId: parsed.data.ownerUserId,
            maxUses: parsed.data.maxUses ?? "unlimited",
          },
        });

        res.status(201).json(ok(record, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to create referral code.");
      }
    },
  );

  const codeStatusSchema = z.object({
    status: z.enum(["active", "paused", "revoked"]),
    reason: z.string().trim().min(5).max(300),
  });

  router.put(
    "/referrals/codes/:codeId/status",
    requireAnyPermission(["pricing.write", "settings.write"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const codeId = String(req.params.codeId ?? "").trim().toUpperCase();
      if (!/^[A-Z0-9_-]{4,20}$/.test(codeId)) {
        res.status(400).json(fail("VALIDATION_ERROR", "Invalid referral code ID.", reqId));
        return;
      }
      const parsed = codeStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid status.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.referralCodes).doc(codeId);
        const snap = await ref.get();
        if (!snap.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "Referral code not found.", reqId));
          return;
        }
        const now = new Date().toISOString();
        await ref.update({ status: parsed.data.status, updatedAt: now });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: req.staff!.effectivePermissions.includes("pricing.write")
            ? "pricing.write"
            : "settings.write",
          action: "REFERRAL_CODE_STATUS_UPDATED",
          targetType: "referralCodes",
          targetId: codeId,
          reason: parsed.data.reason,
          metadata: { status: parsed.data.status },
        });

        res.json(ok({ codeId, status: parsed.data.status, updatedAt: now }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to update referral code status.");
      }
    },
  );

  // Server-side idempotent referral reward payout reconciled against immutable creditTransactions.
  const grantRewardSchema = z.object({
    reason: z.string().trim().min(8, "A clear payout reason (min 8 chars) is required.").max(400),
  });

  router.post(
    "/referrals/events/:eventId/grant-reward",
    requirePermission("credits.adjust"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const eventId = String(req.params.eventId ?? "").trim();
      if (!/^[a-zA-Z0-9_.-]{3,128}$/.test(eventId)) {
        res.status(400).json(fail("VALIDATION_ERROR", "Invalid referral event ID.", reqId));
        return;
      }
      const parsed = grantRewardSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const now = new Date().toISOString();
        const monthPrefix = now.slice(0, 7);

        const [configSnap, eventPreview] = await Promise.all([
          db.collection(COLLECTIONS.systemSettings).doc("referralConfig").get(),
          db.collection(COLLECTIONS.referralEvents).doc(eventId).get(),
        ]);

        if (!eventPreview.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "Referral event not found.", reqId));
          return;
        }
        const config = configSnap.exists
          ? { ...DEFAULT_REFERRAL_CONFIG, ...(configSnap.data() ?? {}) }
          : DEFAULT_REFERRAL_CONFIG;

        if (!config.enabled) {
          res.status(400).json(
            fail("PERMISSION_DENIED", "Referral rewards program is currently paused.", reqId),
          );
          return;
        }

        const previewData = eventPreview.data() ?? {};
        const referrerId = String(previewData.referrerUserId ?? "");
        const refereeId = String(previewData.refereeUserId ?? "");
        const referralCode = String(previewData.referralCode ?? "").toUpperCase();

        // Abuse prevention check #1: block self-referrals
        if (!referrerId || !refereeId || referrerId === refereeId) {
          res.status(400).json(
            fail("VALIDATION_ERROR", "Self-referral or missing user IDs cannot be rewarded.", reqId),
          );
          return;
        }

        // Abuse prevention check #2: check monthly cap for this referrer
        const existingReferrerRewardsSnap = await db
          .collection(COLLECTIONS.referralEvents)
          .where("referrerUserId", "==", referrerId)
          .where("rewardStatus", "==", "rewarded")
          .limit(250)
          .get();

        const rewardedThisMonth = existingReferrerRewardsSnap.docs.filter((doc) => {
          const rAt = serializeTimestamp(doc.data().rewardedAt);
          return rAt.startsWith(monthPrefix);
        }).length;

        if (rewardedThisMonth >= config.maxRewardsPerReferrerPerMonth) {
          res.status(409).json(
            fail(
              "RATE_LIMITED",
              `Referrer has reached the monthly cap of ${config.maxRewardsPerReferrerPerMonth} rewarded referrals.`,
              reqId,
            ),
          );
          return;
        }

        // Check completed story eligibility on the referee account
        const refereeStoriesSnap = await db
          .collection(COLLECTIONS.stories)
          .where("userId", "==", refereeId)
          .where("status", "==", "completed")
          .count()
          .get();
        const completedCount = refereeStoriesSnap.data().count;

        if (completedCount < config.minCompletedStoriesForReward) {
          res.status(400).json(
            fail(
              "VALIDATION_ERROR",
              `Referee has ${completedCount} completed stories; policy requires at least ${config.minCompletedStoriesForReward}.`,
              reqId,
            ),
          );
          return;
        }

        // Verify idempotency against creditTransactions before opening transaction
        const referrerIdemKey = `referral_referrer_${eventId}`;
        const refereeIdemKey = `referral_referee_${eventId}`;
        const dupCheck = await db
          .collection(COLLECTIONS.creditTransactions)
          .where("idempotencyKey", "==", referrerIdemKey)
          .limit(1)
          .get();
        if (!dupCheck.empty) {
          res.json(
            ok({ duplicate: true, transactionId: dupCheck.docs[0].id }, reqId),
          );
          return;
        }

        const referrerCredits = safeNumber(config.rewardCreditsReferrer, 0);
        const refereeCredits = safeNumber(config.rewardCreditsReferee, 0);
        if (referrerCredits <= 0 && refereeCredits <= 0) {
          res.status(400).json(
            fail("VALIDATION_ERROR", "Configured referral reward credits are both zero.", reqId),
          );
          return;
        }

        const referrerTxId =
          referrerCredits > 0
            ? `ctx_ref_a_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`
            : null;
        const refereeTxId =
          refereeCredits > 0
            ? `ctx_ref_b_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`
            : null;

        const eventRef = db.collection(COLLECTIONS.referralEvents).doc(eventId);
        const codeRef = referralCode ? db.collection(COLLECTIONS.referralCodes).doc(referralCode) : null;
        const referrerWalletRef = db.collection(COLLECTIONS.creditWallets).doc(referrerId);
        const refereeWalletRef = db.collection(COLLECTIONS.creditWallets).doc(refereeId);

        const result = await db.runTransaction(async (tx) => {
          const evSnap = await tx.get(eventRef);
          if (!evSnap.exists) {
            return { ok: false as const, status: 404, msg: "Referral event not found." };
          }
          const evData = evSnap.data() ?? {};
          if (evData.rewardStatus === "rewarded") {
            return { ok: false as const, status: 409, msg: "Reward has already been granted." };
          }
          if (evData.rewardStatus === "rejected") {
            return { ok: false as const, status: 400, msg: "Rejected referral events cannot be rewarded." };
          }
          const abuseFlags = Array.isArray(evData.abuseFlags) ? evData.abuseFlags : [];
          if (abuseFlags.length > 0 && config.blockSameDeviceOrIp) {
            return {
              ok: false as const,
              status: 400,
              msg: `Abuse flags detected (${abuseFlags.join(", ")}). Payout blocked by policy.`,
            };
          }

          const codeSnap = codeRef ? await tx.get(codeRef) : null;
          if (codeSnap && codeSnap.exists && codeSnap.data()?.status === "revoked") {
            return { ok: false as const, status: 400, msg: "Associated referral code is revoked." };
          }

          const [rwSnap, ewSnap] = await Promise.all([
            referrerTxId ? tx.get(referrerWalletRef) : Promise.resolve(null),
            refereeTxId ? tx.get(refereeWalletRef) : Promise.resolve(null),
          ]);

          if (referrerTxId && rwSnap) {
            const wd = rwSnap.exists ? rwSnap.data() ?? {} : {};
            const nextPurchased = safeNumber(wd.purchasedCreditsAvailable) + referrerCredits;
            const allowance = safeNumber(wd.membershipAllowanceRemaining);
            tx.set(
              referrerWalletRef,
              {
                userId: referrerId,
                planTier: wd.planTier === "premium" ? "premium" : "free",
                availableCredits: nextPurchased + allowance,
                purchasedCreditsAvailable: nextPurchased,
                membershipAllowanceRemaining: allowance,
                membershipAllowanceLimit: safeNumber(wd.membershipAllowanceLimit, 3),
                reservedCredits: safeNumber(wd.reservedCredits),
                updatedAt: now,
              },
              { merge: true },
            );
            tx.set(db.collection(COLLECTIONS.creditTransactions).doc(referrerTxId), {
              transactionId: referrerTxId,
              userId: referrerId,
              transactionType: "FREE_ALLOCATION",
              creditPool: "purchased_credits",
              amount: referrerCredits,
              referenceType: "referral_reward",
              referenceId: eventId,
              idempotencyKey: referrerIdemKey,
              status: "committed",
              reason: `Referral reward (referrer) for code ${referralCode}: ${parsed.data.reason}`,
              actorId: req.staff!.uid,
              createdAt: now,
            });
          }

          if (refereeTxId && ewSnap) {
            const wd = ewSnap.exists ? ewSnap.data() ?? {} : {};
            const nextPurchased = safeNumber(wd.purchasedCreditsAvailable) + refereeCredits;
            const allowance = safeNumber(wd.membershipAllowanceRemaining);
            tx.set(
              refereeWalletRef,
              {
                userId: refereeId,
                planTier: wd.planTier === "premium" ? "premium" : "free",
                availableCredits: nextPurchased + allowance,
                purchasedCreditsAvailable: nextPurchased,
                membershipAllowanceRemaining: allowance,
                membershipAllowanceLimit: safeNumber(wd.membershipAllowanceLimit, 3),
                reservedCredits: safeNumber(wd.reservedCredits),
                updatedAt: now,
              },
              { merge: true },
            );
            tx.set(db.collection(COLLECTIONS.creditTransactions).doc(refereeTxId), {
              transactionId: refereeTxId,
              userId: refereeId,
              transactionType: "FREE_ALLOCATION",
              creditPool: "purchased_credits",
              amount: refereeCredits,
              referenceType: "referral_reward",
              referenceId: eventId,
              idempotencyKey: refereeIdemKey,
              status: "committed",
              reason: `Referral reward (referee) for code ${referralCode}: ${parsed.data.reason}`,
              actorId: req.staff!.uid,
              createdAt: now,
            });
          }

          tx.update(eventRef, {
            eligibilityStatus: "eligible",
            rewardStatus: "rewarded",
            completedStoriesCount: completedCount,
            rewardCreditsReferrer: referrerCredits,
            rewardCreditsReferee: refereeCredits,
            rewardTransactionId: referrerTxId,
            refereeRewardTransactionId: refereeTxId,
            rewardedAt: now,
            rewardedBy: req.staff!.uid,
          });

          if (codeRef && codeSnap && codeSnap.exists) {
            tx.update(codeRef, {
              rewardedCount: safeNumber(codeSnap.data()?.rewardedCount, 0) + 1,
              updatedAt: now,
            });
          }

          return {
            ok: true as const,
            referrerTxId,
            refereeTxId,
            referrerCredits,
            refereeCredits,
          };
        });

        if (!result.ok) {
          res.status(result.status).json(fail("VALIDATION_ERROR", result.msg, reqId));
          return;
        }

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "credits.adjust",
          action: "REFERRAL_REWARD_GRANTED",
          targetType: "referralEvents",
          targetId: eventId,
          reason: parsed.data.reason,
          metadata: {
            referralCode,
            referrerId,
            refereeId,
            referrerCredits,
            refereeCredits,
            referrerTxId: result.referrerTxId ?? "",
            refereeTxId: result.refereeTxId ?? "",
          },
        });

        res.json(ok({ eventId, ...result, rewardedAt: now }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to grant referral reward.");
      }
    },
  );

  const rejectEventSchema = z.object({
    abuseFlag: z.enum([
      "self_referral",
      "duplicate_device",
      "suspicious_velocity",
      "ineligible_account",
      "other",
    ]),
    reason: z.string().trim().min(8).max(400),
  });

  router.post(
    "/referrals/events/:eventId/reject",
    requireAnyPermission(["moderation.action", "credits.adjust"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const eventId = String(req.params.eventId ?? "").trim();
      const parsed = rejectEventSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid request.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.referralEvents).doc(eventId);
        const snap = await ref.get();
        if (!snap.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "Referral event not found.", reqId));
          return;
        }
        const prev = snap.data() ?? {};
        if (prev.rewardStatus === "rewarded") {
          res.status(409).json(
            fail("VALIDATION_ERROR", "Already-rewarded events cannot be rejected; use a compensating ledger entry instead.", reqId),
          );
          return;
        }
        const existingFlags = Array.isArray(prev.abuseFlags)
          ? prev.abuseFlags.filter((f): f is string => typeof f === "string")
          : [];
        const nextFlags = Array.from(new Set([...existingFlags, parsed.data.abuseFlag]));
        const now = new Date().toISOString();

        await ref.update({
          eligibilityStatus: "ineligible",
          rewardStatus: "rejected",
          abuseFlags: nextFlags,
          rejectionReason: parsed.data.reason,
          reviewedBy: req.staff!.uid,
          updatedAt: now,
        });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: req.staff!.effectivePermissions.includes("moderation.action")
            ? "moderation.action"
            : "credits.adjust",
          action: "REFERRAL_EVENT_REJECTED",
          targetType: "referralEvents",
          targetId: eventId,
          reason: parsed.data.reason,
          metadata: { abuseFlag: parsed.data.abuseFlag },
        });

        res.json(ok({ eventId, rewardStatus: "rejected", abuseFlags: nextFlags }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to reject referral event.");
      }
    },
  );

  // =========================================================================
  // 2. GROWTH FUNNEL, RETENTION COHORTS, COUNTRY & LANGUAGE ANALYTICS
  // =========================================================================
  router.get(
    "/growth/analytics",
    requirePermission("analytics.read"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
      const langFilter =
        req.query.language === "en" || req.query.language === "am" ? req.query.language : "all";
      const countryFilter =
        typeof req.query.country === "string" &&
        /^[A-Z]{2}$/.test(req.query.country.trim().toUpperCase())
          ? req.query.country.trim().toUpperCase()
          : "all";

      const cutoffMs = Date.now() - days * 86_400_000;

      try {
        const db = getAdminDb();
        const [usersSnap, storiesSnap, ordersSnap, subsSnap, eventsSnap, refEventsSnap] =
          await Promise.all([
            db
              .collection(COLLECTIONS.users)
              .select("countryCode", "preferredLanguage", "accountStatus", "createdAt")
              .limit(1000)
              .get(),
            db
              .collection(COLLECTIONS.stories)
              .select("userId", "inputLanguage", "outputLanguage", "status", "createdAt")
              .limit(1500)
              .get(),
            db
              .collection(COLLECTIONS.paymentOrders)
              .select("userId", "packageId", "amountMinor", "currency", "status", "createdAt")
              .limit(1000)
              .get(),
            db
              .collection(COLLECTIONS.subscriptions)
              .select("userId", "planTier", "status", "periodStartsAt", "periodEndsAt")
              .limit(1000)
              .get(),
            db
              .collection(COLLECTIONS.analyticsEvents)
              .select("eventName", "userId", "language", "countryCode", "createdAt")
              .limit(1500)
              .get(),
            db
              .collection(COLLECTIONS.referralEvents)
              .select("referrerUserId", "refereeUserId", "rewardStatus")
              .limit(500)
              .get(),
          ]);

        const userMeta = new Map<
          string,
          { country: string; lang: string; createdAt: string; createdMs: number }
        >();
        const availableCountries = new Set<string>();
        const matchedUsers = new Set<string>();

        for (const doc of usersSnap.docs) {
          const d = doc.data();
          const country =
            typeof d.countryCode === "string" && d.countryCode.trim()
              ? d.countryCode.trim().toUpperCase()
              : "UNSPECIFIED";
          if (country !== "UNSPECIFIED") availableCountries.add(country);
          const lang = d.preferredLanguage === "am" ? "am" : "en";
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;

          userMeta.set(doc.id, { country, lang, createdAt, createdMs });

          if (countryFilter !== "all" && country !== countryFilter) continue;
          if (langFilter !== "all" && lang !== langFilter) continue;
          matchedUsers.add(doc.id);
        }

        // Users active per relative week offset for cohort retention
        const userActivityTimes = new Map<string, number[]>();
        const recordActivity = (uid: string, ms: number) => {
          if (!uid || Number.isNaN(ms)) return;
          const list = userActivityTimes.get(uid) ?? [];
          list.push(ms);
          userActivityTimes.set(uid, list);
        };

        const usersCreatedStory = new Set<string>();
        const usersCompletedStory = new Set<string>();
        const usersSharedStory = new Set<string>();
        const payingUsers = new Set<string>();
        const creditPackBuyers = new Set<string>();
        const premiumUsers = new Set<string>();

        const countryAgg = new Map<
          string,
          {
            country: string;
            users: number;
            stories: number;
            completed: number;
            payingUsers: Set<string>;
            revenueEtbMinor: number;
            revenueUsdMinor: number;
          }
        >();

        const ensureCountry = (code: string) => {
          let row = countryAgg.get(code);
          if (!row) {
            row = {
              country: code,
              users: 0,
              stories: 0,
              completed: 0,
              payingUsers: new Set(),
              revenueEtbMinor: 0,
              revenueUsdMinor: 0,
            };
            countryAgg.set(code, row);
          }
          return row;
        };

        for (const uid of matchedUsers) {
          const meta = userMeta.get(uid)!;
          ensureCountry(meta.country).users += 1;
        }

        const langAgg: Record<
          "en" | "am",
          { language: string; code: "en" | "am"; users: number; stories: number; completed: number; shares: number; payingUsers: Set<string> }
        > = {
          en: { language: "English", code: "en", users: 0, stories: 0, completed: 0, shares: 0, payingUsers: new Set() },
          am: { language: "Amharic", code: "am", users: 0, stories: 0, completed: 0, shares: 0, payingUsers: new Set() },
        };

        for (const uid of matchedUsers) {
          const meta = userMeta.get(uid)!;
          const code = meta.lang === "am" ? "am" : "en";
          langAgg[code].users += 1;
        }

        let storyCreatedEvents = 0;
        let storyCompletedEvents = 0;
        for (const doc of storiesSnap.docs) {
          const d = doc.data();
          const uid = typeof d.userId === "string" ? d.userId : "";
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (uid && !Number.isNaN(createdMs)) recordActivity(uid, createdMs);

          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          const outLang = d.outputLanguage === "am" ? "am" : "en";
          if (langFilter !== "all" && outLang !== langFilter) continue;
          if (countryFilter !== "all" && (!uid || !matchedUsers.has(uid))) continue;

          storyCreatedEvents += 1;
          if (uid) usersCreatedStory.add(uid);
          if (d.status === "completed") {
            storyCompletedEvents += 1;
            if (uid) usersCompletedStory.add(uid);
          }

          langAgg[outLang].stories += 1;
          if (d.status === "completed") langAgg[outLang].completed += 1;

          const c = uid && userMeta.get(uid) ? userMeta.get(uid)!.country : "UNSPECIFIED";
          const cRow = ensureCountry(c);
          cRow.stories += 1;
          if (d.status === "completed") cRow.completed += 1;
        }

        const eventCounts = new Map<string, number>();
        let trackedShareEvents = 0;
        for (const doc of eventsSnap.docs) {
          const d = doc.data();
          const uid = typeof d.userId === "string" ? d.userId : "";
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (uid && !Number.isNaN(createdMs)) recordActivity(uid, createdMs);

          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          const evLang = d.language === "am" ? "am" : d.language === "en" ? "en" : null;
          if (langFilter !== "all" && evLang && evLang !== langFilter) continue;
          const evCountry =
            typeof d.countryCode === "string" && d.countryCode.trim()
              ? d.countryCode.trim().toUpperCase()
              : null;
          if (countryFilter !== "all" && evCountry && evCountry !== countryFilter) continue;

          const name = String(d.eventName ?? "unknown").slice(0, 64);
          eventCounts.set(name, (eventCounts.get(name) ?? 0) + 1);

          if (name.includes("share")) {
            trackedShareEvents += 1;
            if (uid) usersSharedStory.add(uid);
            if (evLang) langAgg[evLang].shares += 1;
          }
        }

        let succeededOrders = 0;
        for (const doc of ordersSnap.docs) {
          const d = doc.data();
          if (d.status !== "succeeded") continue;
          const uid = typeof d.userId === "string" ? d.userId : "";
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          if ((countryFilter !== "all" || langFilter !== "all") && (!uid || !matchedUsers.has(uid))) {
            continue;
          }

          succeededOrders += 1;
          if (uid) {
            payingUsers.add(uid);
            const pkg = String(d.packageId ?? "").toLowerCase();
            if (pkg.includes("premium") || pkg.includes("member")) premiumUsers.add(uid);
            else creditPackBuyers.add(uid);

            const meta = userMeta.get(uid);
            const cRow = ensureCountry(meta?.country ?? "UNSPECIFIED");
            cRow.payingUsers.add(uid);
            if (String(d.currency ?? "ETB").toUpperCase() === "USD") {
              cRow.revenueUsdMinor += safeNumber(d.amountMinor);
            } else {
              cRow.revenueEtbMinor += safeNumber(d.amountMinor);
            }
            const lKey = meta?.lang === "am" ? "am" : "en";
            langAgg[lKey].payingUsers.add(uid);
          }
        }

        let activeSubs = 0;
        let expiredOrCanceledSubs = 0;
        for (const doc of subsSnap.docs) {
          const d = doc.data();
          const uid = typeof d.userId === "string" ? d.userId : "";
          if ((countryFilter !== "all" || langFilter !== "all") && (!uid || !matchedUsers.has(uid))) {
            continue;
          }
          const st = String(d.status ?? "");
          if (st === "active") {
            activeSubs += 1;
            if (uid) premiumUsers.add(uid);
          } else if (st === "expired" || st === "canceled" || st === "cancelled") {
            expiredOrCanceledSubs += 1;
          }
        }

        // Build weekly signup retention cohorts (last 8 active weeks)
        const nowMs = Date.now();
        const cohortMap = new Map<
          string,
          { week: string; size: number; w1: number; w2: number; w3: number; w4: number }
        >();
        for (const uid of matchedUsers) {
          const meta = userMeta.get(uid)!;
          if (!meta.createdAt || Number.isNaN(meta.createdMs)) continue;
          const week = getIsoWeekStart(meta.createdAt);
          if (!week) continue;
          let cohort = cohortMap.get(week);
          if (!cohort) {
            cohort = { week, size: 0, w1: 0, w2: 0, w3: 0, w4: 0 };
            cohortMap.set(week, cohort);
          }
          cohort.size += 1;
          const times = userActivityTimes.get(uid) ?? [];
          const hasActivityInWeek = (w: number) =>
            times.some((t) => {
              const diffDays = (t - meta.createdMs) / 86_400_000;
              return diffDays >= w * 7 && diffDays < (w + 1) * 7;
            });
          if (hasActivityInWeek(1)) cohort.w1 += 1;
          if (hasActivityInWeek(2)) cohort.w2 += 1;
          if (hasActivityInWeek(3)) cohort.w3 += 1;
          if (hasActivityInWeek(4)) cohort.w4 += 1;
        }

        const cohorts = Array.from(cohortMap.values())
          .sort((a, b) => b.week.localeCompare(a.week))
          .slice(0, 8)
          .reverse()
          .map((c) => {
            const cohortStartMs = Date.parse(`${c.week}T00:00:00Z`);
            const elapsedWeeks = Math.floor((nowMs - cohortStartMs) / (7 * 86_400_000));
            return {
              week: c.week,
              size: c.size,
              w1Pct: elapsedWeeks >= 1 && c.size > 0 ? round((c.w1 / c.size) * 100, 1) : null,
              w2Pct: elapsedWeeks >= 2 && c.size > 0 ? round((c.w2 / c.size) * 100, 1) : null,
              w3Pct: elapsedWeeks >= 3 && c.size > 0 ? round((c.w3 / c.size) * 100, 1) : null,
              w4Pct: elapsedWeeks >= 4 && c.size > 0 ? round((c.w4 / c.size) * 100, 1) : null,
            };
          });

        const referredSignups = new Set<string>();
        for (const doc of refEventsSnap.docs) {
          const refId = doc.data().refereeUserId;
          if (typeof refId === "string" && refId) referredSignups.add(refId);
        }

        const totalCohortUsers = matchedUsers.size;
        const totalSubsSeen = activeSubs + expiredOrCanceledSubs;

        const funnel = [
          { stage: "Registered", users: totalCohortUsers },
          { stage: "Created Story", users: usersCreatedStory.size },
          { stage: "Completed Story", users: usersCompletedStory.size },
          { stage: "Shared Story", users: usersSharedStory.size },
          { stage: "Paid User", users: payingUsers.size },
          { stage: "Premium", users: premiumUsers.size },
        ];

        res.json(
          ok(
            {
              filters: {
                days,
                language: langFilter,
                country: countryFilter,
                availableCountries: Array.from(availableCountries).sort(),
              },
              summary: {
                registeredUsers: totalCohortUsers,
                storiesCreated: storyCreatedEvents,
                storiesCompleted: storyCompletedEvents,
                storyShares: trackedShareEvents,
                payingUsers: payingUsers.size,
                creditPackBuyers: creditPackBuyers.size,
                premiumUsers: premiumUsers.size,
                succeededOrders,
                freeToPaidRate:
                  totalCohortUsers > 0
                    ? round((payingUsers.size / totalCohortUsers) * 100, 1)
                    : null,
                membershipRetentionRate:
                  totalSubsSeen > 0 ? round((activeSubs / totalSubsSeen) * 100, 1) : null,
                referredUsersCount: referredSignups.size,
                organicUsersCount: Math.max(0, totalCohortUsers - referredSignups.size),
                activeSubscriptions: activeSubs,
                churnedSubscriptions: expiredOrCanceledSubs,
              },
              funnel,
              cohorts,
              countries: Array.from(countryAgg.values())
                .map((c) => ({
                  country: c.country,
                  users: c.users,
                  stories: c.stories,
                  completed: c.completed,
                  payingUsers: c.payingUsers.size,
                  conversionRate:
                    c.users > 0 ? round((c.payingUsers.size / c.users) * 100, 1) : null,
                  revenueEtbMinor: c.revenueEtbMinor,
                  revenueUsdMinor: c.revenueUsdMinor,
                }))
                .sort((a, b) => b.users - a.users),
              languages: [langAgg.en, langAgg.am].map((l) => ({
                language: l.language,
                code: l.code,
                users: l.users,
                stories: l.stories,
                completed: l.completed,
                completionRate:
                  l.stories > 0 ? round((l.completed / l.stories) * 100, 1) : null,
                shares: l.shares,
                payingUsers: l.payingUsers.size,
                conversionRate:
                  l.users > 0 ? round((l.payingUsers.size / l.users) * 100, 1) : null,
              })),
              topEvents: Array.from(eventCounts.entries())
                .map(([eventName, count]) => ({ eventName, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 12),
            },
            reqId,
          ),
        );
      } catch (err) {
        handleErr(res, reqId, err, "Failed to compute growth analytics.");
      }
    },
  );

  // Privacy-safe analytics event explorer (metadata allowlist only)
  router.get(
    "/growth/events",
    requirePermission("analytics.read"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const eventFilter = typeof req.query.eventName === "string" ? req.query.eventName.trim() : "";
      try {
        const db = getAdminDb();
        const snap = await db.collection(COLLECTIONS.analyticsEvents).limit(200).get();
        const events = snap.docs
          .map((doc) => {
            const d = doc.data();
            return {
              eventId: doc.id,
              eventName: String(d.eventName ?? "unknown"),
              userId: typeof d.userId === "string" ? d.userId : null,
              language: d.language === "am" ? "am" : d.language === "en" ? "en" : null,
              countryCode: typeof d.countryCode === "string" ? d.countryCode.toUpperCase() : null,
              source: typeof d.source === "string" ? d.source : null,
              metadata: pickSafeEventMetadata(d.metadata),
              createdAt: serializeTimestamp(d.createdAt),
            };
          })
          .filter((e) => !eventFilter || eventFilter === "all" || e.eventName === eventFilter)
          .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

        const eventNames = Array.from(new Set(events.map((e) => e.eventName))).sort();
        res.json(ok({ events, eventNames }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load analytics events.");
      }
    },
  );

  // =========================================================================
  // 3. UNIT ECONOMICS & CONTRIBUTION MARGIN
  // =========================================================================
  router.get(
    "/growth/unit-economics",
    requireAnyPermission(["analytics.read", "payments.read"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
      const cutoffMs = Date.now() - days * 86_400_000;

      try {
        const db = getAdminDb();
        const [configSnap, ordersSnap, txSnap, gensSnap, storiesSnap, usersSnap] =
          await Promise.all([
            db.collection(COLLECTIONS.systemSettings).doc("unitEconomicsConfig").get(),
            db
              .collection(COLLECTIONS.paymentOrders)
              .select("userId", "amountMinor", "currency", "status", "createdAt")
              .limit(1000)
              .get(),
            db
              .collection(COLLECTIONS.paymentTransactions)
              .select("amountMinor", "currency", "status", "createdAt")
              .limit(1000)
              .get(),
            db
              .collection(COLLECTIONS.generationRecords)
              .select(
                "estimatedCostUsd",
                "outputLanguage",
                "planTier",
                "status",
                "inputTokens",
                "outputTokens",
                "createdAt",
              )
              .limit(1500)
              .get(),
            db
              .collection(COLLECTIONS.stories)
              .select("outputLanguage", "createdAt")
              .limit(1500)
              .get(),
            db.collection(COLLECTIONS.users).count().get(),
          ]);

        const config = configSnap.exists
          ? { ...DEFAULT_UNIT_ECONOMICS_CONFIG, ...(configSnap.data() ?? {}) }
          : DEFAULT_UNIT_ECONOMICS_CONFIG;

        const fx = Math.max(1, safeNumber(config.etbPerUsdRate, 120));
        const etbFeeRate = Math.max(0, safeNumber(config.chapaEtbFeePercent, 2.5)) / 100;
        const usdFeeRate = Math.max(0, safeNumber(config.chapaUsdFeePercent, 3.9)) / 100;
        const varCostPerStoryUsd = Math.max(0, safeNumber(config.otherVariableCostPerStoryUsd, 0));

        const dailyMap = new Map<
          string,
          { date: string; netRevenueUsd: number; aiCostUsd: number; paymentFeesUsd: number; contributionUsd: number }
        >();
        const ensureDay = (iso: string) => {
          const day = iso ? iso.slice(0, 10) : "";
          if (!day) return null;
          let row = dailyMap.get(day);
          if (!row) {
            row = { date: day, netRevenueUsd: 0, aiCostUsd: 0, paymentFeesUsd: 0, contributionUsd: 0 };
            dailyMap.set(day, row);
          }
          return row;
        };

        let grossEtbMinor = 0;
        let grossUsdMinor = 0;
        let paymentFeesUsd = 0;
        const payingUsers = new Set<string>();

        for (const doc of ordersSnap.docs) {
          const d = doc.data();
          if (d.status !== "succeeded") continue;
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;

          const currency = String(d.currency ?? "ETB").toUpperCase();
          const amountMinor = safeNumber(d.amountMinor);
          const amountMajor = amountMinor / 100;
          const amountUsd = currency === "USD" ? amountMajor : amountMajor / fx;
          const feeUsd = currency === "USD" ? amountMajor * usdFeeRate : amountUsd * etbFeeRate;

          if (currency === "USD") grossUsdMinor += amountMinor;
          else grossEtbMinor += amountMinor;
          paymentFeesUsd += feeUsd;

          if (typeof d.userId === "string" && d.userId) payingUsers.add(d.userId);

          const dayRow = ensureDay(createdAt);
          if (dayRow) {
            dayRow.netRevenueUsd += amountUsd;
            dayRow.paymentFeesUsd += feeUsd;
          }
        }

        let refundsEtbMinor = 0;
        let refundsUsdMinor = 0;
        for (const doc of txSnap.docs) {
          const d = doc.data();
          if (d.status !== "refunded") continue;
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;

          const absMinor = Math.abs(safeNumber(d.amountMinor));
          const currency = String(d.currency ?? "ETB").toUpperCase();
          const absUsd = currency === "USD" ? absMinor / 100 : absMinor / 100 / fx;
          if (currency === "USD") refundsUsdMinor += absMinor;
          else refundsEtbMinor += absMinor;

          const dayRow = ensureDay(createdAt);
          if (dayRow) dayRow.netRevenueUsd -= absUsd;
        }

        let storyCount = 0;
        for (const doc of storiesSnap.docs) {
          const createdAt = serializeTimestamp(doc.data().createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;
          storyCount += 1;
        }

        let aiCostUsd = 0;
        const segmentMap = new Map<
          string,
          { segment: string; requests: number; failures: number; aiCostUsd: number; tokens: number }
        >();

        for (const doc of gensSnap.docs) {
          const d = doc.data();
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;

          const cost = safeNumber(d.estimatedCostUsd);
          const lang = d.outputLanguage === "am" ? "am" : "en";
          const tier = d.planTier === "premium" ? "premium" : "free";
          const tokens = safeNumber(d.inputTokens) + safeNumber(d.outputTokens);

          aiCostUsd += cost;
          const dayRow = ensureDay(createdAt);
          if (dayRow) dayRow.aiCostUsd += cost;

          const segKey = `${tier}_${lang}`;
          const segLabel = `${tier === "premium" ? "Premium" : "Free"} · ${lang === "am" ? "Amharic" : "English"}`;
          const seg = segmentMap.get(segKey) ?? {
            segment: segLabel,
            requests: 0,
            failures: 0,
            aiCostUsd: 0,
            tokens: 0,
          };
          seg.requests += 1;
          if (d.status === "failed") seg.failures += 1;
          seg.aiCostUsd += cost;
          seg.tokens += tokens;
          segmentMap.set(segKey, seg);
        }

        const grossRevenueUsd = grossUsdMinor / 100 + grossEtbMinor / 100 / fx;
        const refundsUsd = refundsUsdMinor / 100 + refundsEtbMinor / 100 / fx;
        const netRevenueUsd = grossRevenueUsd - refundsUsd;
        const otherVariableCostUsd = storyCount * varCostPerStoryUsd;
        const grossContributionUsd =
          netRevenueUsd - aiCostUsd - paymentFeesUsd - otherVariableCostUsd;

        const timeline = Array.from(dailyMap.values())
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((d) => ({
            date: d.date,
            netRevenueUsd: round(d.netRevenueUsd, 4),
            aiCostUsd: round(d.aiCostUsd, 4),
            paymentFeesUsd: round(d.paymentFeesUsd, 4),
            contributionUsd: round(d.netRevenueUsd - d.aiCostUsd - d.paymentFeesUsd, 4),
          }));

        const totalUsers = usersSnap.data().count;

        res.json(
          ok(
            {
              days,
              config,
              summary: {
                grossEtbMinor,
                grossUsdMinor,
                refundsEtbMinor,
                refundsUsdMinor,
                grossRevenueUsd: round(grossRevenueUsd, 2),
                refundsUsd: round(refundsUsd, 2),
                netRevenueUsd: round(netRevenueUsd, 2),
                aiCostUsd: round(aiCostUsd, 4),
                paymentFeesUsd: round(paymentFeesUsd, 2),
                otherVariableCostUsd: round(otherVariableCostUsd, 2),
                grossContributionUsd: round(grossContributionUsd, 2),
                contributionMarginPct:
                  netRevenueUsd > 0 ? round((grossContributionUsd / netRevenueUsd) * 100, 1) : null,
                aiCostSharePct:
                  netRevenueUsd > 0 ? round((aiCostUsd / netRevenueUsd) * 100, 1) : null,
                storyCount,
                costPerStoryUsd: storyCount > 0 ? round(aiCostUsd / storyCount, 4) : null,
                payingUsers: payingUsers.size,
                arppuUsd: payingUsers.size > 0 ? round(netRevenueUsd / payingUsers.size, 2) : null,
                arpuUsd: totalUsers > 0 ? round(netRevenueUsd / totalUsers, 2) : null,
              },
              segments: Array.from(segmentMap.values())
                .map((s) => ({
                  ...s,
                  aiCostUsd: round(s.aiCostUsd, 4),
                  avgCostPerRequestUsd: s.requests > 0 ? round(s.aiCostUsd / s.requests, 5) : 0,
                }))
                .sort((a, b) => b.aiCostUsd - a.aiCostUsd),
              timeline,
            },
            reqId,
          ),
        );
      } catch (err) {
        handleErr(res, reqId, err, "Failed to compute unit economics.");
      }
    },
  );

  const econConfigSchema = z.object({
    etbPerUsdRate: z.number().positive().max(100_000),
    chapaEtbFeePercent: z.number().min(0).max(30),
    chapaUsdFeePercent: z.number().min(0).max(30),
    otherVariableCostPerStoryUsd: z.number().min(0).max(10),
    monthlyFixedOverheadUsd: z.number().min(0).max(1_000_000),
    reason: z.string().trim().min(5).max(300),
  });

  router.put(
    "/growth/unit-economics/config",
    requirePermission("settings.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = econConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json(
          fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid assumptions.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const now = new Date().toISOString();
        const { reason, ...settings } = parsed.data;
        const payload = {
          ...settings,
          updatedAt: now,
          updatedBy: req.staff!.uid,
        };
        await db
          .collection(COLLECTIONS.systemSettings)
          .doc("unitEconomicsConfig")
          .set(payload, { merge: true });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "settings.write",
          action: "UNIT_ECONOMICS_CONFIG_UPDATED",
          targetType: "systemSettings",
          targetId: "unitEconomicsConfig",
          reason,
          metadata: settings,
        });

        res.json(ok({ config: payload }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to update unit economics assumptions.");
      }
    },
  );

  return router;
}
