import type {
  ChoiceAction,
  SupportedCurrency,
  SupportedLanguage,
} from "./enums";
import type {
  CreditTransactionRecord,
  EntitlementConfig,
  PaymentOrderRecord,
  StorySceneContract,
  UserRecord,
  WalletRecord,
} from "./schemas";

/**
 * Logical backend operation contracts aligned with Master Blueprint Section 11.
 */

export interface BootstrapUserRequest {
  readonly preferredLanguage?: SupportedLanguage;
  readonly countryCode?: string;
}

export interface UpdateProfileRequest {
  readonly displayName?: string;
  readonly preferredLanguage?: SupportedLanguage;
  readonly countryCode?: string;
}

export interface CreateStoryRequest {
  readonly dreamText: string;
  readonly outputLanguageOverride?: SupportedLanguage | null;
  readonly idempotencyKey: string;
}

export interface CreateStoryResponse {
  readonly storyId: string;
  readonly detectedLanguage: SupportedLanguage;
  readonly outputLanguage: SupportedLanguage;
  readonly maxScenes: number;
  readonly scene: StorySceneContract;
}

export interface GenerateNextSceneRequest {
  readonly storyId: string;
  readonly previousSceneTitle: string;
  readonly selectedChoiceText: string;
  readonly selectedAction: ChoiceAction;
  readonly nextSceneNumber: number;
  readonly idempotencyKey: string;
}

export interface GenerateNextSceneResponse {
  readonly storyId: string;
  readonly sceneNumber: number;
  readonly isFinalScene: boolean;
  readonly scene: StorySceneContract;
}

export interface AuthorizeGenerationRequest {
  readonly storyId?: string;
  readonly idempotencyKey: string;
}

export interface AuthorizeGenerationResponse {
  readonly allowed: boolean;
  readonly reservationId: string | null;
  readonly entitlement: EntitlementConfig;
  readonly remainingMonthlyGenerations: number;
}

export interface CreatePaymentOrderRequest {
  readonly packageId: string;
  readonly currency: SupportedCurrency;
  readonly idempotencyKey: string;
}

export interface InitializeCheckoutResponse {
  readonly order: PaymentOrderRecord;
  readonly checkoutUrl: string;
}

export interface IdentityContractSummary {
  readonly profile: UserRecord;
  readonly wallet: WalletRecord;
  readonly recentTransactions: ReadonlyArray<CreditTransactionRecord>;
}
