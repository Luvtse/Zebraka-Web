/**
 * Authoritative Firestore collection names aligned with Master Blueprint Section 10.
 * Kept centralized so Cloud Functions, security rules, and Admin Web stay consistent.
 */
export const COLLECTIONS = {
  users: "users",
  userSettings: "userSettings",
  dreams: "dreams",
  stories: "stories",
  scenesSubcollection: "scenes",
  creditWallets: "creditWallets",
  creditTransactions: "creditTransactions",
  subscriptions: "subscriptions",
  entitlements: "entitlements",
  pricingPackages: "pricingPackages",
  paymentOrders: "paymentOrders",
  paymentTransactions: "paymentTransactions",
  paymentWebhookEvents: "paymentWebhookEvents",
  generationRecords: "generationRecords",
  promptVersions: "promptVersions",
  referralCodes: "referralCodes",
  referralEvents: "referralEvents",
  contentReports: "contentReports",
  adminUsers: "adminUsers",
  adminRoles: "adminRoles",
  adminAuditLogs: "adminAuditLogs",
  systemSettings: "systemSettings",
  analyticsEvents: "analyticsEvents",
} as const;
