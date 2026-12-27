import type { AppEnvironment } from "@zebraka/contracts";

export interface BackendEnvironmentConfig {
  readonly environment: AppEnvironment;
  readonly firebaseProjectId: string;
  readonly region: string;
  readonly enforceAppCheck: boolean;
  readonly usePaymentSandbox: boolean;
}

const DEFAULT_REGION = "europe-west1";

export function resolveBackendEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): BackendEnvironmentConfig {
  const rawEnv = env.ZEBRAKA_ENV?.trim().toLowerCase();
  const environment: AppEnvironment =
    rawEnv === "production"
      ? "production"
      : rawEnv === "staging"
        ? "staging"
        : "development";

  const firebaseProjectId = env.GCLOUD_PROJECT ?? env.FIREBASE_PROJECT_ID ?? "";
  const region = env.ZEBRAKA_REGION?.trim() || DEFAULT_REGION;

  return {
    environment,
    firebaseProjectId,
    region,
    enforceAppCheck: environment !== "development" || env.ENFORCE_APP_CHECK !== "false",
    usePaymentSandbox: environment !== "production",
  };
}
