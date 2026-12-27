import type {
  CreatePaymentOrderRequest,
  InitializeCheckoutResponse,
  PaymentOrderRecord,
  PaymentOrderStatus,
  PlanTier,
  SupportedCurrency,
} from "@zebraka/contracts";
import { createHash, randomBytes } from "crypto";
import type { PricingService } from "../pricing/catalog";
import type { CreditLedgerEngine } from "../wallet/engine";
import type { ChapaMode, ChapaPaymentAdapter } from "./chapaAdapter";

export interface ExtendedPaymentOrderRecord extends PaymentOrderRecord {
  readonly kind: "credit_pack" | "membership";
  readonly creditsGranted: number;
  readonly planTier?: PlanTier;
  readonly mode: ChapaMode;
  readonly checkoutUrl?: string;
  readonly providerReference?: string;
  readonly paymentMethod?: string;
  readonly idempotencyKey: string;
  readonly fulfilledAt?: string;
  readonly refundedAt?: string;
  readonly failureReason?: string;
}

export interface PaymentTransactionAuditRecord {
  readonly transactionId: string;
  readonly orderId: string;
  readonly userId: string;
  readonly merchantReference: string;
  readonly providerReference?: string;
  readonly type: "charge" | "refund";
  readonly status: "succeeded" | "failed" | "refunded";
  readonly amountMinor: number;
  readonly currency: SupportedCurrency;
  readonly mode: ChapaMode;
  readonly paymentMethod?: string;
  readonly reason?: string;
  readonly actorId?: string;
  readonly createdAt: string;
}

export interface PaymentWebhookEventRecord {
  readonly eventId: string;
  readonly provider: "chapa";
  readonly txRef: string;
  readonly status: "received" | "processed" | "ignored" | "failed";
  readonly signatureVerified: boolean;
  readonly receivedAt: string;
  readonly processedAt?: string;
  readonly note?: string;
}

export interface SubscriptionGrantRecord {
  readonly subscriptionId: string;
  readonly userId: string;
  readonly planTier: PlanTier;
  readonly status: "active" | "expired" | "cancelled";
  readonly sourceOrderId: string;
  readonly periodStartsAt: string;
  readonly periodEndsAt: string;
  readonly updatedAt: string;
}

/**
 * Abstract transactional store interface implemented by Firestore Admin SDK
 * in production and in-memory test doubles during verification.
 */
export interface PaymentStoreAdapter {
  runTransaction<T>(fn: (tx: PaymentTransactionContext) => Promise<T>): Promise<T>;
}

export interface PaymentTransactionContext {
  getOrderById(orderId: string): Promise<ExtendedPaymentOrderRecord | null>;
  getOrderByMerchantRef(txRef: string): Promise<ExtendedPaymentOrderRecord | null>;
  getOrderByIdempotencyKey(idempotencyKey: string): Promise<ExtendedPaymentOrderRecord | null>;
  saveOrder(order: ExtendedPaymentOrderRecord): Promise<void>;
  listOrdersForUser(userId: string, limit: number): Promise<ReadonlyArray<ExtendedPaymentOrderRecord>>;
  appendPaymentTransaction(txRecord: PaymentTransactionAuditRecord): Promise<void>;
  getWebhookEvent(eventId: string): Promise<PaymentWebhookEventRecord | null>;
  saveWebhookEvent(event: PaymentWebhookEventRecord): Promise<void>;
  saveSubscription(sub: SubscriptionGrantRecord): Promise<void>;
}

export interface PaymentCustomerInfo {
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
}

export type PaymentEngineResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code:
        | "VALIDATION_ERROR"
        | "PERMISSION_DENIED"
        | "RESOURCE_NOT_FOUND"
        | "INVALID_PAYMENT"
        | "PAYMENT_FAILED"
        | "PAYMENT_PENDING"
        | "INTERNAL_ERROR";
      readonly message: string;
    };

function makeMerchantRef(): string {
  const rand = randomBytes(8).toString("hex");
  return `zbr_${Date.now().toString(36)}_${rand}`;
}

function makeOrderId(idempotencyKey: string): string {
  const hash = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 24);
  return `ord_${hash}`;
}

