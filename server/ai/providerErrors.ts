/**
 * The Kitchen Codex — normalized provider error taxonomy (v0.7 Phase 1A).
 *
 * A small, stable set of provider error categories so that:
 *   - user-facing layers never receive secret-bearing raw provider errors,
 *   - fallback decisions can key on a normalized `code`,
 *   - diagnostics stay sanitized.
 *
 * Provider-specific raw exceptions are preserved internally as a NON-ENUMERABLE
 * `cause` so they never serialize into diagnostics, settings, logs, or the UI.
 */

import { redactSecrets } from "../providerDiagnostics.js";

export type StructuredResponseFailure = 'output_truncated' | 'refusal' | 'tool_call_only' | 'content_parts_unsupported' | 'empty_response' | 'schema_mismatch' | 'malformed_json';

/** Normalized provider error categories. */
export type ProviderErrorCode =
  | "AUTH"
  | "QUOTA"
  | "RATE_LIMIT"
  | "UNAVAILABLE"
  | "NETWORK"
  | "TIMEOUT"
  | "CANCELLED"
  | "UNSUPPORTED_CAPABILITY"
  | "INVALID_RESPONSE"
  | "PROVIDER_ERROR"
  | "NO_IMAGE"
  | "BLOCKED"
  /** P2: the provider account/organization must complete verification first. */
  | "ORG_VERIFICATION_REQUIRED";

/** Errors that are eligible for automatic fallback to the next capable candidate. */
export const FALLBACK_ELIGIBLE_ERROR_CODES: ReadonlySet<ProviderErrorCode> = new Set([
  "QUOTA",
  "RATE_LIMIT",
  "UNAVAILABLE",
  "TIMEOUT",
  "INVALID_RESPONSE",
  "PROVIDER_ERROR",
]);

/** Failure lifecycle stage (ASA-02); kept as strings here to avoid a type cycle. */
export type ProviderErrorStage =
  | "selection"
  | "credential"
  | "discovery"
  | "preflight"
  | "dispatch"
  | "transport"
  | "response";

/** Condition-specific cause (ASA-02); a coarse `code` may cover several causes. */
export type ProviderErrorDomain =
  | "ACCOUNT_MISSING"
  | "CREDENTIAL_MISSING"
  | "AUTHORIZATION_EXPIRED"
  | "AUTHORIZATION_REJECTED"
  | "SCOPE_REJECTED"
  | "ELIGIBILITY_DENIED"
  | "MODEL_UNSUPPORTED"
  | "REQUEST_INVALID"
  | "POLICY_CONFLICT"
  | "TEMPORARY_UNAVAILABLE"
  | "RATE_LIMITED"
  | "QUOTA_EXHAUSTED"
  | "INVALID_RESPONSE"
  | "CANCELLED"
  | "TIMEOUT"
  | "NETWORK"
  | "SUBMISSION_UNCERTAIN"
  | "UNKNOWN";

export type ProviderCompletionState = "not_started" | "verified" | "uncertain" | "failed";

export interface ProviderErrorContext {
  responseFailure?: StructuredResponseFailure;
  providerId?: string;
  model?: string;
  status?: number;
  /** ASA-02: where the failure happened. */
  stage?: ProviderErrorStage;
  /** ASA-02: the specific cause behind the coarse code. */
  domainCode?: ProviderErrorDomain;
  /** ASA-02: evidence-based retryability (never inferred from a generic code alone). */
  retryable?: boolean;
  retryAfterMs?: number;
  /** ASA-02: whether a provider submission is known to have happened. */
  submitted?: boolean;
  completion?: ProviderCompletionState;
  /**
   * ASA-02: terminal failures must never advance to another provider/model.
   * Set for request-validation, policy and eligibility failures.
   */
  terminal?: boolean;
}

/** A sanitized, serializable diagnostic describing a failed provider attempt. */
export interface ProviderDiagnostic {
  code?: ProviderErrorCode;
  providerId?: string;
  model?: string;
  status?: number;
  /** ASA-02: sanitized lifecycle metadata. */
  stage?: ProviderErrorStage;
  domainCode?: ProviderErrorDomain;
  retryable?: boolean;
  retryAfterMs?: number;
  submitted?: boolean;
  completion?: ProviderCompletionState;
  /** Sanitized (secrets redacted) human-readable detail. */
  message?: string;
}

/**
 * A typed provider error. `code` drives fallback/messaging; `providerId`/`model`
 * identify the attempt; `status` is a best-effort HTTP-ish status when known.
 * The raw provider exception is attached as a NON-ENUMERABLE `cause` so it is
 * preserved for internal debugging but never serialized.
 */
