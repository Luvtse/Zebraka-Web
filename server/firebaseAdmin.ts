import { getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import fs from "node:fs";
import path from "node:path";

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
}

let cachedConfig: FirebaseAppletConfig | null = null;

export function loadFirebaseAppletConfig(): FirebaseAppletConfig {
  if (cachedConfig) return cachedConfig;

  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  if (!fs.existsSync(configPath)) {
    throw new Error("Missing firebase-applet-config.json in workspace root.");
  }
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as FirebaseAppletConfig;
  if (!raw.projectId) {
    throw new Error("firebase-applet-config.json is missing projectId.");
  }
  cachedConfig = raw;
  return raw;
}

export function getFirebaseAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  const config = loadFirebaseAppletConfig();
  // Application Default Credentials only — never commit or load a service account key file.
  return initializeApp({
    projectId: config.projectId,
    ...(config.storageBucket ? { storageBucket: config.storageBucket } : {}),
  });
}

export function getAdminAuth(): Auth {
  return getAuth(getFirebaseAdminApp());
}

let cachedDb: Firestore | null = null;

export function getAdminDb(): Firestore {
  if (cachedDb) return cachedDb;
  const app = getFirebaseAdminApp();
  const config = loadFirebaseAppletConfig();
  const databaseId = config.firestoreDatabaseId?.trim();

  // CRITICAL: Connect explicitly to the named Android Firestore database — never (default).
  if (databaseId && databaseId !== "(default)") {
    cachedDb = getFirestore(app, databaseId);
  } else {
    cachedDb = getFirestore(app);
  }
  return cachedDb;
}

/**
 * Detects Google Cloud / gRPC IAM permission denials so the API can report
 * an accurate setup message instead of falsely showing empty data.
 */
export function isIamPermissionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const maybe = err as { code?: number | string; message?: string; details?: string };
  if (maybe.code === 7 || maybe.code === "permission-denied" || maybe.code === "PERMISSION_DENIED") {
    return true;
  }
  const msg = `${maybe.message ?? ""} ${maybe.details ?? ""}`.toLowerCase();
  return (
    msg.includes("permission_denied") ||
    msg.includes("missing or insufficient permissions") ||
    msg.includes("insufficient authentication scopes") ||
    msg.includes("caller does not have permission") ||
    msg.includes("could not load the default credentials")
  );
}