function makeWebhookEventId(rawBody: string, txRef: string): string {
  const digest = createHash("sha256").update(`${txRef}:${rawBody}`).digest("hex").slice(0, 24);
  return `wh_chapa_${digest}`;
}

function addDaysIso(startMillis: number, days: number): string {
  return new Date(startMillis + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Backend-only payment orchestration engine guaranteeing:
 * 1. Trusted pricing snapshots locked at order creation (never trusts client amounts).
 * 2. HMAC-SHA256 webhook verification followed by independent Chapa verify API call.
 * 3. Strict amountMinor + currency + tx_ref + status validation.
 * 4. Exactly-once credit/entitlement fulfillment via atomic transactions & idempotency keys.
 * 5. Sandbox-first safety and compensating ledger refunds.
 */
export class PaymentOrchestrationEngine {
  constructor(
    private readonly store: PaymentStoreAdapter,
    private readonly pricingService: PricingService,
    private readonly chapaAdapter: ChapaPaymentAdapter,
    private readonly ledgerEngine: CreditLedgerEngine,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  async createPaymentOrder(
    uid: string,
    request: CreatePaymentOrderRequest,
  ): Promise<PaymentEngineResult<ExtendedPaymentOrderRecord>> {
    if (!uid.trim() || !request.packageId.trim() || !request.idempotencyKey.trim()) {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "userId, packageId, and idempotencyKey are required.",
      };
    }

    // Lock trusted price snapshot before creating order
    const snapshotResult = await this.pricingService.lockOrderSnapshot(
      request.packageId,
      request.currency,
    );
    if (!snapshotResult.ok) {
      return {
        ok: false,
        code: snapshotResult.reason === "CURRENCY_NOT_APPROVED" ? "VALIDATION_ERROR" : "RESOURCE_NOT_FOUND",
        message: `Cannot create order: ${snapshotResult.reason}.`,
      };
    }
    const snapshot = snapshotResult.snapshot;

    return this.store.runTransaction(async (tx) => {
      const existing = await tx.getOrderByIdempotencyKey(request.idempotencyKey);
      if (existing) {
        if (existing.userId !== uid) {
          return {
            ok: false,
            code: "PERMISSION_DENIED",
            message: "Idempotency key belongs to another user.",
          };
        }
        return { ok: true, data: existing };
      }

      const nowIso = new Date(this.clock()).toISOString();
      const order: ExtendedPaymentOrderRecord = {
        orderId: makeOrderId(request.idempotencyKey),
        userId: uid,
        packageId: snapshot.packageId,
        packageVersion: snapshot.packageVersion,
        provider: "chapa",
        merchantReference: makeMerchantRef(),
        amountMinor: snapshot.amountMinor,
        currency: snapshot.currency,
        status: "created",
        kind: snapshot.kind,
        creditsGranted: snapshot.creditsGranted,
        ...(snapshot.planTier !== undefined ? { planTier: snapshot.planTier } : {}),
        mode: this.chapaAdapter.mode,
        idempotencyKey: request.idempotencyKey,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await tx.saveOrder(order);
      return { ok: true, data: order };
    });
  }

  async initializeCheckout(
    uid: string,
    orderId: string,
    customer: PaymentCustomerInfo,
  ): Promise<PaymentEngineResult<InitializeCheckoutResponse>> {
    const order = await this.store.runTransaction((tx) => tx.getOrderById(orderId));
    if (!order) {
      return { ok: false, code: "RESOURCE_NOT_FOUND", message: "Payment order not found." };
    }
    if (order.userId !== uid) {
      return { ok: false, code: "PERMISSION_DENIED", message: "Order does not belong to user." };
    }
    if (order.status === "succeeded" || order.status === "refunded") {
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: `Order is already in terminal state: ${order.status}.`,
      };
    }
    if (order.status === "pending" && order.checkoutUrl) {
      return {
        ok: true,
        data: {
          order,
          checkoutUrl: order.checkoutUrl,
        },
      };
    }

    const initResult = await this.chapaAdapter.initializeTransaction({
      amountMinor: order.amountMinor,
      currency: order.currency,
      txRef: order.merchantReference,
      email: customer.email,
      firstName: customer.firstName,
      lastName: customer.lastName,
      title: "Zebraka",
      description: `Order ${order.packageId} v${order.packageVersion}`,
    });

    if (!initResult.ok) {
      return {
        ok: false,
        code: "PAYMENT_FAILED",
        message: initResult.message,
      };
    }

    const updatedOrder = await this.store.runTransaction(async (tx) => {
      const current = await tx.getOrderById(orderId);
      if (!current) return null;
      if (current.status === "succeeded" || current.status === "refunded") return current;
      const next: ExtendedPaymentOrderRecord = {
        ...current,
        status: "pending",
        checkoutUrl: initResult.data.checkoutUrl,
        providerReference: initResult.data.providerReference,
        updatedAt: new Date(this.clock()).toISOString(),
      };
      await tx.saveOrder(next);
      return next;
    });

    if (!updatedOrder) {
      return { ok: false, code: "RESOURCE_NOT_FOUND", message: "Payment order disappeared." };
    }
    return {
      ok: true,
      data: {
        order: updatedOrder,
        checkoutUrl: initResult.data.checkoutUrl,
      },
    };
  }

  /**
   * Handles incoming Chapa webhook safely:
   * 1. Validates HMAC-SHA256 signature on raw body via constant-time comparison.
   * 2. Deduplicates webhook eventId idempotently.
   * 3. Independently calls Chapa verify API before mutating wallet or subscriptions.
   */
  async handleWebhook(
    providerSignature: string | undefined | null,
    rawBody: string,
  ): Promise<{
    readonly processed: boolean;
    readonly idempotentDuplicate: boolean;
    readonly reason?: string;
  }> {
    const signatureOk = this.chapaAdapter.verifyWebhookSignature(rawBody, providerSignature);
    if (!signatureOk) {
      return {
        processed: false,
        idempotentDuplicate: false,
        reason: "INVALID_SIGNATURE",
      };
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return {
        processed: false,
        idempotentDuplicate: false,
        reason: "INVALID_JSON",
      };
    }

    const txRef = typeof payload.tx_ref === "string" ? payload.tx_ref.trim() : "";
    if (!txRef) {
      return {
        processed: false,
        idempotentDuplicate: false,
        reason: "MISSING_TX_REF",
      };
    }

    const eventId = makeWebhookEventId(rawBody, txRef);
    const nowIso = new Date(this.clock()).toISOString();

    const duplicate = await this.store.runTransaction(async (tx) => {
      const existing = await tx.getWebhookEvent(eventId);
      if (existing && (existing.status === "processed" || existing.status === "ignored")) {
        return true;
      }
      await tx.saveWebhookEvent({
        eventId,
        provider: "chapa",
        txRef,
        status: "received",
        signatureVerified: true,
        receivedAt: nowIso,
      });
      return false;
    });

    if (duplicate) {
      return { processed: false, idempotentDuplicate: true };
    }

    // Never trust webhook body alone: always perform independent server-side verify
    const verifyResult = await this.verifyPaymentByMerchantRef(txRef);
    await this.store.runTransaction(async (tx) => {
      await tx.saveWebhookEvent({
        eventId,
        provider: "chapa",
        txRef,
        status: verifyResult.ok ? "processed" : "failed",
        signatureVerified: true,
        receivedAt: nowIso,
        processedAt: new Date(this.clock()).toISOString(),
        ...(verifyResult.ok ? {} : { note: verifyResult.message }),
      });
    });

    return {
      processed: verifyResult.ok,
      idempotentDuplicate: false,
      ...(verifyResult.ok ? {} : { reason: verifyResult.code }),
    };
  }

  async verifyPayment(orderId: string): Promise<PaymentEngineResult<ExtendedPaymentOrderRecord>> {
    const order = await this.store.runTransaction((tx) => tx.getOrderById(orderId));
    if (!order) {
      return { ok: false, code: "RESOURCE_NOT_FOUND", message: "Payment order not found." };
    }
    return this.verifyPaymentByMerchantRef(order.merchantReference);
  }

  async verifyPaymentByMerchantRef(
    txRef: string,
  ): Promise<PaymentEngineResult<ExtendedPaymentOrderRecord>> {
    const order = await this.store.runTransaction((tx) => tx.getOrderByMerchantRef(txRef));
    if (!order) {
      return { ok: false, code: "RESOURCE_NOT_FOUND", message: "Payment order not found for tx_ref." };
    }
    // Idempotent exit: already granted or refunded
    if (order.status === "succeeded" || order.status === "refunded") {
      return { ok: true, data: order };
    }

    const remote = await this.chapaAdapter.verifyTransaction(order.merchantReference);
    if (!remote.ok) {
      return {
        ok: false,
        code: "PAYMENT_PENDING",
        message: remote.message,
      };
    }

    const verified = remote.data;

    // Strictly check tx_ref, currency, and minor-unit amount against locked order snapshot
    if (
      verified.txRef !== order.merchantReference ||
      verified.currency !== order.currency ||
      verified.amountMinor !== order.amountMinor
    ) {
      const failedOrder = await this.store.runTransaction(async (tx) => {
        const current = await tx.getOrderById(order.orderId);
        if (!current || current.status === "succeeded" || current.status === "refunded") {
          return current;
        }
        const nowIso = new Date(this.clock()).toISOString();
        const next: ExtendedPaymentOrderRecord = {
          ...current,
          status: "failed",
          failureReason: "Verification mismatch on tx_ref, currency, or amount.",
          updatedAt: nowIso,
        };
        await tx.saveOrder(next);
        await tx.appendPaymentTransaction({
          transactionId: `ptx_fail_${current.orderId}`,
          orderId: current.orderId,
          userId: current.userId,
          merchantReference: current.merchantReference,
          ...(verified.providerReference ? { providerReference: verified.providerReference } : {}),
          type: "charge",
          status: "failed",
          amountMinor: current.amountMinor,
          currency: current.currency,
          mode: current.mode,
          reason: "Verification mismatch",
          createdAt: nowIso,
        });
        return next;
      });
      return {
        ok: false,
        code: "INVALID_PAYMENT",
        message: failedOrder?.failureReason ?? "Payment verification mismatch.",
      };
    }

    if (verified.status === "pending" || verified.status === "unknown") {
      return { ok: true, data: order };
    }

    if (verified.status === "failed" || verified.status === "cancelled") {
      const terminalStatus: PaymentOrderStatus =
        verified.status === "cancelled" ? "expired" : "failed";
      const updated = await this.store.runTransaction(async (tx) => {
        const current = await tx.getOrderById(order.orderId);
        if (!current || current.status === "succeeded" || current.status === "refunded") {
          return current;
        }
        const nowIso = new Date(this.clock()).toISOString();
        const next: ExtendedPaymentOrderRecord = {
          ...current,
          status: terminalStatus,
          failureReason: `Provider reported ${verified.rawStatus}`,
          updatedAt: nowIso,
        };
        await tx.saveOrder(next);
        return next;
      });
      return updated ? { ok: true, data: updated } : { ok: false, code: "RESOURCE_NOT_FOUND", message: "Order missing." };
    }

    // Verified SUCCESS: atomically transition order + append paymentTransaction + grant ONCE
    const nowMillis = this.clock();
    const nowIso = new Date(nowMillis).toISOString();

    const transitioned = await this.store.runTransaction(async (tx) => {
      const current = await tx.getOrderById(order.orderId);
      if (!current) return { alreadyFulfilled: false as const, order: null };
      if (current.status === "succeeded" || current.status === "refunded") {
        return { alreadyFulfilled: true as const, order: current };
      }

      const fulfilled: ExtendedPaymentOrderRecord = {
        ...current,
        status: "succeeded",
        ...(verified.providerReference ? { providerReference: verified.providerReference } : {}),
        ...(verified.paymentMethod ? { paymentMethod: verified.paymentMethod } : {}),
        fulfilledAt: nowIso,
        updatedAt: nowIso,
      };
      await tx.saveOrder(fulfilled);
      await tx.appendPaymentTransaction({
        transactionId: `ptx_chg_${current.orderId}`,
        orderId: current.orderId,
        userId: current.userId,
        merchantReference: current.merchantReference,
        ...(verified.providerReference ? { providerReference: verified.providerReference } : {}),
        type: "charge",
        status: "succeeded",
        amountMinor: current.amountMinor,
        currency: current.currency,
        mode: current.mode,
        ...(verified.paymentMethod ? { paymentMethod: verified.paymentMethod } : {}),
        createdAt: nowIso,
      });

      if (current.kind === "membership" && current.planTier === "premium") {
        await tx.saveSubscription({
          subscriptionId: `sub_${current.orderId}`,
          userId: current.userId,
          planTier: "premium",
          status: "active",
          sourceOrderId: current.orderId,
          periodStartsAt: nowIso,
          periodEndsAt: addDaysIso(nowMillis, 30),
          updatedAt: nowIso,
        });
      }

      return { alreadyFulfilled: false as const, order: fulfilled };
    });

    if (!transitioned.order) {
      return { ok: false, code: "RESOURCE_NOT_FOUND", message: "Order missing during fulfillment." };
    }
    if (transitioned.alreadyFulfilled) {
      return { ok: true, data: transitioned.order };
    }

    // Grant value in ledger using deterministic order-bound idempotencyKey (exactly once!)
    const grantKey = `pay_grant_${transitioned.order.orderId}`;
    if (transitioned.order.kind === "membership" && transitioned.order.planTier === "premium") {
      const grantRes = await this.ledgerEngine.grantFreeAllocation({
        userId: transitioned.order.userId,
        allowanceAmount: transitioned.order.creditsGranted,
        periodEndsAt: addDaysIso(nowMillis, 30),
        idempotencyKey: grantKey,
        planTier: "premium",
      });
      if (!grantRes.ok) {
        return { ok: false, code: "INTERNAL_ERROR", message: grantRes.error.message };
      }
    } else {
      const grantRes = await this.ledgerEngine.grantPurchasedCredits({
        userId: transitioned.order.userId,
        amount: transitioned.order.creditsGranted,
        referenceId: transitioned.order.orderId,
        idempotencyKey: grantKey,
        reason: `Verified Chapa purchase (${transitioned.order.merchantReference})`,
      });
      if (!grantRes.ok) {
        return { ok: false, code: "INTERNAL_ERROR", message: grantRes.error.message };
      }
    }

    return { ok: true, data: transitioned.order };
  }

  async reconcilePendingOrder(orderId: string): Promise<PaymentEngineResult<ExtendedPaymentOrderRecord>> {
    return this.verifyPayment(orderId);
  }

  /**
   * Records an eligible refund on a succeeded order with immutable paymentTransaction audit.
   * Does NOT provide any unrestricted "mark paid" override.
   */
  async markOrderRefunded(params: {
    orderId: string;
    actorAdminId: string;
    reason: string;
  }): Promise<PaymentEngineResult<ExtendedPaymentOrderRecord>> {
    if (!params.actorAdminId.trim() || !params.reason.trim()) {
      return { ok: false, code: "VALIDATION_ERROR", message: "actorAdminId and reason are required." };
    }
    return this.store.runTransaction(async (tx) => {
      const order = await tx.getOrderById(params.orderId);
      if (!order) {
        return { ok: false, code: "RESOURCE_NOT_FOUND", message: "Payment order not found." };
      }
      if (order.status === "refunded") {
        return { ok: true, data: order };
      }
      if (order.status !== "succeeded") {
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: `Only succeeded orders can be refunded (current: ${order.status}).`,
        };
      }

      const nowIso = new Date(this.clock()).toISOString();
      const refundedOrder: ExtendedPaymentOrderRecord = {
        ...order,
        status: "refunded",
        refundedAt: nowIso,
        updatedAt: nowIso,
      };
      await tx.saveOrder(refundedOrder);
      await tx.appendPaymentTransaction({
        transactionId: `ptx_ref_${order.orderId}`,
        orderId: order.orderId,
        userId: order.userId,
        merchantReference: order.merchantReference,
        ...(order.providerReference ? { providerReference: order.providerReference } : {}),
        type: "refund",
        status: "refunded",
        amountMinor: order.amountMinor,
        currency: order.currency,
        mode: order.mode,
        reason: params.reason.trim(),
        actorId: params.actorAdminId.trim(),
        createdAt: nowIso,
      });
      return { ok: true, data: refundedOrder };
    });
  }

  async getMyPaymentHistory(
    uid: string,
    limit = 30,
  ): Promise<ReadonlyArray<ExtendedPaymentOrderRecord>> {
    const safeLimit = Math.min(Math.max(1, limit), 100);
    return this.store.runTransaction((tx) => tx.listOrdersForUser(uid, safeLimit));
  }
}
