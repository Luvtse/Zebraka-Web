import {
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from "@zebraka/contracts";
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
 * Phase 7 Business Operations router.
 * Mounted inside `adminRouter` (already protected by `requireStaffSession`).
 * Every route independently enforces granular AdminPermission checks and logs
 * sensitive mutations to `adminAuditLogs`.
 */
export function createBusinessRouter(): Router {
  const router = Router();

  // 1. Story Analytics (strictly metadata-only — NEVER reads dreamText, titles, or scenes)
  router.get(
    "/stories/analytics",
    requireAnyPermission(["analytics.read", "moderation.read"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
      const langFilter =
        req.query.language === "en" || req.query.language === "am" ? req.query.language : "all";
      const cutoffMs = Date.now() - days * 86_400_000;

      try {
        const db = getAdminDb();
        const [storiesSnap, reportsSnap] = await Promise.all([
          db
            .collection(COLLECTIONS.stories)
            .select(
              "inputLanguage",
              "outputLanguage",
              "status",
              "sceneCount",
              "maxScenes",
              "source",
              "createdAt",
            )
            .limit(1000)
            .get(),
          db.collection(COLLECTIONS.contentReports).select("storyId", "status").limit(500).get(),
        ]);

        let total = 0;
        let completed = 0;
        let inProgress = 0;
        let deleted = 0;
        let sceneSum = 0;
        const languageFlow: Record<string, number> = {
          "en → en": 0,
          "am → am": 0,
          "en → am": 0,
          "am → en": 0,
        };
        const sceneDistribution = new Map<number, number>();
        const dailyBuckets = new Map<string, { date: string; total: number; completed: number }>();

        for (const doc of storiesSnap.docs) {
          const d = doc.data();
          const createdAt = serializeTimestamp(d.createdAt);
          const createdMs = createdAt ? Date.parse(createdAt) : NaN;
          if (!Number.isNaN(createdMs) && createdMs < cutoffMs) continue;

          const inLang = d.inputLanguage === "am" ? "am" : "en";
          const outLang = d.outputLanguage === "am" ? "am" : "en";
          if (langFilter !== "all" && outLang !== langFilter) continue;

          total += 1;
          const status = String(d.status ?? "in_progress");
          if (status === "completed") completed += 1;
          else if (status === "deleted") deleted += 1;
          else inProgress += 1;

          const sc = Math.max(0, Math.round(safeNumber(d.sceneCount, 0)));
          sceneSum += sc;
          sceneDistribution.set(sc, (sceneDistribution.get(sc) ?? 0) + 1);

          const flowKey = `${inLang} → ${outLang}`;
          languageFlow[flowKey] = (languageFlow[flowKey] ?? 0) + 1;

          if (createdAt) {
            const day = createdAt.slice(0, 10);
            const bucket = dailyBuckets.get(day) ?? { date: day, total: 0, completed: 0 };
            bucket.total += 1;
            if (status === "completed") bucket.completed += 1;
            dailyBuckets.set(day, bucket);
          }
        }

        const reportedStoryIds = new Set<string>();
        let openReports = 0;
        for (const r of reportsSnap.docs) {
          const d = r.data();
          if (typeof d.storyId === "string" && d.storyId) reportedStoryIds.add(d.storyId);
          if (d.status === "open" || d.status === "in_review") openReports += 1;
        }

        res.json(
          ok(
            {
              days,
              languageFilter: langFilter,
              summary: {
                totalStories: total,
                completedStories: completed,
                inProgressStories: inProgress,
                deletedStories: deleted,
                completionRate: total > 0 ? Math.round((completed / total) * 1000) / 10 : null,
                avgSceneCount: total > 0 ? Math.round((sceneSum / total) * 100) / 100 : null,
                reportedStoriesCount: reportedStoryIds.size,
                openReports,
              },
              languageFlow: Object.entries(languageFlow).map(([pair, count]) => ({ pair, count })),
              sceneDistribution: Array.from(sceneDistribution.entries())
                .sort((a, b) => a[0] - b[0])
                .map(([scenes, count]) => ({ scenes: `${scenes} scenes`, count })),
              timeline: Array.from(dailyBuckets.values()).sort((a, b) =>
                a.date.localeCompare(b.date),
              ),
            },
            reqId,
          ),
        );
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load story analytics.");
      }
    },
  );

  // 2. Payment Webhook Events (read-only audit metadata, never raw secrets)
  router.get(
    "/payments/webhooks",
    requirePermission("payments.read"),
    async (_req: Request, res: Response) => {
      const reqId = _req.requestId ?? createRequestId();
      try {
        const db = getAdminDb();
        const snap = await db.collection(COLLECTIONS.paymentWebhookEvents).limit(150).get();
        const events = snap.docs
          .map((doc) => {
            const d = doc.data();
            return {
              eventId: doc.id,
              provider: String(d.provider ?? "chapa"),
              txRef: String(d.txRef ?? ""),
              eventStatus: String(d.eventStatus ?? "unknown"),
              verifiedSignature: d.verifiedSignature === true,
              receivedAt: serializeTimestamp(d.receivedAt),
            };
          })
          .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));

        res.json(ok({ events }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load webhook audit events.");
      }
    },
  );

  // 3. Payment Refund record (never deletes/edits original paymentTransactions!)
  const refundSchema = z.object({
    reason: z.string().trim().min(8, "A clear refund reason (min 8 chars) is required.").max(400),
    amountMinor: z.number().int().positive().max(100_000_000).optional(),
  });

  router.post(
    "/payments/:orderId/refund",
    requirePermission("payments.refund"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const orderId = String(req.params.orderId ?? "").trim();
      if (!/^[a-zA-Z0-9_.-]{3,128}$/.test(orderId)) {
        res.status(400).json(fail("VALIDATION_ERROR", "Invalid order ID.", reqId));
        return;
      }
      const parsed = refundSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid refund request.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const orderRef = db.collection(COLLECTIONS.paymentOrders).doc(orderId);
        const now = new Date().toISOString();
        const refundTxId = `ptx_ref_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

        const outcome = await db.runTransaction(async (tx) => {
          const orderSnap = await tx.get(orderRef);
          if (!orderSnap.exists) {
            return { ok: false as const, status: 404, code: "RESOURCE_NOT_FOUND" as const, msg: "Payment order not found." };
          }
          const od = orderSnap.data() ?? {};
          const currentStatus = String(od.status ?? "");
          if (currentStatus !== "succeeded") {
            return {
              ok: false as const,
              status: 400,
              code: "INVALID_PAYMENT" as const,
              msg: `Only succeeded orders can be marked refunded (current status: ${currentStatus}).`,
            };
          }
          const originalAmountMinor = safeNumber(od.amountMinor);
          const refundAmount = parsed.data.amountMinor ?? originalAmountMinor;
          if (refundAmount > originalAmountMinor) {
            return {
              ok: false as const,
              status: 400,
              code: "VALIDATION_ERROR" as const,
              msg: "Refund amount cannot exceed the original order amount.",
            };
          }

          // Update order status only; append immutable compensating transaction record.
          tx.update(orderRef, { status: "refunded", updatedAt: now });
          tx.set(db.collection(COLLECTIONS.paymentTransactions).doc(refundTxId), {
            transactionId: refundTxId,
            orderId,
            userId: String(od.userId ?? ""),
            providerReference: `manual_refund_${orderId}`,
            paymentMethod: "refund_ledger",
            amountMinor: -refundAmount,
            currency: String(od.currency ?? "ETB"),
            status: "refunded",
            mode: "reconciliation",
            reason: parsed.data.reason,
            actorId: req.staff!.uid,
            createdAt: now,
          });

          return {
            ok: true as const,
            userId: String(od.userId ?? ""),
            currency: String(od.currency ?? "ETB"),
            refundAmount,
          };
        });

        if (!outcome.ok) {
          res.status(outcome.status).json(fail(outcome.code, outcome.msg, reqId));
          return;
        }

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "payments.refund",
          action: "PAYMENT_REFUND_RECORDED",
          targetType: "paymentOrders",
          targetId: orderId,
          reason: parsed.data.reason,
          metadata: {
            refundTransactionId: refundTxId,
            amountMinor: outcome.refundAmount,
            currency: outcome.currency,
            userId: outcome.userId,
          },
        });

        res.json(
          ok(
            {
              orderId,
              refundTransactionId: refundTxId,
              refundedAmountMinor: outcome.refundAmount,
              currency: outcome.currency,
              updatedAt: now,
            },
            reqId,
          ),
        );
      } catch (err) {
        handleErr(res, reqId, err, "Failed to record refund.");
      }
    },
  );

  // 4. Create new Pricing Package
  const createPkgSchema = z.object({
    packageId: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{3,64}$/, "Use lowercase letters, numbers, and underscores only."),
    kind: z.enum(["credit_pack", "membership"]),
    nameEn: z.string().trim().min(2).max(80),
    nameAm: z.string().trim().min(1).max(120),
    creditsGranted: z.number().int().min(1).max(5000),
    planTier: z.enum(["free", "premium"]).optional(),
    priceEtbMinor: z.number().int().min(100).max(100_000_000),
    priceUsdMinor: z.number().int().min(50).max(10_000_000).nullable().optional(),
    active: z.boolean().default(true),
    reason: z.string().trim().min(5).max(300),
  });

  router.post(
    "/pricing",
    requirePermission("pricing.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = createPkgSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid package.", reqId));
        return;
      }
      const d = parsed.data;
      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.pricingPackages).doc(d.packageId);
        const existing = await ref.get();
        if (existing.exists) {
          res.status(409).json(fail("VALIDATION_ERROR", `Package "${d.packageId}" already exists.`, reqId));
          return;
        }
        const now = new Date().toISOString();
        const pricesByCurrency: Partial<Record<SupportedCurrency, number>> = {
          ETB: d.priceEtbMinor,
          ...(typeof d.priceUsdMinor === "number" ? { USD: d.priceUsdMinor } : {}),
        };
        const record = {
          packageId: d.packageId,
          version: 1,
          active: d.active,
          kind: d.kind,
          nameEn: d.nameEn,
          nameAm: d.nameAm,
          creditsGranted: d.creditsGranted,
          ...(d.kind === "membership" ? { planTier: d.planTier ?? "premium" } : {}),
          pricesByCurrency,
          updatedAt: now,
        };
        await ref.set(record);

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "pricing.write",
          action: "PRICING_PACKAGE_CREATED",
          targetType: "pricingPackages",
          targetId: d.packageId,
          reason: d.reason,
          metadata: {
            kind: d.kind,
            creditsGranted: d.creditsGranted,
            priceEtbMinor: d.priceEtbMinor,
          },
        });

        res.status(201).json(ok(record, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to create pricing package.");
      }
    },
  );

  // 5. Promotions configuration (`systemSettings/promotionsConfig`)
  router.get(
    "/promotions",
    requirePermission("pricing.read"),
    async (_req: Request, res: Response) => {
      const reqId = _req.requestId ?? createRequestId();
      try {
        const db = getAdminDb();
        const snap = await db.collection(COLLECTIONS.systemSettings).doc("promotionsConfig").get();
        const promos = snap.exists && Array.isArray(snap.data()?.items) ? snap.data()!.items : [];
        res.json(ok({ promotions: promos, currencies: SUPPORTED_CURRENCIES }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load promotions.");
      }
    },
  );

  const promoSchema = z.object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9_-]{3,24}$/, "Promo code must be 3-24 uppercase alphanumeric chars."),
    description: z.string().trim().min(4).max(160),
    discountPercent: z.number().int().min(0).max(90),
    bonusCredits: z.number().int().min(0).max(100),
    maxRedemptions: z.number().int().min(1).max(100_000),
    expiresAt: z.string().trim().min(4).max(40),
    active: z.boolean().default(true),
    reason: z.string().trim().min(5).max(300),
  });

  router.post(
    "/promotions",
    requirePermission("pricing.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = promoSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid promo.", reqId));
        return;
      }
      if (parsed.data.discountPercent === 0 && parsed.data.bonusCredits === 0) {
        res.status(400).json(
          fail("VALIDATION_ERROR", "Set either a discount percentage or bonus credits.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.systemSettings).doc("promotionsConfig");
        const now = new Date().toISOString();

        const saved = await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const existing =
            snap.exists && Array.isArray(snap.data()?.items)
              ? (snap.data()!.items as Array<Record<string, unknown>>)
              : [];
          const next = [
            {
              code: parsed.data.code,
              description: parsed.data.description,
              discountPercent: parsed.data.discountPercent,
              bonusCredits: parsed.data.bonusCredits,
              maxRedemptions: parsed.data.maxRedemptions,
              redeemedCount: 0,
              expiresAt: parsed.data.expiresAt,
              active: parsed.data.active,
              updatedAt: now,
              updatedBy: req.staff!.uid,
            },
            ...existing.filter((p) => p.code !== parsed.data.code),
          ];
          tx.set(ref, { items: next, updatedAt: now }, { merge: true });
          return next;
        });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "pricing.write",
          action: "PROMOTION_UPSERTED",
          targetType: "systemSettings",
          targetId: `promo_${parsed.data.code}`,
          reason: parsed.data.reason,
          metadata: {
            code: parsed.data.code,
            discountPercent: parsed.data.discountPercent,
            bonusCredits: parsed.data.bonusCredits,
            active: parsed.data.active,
          },
        });

        res.json(ok({ promotions: saved }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to save promotion.");
      }
    },
  );

  // 6. Premium Memberships / Subscriptions Oversight
  router.get(
    "/subscriptions",
    requireAnyPermission(["credits.read", "payments.read"]),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const statusFilter = typeof req.query.status === "string" ? req.query.status : "all";
      try {
        const db = getAdminDb();
        const snap = await db.collection(COLLECTIONS.subscriptions).limit(200).get();
        const subscriptions = snap.docs
          .map((doc) => {
            const d = doc.data();
            return {
              subscriptionId: doc.id,
              userId: String(d.userId ?? ""),
              planTier: d.planTier === "premium" ? "premium" : "free",
              status: String(d.status ?? "active"),
              periodStartsAt: serializeTimestamp(d.periodStartsAt) || null,
              periodEndsAt: serializeTimestamp(d.periodEndsAt) || null,
              sourceOrderId: typeof d.sourceOrderId === "string" ? d.sourceOrderId : null,
              updatedAt: serializeTimestamp(d.updatedAt),
            };
          })
          .filter((s) => statusFilter === "all" || s.status === statusFilter)
          .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""));

        res.json(ok({ subscriptions }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load subscriptions.");
      }
    },
  );

  // 7. Prompt Versions CRUD & Approval
  const createPromptSchema = z.object({
    language: z.enum(["en", "am"]),
    version: z.string().trim().min(1).max(32),
    systemInstruction: z.string().trim().min(20, "System instruction must be at least 20 chars.").max(8000),
    reason: z.string().trim().min(5).max(300),
  });

  router.post(
    "/prompts",
    requirePermission("languages.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = createPromptSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid prompt version.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const promptId = `prm_${parsed.data.language}_${Date.now().toString(36)}`;
        const now = new Date().toISOString();
        const record = {
          promptId,
          language: parsed.data.language,
          version: parsed.data.version,
          status: "draft" as const,
          systemInstruction: parsed.data.systemInstruction,
          updatedBy: req.staff!.uid,
          updatedAt: now,
        };
        await db.collection(COLLECTIONS.promptVersions).doc(promptId).set(record);

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "languages.write",
          action: "PROMPT_VERSION_CREATED",
          targetType: "promptVersions",
          targetId: promptId,
          reason: parsed.data.reason,
          metadata: { language: parsed.data.language, version: parsed.data.version },
        });

        res.status(201).json(ok(record, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to create prompt version.");
      }
    },
  );

  const promptStatusSchema = z.object({
    status: z.enum(["draft", "approved", "archived"]),
    reason: z.string().trim().min(5).max(300),
  });

  router.put(
    "/prompts/:promptId/status",
    requirePermission("languages.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const promptId = String(req.params.promptId ?? "").trim();
      const parsed = promptStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid prompt status.", reqId));
        return;
      }

      try {
        const db = getAdminDb();
        const ref = db.collection(COLLECTIONS.promptVersions).doc(promptId);
        const snap = await ref.get();
        if (!snap.exists) {
          res.status(404).json(fail("RESOURCE_NOT_FOUND", "Prompt version not found.", reqId));
          return;
        }
        const data = snap.data() ?? {};
        const lang = data.language === "am" ? "am" : "en";
        const now = new Date().toISOString();

        // Atomically archive previous approved prompt for the same language when approving a new one
        const batch = db.batch();
        if (parsed.data.status === "approved") {
          const prevApproved = await db
            .collection(COLLECTIONS.promptVersions)
            .where("language", "==", lang)
            .where("status", "==", "approved")
            .get();
          for (const doc of prevApproved.docs) {
            if (doc.id !== promptId) {
              batch.update(doc.ref, { status: "archived", updatedAt: now, updatedBy: req.staff!.uid });
            }
          }
        }
        batch.update(ref, { status: parsed.data.status, updatedAt: now, updatedBy: req.staff!.uid });
        await batch.commit();

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "languages.write",
          action: `PROMPT_VERSION_${parsed.data.status.toUpperCase()}`,
          targetType: "promptVersions",
          targetId: promptId,
          reason: parsed.data.reason,
          metadata: { language: lang },
        });

        res.json(ok({ promptId, status: parsed.data.status, language: lang, updatedAt: now }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to update prompt version status.");
      }
    },
  );

  // 8. Remote Language Configuration (`systemSettings/languageConfig`)
  router.get(
    "/languages/config",
    requirePermission("languages.read"),
    async (_req: Request, res: Response) => {
      const reqId = _req.requestId ?? createRequestId();
      try {
        const db = getAdminDb();
        const snap = await db.collection(COLLECTIONS.systemSettings).doc("languageConfig").get();
        const config = snap.exists
          ? snap.data()
          : {
              englishEnabled: true,
              amharicEnabled: true,
              defaultLanguage: "en",
              autoDetectInputLanguage: true,
              amharicVoiceValidated: false,
            };
        res.json(ok({ config }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to load language configuration.");
      }
    },
  );

  const langConfigSchema = z.object({
    englishEnabled: z.boolean(),
    amharicEnabled: z.boolean(),
    defaultLanguage: z.enum(["en", "am"]),
    autoDetectInputLanguage: z.boolean(),
    amharicVoiceValidated: z.boolean(),
    reason: z.string().trim().min(5).max(300),
  });

  router.put(
    "/languages/config",
    requirePermission("languages.write"),
    async (req: Request, res: Response) => {
      const reqId = req.requestId ?? createRequestId();
      const parsed = langConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res
          .status(400)
          .json(fail("VALIDATION_ERROR", parsed.error.issues[0]?.message ?? "Invalid config.", reqId));
        return;
      }
      if (!parsed.data.englishEnabled && !parsed.data.amharicEnabled) {
        res.status(400).json(
          fail("VALIDATION_ERROR", "At least one launch language must remain enabled.", reqId),
        );
        return;
      }

      try {
        const db = getAdminDb();
        const now = new Date().toISOString();
        const payload = {
          englishEnabled: parsed.data.englishEnabled,
          amharicEnabled: parsed.data.amharicEnabled,
          defaultLanguage: parsed.data.defaultLanguage,
          autoDetectInputLanguage: parsed.data.autoDetectInputLanguage,
          amharicVoiceValidated: parsed.data.amharicVoiceValidated,
          updatedAt: now,
          updatedBy: req.staff!.uid,
        };
        await db.collection(COLLECTIONS.systemSettings).doc("languageConfig").set(payload, { merge: true });

        await appendAuditLog({
          actorAdminId: req.staff!.uid,
          permissionUsed: "languages.write",
          action: "LANGUAGE_CONFIG_UPDATED",
          targetType: "systemSettings",
          targetId: "languageConfig",
          reason: parsed.data.reason,
          metadata: {
            englishEnabled: parsed.data.englishEnabled,
            amharicEnabled: parsed.data.amharicEnabled,
            defaultLanguage: parsed.data.defaultLanguage,
            amharicVoiceValidated: parsed.data.amharicVoiceValidated,
          },
        });

        res.json(ok({ config: payload }, reqId));
      } catch (err) {
        handleErr(res, reqId, err, "Failed to save language configuration.");
      }
    },
  );

  return router;
}