export class ProviderOperationError extends Error {
  readonly code: ProviderErrorCode;
  readonly responseFailure?: StructuredResponseFailure;
  readonly providerId?: string;
  readonly model?: string;
  readonly status?: number;
  readonly stage?: ProviderErrorStage;
  readonly domainCode?: ProviderErrorDomain;
  readonly retryable?: boolean;
  readonly retryAfterMs?: number;
  readonly submitted?: boolean;
  readonly completion?: ProviderCompletionState;
  readonly terminal?: boolean;
  private readonly rawCause?: unknown;

  constructor(code: ProviderErrorCode, message: string, ctx: ProviderErrorContext = {}, cause?: unknown) {
    super(message || code);
    this.name = "ProviderOperationError";
    this.code = code;
    if (ctx.responseFailure) this.responseFailure = ctx.responseFailure;
    if (ctx.providerId) this.providerId = ctx.providerId;
    if (ctx.model) this.model = ctx.model;
    if (typeof ctx.status === "number") this.status = ctx.status;
    if (ctx.stage) this.stage = ctx.stage;
    if (ctx.domainCode) this.domainCode = ctx.domainCode;
    if (typeof ctx.retryable === "boolean") this.retryable = ctx.retryable;
    if (typeof ctx.retryAfterMs === "number") this.retryAfterMs = ctx.retryAfterMs;
    if (typeof ctx.submitted === "boolean") this.submitted = ctx.submitted;
    if (ctx.completion) this.completion = ctx.completion;
    if (ctx.terminal === true) this.terminal = true;
    if (cause !== undefined) {
      // DEFENSE-IN-DEPTH (BYOK-5F): store the internal cause as a genuinely
      // NON-ENUMERABLE own property so `Object.keys`, JSON serialization, object
      // spread, and normal inspection cannot reveal it. The PRIMARY protection is
      // upstream: callers must never retain secret-bearing raw provider text.
      Object.defineProperty(this, "rawCause", {
        value: cause,
        enumerable: false,
        writable: false,
        configurable: false,
      });
    }
  }

  get cause(): unknown | undefined {
    return this.rawCause;
  }
}

/** A caller-initiated abort is terminal and must never be treated as timeout/fallback. */
export function callerCancellationError(ctx: ProviderErrorContext = {}, cause?: unknown): ProviderOperationError {
  return new ProviderOperationError("CANCELLED", "The provider request was cancelled by its caller.", ctx, cause);
}

/** Throws a typed terminal cancellation before dispatch when the owner has aborted. */
export function throwIfCallerCancelled(signal?: AbortSignal, ctx: ProviderErrorContext = {}): void {
  if (signal?.aborted) throw callerCancellationError(ctx);
}

/** Preserves caller cancellation separately from the provider's own request deadline. */
export function throwIfProviderRequestAborted(
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
  ctx: ProviderErrorContext = {},
): void {
  if (callerSignal?.aborted) throw callerCancellationError(ctx);
  if (timeoutSignal.aborted) throw new ProviderOperationError("TIMEOUT", "The provider request timed out.", ctx);
}

/** Extracts a best-effort numeric status/code from a raw error. */
function numericStatus(err: Record<string, unknown>): number | undefined {
  const s = err["status"];
  if (typeof s === "number") return s;
  const c = err["code"];
  if (typeof c === "number") return c;
  return undefined;
}

