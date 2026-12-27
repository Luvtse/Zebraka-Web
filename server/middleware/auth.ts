import {
  ADMIN_ROLES,
  type AdminPermission,
  type AdminRole,
  type AdminUserRecord,
} from "@zebraka/contracts";
import type { NextFunction, Request, Response } from "express";
import { getAdminAuth, getAdminDb, isIamPermissionError } from "../firebaseAdmin";
import { hasAnyPermission, hasPermission, resolveEffectivePermissions } from "../rbac";
import { createRequestId, fail } from "../zebraka/shared/envelope";
import { COLLECTIONS } from "../zebraka/shared/collections";

export interface AuthenticatedStaffContext {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoUrl: string | null;
  adminRecord: AdminUserRecord;
  effectivePermissions: AdminPermission[];
}

export interface DecodedTokenContext {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoUrl: string | null;
}

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      decodedUser?: DecodedTokenContext;
      staff?: AuthenticatedStaffContext;
    }
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.header("authorization") ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function parseAdminRoles(raw: unknown): AdminRole[] {
  if (!Array.isArray(raw)) return [];
  const valid = new Set<string>(ADMIN_ROLES);
  return raw.filter((item): item is AdminRole => typeof item === "string" && valid.has(item));
}

export async function verifyStaffToken(req: Request, res: Response, next: NextFunction): Promise<void> {
  const reqId = req.requestId ?? createRequestId();
  req.requestId = reqId;

  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json(fail("UNAUTHENTICATED", "Missing Bearer ID token.", reqId));
    return;
  }

  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    req.decodedUser = {
      uid: decoded.uid,
      email: typeof decoded.email === "string" ? decoded.email : null,
      emailVerified: decoded.email_verified === true,
      displayName: typeof decoded.name === "string" ? decoded.name : null,
      photoUrl: typeof decoded.picture === "string" ? decoded.picture : null,
    };
    next();
  } catch {
    res.status(401).json(fail("UNAUTHENTICATED", "Invalid or expired Firebase ID token.", reqId));
  }
}

export async function loadActiveAdminUser(uid: string): Promise<{
  status: "found" | "missing" | "inactive" | "iam_required";
  record?: AdminUserRecord;
  effectivePermissions?: AdminPermission[];
  errorMessage?: string;
}> {
  try {
    const db = getAdminDb();
    const snap = await db.collection(COLLECTIONS.adminUsers).doc(uid).get();
    if (!snap.exists) {
      return { status: "missing" };
    }
    const data = snap.data() ?? {};
    const roles = parseAdminRoles(data.roles);
    const explicitPermissions = Array.isArray(data.permissions)
      ? (data.permissions as AdminPermission[])
      : [];
    const active = data.active === true;

    const record: AdminUserRecord = {
      adminId: uid,
      email: typeof data.email === "string" ? data.email : "",
      roles,
      permissions: explicitPermissions,
      active,
      updatedAt:
        typeof data.updatedAt === "string"
          ? data.updatedAt
          : data.updatedAt && typeof data.updatedAt.toDate === "function"
            ? data.updatedAt.toDate().toISOString()
            : "",
    };

    if (!active || roles.length === 0) {
      return { status: "inactive", record };
    }

    const effectivePermissions = resolveEffectivePermissions(roles, explicitPermissions);
    return { status: "found", record, effectivePermissions };
  } catch (err) {
    if (isIamPermissionError(err)) {
      return {
        status: "iam_required",
        errorMessage:
          err instanceof Error
            ? err.message
            : "Backend service account does not have Firestore access yet.",
      };
    }
    throw err;
  }
}

export async function requireStaffSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await verifyStaffToken(req, res, async () => {
    const reqId = req.requestId ?? createRequestId();
    const user = req.decodedUser;
    if (!user) {
      res.status(401).json(fail("UNAUTHENTICATED", "Authentication required.", reqId));
      return;
    }

    try {
      const lookup = await loadActiveAdminUser(user.uid);
      if (lookup.status === "iam_required") {
        res
          .status(503)
          .json(
            fail(
              "PERMISSION_DENIED",
              "Server Firestore access is awaiting IAM configuration on the Firebase project.",
              reqId,
              { setupState: "iam_required" },
            ),
          );
        return;
      }
      if (lookup.status === "missing" || lookup.status === "inactive" || !lookup.record) {
        res
          .status(403)
          .json(
            fail(
              "PERMISSION_DENIED",
              "This account does not have an active Zebraka Control Center staff role.",
              reqId,
              { setupState: lookup.status === "inactive" ? "inactive" : "not_authorized" },
            ),
          );
        return;
      }

      req.staff = {
        ...user,
        adminRecord: lookup.record,
        effectivePermissions: lookup.effectivePermissions ?? [],
      };
      next();
    } catch (err) {
      res
        .status(500)
        .json(
          fail(
            "INTERNAL_ERROR",
            err instanceof Error ? err.message : "Failed to verify staff permissions.",
            reqId,
          ),
        );
    }
  });
}

export function requirePermission(permission: AdminPermission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const reqId = req.requestId ?? createRequestId();
    if (!req.staff) {
      res.status(401).json(fail("UNAUTHENTICATED", "Staff session required.", reqId));
      return;
    }
    if (!hasPermission(req.staff.effectivePermissions, permission)) {
      res
        .status(403)
        .json(
          fail(
            "PERMISSION_DENIED",
            `Missing required permission: ${permission}`,
            reqId,
            { requiredPermission: permission },
          ),
        );
      return;
    }
    next();
  };
}

export function requireAnyPermission(permissions: ReadonlyArray<AdminPermission>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const reqId = req.requestId ?? createRequestId();
    if (!req.staff) {
      res.status(401).json(fail("UNAUTHENTICATED", "Staff session required.", reqId));
      return;
    }
    if (!hasAnyPermission(req.staff.effectivePermissions, permissions)) {
      res
        .status(403)
        .json(
          fail(
            "PERMISSION_DENIED",
            `Missing one of required permissions: ${permissions.join(", ")}`,
            reqId,
          ),
        );
      return;
    }
    next();
  };
}
