import type {
  CreditPool,
  CreditTransactionRecord,
  CreditTransactionType,
  WalletRecord,
} from "@zebraka/contracts";

/**
 * Abstract transactional store interface implemented by Firestore Admin transactions
 * in production and in-memory transactional doubles in unit tests.
 */
export interface LedgerStoreAdapter {
  runTransaction<T>(fn: (tx: LedgerTransactionContext) => Promise<T>): Promise<T>;
}

export interface LedgerTransactionContext {
  getWallet(userId: string): Promise<WalletRecord | null>;
  setWallet(wallet: WalletRecord): Promise<void>;
  getTransactionByIdempotencyKey(idempotencyKey: string): Promise<CreditTransactionRecord | null>;
  getTransactionById(transactionId: string): Promise<CreditTransactionRecord | null>;
  appendTransaction(record: CreditTransactionRecord): Promise<void>;
  listTransactionsForUser(userId: string, limit: number): Promise<ReadonlyArray<CreditTransactionRecord>>;
  findReservationById(reservationId: string): Promise<ReservationRecord | null>;
  saveReservation(reservation: ReservationRecord): Promise<void>;
}

export interface ReservationRecord {
  readonly reservationId: string;
  readonly userId: string;
  readonly amount: number;
  readonly creditPool: CreditPool;
  readonly referenceId: string;
  readonly idempotencyKey: string;
  readonly status: "pending" | "committed" | "released";
  readonly createdAt: string;
  readonly resolvedAt?: string;
}

export interface LedgerError {
  readonly code: "INSUFFICIENT_CREDITS" | "FREE_LIMIT_REACHED" | "RESOURCE_NOT_FOUND" | "VALIDATION_ERROR";
  readonly message: string;
}

export type LedgerResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: LedgerError };

function isoNow(clock: () => number): string {
  return new Date(clock()).toISOString();
}

function makeTxId(prefix: string, idempotencyKey: string): string {
  const safe = idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return `${prefix}_${safe}`;
}

function materializeAvailable(wallet: {
  membershipAllowanceRemaining: number;
  purchasedCreditsAvailable: number;
}): number {
  return Math.max(0, wallet.membershipAllowanceRemaining) + Math.max(0, wallet.purchasedCreditsAvailable);
}

/**
 * Pure backend-only credit wallet & immutable ledger engine.
 * - Keeps purchased credits strictly separate from membership allowances.
 * - Uses idempotency keys on every mutation so retries never double-charge.
 * - Records compensating transactions instead of editing historical ledger entries.
 */
export class CreditLedgerEngine {
  constructor(
    private readonly store: LedgerStoreAdapter,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  async grantFreeAllocation(params: {
    userId: string;
    allowanceAmount: number;
    periodEndsAt: string;
    idempotencyKey: string;
    planTier?: "free" | "premium";
  }): Promise<LedgerResult<CreditTransactionRecord>> {
    if (!params.userId || params.allowanceAmount <= 0 || !params.idempotencyKey) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid free allocation parameters." } };
    }
    return this.store.runTransaction(async (tx) => {
      const existing = await tx.getTransactionByIdempotencyKey(params.idempotencyKey);
      if (existing) {
        return { ok: true, data: existing };
      }
      const now = isoNow(this.clock);
      const current = await tx.getWallet(params.userId);
      const purchased = current?.purchasedCreditsAvailable ?? 0;
      const reserved = current?.reservedCredits ?? 0;

      const updatedWallet: WalletRecord = {
        userId: params.userId,
        planTier: params.planTier ?? current?.planTier ?? "free",
        membershipAllowanceRemaining: params.allowanceAmount,
        membershipAllowanceLimit: params.allowanceAmount,
        purchasedCreditsAvailable: purchased,
        reservedCredits: reserved,
        availableCredits: params.allowanceAmount + purchased,
        membershipPeriodEndsAt: params.periodEndsAt,
        updatedAt: now,
      };

      const txRecord: CreditTransactionRecord = {
        transactionId: makeTxId("alloc", params.idempotencyKey),
        userId: params.userId,
        transactionType: "FREE_ALLOCATION",
        creditPool: "membership_allowance",
        amount: params.allowanceAmount,
        referenceType: "membership_period",
        referenceId: params.periodEndsAt,
        idempotencyKey: params.idempotencyKey,
        status: "committed",
        reason: "Period generation allowance granted",
        createdAt: now,
      };

      await tx.setWallet(updatedWallet);
      await tx.appendTransaction(txRecord);
      return { ok: true, data: txRecord };
    });
  }

