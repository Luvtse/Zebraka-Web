import type { AdminAuditLogRecord, AdminPermission } from "@zebraka/contracts";
import crypto from "node:crypto";
import { getAdminDb } from "./firebaseAdmin";
import { COLLECTIONS } from "./zebraka/shared/collections";

export interface AppendAuditParams {
  actorAdminId: string;
  permissionUsed: AdminPermission;
  action: string;
  targetType: string;
  targetId: string;
  reason?: string;
  metadata?: Record<string, string | number | boolean>;
}

/**
 * Appends an immutable audit trail entry to `adminAuditLogs` via Firebase Admin SDK.
 * Never updates or deletes existing audit log entries.
 */
export async function appendAuditLog(params: AppendAuditParams): Promise<AdminAuditLogRecord> {
  const db = getAdminDb();
  const auditId = `aud_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  const createdAt = new Date().toISOString();

  const record: AdminAuditLogRecord = {
    auditId,
    actorAdminId: params.actorAdminId,
    permissionUsed: params.permissionUsed,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId,
    ...(params.reason ? { reason: params.reason } : {}),
    ...(params.metadata ? { metadata: params.metadata } : {}),
    createdAt,
  };

  await db.collection(COLLECTIONS.adminAuditLogs).doc(auditId).set(record);
  return record;
}
