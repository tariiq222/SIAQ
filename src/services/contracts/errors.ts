// Error taxonomy exposed by every mock endpoint and matched by the future
// real backend. Codes are stable identifiers; user-facing strings come from
// the i18n layer via error.code lookup.

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "SESSION_EXPIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "CONFLICT"
  | "IDENTITY_LIMIT_REACHED"
  | "IDENTITY_REQUIRED"
  | "INSUFFICIENT_CREDITS"
  | "FREE_DAILY_ONLY_NEW"
  | "EXPORT_DISABLED"
  | "SHARE_DISABLED"
  | "PAYMENT_FAILED"
  | "SUBSCRIPTION_EXPIRED"
  | "SUBSCRIPTION_REQUIRED"
  | "ACCOUNT_SUSPENDED"
  | "PENDING_DELETION"
  // Password-reset / email-verification tokens that are unknown, already
  // consumed, or past their expiry. The UI treats all three the same way:
  // send the user back to request a fresh link.
  | "TOKEN_INVALID"
  // Upload rejections. Surfaced by the identity source endpoints, which are
  // the only multipart routes in the contract.
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "RATE_LIMITED"
  | "SERVER"
  | "OFFLINE";

export class ApiError extends Error {
  code: ApiErrorCode;
  details?: unknown;
  fieldErrors?: Record<string, string>;
  constructor(
    code: ApiErrorCode,
    message: string,
    details?: unknown,
    fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.code = code;
    this.details = details;
    this.fieldErrors = fieldErrors;
  }
}
