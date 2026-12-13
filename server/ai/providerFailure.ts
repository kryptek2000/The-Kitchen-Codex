/**
 * The Kitchen Codex — sanitized provider failure contract (ASA-02).
 *
 * One stable description of a provider failure that is safe to carry from the
 * desktop bridge through the server registry to the application. It never holds
 * a raw upstream body, prompt, token, account identifier or secret-bearing URL.
 *
 * The domain code describes WHAT failed (and therefore which remedy is truthful);
 * the transport code remains the existing `ProviderErrorCode` so fallback
 * decisions and existing consumers keep working.
 */

import { ProviderOperationError, classifyProviderError, type ProviderErrorCode } from "./providerErrors.js";

/** Where in the execution lifecycle the failure happened. */
export type ProviderFailureStage =
  | "selection"
  | "credential"
  | "discovery"
  | "preflight"
  | "dispatch"
  | "transport"
  | "response";

/** Condition-specific cause, independent of the coarse transport code. */
export type ProviderDomainCode =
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

/**
 * Whether a provider accepted work. `not_started` is provable before dispatch;
 * `verified` means the provider returned a completed result; `uncertain` means
 * submission may have happened but completion cannot be proven.
 */
export type ProviderCompletionState = "not_started" | "verified" | "uncertain" | "failed";

/** The single truthful next action for the user. */
export type ProviderGuidance =
  | "none"
  | "connect"
  | "reconnect"
  | "review_access"
  | "choose_model"
  | "fix_request"
  | "check_service"
  | "retry_later"
  | "manage_usage"
  | "cancelled";

/** A sanitized, serializable provider failure. */
export interface ProviderFailure {
  readonly stage: ProviderFailureStage;
  readonly domainCode: ProviderDomainCode;
  /** Coarse transport category retained for existing fallback consumers. */
  readonly code: ProviderErrorCode;
  readonly providerId?: string;
  readonly model?: string;
  readonly status?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly submitted: boolean;
  readonly completion: ProviderCompletionState;
  readonly guidance: ProviderGuidance;
  /** Fixed, user-safe guidance. Never an upstream body. */
  readonly message: string;
}

/** Maps a domain cause to the one remedy that is actually supported by evidence. */
export function guidanceForDomain(domainCode: ProviderDomainCode): ProviderGuidance {
  switch (domainCode) {
    case "ACCOUNT_MISSING":
      return "connect";
    case "CREDENTIAL_MISSING":
      return "connect";
    case "AUTHORIZATION_EXPIRED":
    case "AUTHORIZATION_REJECTED":
      return "reconnect";
    case "SCOPE_REJECTED":
    case "ELIGIBILITY_DENIED":
      return "review_access";
    case "MODEL_UNSUPPORTED":
      return "choose_model";
    case "REQUEST_INVALID":
      return "fix_request";
    case "POLICY_CONFLICT":
      return "choose_model";
    case "TEMPORARY_UNAVAILABLE":
    case "NETWORK":
    case "TIMEOUT":
      return "check_service";
    case "RATE_LIMITED":
      return "retry_later";
    case "QUOTA_EXHAUSTED":
      return "manage_usage";
    case "CANCELLED":
      return "cancelled";
    case "INVALID_RESPONSE":
    case "SUBMISSION_UNCERTAIN":
    case "UNKNOWN":
    default:
      return "retry_later";
  }
}

