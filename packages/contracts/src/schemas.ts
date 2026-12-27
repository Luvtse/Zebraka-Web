import type {
  AccountStatus,
  AdminPermission,
  AdminRole,
  ChoiceAction,
  CreditTransactionType,
  DreamMood,
  PaymentOrderStatus,
  PaymentProvider,
  PlanTier,
  StoryStatus,
  SupportedCurrency,
  SupportedLanguage,
  ZebrakaErrorCode,
} from "./enums";

export interface ApiError {
  readonly code: ZebrakaErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, string>>;
}

export interface ApiResponse<T> {
  readonly success: boolean;
  readonly data: T | null;
  readonly error: ApiError | null;
  readonly timestamp: string;
  readonly requestId: string;
}

export interface StoryChoiceContract {
  readonly text: string;
  readonly next_action: ChoiceAction;
}

/**
 * Compatible with the existing 4-field Android JSON payload and extended with
 * optional story_id, scene_number, and is_final_scene fields.
 */
export interface StorySceneContract {
  readonly story_id?: string;
  readonly scene_number?: number;
  readonly scene_title: string;
  readonly scene_description: string;
  readonly mood: DreamMood;
  readonly choices: ReadonlyArray<StoryChoiceContract>;
  readonly is_final_scene?: boolean;
}

export interface UserRecord {
  readonly uid: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly countryCode: string | null;
  readonly preferredLanguage: SupportedLanguage;
  readonly accountStatus: AccountStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UserSettingsRecord {
  readonly userId: string;
  readonly interfaceLanguage: SupportedLanguage;
  readonly outputLanguageOverride: SupportedLanguage | null;
  readonly privacyDefault: "private";
  readonly updatedAt: string;
}

export interface DreamRecord {
  readonly dreamId: string;
  readonly userId: string;
  readonly originalText: string;
  readonly detectedLanguage: SupportedLanguage;
  readonly privacy: "private";
  readonly createdAt: string;
}

export interface StoryRecord {
  readonly storyId: string;
  readonly userId: string;
  readonly dreamId: string;
  readonly inputLanguage: SupportedLanguage;
  readonly outputLanguage: SupportedLanguage;
  readonly status: StoryStatus;
  readonly sceneCount: number;
  readonly maxScenes: number;
  readonly createdAt: string;
  readonly completedAt?: string;
}

export interface SceneRecord {
  readonly sceneId: string;
  readonly storyId: string;
  readonly sceneNumber: number;
  readonly sceneTitle: string;
  readonly sceneDescription: string;
  readonly mood: DreamMood;
  readonly choices: ReadonlyArray<StoryChoiceContract>;
  readonly isFinalScene: boolean;
  readonly selectedChoiceText?: string;
  readonly selectedAction?: ChoiceAction;
  readonly createdAt: string;
}

export interface EntitlementConfig {
  readonly planTier: PlanTier;
  readonly monthlyStoryGenerations: number;
  readonly scenesPerStory: number;
  readonly watermarkFreeSharing: boolean;
  readonly premiumThemesEnabled: boolean;
  readonly advancedStoryStylesEnabled: boolean;
  readonly extendedHistoryEnabled: boolean;
}

export const DEFAULT_ENTITLEMENT_CONFIGS: Readonly<Record<PlanTier, EntitlementConfig>> = {
  free: {
    planTier: "free",
    monthlyStoryGenerations: 3,
    scenesPerStory: 3,
    watermarkFreeSharing: false,
    premiumThemesEnabled: false,
    advancedStoryStylesEnabled: false,
    extendedHistoryEnabled: false,
  },
  premium: {
    planTier: "premium",
    monthlyStoryGenerations: 30,
    scenesPerStory: 5,
    watermarkFreeSharing: true,
    premiumThemesEnabled: true,
    advancedStoryStylesEnabled: true,
    extendedHistoryEnabled: true,
  },
};

export type CreditPool = "membership_allowance" | "purchased_credits";

export interface WalletRecord {
  readonly userId: string;
  readonly planTier: PlanTier;
  readonly availableCredits: number;
  readonly membershipAllowanceRemaining: number;
  readonly membershipAllowanceLimit: number;
  readonly purchasedCreditsAvailable: number;
  readonly reservedCredits: number;
  readonly membershipPeriodEndsAt?: string | null;
  readonly updatedAt: string;
}

export interface CreditTransactionRecord {
  readonly transactionId: string;
  readonly userId: string;
  readonly transactionType: CreditTransactionType;
  readonly creditPool: CreditPool;
  readonly amount: number;
  readonly referenceType: string;
  readonly referenceId: string;
  readonly idempotencyKey: string;
  readonly status: "pending" | "committed" | "released" | "reversed";
  readonly reason?: string;
  readonly actorId?: string;
  readonly createdAt: string;
}

export interface PricingPackageRecord {
  readonly packageId: string;
  readonly version: number;
  readonly active: boolean;
  readonly kind: "credit_pack" | "membership";
  readonly nameEn: string;
  readonly nameAm: string;
  readonly creditsGranted: number;
  readonly planTier?: PlanTier;
  readonly pricesByCurrency: Readonly<Partial<Record<SupportedCurrency, number>>>;
  readonly updatedAt: string;
}

export interface PaymentOrderRecord {
  readonly orderId: string;
  readonly userId: string;
  readonly packageId: string;
  readonly packageVersion: number;
  readonly provider: PaymentProvider;
  readonly merchantReference: string;
  readonly amountMinor: number;
  readonly currency: SupportedCurrency;
  readonly status: PaymentOrderStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GenerationRecord {
  readonly generationId: string;
  readonly userId: string;
  readonly storyId: string;
  readonly sceneNumber: number;
  readonly modelName: string;
  readonly promptVersionId: string;
  readonly inputLanguage: SupportedLanguage;
  readonly outputLanguage: SupportedLanguage;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly retries: number;
  readonly durationMs: number;
  readonly estimatedCostUsd: number;
  readonly creditsConsumed: number;
  readonly planTier: PlanTier;
  readonly status: "succeeded" | "failed";
  readonly createdAt: string;
}

export interface PromptVersionRecord {
  readonly promptId: string;
  readonly language: SupportedLanguage;
  readonly version: string;
  readonly status: "draft" | "approved" | "archived";
  readonly systemInstruction: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export interface ContentReportRecord {
  readonly reportId: string;
  readonly reporterUserId: string;
  readonly storyId: string;
  readonly reason: string;
  readonly status: "open" | "in_review" | "resolved" | "dismissed";
  readonly reviewedBy?: string;
  readonly resolutionNote?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminUserRecord {
  readonly adminId: string;
  readonly email: string;
  readonly roles: ReadonlyArray<AdminRole>;
  readonly permissions: ReadonlyArray<AdminPermission>;
  readonly active: boolean;
  readonly updatedAt: string;
}

export interface AdminAuditLogRecord {
  readonly auditId: string;
  readonly actorAdminId: string;
  readonly permissionUsed: AdminPermission;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly reason?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
  readonly createdAt: string;
}

export interface AnalyticsEventRecord {
  readonly eventId: string;
  readonly name: string;
  readonly userId?: string;
  readonly countryCode?: string;
  readonly language?: SupportedLanguage;
  readonly planTier?: PlanTier;
  readonly properties?: Readonly<Record<string, string | number | boolean>>;
  readonly createdAt: string;
}
