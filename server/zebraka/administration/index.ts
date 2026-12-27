import type {
  AdminAuditLogRecord,
  AdminPermission,
  AdminUserRecord,
} from "@zebraka/contracts";
import { COLLECTIONS } from "../shared/collections";

export const ADMINISTRATION_COLLECTIONS = [
  COLLECTIONS.adminUsers,
  COLLECTIONS.adminRoles,
  COLLECTIONS.adminAuditLogs,
  COLLECTIONS.systemSettings,
] as const;

export interface AdministrationModuleContract {
  requirePermission(adminUid: string, permission: AdminPermission): Promise<AdminUserRecord>;
  appendAuditLog(
    entry: Omit<AdminAuditLogRecord, "auditId" | "createdAt">,
  ): Promise<AdminAuditLogRecord>;
  listAuditLogs(limit?: number): Promise<ReadonlyArray<AdminAuditLogRecord>>;
}
