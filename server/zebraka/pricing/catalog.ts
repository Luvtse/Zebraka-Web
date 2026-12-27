import type {
  PlanTier,
  PricingPackageRecord,
  SupportedCurrency,
} from "@zebraka/contracts";

/**
 * Initial pricing experiment snapshots from Zebraka Master Blueprint Section 8.
 * Stored as versioned server configuration (`pricingPackages` collection) so prices
 * can be updated remotely without modifying client code or past locked orders.
 *
 * NOTE: USD prices are ONLY offered when merchant international approval is confirmed
 * (`usdApproved === true`).
 */
export const DEFAULT_PRICING_EXPERIMENT_CATALOG: ReadonlyArray<PricingPackageRecord> = [
  {
    packageId: "starter_credits",
    version: 1,
    active: true,
    kind: "credit_pack",
    nameEn: "Starter Credits (5)",
    nameAm: "መጀመሪያ ክሬዲቶች (5)",
    creditsGranted: 5,
    pricesByCurrency: {
      ETB: 5000, // 50.00 ETB in santim (minor units)
      USD: 99,   // $0.99 in cents (gated behind merchant approval flag)
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    packageId: "creator_credits",
    version: 1,
    active: true,
    kind: "credit_pack",
    nameEn: "Creator Credits (20)",
    nameAm: "ፈጣሪ ክሬዲቶች (20)",
    creditsGranted: 20,
    pricesByCurrency: {
      ETB: 15000, // 150.00 ETB in santim
      USD: 299,   // $2.99 in cents (gated behind merchant approval flag)
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    packageId: "premium_monthly",
    version: 1,
    active: true,
    kind: "membership",
    nameEn: "Premium Monthly (30 Stories)",
    nameAm: "ፕሪሚየም ወርሃዊ (30 ታሪኮች)",
    creditsGranted: 30,
    planTier: "premium",
    pricesByCurrency: {
      ETB: 25000, // 250.00 ETB in santim
      USD: 499,   // $4.99 in cents (gated behind merchant approval flag)
    },
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

export interface PricingStoreAdapter {
  listPackages(): Promise<ReadonlyArray<PricingPackageRecord>>;
  getPackageById(packageId: string): Promise<PricingPackageRecord | null>;
}

export interface LockedPricingSnapshot {
  readonly packageId: string;
  readonly packageVersion: number;
  readonly kind: "credit_pack" | "membership";
  readonly currency: SupportedCurrency;
  readonly amountMinor: number;
  readonly creditsGranted: number;
  readonly planTier?: PlanTier;
  readonly nameEn: string;
  readonly nameAm: string;
}

export interface PricingFlags {
  readonly usdApproved: boolean;
}

export class PricingService {
  constructor(
    private readonly store: PricingStoreAdapter,
    private readonly flags: PricingFlags = { usdApproved: false },
  ) {}

  async listActivePackages(
    currency: SupportedCurrency,
  ): Promise<ReadonlyArray<PricingPackageRecord>> {
    if (currency === "USD" && !this.flags.usdApproved) {
      return [];
    }
    const all = await this.store.listPackages();
    return all.filter(
      (pkg) => pkg.active && typeof pkg.pricesByCurrency[currency] === "number",
    );
  }

  async getPackageSnapshot(packageId: string): Promise<PricingPackageRecord | null> {
    if (!packageId.trim()) return null;
    return this.store.getPackageById(packageId);
  }

  /**
   * Resolves a trusted, immutable pricing snapshot for checkout order creation.
   * Rejects inactive packages, unsupported currencies, and unapproved USD checkout.
   */
  async lockOrderSnapshot(
    packageId: string,
    currency: SupportedCurrency,
  ): Promise<
    | { readonly ok: true; readonly snapshot: LockedPricingSnapshot }
    | { readonly ok: false; readonly reason: "CURRENCY_NOT_APPROVED" | "PACKAGE_NOT_FOUND" | "PACKAGE_INACTIVE" | "PRICE_UNAVAILABLE" }
  > {
    if (currency === "USD" && !this.flags.usdApproved) {
      return { ok: false, reason: "CURRENCY_NOT_APPROVED" };
    }
    const pkg = await this.getPackageSnapshot(packageId);
    if (!pkg) {
      return { ok: false, reason: "PACKAGE_NOT_FOUND" };
    }
    if (!pkg.active) {
      return { ok: false, reason: "PACKAGE_INACTIVE" };
    }
    const amountMinor = pkg.pricesByCurrency[currency];
    if (typeof amountMinor !== "number" || !Number.isInteger(amountMinor) || amountMinor <= 0) {
      return { ok: false, reason: "PRICE_UNAVAILABLE" };
    }
    return {
      ok: true,
      snapshot: {
        packageId: pkg.packageId,
        packageVersion: pkg.version,
        kind: pkg.kind,
        currency,
        amountMinor,
        creditsGranted: pkg.creditsGranted,
        ...(pkg.planTier !== undefined ? { planTier: pkg.planTier } : {}),
        nameEn: pkg.nameEn,
        nameAm: pkg.nameAm,
      },
    };
  }
}
