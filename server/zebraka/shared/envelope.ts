import type { ApiResponse, ZebrakaErrorCode } from "@zebraka/contracts";

export class ZebrakaAppError extends Error {
  readonly code: ZebrakaErrorCode;
  readonly details?: Readonly<Record<string, string>>;

  constructor(
    code: ZebrakaErrorCode,
    message: string,
    details?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = "ZebrakaAppError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export function createRequestId(): string {
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function ok<T>(
  data: T,
  requestId: string = createRequestId(),
  timestamp: string = new Date().toISOString(),
): ApiResponse<T> {
  return {
    success: true,
    data,
    error: null,
    timestamp,
    requestId,
  };
}

export function fail<T = never>(
  code: ZebrakaErrorCode,
  message: string,
  requestId: string = createRequestId(),
  details?: Readonly<Record<string, string>>,
  timestamp: string = new Date().toISOString(),
): ApiResponse<T> {
  return {
    success: false,
    data: null,
    error: details !== undefined ? { code, message, details } : { code, message },
    timestamp,
    requestId,
  };
}
