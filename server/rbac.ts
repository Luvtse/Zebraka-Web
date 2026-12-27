import {
  ADMIN_PERMISSIONS,
  type AdminPermission,
  type AdminRole,
} from "@zebraka/contracts";

/**
 * Canonical role-to-permission matrix matching Zebraka Master Blueprint Section 9.
 * Enforced on every trusted server API route; client mirrors this only for UI visibility.
 */
export const ROLE_PERMISSION_MATRIX: Readonly<Record<AdminRole, ReadonlyArray<AdminPermission>>> = {
  SUPER_ADMIN: [...ADMIN_PERMISSIONS],
  ADMIN: [
    "users.read",
    "users.suspend",
    "payments.read",
    "payments.verify",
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
    "audit_logs.read",
  ],
  FINANCE_ADMIN: [
    "users.read",
    "payments.read",
    "payments.verify",
    "payments.refund",
    "credits.read",
    "credits.adjust",
    "pricing.read",
    "pricing.write",
    "analytics.read",
    "audit_logs.read",
  ],
  CONTENT_MODERATOR: [
    "users.read",
    "moderation.read",
    "moderation.action",
    "languages.read",
    "analytics.read",
  ],
  ANALYST: [
    "users.read",
    "payments.read",
    "credits.read",
    "pricing.read",
    "ai_usage.read",
    "languages.read",
    "analytics.read",
    "audit_logs.read",
  ],
};

export const ROLE_DESCRIPTIONS: Readonly<Record<AdminRole, string>> = {
  SUPER_ADMIN: "Full platform, financial, configuration, and staff role control.",
  ADMIN: "General operations across users, pricing, AI usage, languages, and moderation.",
  FINANCE_ADMIN: "Payments verification, refunds, ledger adjustments, and pricing.",
  CONTENT_MODERATOR: "Content report queue, moderation actions, and language review.",
  ANALYST: "Read-only access to business analytics, usage metrics, and audit logs.",
};

export function resolveEffectivePermissions(
  roles: ReadonlyArray<AdminRole>,
  explicitPermissions: ReadonlyArray<AdminPermission> = [],
): AdminPermission[] {
  const validSet = new Set<string>(ADMIN_PERMISSIONS);
  const resolved = new Set<AdminPermission>();

  for (const role of roles) {
    const rolePerms = ROLE_PERMISSION_MATRIX[role];
    if (rolePerms) {
      for (const perm of rolePerms) {
        resolved.add(perm);
      }
    }
  }

  for (const perm of explicitPermissions) {
    if (validSet.has(perm)) {
      resolved.add(perm);
    }
  }

  return Array.from(resolved).sort();
}

export function hasPermission(
  permissions: ReadonlyArray<AdminPermission>,
  required: AdminPermission,
): boolean {
  return permissions.includes(required);
}

export function hasAnyPermission(
  permissions: ReadonlyArray<AdminPermission>,
  required: ReadonlyArray<AdminPermission>,
): boolean {
  return required.some((perm) => permissions.includes(perm));
}