  async grantPurchasedCredits(params: {
    userId: string;
    amount: number;
    referenceId: string;
    idempotencyKey: string;
    reason?: string;
  }): Promise<LedgerResult<CreditTransactionRecord>> {
    if (!params.userId || params.amount <= 0 || !params.idempotencyKey) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid purchase credit parameters." } };
    }
    return this.store.runTransaction(async (tx) => {
      const existing = await tx.getTransactionByIdempotencyKey(params.idempotencyKey);
      if (existing) {
        return { ok: true, data: existing };
      }
      const now = isoNow(this.clock);
      const current = await tx.getWallet(params.userId);
      const allowanceRemaining = current?.membershipAllowanceRemaining ?? 0;
      const allowanceLimit = current?.membershipAllowanceLimit ?? 0;
      const purchased = (current?.purchasedCreditsAvailable ?? 0) + params.amount;
      const reserved = current?.reservedCredits ?? 0;

      await tx.setWallet({
        userId: params.userId,
        planTier: current?.planTier ?? "free",
        membershipAllowanceRemaining: allowanceRemaining,
        membershipAllowanceLimit: allowanceLimit,
        purchasedCreditsAvailable: purchased,
        reservedCredits: reserved,
        availableCredits: allowanceRemaining + purchased,
        membershipPeriodEndsAt: current?.membershipPeriodEndsAt ?? null,
        updatedAt: now,
      });

      const txRecord: CreditTransactionRecord = {
        transactionId: makeTxId("purchase", params.idempotencyKey),
        userId: params.userId,
        transactionType: "PURCHASE",
        creditPool: "purchased_credits",
        amount: params.amount,
        referenceType: "credit_pack",
        referenceId: params.referenceId,
        idempotencyKey: params.idempotencyKey,
        status: "committed",
        reason: params.reason ?? "Purchased credits credited",
        createdAt: now,
      };
      await tx.appendTransaction(txRecord);
      return { ok: true, data: txRecord };
    });
  }

  /**
   * Expires an active membership period allowance without touching purchased credits.
   * Writes an immutable EXPIRATION ledger entry when remaining allowance > 0.
   */
  async expireMembershipPeriod(params: {
    userId: string;
    periodRef: string;
    idempotencyKey: string;
  }): Promise<LedgerResult<CreditTransactionRecord | null>> {
    return this.store.runTransaction(async (tx) => {
      const existing = await tx.getTransactionByIdempotencyKey(params.idempotencyKey);
      if (existing) {
        return { ok: true, data: existing };
      }
      const current = await tx.getWallet(params.userId);
      if (!current) {
        return { ok: false, error: { code: "RESOURCE_NOT_FOUND", message: "Wallet not found." } };
      }
      const now = isoNow(this.clock);
      const expiringAmount = Math.max(0, current.membershipAllowanceRemaining);

      // Purchased credits are NEVER touched on membership expiration!
      const updatedWallet: WalletRecord = {
        ...current,
        planTier: "free",
        membershipAllowanceRemaining: 0,
        membershipAllowanceLimit: 0,
        availableCredits: current.purchasedCreditsAvailable,
        membershipPeriodEndsAt: null,
        updatedAt: now,
      };
      await tx.setWallet(updatedWallet);

      if (expiringAmount === 0) {
        return { ok: true, data: null };
      }

      const expTx: CreditTransactionRecord = {
        transactionId: makeTxId("expire", params.idempotencyKey),
        userId: params.userId,
        transactionType: "EXPIRATION",
        creditPool: "membership_allowance",
        amount: -expiringAmount,
        referenceType: "membership_period",
        referenceId: params.periodRef,
        idempotencyKey: params.idempotencyKey,
        status: "committed",
        reason: "Membership allowance expired; purchased credits preserved",
        createdAt: now,
      };
      await tx.appendTransaction(expTx);
      return { ok: true, data: expTx };
    });
  }

  /**
   * Reserves credits atomically before AI generation.
   * Prefers membership allowance first, falling back to purchased credits.
   */
  async reserveCredits(params: {
    userId: string;
    amount: number;
    referenceId: string;
    idempotencyKey: string;
  }): Promise<LedgerResult<ReservationRecord>> {
    if (!params.userId || params.amount <= 0 || !params.idempotencyKey) {
      return { ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid reservation parameters." } };
    }
    return this.store.runTransaction(async (tx) => {
      const existingTx = await tx.getTransactionByIdempotencyKey(params.idempotencyKey);
      if (existingTx) {
        const res = await tx.findReservationById(existingTx.referenceId);
        if (res) return { ok: true, data: res };
      }

      const wallet = await tx.getWallet(params.userId);
      if (!wallet) {
        return { ok: false, error: { code: "RESOURCE_NOT_FOUND", message: "Wallet not initialized." } };
      }

      let pool: CreditPool;
      let nextAllowance = wallet.membershipAllowanceRemaining;
      let nextPurchased = wallet.purchasedCreditsAvailable;

      if (wallet.membershipAllowanceRemaining >= params.amount) {
        pool = "membership_allowance";
        nextAllowance -= params.amount;
      } else if (wallet.purchasedCreditsAvailable >= params.amount) {
        pool = "purchased_credits";
        nextPurchased -= params.amount;
      } else {
        const code = wallet.planTier === "free" ? "FREE_LIMIT_REACHED" : "INSUFFICIENT_CREDITS";
        return {
          ok: false,
          error: {
            code,
            message: code === "FREE_LIMIT_REACHED"
              ? "Monthly free story limit reached."
              : "Insufficient credits available.",
          },
        };
      }

      const now = isoNow(this.clock);
      const reservationId = makeTxId("res", params.idempotencyKey);
      const reservation: ReservationRecord = {
        reservationId,
        userId: params.userId,
        amount: params.amount,
        creditPool: pool,
        referenceId: params.referenceId,
        idempotencyKey: params.idempotencyKey,
        status: "pending",
        createdAt: now,
      };

      await tx.setWallet({
        ...wallet,
        membershipAllowanceRemaining: nextAllowance,
        purchasedCreditsAvailable: nextPurchased,
        reservedCredits: wallet.reservedCredits + params.amount,
        availableCredits: materializeAvailable({
          membershipAllowanceRemaining: nextAllowance,
          purchasedCreditsAvailable: nextPurchased,
        }),
        updatedAt: now,
      });
      await tx.saveReservation(reservation);
      await tx.appendTransaction({
        transactionId: makeTxId("hold", params.idempotencyKey),
        userId: params.userId,
        transactionType: "RESERVATION",
        creditPool: pool,
        amount: -params.amount,
        referenceType: "story_reservation",
        referenceId: reservationId,
        idempotencyKey: params.idempotencyKey,
        status: "pending",
        reason: `Reserved for ${params.referenceId}`,
        createdAt: now,
      });

      return { ok: true, data: reservation };
    });
  }

  /**
   * Commits a reservation atomically after successful generation by appending an
   * immutable GENERATION_DEDUCTION ledger entry (does not edit the hold entry).
   */
  async commitReservation(params: {
    reservationId: string;
    idempotencyKey: string;
  }): Promise<LedgerResult<CreditTransactionRecord>> {
    return this.store.runTransaction(async (tx) => {
      const existing = await tx.getTransactionByIdempotencyKey(params.idempotencyKey);
      if (existing) return { ok: true, data: existing };

      const reservation = await tx.findReservationById(params.reservationId);
      if (!reservation) {
        return { ok: false, error: { code: "RESOURCE_NOT_FOUND", message: "Reservation not found." } };
      }
      if (reservation.status !== "pending") {
        return {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: `Reservation already ${reservation.status}.` },
        };
      }

      const wallet = await tx.getWallet(reservation.userId);
      if (!wallet) {
        return { ok: false, error: { code: "RESOURCE_NOT_FOUND", message: "Wallet not found." } };
      }

      const now = isoNow(this.clock);
      await tx.setWallet({
        ...wallet,
        reservedCredits: Math.max(0, wallet.reservedCredits - reservation.amount),
        updatedAt: now,
      });
      await tx.saveReservation({
        ...reservation,
        status: "committed",
        resolvedAt: now,
      });

      const commitTx: CreditTransactionRecord = {
        transactionId: makeTxId("deduct", params.idempotencyKey),
        userId: reservation.userId,
        transactionType: "GENERATION_DEDUCTION",
        creditPool: reservation.creditPool,
        amount: -reservation.amount,
        referenceType: "story_generation",
        referenceId: reservation.referenceId,
        idempotencyKey: params.idempotencyKey,
        status: "committed",
        reason: "Generation succeeded; reservation committed",
        createdAt: now,
      };
      await tx.appendTransaction(commitTx);
      return { ok: true, data: commitTx };
    });
  }

  /**
   * Releases a pending reservation after an eligible failure by crediting the exact
   * original pool back and recording a compensating REFUND ledger entry.
   */
  async releaseReservation(params: {
    reservationId: string;
    reason: string;
    idempotencyKey: string;
  }): Promise<LedgerResult<CreditTransactionRecord>> {
    return this.store.runTransaction(async (tx) => {
      const existing = await tx.getTransactionByIdempotencyKey(params.idempotencyKey);
      if (existing) return { ok: true, data: existing };

      const reservation = await tx.findReservationById(params.reservationId);
      if (!reservation) {
        return { ok: false, error: { code: "RESOURCE_NOT_FOUND", message: "Reservation not found." } };
      }
      if (reservation.status !== "pending") {
        return {
          ok: false,
          error: { code: "VALIDATION_ERROR", message: `Reservation already ${reservation.status}.` },
        };
      }

      const wallet = await tx.getWallet(reservation.userId);
      if (!wallet) {
        return { ok: false, error: { code: "RESOURCE_NOT_FOUND", message: "Wallet not found." } };
      }

      const nextAllowance =
        reservation.creditPool === "membership_allowance"
          ? wallet.membershipAllowanceRemaining + reservation.amount
          : wallet.membershipAllowanceRemaining;
      const nextPurchased =
        reservation.creditPool === "purchased_credits"
          ? wallet.purchasedCreditsAvailable + reservation.amount
          : wallet.purchasedCreditsAvailable;

      const now = isoNow(this.clock);
      await tx.setWallet({
        ...wallet,
        membershipAllowanceRemaining: nextAllowance,
        purchasedCreditsAvailable: nextPurchased,
        reservedCredits: Math.max(0, wallet.reservedCredits - reservation.amount),
        availableCredits: materializeAvailable({
          membershipAllowanceRemaining: nextAllowance,
          purchasedCreditsAvailable: nextPurchased,
        }),
        updatedAt: now,
      });
      await tx.saveReservation({
        ...reservation,
        status: "released",
        resolvedAt: now,
      });

      const refundTx: CreditTransactionRecord = {
        transactionId: makeTxId("refund", params.idempotencyKey),
        userId: reservation.userId,
        transactionType: "REFUND",
        creditPool: reservation.creditPool,
        amount: reservation.amount,
        referenceType: "story_reservation_release",
        referenceId: reservation.reservationId,
        idempotencyKey: params.idempotencyKey,
        status: "released",
        reason: params.reason,
        createdAt: now,
      };
      await tx.appendTransaction(refundTx);
      return { ok: true, data: refundTx };
    });
  }
}

export function buildWalletTransactionTypeList(): ReadonlyArray<CreditTransactionType> {
  return [
    "FREE_ALLOCATION",
    "PURCHASE",
    "RESERVATION",
    "GENERATION_DEDUCTION",
    "REFUND",
    "ADMIN_ADJUSTMENT",
    "EXPIRATION",
  ];
}
