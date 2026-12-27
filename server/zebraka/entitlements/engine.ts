import {
  DEFAULT_ENTITLEMENT_CONFIGS,
  type EntitlementConfig,
  type PlanTier,
  type WalletRecord,
} from "@zebraka/contracts";
import type { CreditLedgerEngine } from "../wallet/engine";

export interface RuntimeFreemiumConfig {
  readonly free: EntitlementConfig;
  readonly premium: EntitlementConfig;
  readonly storyCreditCost: number;
  readonly rateLimitPerMinute: number;
}

export interface SubscriptionState {
  readonly userId: string;
  readonly planTier: PlanTier;
  readonly status: "active" | "expired" | "cancelled";
  readonly periodEndsAt: string | null;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

export interface GenerationAuthorizationOutcome {
  readonly allowed: boolean;
  readonly errorCode?: "UNAUTHENTICATED" | "FREE_LIMIT_REACHED" | "INSUFFICIENT_CREDITS" | "RATE_LIMITED";
  readonly reservationId: string | null;
  readonly entitlement: EntitlementConfig;
  readonly remainingMonthlyGenerations: number;
  readonly purchasedCreditsAvailable: number;
}

export function defaultRuntimeFreemiumConfig(): RuntimeFreemiumConfig {
  return {
    free: DEFAULT_ENTITLEMENT_CONFIGS.free,
    premium: DEFAULT_ENTITLEMENT_CONFIGS.premium,
    storyCreditCost: 1,
    rateLimitPerMinute: 6,
  };
}

/**
 * Resolves the effective plan tier based on subscription status and expiration time.
 * Expired memberships automatically revert to "free" without erasing purchased credits.
 */
export function resolveEffectivePlanTier(
  subscription: SubscriptionState | null,
  nowMillis: number,
): PlanTier {
  if (!subscription || subscription.status !== "active") {
    return "free";
  }
  if (subscription.periodEndsAt) {
    const endMillis = Date.parse(subscription.periodEndsAt);
    if (!Number.isNaN(endMillis) && endMillis <= nowMillis) {
      return "free";
    }
  }
  return subscription.planTier;
}

/**
 * Sliding-window rate limit check executed strictly on the trusted backend.
 */
export function evaluateRateLimit(
  recentRequestTimestampsMs: ReadonlyArray<number>,
  nowMillis: number,
  maxPerMinute: number,
): RateLimitDecision {
  const windowStart = nowMillis - 60_000;
  const inWindow = recentRequestTimestampsMs.filter((ts) => ts >= windowStart && ts <= nowMillis);
  if (inWindow.length >= maxPerMinute) {
    const oldest = Math.min(...inWindow);
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMillis) / 1000));
    return { allowed: false, retryAfterSeconds };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Orchestrates backend-only generation authorization using remote config,
 * subscription expiration, rate limiting, and atomic credit reservation.
 */
export async function authorizeStoryGeneration(params: {
  uid: string | null;
  storyReferenceId: string;
  idempotencyKey: string;
  config: RuntimeFreemiumConfig;
  subscription: SubscriptionState | null;
  wallet: WalletRecord | null;
  recentRequestTimestampsMs: ReadonlyArray<number>;
  ledgerEngine: CreditLedgerEngine;
  nowMillis?: number;
}): Promise<GenerationAuthorizationOutcome> {
  const nowMillis = params.nowMillis ?? Date.now();
  const effectiveTier = resolveEffectivePlanTier(params.subscription, nowMillis);
  const entitlement = effectiveTier === "premium" ? params.config.premium : params.config.free;

  if (!params.uid) {
    return {
      allowed: false,
      errorCode: "UNAUTHENTICATED",
      reservationId: null,
      entitlement,
      remainingMonthlyGenerations: 0,
      purchasedCreditsAvailable: 0,
    };
  }

  const rateLimit = evaluateRateLimit(
    params.recentRequestTimestampsMs,
    nowMillis,
    params.config.rateLimitPerMinute,
  );
  if (!rateLimit.allowed) {
    return {
      allowed: false,
      errorCode: "RATE_LIMITED",
      reservationId: null,
      entitlement,
      remainingMonthlyGenerations: params.wallet?.membershipAllowanceRemaining ?? 0,
      purchasedCreditsAvailable: params.wallet?.purchasedCreditsAvailable ?? 0,
    };
  }

  // Expire stale period allowance while preserving purchased credits.
  if (
    params.wallet?.membershipPeriodEndsAt &&
    Date.parse(params.wallet.membershipPeriodEndsAt) <= nowMillis
  ) {
    await params.ledgerEngine.expireMembershipPeriod({
      userId: params.uid,
      periodRef: params.wallet.membershipPeriodEndsAt,
      idempotencyKey: `expire_${params.uid}_${params.wallet.membershipPeriodEndsAt}`,
    });
  }

  const reserveResult = await params.ledgerEngine.reserveCredits({
    userId: params.uid,
    amount: params.config.storyCreditCost,
    referenceId: params.storyReferenceId,
    idempotencyKey: params.idempotencyKey,
  });

  if (!reserveResult.ok) {
    return {
      allowed: false,
      errorCode: reserveResult.error.code === "FREE_LIMIT_REACHED"
        ? "FREE_LIMIT_REACHED"
        : "INSUFFICIENT_CREDITS",
      reservationId: null,
      entitlement,
      remainingMonthlyGenerations: params.wallet?.membershipAllowanceRemaining ?? 0,
      purchasedCreditsAvailable: params.wallet?.purchasedCreditsAvailable ?? 0,
    };
  }

  const pool = reserveResult.data.creditPool;
  const remainingAllowance = Math.max(
    0,
    (params.wallet?.membershipAllowanceRemaining ?? 0) -
      (pool === "membership_allowance" ? params.config.storyCreditCost : 0),
  );
  const remainingPurchased = Math.max(
    0,
    (params.wallet?.purchasedCreditsAvailable ?? 0) -
      (pool === "purchased_credits" ? params.config.storyCreditCost : 0),
  );

  return {
    allowed: true,
    reservationId: reserveResult.data.reservationId,
    entitlement,
    remainingMonthlyGenerations: remainingAllowance,
    purchasedCreditsAvailable: remainingPurchased,
  };
}