/** Fixed user-facing text per domain cause. No provider prose is interpolated. */
export function messageForDomain(
  domainCode: ProviderDomainCode,
  stage: ProviderFailureStage,
): string {
  switch (domainCode) {
    case "ACCOUNT_MISSING":
      return "No provider account is connected. Connect the account in AI Studio and try again.";
    case "CREDENTIAL_MISSING":
      return "No provider credential is configured for the selected source. Add or reconnect it in AI Studio and try again.";
    case "AUTHORIZATION_EXPIRED":
      return "The provider authorization expired and could not be renewed automatically. Reconnect the account in AI Studio.";
    case "AUTHORIZATION_REJECTED":
      return "The provider rejected the saved authorization. Shiso could not authenticate; reconnect the account in AI Studio.";
    case "SCOPE_REJECTED":
      return "The connected account has not granted the access this request needs. Review the account's plan access in AI Studio.";
    case "ELIGIBILITY_DENIED":
      return "This account or workspace is not eligible for the requested provider operation. Review account access in AI Studio.";
    case "MODEL_UNSUPPORTED":
      return "The selected model is not available to this account or cannot perform this operation. Choose a compatible model in AI Studio.";
    case "REQUEST_INVALID":
      return "The provider rejected the request as invalid. Choose a compatible model or review the request in AI Studio.";
    case "POLICY_CONFLICT":
      return "An operator-managed provider policy is active and overrides the saved preference. Review the managed assignment in AI Studio.";
    case "TEMPORARY_UNAVAILABLE":
      return stage === "discovery"
        ? "The provider's model catalog could not be checked right now. This does not prove the account is disconnected. Try again shortly."
        : "The provider returned a service error and is temporarily unavailable. Try again shortly.";
    case "RATE_LIMITED":
      return "The provider is rate limiting requests right now. Wait a moment and try again.";
    case "QUOTA_EXHAUSTED":
      return "The provider reported a quota or plan-usage limit. Review usage with the provider; this was not inferred from a generic rate limit.";
    case "INVALID_RESPONSE":
      return "The provider returned a response that could not be validated. Nothing was accepted. Try again or choose another model.";
    case "CANCELLED":
      return "The request was cancelled.";
    case "TIMEOUT":
      return "The provider took too long to answer. The request may have been received; it was not replayed automatically.";
    case "NETWORK":
      return "The provider could not be reached. The request may have been received; it was not replayed automatically.";
    case "SUBMISSION_UNCERTAIN":
      return "The provider submission may have been received, but completion could not be verified. It was not replayed automatically.";
    case "UNKNOWN":
    default:
      return "The provider could not complete this request. No automatic retry was attempted.";
  }
}

/** Default stage for a coarse transport code when the adapter did not supply one. */
export function defaultStageForCode(code: ProviderErrorCode): ProviderFailureStage {
  switch (code) {
    case "AUTH":
      return "credential";
    case "UNSUPPORTED_CAPABILITY":
      return "selection";
    case "NETWORK":
    case "TIMEOUT":
    case "CANCELLED":
      return "transport";
    case "INVALID_RESPONSE":
      return "response";
    default:
      return "dispatch";
  }
}

/** Default domain cause for a coarse transport code (conservative). */
export function defaultDomainForCode(code: ProviderErrorCode): ProviderDomainCode {
  switch (code) {
    case "AUTH":
      return "AUTHORIZATION_REJECTED";
    case "QUOTA":
      return "QUOTA_EXHAUSTED";
    case "RATE_LIMIT":
      return "RATE_LIMITED";
    case "UNAVAILABLE":
      return "TEMPORARY_UNAVAILABLE";
    case "NETWORK":
      return "NETWORK";
    case "TIMEOUT":
      return "TIMEOUT";
    case "CANCELLED":
      return "CANCELLED";
    case "UNSUPPORTED_CAPABILITY":
      return "MODEL_UNSUPPORTED";
    case "INVALID_RESPONSE":
      return "INVALID_RESPONSE";
    case "BLOCKED":
      return "INVALID_RESPONSE";
    case "ORG_VERIFICATION_REQUIRED":
      return "ELIGIBILITY_DENIED";
    case "NO_IMAGE":
      return "INVALID_RESPONSE";
    case "PROVIDER_ERROR":
    default:
      return "UNKNOWN";
  }
}

/** Builds a failure from an already-known domain cause. */
export function createProviderFailure(input: {
  stage: ProviderFailureStage;
  domainCode: ProviderDomainCode;
  code: ProviderErrorCode;
  providerId?: string;
  model?: string;
  status?: number;
  retryable?: boolean;
  retryAfterMs?: number;
  submitted?: boolean;
  completion?: ProviderCompletionState;
}): ProviderFailure {
  const guidance = guidanceForDomain(input.domainCode);
  const submitted =
    input.submitted ??
    (input.stage === "selection" || input.stage === "credential" || input.stage === "preflight"
      ? false
      : input.completion !== "not_started");
  const completion =
    input.completion ??
    (submitted ? (input.domainCode === "TIMEOUT" || input.domainCode === "NETWORK" ? "uncertain" : "failed") : "not_started");
  const retryable =
    input.retryable ??
    (input.domainCode === "RATE_LIMITED" ||
      input.domainCode === "TEMPORARY_UNAVAILABLE" ||
      (input.domainCode === "UNKNOWN" && (input.status === 502 || input.status === 503)));
  return {
    stage: input.stage,
    domainCode: input.domainCode,
    code: input.code,
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(typeof input.status === "number" ? { status: input.status } : {}),
    retryable,
    ...(typeof input.retryAfterMs === "number" ? { retryAfterMs: input.retryAfterMs } : {}),
    submitted,
    completion,
    guidance,
    message: messageForDomain(input.domainCode, input.stage),
  };
}

