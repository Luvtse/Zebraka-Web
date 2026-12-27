export const CONTRACT_SCHEMA_VERSION = "1.0.0" as const;

export const DREAM_MOODS = ["eerie", "joyful", "absurd", "tense", "calm"] as const;
export type DreamMood = (typeof DREAM_MOODS)[number];

export const CHOICE_ACTIONS = ["continue", "rewrite", "explore"] as const;
export type ChoiceAction = (typeof CHOICE_ACTIONS)[number];

export const SUPPORTED_LANGUAGES = ["en", "am"] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const STORY_STATUSES = ["in_progress", "completed", "deleted"] as const;
export type StoryStatus = (typeof STORY_STATUSES)[number];

export const PLAN_TIERS = ["free", "premium"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const ACCOUNT_STATUSES = [
  "active",
  "suspended",
  "pending_deletion",
  "deleted",
] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const APP_ENVIRONMENTS = ["development", "staging", "production"] as const;
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

export const CREDIT_TRANSACTION_TYPES = [
  "FREE_ALLOCATION",
  "PURCHASE",
  "RESERVATION",
  "GENERATION_DEDUCTION",
  "REFUND",
  "ADMIN_ADJUSTMENT",
  "EXPIRATION",
] as const;
export type CreditTransactionType = (typeof CREDIT_TRANSACTION_TYPES)[number];

export const PAYMENT_ORDER_STATUSES = [
  "created",
  "pending",
  "succeeded",
  "failed",
  "expired",
  "refunded",
] as const;
export type PaymentOrderStatus = (typeof PAYMENT_ORDER_STATUSES)[number];

export const PAYMENT_PROVIDERS = ["chapa"] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const SUPPORTED_CURRENCIES = ["ETB", "USD"] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const ADMIN_ROLES = [
  "SUPER_ADMIN",
  "ADMIN",
  "FINANCE_ADMIN",
  "CONTENT_MODERATOR",
  "ANALYST",
] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  "users.read",
  "users.suspend",
  "payments.read",
  "payments.verify",
  "payments.refund",
  "credits.read",
  "credits.adjust",
  "pricing.read",
  "pricing.write",
  "ai_usage.read",
  "languages.read",
  "languages.write",
  "moderation.read",
  "moderation.action",
  "analytics.read",
  "settings.read",
  "settings.write",
  "admin_roles.manage",
  "audit_logs.read",
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export const ZEBRAKA_ERROR_CODES = [
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "INSUFFICIENT_CREDITS",
  "FREE_LIMIT_REACHED",
  "PAYMENT_PENDING",
  "PAYMENT_FAILED",
  "INVALID_PAYMENT",
  "GENERATION_FAILED",
  "LANGUAGE_UNSUPPORTED",
  "RATE_LIMITED",
  "RESOURCE_NOT_FOUND",
  "VALIDATION_ERROR",
  "INTERNAL_ERROR",
] as const;
export type ZebrakaErrorCode = (typeof ZEBRAKA_ERROR_CODES)[number];
