import type { SupportedCurrency } from "@zebraka/contracts";
import { createHmac, timingSafeEqual } from "crypto";

export type ChapaMode = "sandbox" | "live";

export const CHAPA_DEFAULT_ENABLED_METHODS = ["telebirr", "cbe_birr"] as const;

export interface ChapaConfig {
  readonly mode: ChapaMode;
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly apiBaseUrl: string;
  readonly callbackUrl: string;
  readonly returnUrl: string;
  readonly usdEnabled: boolean;
  readonly internationalCardsEnabled: boolean;
  readonly paypalEnabled: boolean;
  readonly enabledMethods: ReadonlyArray<string>;
}

export interface ChapaInitializeRequest {
  readonly amountMinor: number;
  readonly currency: SupportedCurrency;
  readonly txRef: string;
  readonly email: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly title?: string;
  readonly description?: string;
  readonly callbackUrl?: string;
  readonly returnUrl?: string;
}

export interface ChapaInitializeResult {
  readonly checkoutUrl: string;
  readonly providerReference: string;
  readonly mode: ChapaMode;
}

export interface ChapaVerifyResult {
  readonly status: "success" | "failed" | "pending" | "cancelled" | "unknown";
  readonly txRef: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly providerReference: string | null;
  readonly paymentMethod: string | null;
  readonly mode: ChapaMode;
  readonly rawStatus: string;
}

export type ChapaResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code:
        | "CONFIG_MISSING"
        | "LIVE_MODE_BLOCKED"
        | "CURRENCY_NOT_APPROVED"
        | "NETWORK_ERROR"
        | "PROVIDER_REJECTED"
        | "INVALID_RESPONSE";
      readonly message: string;
    };

/**
 * Resolves Chapa server configuration exclusively from backend environment variables.
 * Never store or inject CHAPA_SECRET_KEY / CHAPA_WEBHOOK_SECRET in Android code.
 *
 * Defaults strictly to sandbox mode; refuses live mode unless CHAPA_LIVE_APPROVED=true
 * and a non-test secret key is supplied.
 */
export function resolveChapaConfig(
  env: Readonly<Record<string, string | undefined>>,
): ChapaConfig {
  const requestedMode = env.CHAPA_MODE?.trim().toLowerCase() === "live" ? "live" : "sandbox";
  const secretKey = (env.CHAPA_SECRET_KEY ?? "").trim();
  const webhookSecret = (env.CHAPA_WEBHOOK_SECRET ?? "").trim();
  const liveApproved = env.CHAPA_LIVE_APPROVED?.trim().toLowerCase() === "true";

  // Fail-closed: downgrade/block live mode unless explicitly approved
  const effectiveMode: ChapaMode =
    requestedMode === "live" && liveApproved && !secretKey.startsWith("CHASECK_TEST-")
      ? "live"
      : "sandbox";

  const rawMethods = env.CHAPA_ENABLED_METHODS?.trim();
  const enabledMethods = rawMethods
    ? rawMethods
        .split(",")
        .map((m) => m.trim().toLowerCase())
        .filter((m) => m.length > 0)
    : [...CHAPA_DEFAULT_ENABLED_METHODS];

  return {
    mode: effectiveMode,
    secretKey,
    webhookSecret,
    apiBaseUrl: (env.CHAPA_API_BASE_URL ?? "https://api.chapa.co/v1").replace(/\/+$/, ""),
    callbackUrl: (env.CHAPA_CALLBACK_URL ?? "").trim(),
    returnUrl: (env.CHAPA_RETURN_URL ?? "").trim(),
    usdEnabled: env.CHAPA_USD_ENABLED?.trim().toLowerCase() === "true",
    internationalCardsEnabled:
      env.CHAPA_INTERNATIONAL_CARDS_ENABLED?.trim().toLowerCase() === "true",
    paypalEnabled: env.CHAPA_PAYPAL_ENABLED?.trim().toLowerCase() === "true",
    enabledMethods,
  };
}

/**
 * Formats integer minor units (santim for ETB, cents for USD) to exact 2-decimal string
 * required by Chapa API without floating-point drift.
 */
export function formatMinorUnitsForChapa(amountMinor: number): string {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
    throw new Error("amountMinor must be a positive integer");
  }
  const major = Math.floor(amountMinor / 100);
  const minor = String(amountMinor % 100).padStart(2, "0");
  return `${major}.${minor}`;
}

/**
 * Parses Chapa decimal amount string/number into exact integer minor units.
 * Returns null if invalid or non-positive.
 */
export function parseChapaAmountToMinor(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value * 100);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return null;
    const [majorPart = "0", minorPart = ""] = trimmed.split(".");
    const major = Number(majorPart);
    const minor = Number(minorPart.padEnd(2, "0"));
    if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null;
    const total = major * 100 + minor;
    return total > 0 ? total : null;
  }
  return null;
}

/**
 * Verifies Chapa webhook authenticity using HMAC-SHA256 on the raw HTTP request body
 * compared via constant-time `timingSafeEqual`.
 *
 * Accepts `x-chapa-signature` or `chapa-signature` header value (hex-encoded digest).
 */
export function verifyChapaWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined | null,
  webhookSecret: string,
): boolean {
  if (!webhookSecret || !signatureHeader) return false;
  const providedHex = signatureHeader.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) return false;

  const expectedHex = createHmac("sha256", webhookSecret)
    .update(rawBody, "utf8")
    .digest("hex");

  const providedBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Real Chapa REST API provider adapter.
 * Uses only backend `fetch` and server-side Bearer secret key.
 */