/**
 * Converts any provider error into the sanitized failure contract. Domain
 * evidence supplied by an adapter (bridge/desktop) wins over heuristics.
 */
export function providerFailureFromError(
  error: unknown,
  context: { providerId?: string; model?: string } = {},
): ProviderFailure {
  if (error instanceof ProviderOperationError) {
    let domainCode = (error.domainCode as ProviderDomainCode | undefined) ?? defaultDomainForCode(error.code);
    let stage = (error.stage as ProviderFailureStage | undefined) ?? defaultStageForCode(error.code);

    // Improve coarse classifications only where the status is direct evidence.
    if (error.code === "AUTH" && !error.domainCode) {
      domainCode = "AUTHORIZATION_REJECTED";
    }
    if (error.code === "UNSUPPORTED_CAPABILITY" && !error.domainCode) {
      domainCode = "MODEL_UNSUPPORTED";
    }
    if (!error.domainCode) {
      if (error.status === 429 && error.code === "QUOTA") domainCode = "QUOTA_EXHAUSTED";
      else if (error.status === 429) domainCode = "RATE_LIMITED";
      else if (error.status === 400 || error.status === 422) {
        domainCode = "REQUEST_INVALID";
        stage = "response";
      } else if (error.status === 401) domainCode = "AUTHORIZATION_REJECTED";
      else if (error.status === 403) domainCode = "ELIGIBILITY_DENIED";
      else if (error.status === 502 || error.status === 503) domainCode = "TEMPORARY_UNAVAILABLE";
      else if (error.status === 504) {
        domainCode = "TIMEOUT";
        stage = "transport";
      }
    }

    const terminal =
      error.terminal === true ||
      domainCode === "REQUEST_INVALID" ||
      domainCode === "MODEL_UNSUPPORTED" ||
      domainCode === "POLICY_CONFLICT";

    return createProviderFailure({
      stage,
      domainCode,
      code: error.code,
      ...(error.providerId ?? context.providerId ? { providerId: error.providerId ?? context.providerId } : {}),
      ...(error.model ?? context.model ? { model: error.model ?? context.model } : {}),
      ...(typeof error.status === "number" ? { status: error.status } : {}),
      ...(typeof error.retryable === "boolean" ? { retryable: error.retryable && !terminal } : {}),
      ...(typeof error.retryAfterMs === "number" ? { retryAfterMs: error.retryAfterMs } : {}),
      ...(typeof error.submitted === "boolean" ? { submitted: error.submitted } : {}),
      ...(error.completion ? { completion: error.completion } : {}),
    });
  }

  const code = classifyProviderError(error);
  const err = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
  const status = typeof err["status"] === "number"
    ? err["status"]
    : typeof err["code"] === "number"
      ? err["code"]
      : undefined;
  let domainCode = defaultDomainForCode(code);
  const stage = defaultStageForCode(code);
  if (status === 400 || status === 422) domainCode = "REQUEST_INVALID";
  else if (status === 401) domainCode = "AUTHORIZATION_REJECTED";
  else if (status === 403) domainCode = "ELIGIBILITY_DENIED";
  else if (status === 429) {
    domainCode = /insufficient_quota|quota|billing|credit/i.test(
      `${String(err["code"] ?? "")} ${String(err["message"] ?? "")}`,
    )
      ? "QUOTA_EXHAUSTED"
      : "RATE_LIMITED";
  } else if (status === 502 || status === 503) domainCode = "TEMPORARY_UNAVAILABLE";
  else if (status === 504) domainCode = "TIMEOUT";

  return createProviderFailure({
    stage,
    domainCode,
    code,
    ...(context.providerId ? { providerId: context.providerId } : {}),
    ...(context.model ? { model: context.model } : {}),
    ...(typeof status === "number" ? { status } : {}),
  });
}

/**
 * True only when a failure is positively safe to retry under the remaining
 * budget. A generic provider error or an ambiguous submission is never enough.
 */
export function isSafeToRetry(failure: ProviderFailure): boolean {
  if (failure.completion === "uncertain" || failure.completion === "verified") return false;
  if (failure.domainCode === "RATE_LIMITED" || failure.domainCode === "TEMPORARY_UNAVAILABLE") {
    return failure.submitted === false || failure.completion === "failed";
  }
  if (failure.domainCode === "UNKNOWN") {
    return failure.status === 502 || failure.status === 503;
  }
  return false;
}
