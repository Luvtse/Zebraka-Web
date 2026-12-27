import type { ApiResponse, ZebrakaErrorCode } from "@zebraka/contracts";
import { auth } from "./firebase";

export class ApiClientError extends Error {
  readonly code: ZebrakaErrorCode | "NETWORK_ERROR";
  readonly status: number;
  readonly details?: Readonly<Record<string, string>>;

  constructor(
    message: string,
    code: ZebrakaErrorCode | "NETWORK_ERROR",
    status: number,
    details?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = "ApiClientError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

async function getIdTokenOrThrow(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiClientError("Please sign in to continue.", "UNAUTHENTICATED", 401);
  }
  return user.getIdToken();
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  requireAuth = true,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type") && options.body) {
    headers.set("Content-Type", "application/json");
  }
  if (requireAuth) {
    const token = await getIdTokenOrThrow();
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...options,
      headers,
    });
  } catch (err) {
    throw new ApiClientError(
      err instanceof Error ? err.message : "Network request failed.",
      "NETWORK_ERROR",
      0,
    );
  }

  let payload: ApiResponse<T>;
  try {
    payload = (await response.json()) as ApiResponse<T>;
  } catch {
    throw new ApiClientError(
      `Unexpected server response (HTTP ${response.status}).`,
      "INTERNAL_ERROR",
      response.status,
    );
  }

  if (!response.ok || !payload.success || payload.data === null) {
    throw new ApiClientError(
      payload.error?.message ?? `Request failed (HTTP ${response.status}).`,
      payload.error?.code ?? "INTERNAL_ERROR",
      response.status,
      payload.error?.details,
    );
  }

  return payload.data;
}

export function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).length > 0) {
      usp.set(k, String(v));
    }
  }
  const qs = usp.toString();
  return qs ? `?${qs}` : "";
}