export class ChapaPaymentAdapter {
  constructor(
    private readonly config: ChapaConfig,
    private readonly fetchFn: typeof fetch = globalThis.fetch,
  ) {}

  get mode(): ChapaMode {
    return this.config.mode;
  }

  get usdEnabled(): boolean {
    return this.config.usdEnabled;
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string | undefined | null): boolean {
    return verifyChapaWebhookSignature(rawBody, signatureHeader, this.config.webhookSecret);
  }

  async initializeTransaction(
    request: ChapaInitializeRequest,
  ): Promise<ChapaResult<ChapaInitializeResult>> {
    if (!this.config.secretKey) {
      return {
        ok: false,
        code: "CONFIG_MISSING",
        message: "CHAPA_SECRET_KEY is not configured in server environment.",
      };
    }
    if (request.currency === "USD" && !this.config.usdEnabled) {
      return {
        ok: false,
        code: "CURRENCY_NOT_APPROVED",
        message: "USD payments are disabled until merchant international approval is confirmed.",
      };
    }

    const callbackUrl = request.callbackUrl || this.config.callbackUrl;
    if (!callbackUrl) {
      return {
        ok: false,
        code: "CONFIG_MISSING",
        message: "CHAPA_CALLBACK_URL is not configured in server environment.",
      };
    }

    const payload: Record<string, string> = {
      amount: formatMinorUnitsForChapa(request.amountMinor),
      currency: request.currency,
      email: request.email,
      first_name: request.firstName,
      last_name: request.lastName,
      tx_ref: request.txRef,
      callback_url: callbackUrl,
    };
    const returnUrl = request.returnUrl || this.config.returnUrl;
    if (returnUrl) payload.return_url = returnUrl;
    if (request.title) payload["customization[title]"] = request.title.slice(0, 16);
    if (request.description) payload["customization[description]"] = request.description.slice(0, 80);

    let response: Response;
    try {
      response = await this.fetchFn(`${this.config.apiBaseUrl}/transaction/initialize`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      return {
        ok: false,
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Failed to reach Chapa initialize endpoint.",
      };
    }

    let json: Record<string, unknown>;
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        code: "INVALID_RESPONSE",
        message: "Chapa initialize endpoint returned invalid JSON.",
      };
    }

    const data = json.data as Record<string, unknown> | undefined;
    const checkoutUrl = typeof data?.checkout_url === "string" ? data.checkout_url.trim() : "";
    if (!response.ok || json.status !== "success" || !checkoutUrl.startsWith("https://")) {
      return {
        ok: false,
        code: "PROVIDER_REJECTED",
        message: typeof json.message === "string" ? json.message : "Chapa rejected transaction initialization.",
      };
    }

    return {
      ok: true,
      data: {
        checkoutUrl,
        providerReference:
          typeof data?.tx_ref === "string" && data.tx_ref.trim() ? data.tx_ref.trim() : request.txRef,
        mode: this.config.mode,
      },
    };
  }

  /**
   * Independent server-side transaction verification against Chapa.
   * Always call this after a verified webhook or return redirect before granting credits.
   */
  async verifyTransaction(txRef: string): Promise<ChapaResult<ChapaVerifyResult>> {
    if (!this.config.secretKey) {
      return {
        ok: false,
        code: "CONFIG_MISSING",
        message: "CHAPA_SECRET_KEY is not configured in server environment.",
      };
    }
    const cleanRef = txRef.trim();
    if (!cleanRef) {
      return {
        ok: false,
        code: "PROVIDER_REJECTED",
        message: "tx_ref is required for verification.",
      };
    }

    let response: Response;
    try {
      response = await this.fetchFn(
        `${this.config.apiBaseUrl}/transaction/verify/${encodeURIComponent(cleanRef)}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.config.secretKey}`,
          },
        },
      );
    } catch (err) {
      return {
        ok: false,
        code: "NETWORK_ERROR",
        message: err instanceof Error ? err.message : "Failed to reach Chapa verify endpoint.",
      };
    }

    let json: Record<string, unknown>;
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        code: "INVALID_RESPONSE",
        message: "Chapa verify endpoint returned invalid JSON.",
      };
    }

    const data = json.data as Record<string, unknown> | undefined;
    if (!response.ok || !data) {
      return {
        ok: false,
        code: "PROVIDER_REJECTED",
        message: typeof json.message === "string" ? json.message : "Chapa verification failed.",
      };
    }

    const parsedMinor = parseChapaAmountToMinor(data.amount);
    if (parsedMinor === null) {
      return {
        ok: false,
        code: "INVALID_RESPONSE",
        message: "Chapa verification returned an invalid amount.",
      };
    }

    const rawStatus = typeof data.status === "string" ? data.status.trim().toLowerCase() : "unknown";
    const status: ChapaVerifyResult["status"] =
      rawStatus === "success"
        ? "success"
        : rawStatus === "failed" || rawStatus === "failure"
          ? "failed"
          : rawStatus === "pending"
            ? "pending"
            : rawStatus === "cancelled" || rawStatus === "canceled"
              ? "cancelled"
              : "unknown";

    return {
      ok: true,
      data: {
        status,
        txRef: typeof data.tx_ref === "string" ? data.tx_ref.trim() : "",
        amountMinor: parsedMinor,
        currency: typeof data.currency === "string" ? data.currency.trim().toUpperCase() : "",
        providerReference:
          typeof data.reference === "string" && data.reference.trim()
            ? data.reference.trim()
            : null,
        paymentMethod:
          typeof data.method === "string" && data.method.trim() ? data.method.trim() : null,
        mode: this.config.mode,
        rawStatus,
      },
    };
  }
}