/** Conservative HTTP/abort/auth classification of a raw error (provider-agnostic). */
export function classifyProviderError(error: unknown): ProviderErrorCode {
  if (error instanceof ProviderOperationError) return error.code;

  const err = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
  const name = typeof err["name"] === "string" ? err["name"] : "";
  const message = typeof err["message"] === "string" ? err["message"] : String(error ?? "");
  const status = numericStatus(err);
  const cause = typeof err["cause"] === "object" && err["cause"] !== null
    ? err["cause"] as Record<string, unknown>
    : {};
  const transportText = `${String(err["code"] ?? "")} ${String(cause["code"] ?? "")} ${message}`;

  // Timeout / aborted request.
  if (name === "AbortError" || /timeout|timed out|aborted/i.test(message)) return "TIMEOUT";

  // Network/DNS failures are kept as a bounded category. Raw causes are not
  // retained in the normalized error or returned to callers.
  if (/\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EPIPE)\b|fetch failed|network error|socket hang up|dns/i.test(transportText)) {
    return "NETWORK";
  }

  // Auth-like signals.
  if (status === 401 || status === 403) return "AUTH";
  if (/unauthorized|forbidden|invalid api key|api key.*invalid|permission|denied|not authorized/i.test(message)) {
    return "AUTH";
  }

  // Insufficient balance / credit exhaustion (DeepSeek 402, OpenAI-style 402).
  if (status === 402) return "QUOTA";

  // Transient provider capacity/overload is availability, even when the
  // upstream text also says "exhausted". Keep it out of QUOTA.
  if (/capacity|overloaded|provider overloaded/i.test(message)) return "UNAVAILABLE";

  // Quota / rate limiting. A generic 429 is a rate limit; only explicit
  // quota/exhaustion/credit evidence may claim QUOTA.
  if (status === 429) {
    const quotaEvidence = `${String(err["code"] ?? "")} ${message}`;
    return /\b(insufficient_quota|quota|billing|credit)\b/i.test(quotaEvidence)
      ? "QUOTA"
      : "RATE_LIMIT";
  }
  if (/quota|rate.?limit|too many requests|429|exhausted|billing|credit|insufficient_quota|spend.?limit|usage.?limit/i.test(message)) {
    return /cart|could|frequently|try again soon/i.test(message) ? "RATE_LIMIT" : "QUOTA";
  }

  // Unavailable / gateway-style ("not available" is the known Gemini message).
  if (status === 503 || status === 502 || /\bunavailable\b|\bnot available\b|service unavailable|down|maintenance|capacity|overloaded|provider overloaded/i.test(message)) {
    return "UNAVAILABLE";
  }

  // Invalid response (malformed/empty parse).
  if (/empty response|invalid json|malformed|could not parse|not valid json/i.test(message)) {
    return "INVALID_RESPONSE";
  }

  // Safety/blocked signals (conservative safety net for provider-exception text;
  // the Gemini image provider also inspects the RESPONSE itself for these).
  if (/\bblocked\b|blockreason|safety|prohibited content|cannot help with that|cannot generate|not able to (help|generate)|filtered|recitation/i.test(message)) {
    return "BLOCKED";
  }

  return "PROVIDER_ERROR";
}

/** Sanitizes a message for diagnostics (secrets redacted). */
function safeMessage(error: unknown): string {
  if (error instanceof Error) {
    const m = String(error.message ?? "");
    return m ? redactSecrets(m.slice(0, 300)) : "";
  }
  if (typeof error === "string") return redactSecrets(error.slice(0, 300));
  return "";
}

/**
 * Normalizes any raw provider error into a `ProviderOperationError`. Preserves an
 * already-normalized error verbatim when present.
 */
export function normalizeProviderError(
  error: unknown,
  ctx: ProviderErrorContext = {}
): ProviderOperationError {
  if (error instanceof ProviderOperationError) {
    // Enrich with context if it was previously missing.
    if (!error.providerId && ctx.providerId) {
      return new ProviderOperationError(
        error.code,
        error.message,
        {
          ...ctx,
          model: error.model ?? ctx.model,
          responseFailure: error.responseFailure,
          ...(typeof error.status === "number" ? { status: error.status } : {}),
          ...(error.stage ? { stage: error.stage } : {}),
          ...(error.domainCode ? { domainCode: error.domainCode } : {}),
          ...(typeof error.retryable === "boolean" ? { retryable: error.retryable } : {}),
          ...(typeof error.retryAfterMs === "number" ? { retryAfterMs: error.retryAfterMs } : {}),
          ...(typeof error.submitted === "boolean" ? { submitted: error.submitted } : {}),
          ...(error.completion ? { completion: error.completion } : {}),
          ...(error.terminal ? { terminal: true } : {}),
        },
        error,
      );
    }
    return error;
  }

  const code = classifyProviderError(error);
  const errObj = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
  const status = numericStatus(errObj);
  const message = safeMessage(error) || code;

  const normalized = new ProviderOperationError(code, message, ctx, error);
  if (typeof status === "number") {
    Object.defineProperty(normalized, "status", { value: status, enumerable: true, writable: false });
  }
  return normalized;
}

/** Returns a sanitized, serializable diagnostic for a normalized error. */
export function toProviderDiagnostic(error: ProviderOperationError): ProviderDiagnostic {
  const diag: ProviderDiagnostic = { code: error.code };
  if (error.providerId) diag.providerId = error.providerId;
  if (error.model) diag.model = error.model;
  if (typeof error.status === "number") diag.status = error.status;
  if (error.stage) diag.stage = error.stage;
  if (error.domainCode) diag.domainCode = error.domainCode;
  if (typeof error.retryable === "boolean") diag.retryable = error.retryable;
  if (typeof error.retryAfterMs === "number") diag.retryAfterMs = error.retryAfterMs;
  if (typeof error.submitted === "boolean") diag.submitted = error.submitted;
  if (error.completion) diag.completion = error.completion;
  const message = safeMessage(error);
  if (message) diag.message = message;
  return diag;
}

/** True when a normalized error code permits automatic fallback. */
export function isFallbackEligible(code: ProviderErrorCode): boolean {
  return FALLBACK_ELIGIBLE_ERROR_CODES.has(code);
}
