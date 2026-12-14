/**
 * The Kitchen Codex — native ChatGPT plan bridge (SHISO-C1.5).
 *
 * The Electron main process owns the ChatGPT OAuth session. The browser never
 * receives a token. This module is the SERVER-SIDE client for the narrow
 * loopback bridge exposed by that trusted process:
 *
 *   Electron main  ── loopback + per-process bearer token ──>  local server
 *
 * SECURITY / TRUTH:
 *   - The bridge is configured ONLY by the desktop launcher through the two
 *     fixed environment variables below. They are absent in web deployments, so
 *     the provider is not registered there at all.
 *   - The URL is validated as a loopback HTTP endpoint. No caller-controlled
 *     endpoint, host, or port is accepted.
 *   - The token is never returned to the browser, logged, or placed in a
 *     catalog/status payload.
 *   - No API key is involved. This is ChatGPT plan usage (OAuth) only.
 *   - Model IDs are always the account's live, server-verified catalog. An
 *     arbitrary client-supplied model ID is never executable.
 *   - A disconnected/expired/entitled-out account resolves to NO execution. It
 *     never falls back to Gemini or another paid API provider.
 */

import { ProviderOperationError } from "./providerErrors.js";
import { providerFailureFromError } from "./providerFailure.js";
import type { AiResearchCitation, AiResearchResult } from "./types.js";

/** Fixed, non-general environment names written by the Electron main process. */
export const CHATGPT_PLAN_BRIDGE_URL_ENV = "TKC_CHATGPT_PLAN_BRIDGE_URL";
export const CHATGPT_PLAN_BRIDGE_TOKEN_ENV = "TKC_CHATGPT_PLAN_BRIDGE_TOKEN";

/** The exact provider id exposed in the server catalog. */
export const CHATGPT_PLAN_PROVIDER_ID = "chatgpt-plan";

/**
 * Mirrors `MAX_INSTRUCTIONS_CHARS` in `desktop/chatgpt/service.cjs`. The
 * parity and boundary are tested against the actual desktop validator. The
 * server preflights the native instruction field so an unexpected overflow is
 * a controlled no-dispatch failure instead of a rejected bridge request.
 */
export const CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS = 20_000;

const MAX_MODELS = 64;
const MAX_MODEL_ID_CHARS = 128;
const MAX_BRIDGE_RESPONSE_BYTES = 512 * 1024;
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const ACCOUNT_KEY_PATTERN = /^acct_[a-f0-9]{32}$/;
/** A successful catalog is execution authority for at most five minutes. */
export const CHATGPT_PLAN_CATALOG_AUTHORITY_MAX_AGE_MS = 5 * 60_000;

export interface ChatGptPlanBridgeConfig {
  readonly url: string;
  readonly token: string;
}

export interface ChatGptPlanModel {
  readonly id: string;
  readonly name: string;
}

interface ChatGptPlanCatalogCache {
  models: ChatGptPlanModel[];
  connected: boolean;
  planEnabled: boolean;
  activeAccountKey: string | null;
  /** Last SUCCESSFUL authoritative discovery. Zero when none has succeeded. */
  fetchedAt: number;
  lastSuccessAt: number;
  lastAttemptAt: number;
  /** Discovery state is separate from account state: a temporary failure is not disconnection. */
  discovery: "ok" | "failed" | "unknown";
  lastFailure?: ChatGptPlanCatalogFailure;
  /** Desktop-reported protection of the OAuth session. */
  persistence: "encrypted_desktop" | "session_memory" | "unavailable" | "unknown";
  /** Monotonic local generation; increments on an observed account change. */
  epoch: number;
}

export interface ChatGptPlanCatalogFailure {
  readonly stage: "discovery";
  readonly code: string;
  readonly domainCode: string;
  readonly status?: number;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;
  readonly at: number;
}

export interface ChatGptPlanRefreshResult {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly snapshot: ChatGptPlanConnectionSnapshot;
  readonly failure?: ChatGptPlanCatalogFailure;
}

let cache: ChatGptPlanCatalogCache = {
  models: [],
  connected: false,
  planEnabled: false,
  activeAccountKey: null,
  fetchedAt: 0,
  lastSuccessAt: 0,
  lastAttemptAt: 0,
  discovery: "unknown",
  persistence: "unknown",
  epoch: 0,
};

/** Coalesced, generation-aware discovery state, keyed by requested account. */
let inFlightRefresh = new Map<string, Promise<ChatGptPlanRefreshResult>>();
let refreshSequence = 0;
let committedSequence = 0;


/**
 * Reads the two fixed env names and validates the loopback origin. Returns null
 * for absent, malformed, or non-loopback configuration. This is deliberately
 * synchronous and network-free so registry construction stays deterministic.
 */
export function getChatGptPlanBridgeConfig(): ChatGptPlanBridgeConfig | null {
  // Desktop-only authority. A hosted/web deployment that happens to define the
  // bridge env names still cannot register the native provider.
  if (String(process.env?.TKC_DESKTOP_RUNTIME || "") !== "1") return null;
  const rawUrl = typeof process.env?.[CHATGPT_PLAN_BRIDGE_URL_ENV] === "string"
    ? process.env[CHATGPT_PLAN_BRIDGE_URL_ENV]!.trim()
    : "";
  const token = typeof process.env?.[CHATGPT_PLAN_BRIDGE_TOKEN_ENV] === "string"
    ? process.env[CHATGPT_PLAN_BRIDGE_TOKEN_ENV]!.trim()
    : "";
  if (!rawUrl || !token) return null;
  if (token.length < 32 || token.length > 256) return null;
  if (/[\s\x00-\x1f\x7f]/.test(token)) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  if (parsed.hostname !== "127.0.0.1") return null;
  if (!parsed.port || !/^\d{2,5}$/.test(parsed.port)) return null;
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
  return { url: parsed.origin, token };
}

/** True when this deployment is the native desktop app with the ChatGPT bridge. */
export function isChatGptPlanBridgeConfigured(): boolean {
  return getChatGptPlanBridgeConfig() !== null;
}

/** True only for the account-key shape the Electron service generates. */
export function isValidChatGptPlanAccountKey(value: unknown): value is string {
  return typeof value === "string" && ACCOUNT_KEY_PATTERN.test(value);
}

function sanitizeModels(raw: unknown): ChatGptPlanModel[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatGptPlanModel[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const value = row as { id?: unknown; name?: unknown };
    const id = typeof value.id === "string" ? value.id.trim() : "";
    if (!MODEL_ID_PATTERN.test(id) || id.length > MAX_MODEL_ID_CHARS) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const name = typeof value.name === "string" && value.name.trim()
      ? value.name.trim().slice(0, 160)
      : id;
    out.push({ id, name });
    if (out.length >= MAX_MODELS) break;
  }
  return out;
}

interface BridgeEnvelope {
  ok?: unknown;
  connected?: unknown;
  planEnabled?: unknown;
  activeAccountKey?: unknown;
  persistence?: unknown;
  models?: unknown;
  value?: unknown;
  error?: unknown;
}

function boundedRetryAfter(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < 0) return undefined;
  return Math.min(Math.floor(value), 24 * 60 * 60 * 1000);
}

function bridgeError(
  error: unknown,
  fallback: string,
  stage: "discovery" | "dispatch" = "dispatch",
): ProviderOperationError {
  const row = (typeof error === "object" && error !== null ? error : {}) as Record<string, unknown>;
  const code = typeof row.code === "string" ? row.code : "";
  const message = typeof row.message === "string" && row.message.trim()
    ? row.message.trim().slice(0, 400)
    : fallback;
  const status = typeof row.status === "number" ? row.status : undefined;
  const retryable = row.retryable === true;
  const retryAfterMs = boundedRetryAfter(row.retryAfterMs);
  const base = {
    providerId: CHATGPT_PLAN_PROVIDER_ID,
    stage,
    ...(typeof status === "number" ? { status } : {}),
    ...(typeof retryAfterMs === "number" ? { retryAfterMs } : {}),
    submitted: stage === "dispatch",
    ...(stage === "discovery" ? { completion: "not_started" as const } : {}),
  };
  switch (code) {
    case "CANCELLED":
      return new ProviderOperationError("CANCELLED", message, {
        ...base,
        domainCode: "CANCELLED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "TIMEOUT":
      return new ProviderOperationError("TIMEOUT", message, {
        ...base,
        domainCode: "TIMEOUT",
        retryable: false,
        completion: "uncertain",
      });
    case "SUBSCRIPTION_LIMIT":
      return new ProviderOperationError("QUOTA", message, {
        ...base,
        domainCode: "QUOTA_EXHAUSTED",
        retryable: false,
      });
    case "RATE_LIMITED":
      return new ProviderOperationError("RATE_LIMIT", message, {
        ...base,
        domainCode: "RATE_LIMITED",
        retryable: true,
      });
    case "USAGE_UNAVAILABLE":
      return new ProviderOperationError("UNAVAILABLE", message, {
        ...base,
        domainCode: "TEMPORARY_UNAVAILABLE",
        retryable: true,
      });
    case "NETWORK":
      return new ProviderOperationError("NETWORK", message, {
        ...base,
        domainCode: "NETWORK",
        retryable: false,
        completion: "uncertain",
      });
    case "REAUTH_REQUIRED":
    case "REFRESH_FAILED":
    case "AUTHENTICATION_FAILED":
    case "ACCESS_DENIED":
      return new ProviderOperationError("AUTH", message, {
        ...base,
        domainCode: "AUTHORIZATION_REJECTED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "NOT_CONNECTED":
      return new ProviderOperationError("AUTH", message, {
        ...base,
        domainCode: "ACCOUNT_MISSING",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "PLAN_DISABLED":
      return new ProviderOperationError("AUTH", message, {
        ...base,
        domainCode: "SCOPE_REJECTED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "NOT_ELIGIBLE":
      return new ProviderOperationError("AUTH", message, {
        ...base,
        domainCode: "ELIGIBILITY_DENIED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "UNSUPPORTED_MODEL":
      return new ProviderOperationError("UNSUPPORTED_CAPABILITY", message, {
        ...base,
        domainCode: "MODEL_UNSUPPORTED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "UNSUPPORTED_CAPABILITY":
      return new ProviderOperationError("UNSUPPORTED_CAPABILITY", message, {
        ...base,
        domainCode: "MODEL_UNSUPPORTED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "INVALID_REQUEST":
      return new ProviderOperationError("PROVIDER_ERROR", message, {
        ...base,
        domainCode: "REQUEST_INVALID",
        retryable: false,
        submitted: false,
        completion: "not_started",
        terminal: true,
      });
    case "INVALID_MODEL_CATALOG":
    case "NO_MODELS":
      return new ProviderOperationError("INVALID_RESPONSE", message, {
        ...base,
        domainCode: "INVALID_RESPONSE",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "STREAM_INCOMPLETE":
    case "RESPONSE_INCOMPLETE":
      return new ProviderOperationError("INVALID_RESPONSE", message, {
        ...base,
        domainCode: "INVALID_RESPONSE",
        retryable: false,
        completion: "uncertain",
      });
    case "DISABLED":
    case "SECURE_STORAGE_UNAVAILABLE":
    case "OPERATION_IN_PROGRESS":
      return new ProviderOperationError("UNAVAILABLE", message, {
        ...base,
        domainCode: "TEMPORARY_UNAVAILABLE",
        retryable: false,
        submitted: false,
        completion: "not_started",
      });
    case "RESPONSE_FAILED":
      return new ProviderOperationError("PROVIDER_ERROR", message, {
        ...base,
        domainCode:
          status === 400 || status === 422
            ? "REQUEST_INVALID"
            : status === 429
              ? "RATE_LIMITED"
              : status === 200 || status === 204
                ? "INVALID_RESPONSE"
                : typeof status === "number" && status >= 500
                  ? "TEMPORARY_UNAVAILABLE"
                  : "UNKNOWN",
        retryable: retryable || status === 429 || status === 502 || status === 503,
        ...(status === 400 || status === 422 ? { terminal: true } : {}),
      });
    default:
      return new ProviderOperationError("PROVIDER_ERROR", message, {
        ...base,
        domainCode: "UNKNOWN",
        retryable,
      });
  }
}

async function readBoundedJson(res: Response): Promise<BridgeEnvelope> {
  const declared = Number(res.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_BRIDGE_RESPONSE_BYTES) {
    throw new ProviderOperationError("INVALID_RESPONSE", "The ChatGPT plan bridge response was too large.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
    });
  }
  const text = await res.text();
  if (text.length > MAX_BRIDGE_RESPONSE_BYTES) {
    throw new ProviderOperationError("INVALID_RESPONSE", "The ChatGPT plan bridge response was too large.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
    });
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as BridgeEnvelope) : {};
  } catch {
    throw new ProviderOperationError("INVALID_RESPONSE", "The ChatGPT plan bridge returned unreadable data.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
    });
  }
}

async function bridgeRequest(
  path: string,
  init: {
    method: "GET" | "POST";
    body?: unknown;
    timeoutMs?: number;
    signal?: AbortSignal;
    stage?: "discovery" | "dispatch";
  },
): Promise<BridgeEnvelope> {
  const stage = init.stage ?? "dispatch";
  const config = getChatGptPlanBridgeConfig();
  if (!config) {
    throw new ProviderOperationError("UNAVAILABLE", "The ChatGPT plan bridge is not configured.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage,
      domainCode: "TEMPORARY_UNAVAILABLE",
      retryable: false,
      submitted: false,
      completion: "not_started",
    });
  }
  const timeout = AbortSignal.timeout(init.timeoutMs ?? 130_000);
  const signal = init.signal
    ? (typeof AbortSignal.any === "function" ? AbortSignal.any([init.signal, timeout]) : init.signal)
    : timeout;
  let res: Response;
  try {
    res = await fetch(`${config.url}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${config.token}`,
        Accept: "application/json",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal,
    });
  } catch (error) {
    if (init.signal?.aborted) {
      throw new ProviderOperationError("CANCELLED", "The ChatGPT plan request was cancelled.", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        stage,
        domainCode: "CANCELLED",
        retryable: false,
        submitted: stage === "dispatch",
        completion: stage === "dispatch" ? "uncertain" : "not_started",
      });
    }
    if (error && (error as { name?: string }).name === "TimeoutError") {
      throw new ProviderOperationError("TIMEOUT", "The ChatGPT plan bridge timed out.", {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        stage,
        domainCode: "TIMEOUT",
        retryable: false,
        submitted: stage === "dispatch",
        completion: stage === "dispatch" ? "uncertain" : "not_started",
      });
    }
    throw new ProviderOperationError("NETWORK", "The ChatGPT plan bridge could not be reached.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage,
      domainCode: "NETWORK",
      retryable: false,
      submitted: stage === "dispatch",
      completion: stage === "dispatch" ? "uncertain" : "not_started",
    });
  }
  let payload: BridgeEnvelope;
  try {
    payload = await readBoundedJson(res);
  } catch (error) {
    if (error instanceof ProviderOperationError) throw error;
    throw new ProviderOperationError("INVALID_RESPONSE", "The ChatGPT plan bridge returned unreadable data.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage,
      domainCode: "INVALID_RESPONSE",
      retryable: false,
      submitted: stage === "dispatch",
      completion: stage === "dispatch" ? "uncertain" : "not_started",
    });
  }
  if (payload.ok !== true) {
    throw bridgeError(payload.error, "The ChatGPT plan request did not succeed.", stage);
  }
  return payload;
}

function waitForRefreshResult(
  promise: Promise<ChatGptPlanRefreshResult>,
  signal?: AbortSignal,
): Promise<ChatGptPlanRefreshResult> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.resolve({ ok: false, configured: true, snapshot: getChatGptPlanConnectionSnapshot() });
  }
  // Stop only THIS waiter on cancellation. The shared request continues for
  // every other authorized waiter.
  return new Promise<ChatGptPlanRefreshResult>((resolve) => {
    let settled = false;
    const finish = (value: ChatGptPlanRefreshResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = () => finish({ ok: false, configured: true, snapshot: getChatGptPlanConnectionSnapshot() });
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(finish, () => finish({ ok: false, configured: true, snapshot: getChatGptPlanConnectionSnapshot() }));
  });
}

/**
 * Refreshes the bounded catalog/connection truth from the bridge. Safe to call
 * from the provider catalog route: it never throws and never spends provider
 * usage.
 *
 * Truth rules:
 *   - a SUCCESSFUL authoritative response may declare disconnection (empty
 *     models) — that is not a discovery failure;
 *   - a FAILED discovery leaves the last-known catalog available for DISPLAY but
 *     clears execution authority and records the failure stage;
 *   - `force` bypasses the freshness window, so a temporary negative result can
 *     never block an explicit recovery attempt;
 *   - concurrent callers share one bounded request; one waiter's cancellation
 *     does not invalidate the shared refresh or another account's authority.
 */
export async function refreshChatGptPlanCatalog(options: {
  maxAgeMs?: number;
  force?: boolean;
  signal?: AbortSignal;
  accountKey?: string;
} = {}): Promise<ChatGptPlanRefreshResult> {
  const maxAgeMs = options.maxAgeMs;
  const force = options.force === true;
  const requestedAccountKey = isValidChatGptPlanAccountKey(options.accountKey)
    ? options.accountKey
    : undefined;
  const coalesceKey = requestedAccountKey ?? "*";
  if (
    !force &&
    typeof maxAgeMs === "number" &&
    Number.isFinite(maxAgeMs) &&
    maxAgeMs >= 0 &&
    cache.discovery === "ok" &&
    cache.fetchedAt > 0 &&
    Date.now() - cache.fetchedAt <= maxAgeMs
  ) {
    return { ok: true, configured: isChatGptPlanBridgeConfigured(), snapshot: getChatGptPlanConnectionSnapshot() };
  }
  if (!isChatGptPlanBridgeConfigured()) {
    cache = {
      models: [],
      connected: false,
      planEnabled: false,
      activeAccountKey: null,
      fetchedAt: 0,
      lastSuccessAt: 0,
      lastAttemptAt: Date.now(),
      discovery: "unknown",
      persistence: "unknown",
      epoch: cache.epoch + 1,
    };
    return { ok: false, configured: false, snapshot: getChatGptPlanConnectionSnapshot() };
  }

  if (inFlightRefresh.has(coalesceKey)) {
    if (options.signal?.aborted) {
      return { ok: false, configured: true, snapshot: getChatGptPlanConnectionSnapshot() };
    }
    // Coalesce: the shared request is never aborted by an individual waiter.
    return waitForRefreshResult(inFlightRefresh.get(coalesceKey)!, options.signal);
  }

  const attempt = ++refreshSequence;
  const startedAt = Date.now();
  const promise = (async (): Promise<ChatGptPlanRefreshResult> => {
    try {
      const payload = await bridgeRequest(
        requestedAccountKey
          ? `/v1/models?accountKey=${encodeURIComponent(requestedAccountKey)}`
          : "/v1/models",
        {
          method: "GET",
          timeoutMs: 20_000,
          stage: "discovery",
        },
      );
      // Out-of-order protection: only the newest attempt may commit.
      if (attempt < committedSequence) {
        return { ok: false, configured: true, snapshot: getChatGptPlanConnectionSnapshot() };
      }
      committedSequence = attempt;

      const connected = payload.connected === true;
      const planEnabled = payload.planEnabled === true;
      const activeAccountKey = isValidChatGptPlanAccountKey(payload.activeAccountKey)
        ? payload.activeAccountKey
        : null;
      const persistence =
        payload.persistence === "encrypted_desktop" ||
        payload.persistence === "session_memory" ||
        payload.persistence === "unavailable"
          ? payload.persistence
          : "unknown";
      const accountChanged =
        cache.activeAccountKey !== null &&
        activeAccountKey !== null &&
        cache.activeAccountKey !== activeAccountKey;
      const now = Date.now();
      cache = {
        models: connected && planEnabled ? sanitizeModels(payload.models) : [],
        connected,
        planEnabled,
        activeAccountKey,
        fetchedAt: now,
        lastSuccessAt: now,
        lastAttemptAt: startedAt,
        discovery: "ok",
        persistence,
        epoch: accountChanged ? cache.epoch + 1 : cache.epoch,
      };
      return { ok: true, configured: true, snapshot: getChatGptPlanConnectionSnapshot() };
    } catch (error) {
      if (attempt < committedSequence) {
        return { ok: false, configured: true, snapshot: getChatGptPlanConnectionSnapshot() };
      }
      committedSequence = attempt;
      const failure = providerFailureFromError(error, { providerId: CHATGPT_PLAN_PROVIDER_ID });
      const catalogueFailure: ChatGptPlanCatalogFailure = {
        stage: "discovery",
        code: failure.code,
        domainCode: failure.domainCode,
        ...(typeof failure.status === "number" ? { status: failure.status } : {}),
        retryable: failure.retryable,
        ...(typeof failure.retryAfterMs === "number" ? { retryAfterMs: failure.retryAfterMs } : {}),
        at: Date.now(),
      };
      // Keep the last-known catalog for DISPLAY; clear execution authority by
      // marking discovery failed. `isChatGptPlanAvailable` requires discovery ok.
      cache = {
        ...cache,
        lastAttemptAt: startedAt,
        discovery: "failed",
        lastFailure: catalogueFailure,
      };
      return {
        ok: false,
        configured: true,
        snapshot: getChatGptPlanConnectionSnapshot(),
        failure: catalogueFailure,
      };
    } finally {
      if (inFlightRefresh.get(coalesceKey) === promise) inFlightRefresh.delete(coalesceKey);
    }
  })();
  inFlightRefresh.set(coalesceKey, promise);
  if (options.signal) {
    return waitForRefreshResult(promise, options.signal);
  }
  return promise;
}

/** The current models this account may execute. Empty when unavailable. */
export function chatGptPlanModelIds(): string[] {
  return cache.models.map((row) => row.id);
}

/** Non-secret display rows for the catalog. */
export function chatGptPlanModelRows(): ChatGptPlanModel[] {
  return cache.models.map((row) => ({ ...row }));
}

export interface ChatGptPlanConnectionSnapshot {
  readonly connected: boolean;
  readonly planEnabled: boolean;
  readonly activeAccountKey: string | null;
  /** Last SUCCESSFUL authoritative discovery (0 when none). */
  readonly fetchedAt: number;
  readonly lastSuccessAt: number;
  readonly lastAttemptAt: number;
  readonly discovery: "ok" | "failed" | "unknown";
  readonly failure?: ChatGptPlanCatalogFailure;
  /** Desktop-reported OAuth session protection. */
  readonly persistence: "encrypted_desktop" | "session_memory" | "unavailable" | "unknown";
  /** Monotonic local generation (account switches). */
  readonly epoch: number;
}

/** Read-only connection truth for status/catalog rows. */
export function getChatGptPlanConnectionSnapshot(): ChatGptPlanConnectionSnapshot {
  return {
    connected: cache.connected,
    planEnabled: cache.planEnabled,
    activeAccountKey: cache.activeAccountKey,
    fetchedAt: cache.fetchedAt,
    lastSuccessAt: cache.lastSuccessAt,
    lastAttemptAt: cache.lastAttemptAt,
    discovery: cache.discovery,
    ...(cache.lastFailure ? { failure: { ...cache.lastFailure } } : {}),
    persistence: cache.persistence,
    epoch: cache.epoch,
  };
}

/**
 * True only when the LAST discovery succeeded AND the bridge has a live,
 * plan-enabled account for this account key. A temporary discovery failure is
 * never execution authority, and stale catalog data is never authorization.
 */
export function isChatGptPlanAvailable(accountKey?: string): boolean {
  if (!isChatGptPlanBridgeConfigured()) return false;
  if (cache.discovery !== "ok") return false;
  if (!cache.connected || !cache.planEnabled) return false;
  if (cache.fetchedAt <= 0 || Date.now() - cache.fetchedAt > CHATGPT_PLAN_CATALOG_AUTHORITY_MAX_AGE_MS) return false;
  if (accountKey && cache.activeAccountKey !== accountKey) return false;
  return true;
}

/** Runs one bounded inference through the trusted Electron bridge. */
export async function inferWithChatGptPlan(options: {
  readonly accountKey?: string;
  readonly model: string;
  /** Flattened compatibility prompt. Ignored when `input` is supplied. */
  readonly prompt?: string;
  /** Trusted application instructions, sent through the native instruction channel. */
  readonly instructions?: string;
  /** Native user/assistant history, with the current user content last. */
  readonly input?: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<string> {
  if (
    typeof options.instructions === "string"
    && options.instructions.length > CHATGPT_PLAN_MAX_INSTRUCTIONS_CHARS
  ) {
    throw new ProviderOperationError(
      "PROVIDER_ERROR",
      "The SHISO instructions exceed the native ChatGPT transport limit. Nothing was sent.",
      {
        providerId: CHATGPT_PLAN_PROVIDER_ID,
        stage: "preflight",
        domainCode: "REQUEST_INVALID",
        retryable: false,
        submitted: false,
        completion: "not_started",
        terminal: true,
      },
    );
  }
  if (options.signal?.aborted) {
    throw new ProviderOperationError("CANCELLED", "The ChatGPT plan request was cancelled.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage: "dispatch",
      domainCode: "CANCELLED",
      retryable: false,
      submitted: false,
      completion: "not_started",
    });
  }
  const payload = await bridgeRequest("/v1/infer", {
    method: "POST",
    timeoutMs: options.timeoutMs ?? 130_000,
    signal: options.signal,
    stage: "dispatch",
    body: {
      ...(options.accountKey ? { accountKey: options.accountKey } : {}),
      model: options.model,
      ...(typeof options.instructions === "string" && options.instructions.trim()
        ? { instructions: options.instructions }
        : {}),
      input: options.input && options.input.length > 0
        ? options.input
        : [{ role: "user", content: options.prompt ?? "" }],
    },
  });
  const value = payload.value as { text?: unknown } | undefined;
  const text = typeof value?.text === "string" ? value.text : "";
  if (!text.trim()) {
    throw new ProviderOperationError("INVALID_RESPONSE", "The ChatGPT plan returned an empty response.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage: "response",
      domainCode: "INVALID_RESPONSE",
      retryable: false,
      submitted: true,
      completion: "failed",
    });
  }
  return text;
}

/** Sanitizes provider citations into the bounded research contract. */
function sanitizeResearchCitations(raw: unknown): AiResearchCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: AiResearchCitation[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= 30) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const rawUrl = typeof row.url === "string" ? row.url.trim() : "";
    if (!rawUrl || rawUrl.length > 2000) continue;
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || url.username || url.password) continue;
    url.hash = "";
    const normalized = url.toString();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    const title = typeof row.title === "string" && row.title.trim()
      ? row.title.trim().slice(0, 400)
      : undefined;
    const startIndex = typeof row.startIndex === "number" && Number.isInteger(row.startIndex) && row.startIndex >= 0
      ? Math.min(row.startIndex, 100_000)
      : undefined;
    const endIndex = typeof row.endIndex === "number" && Number.isInteger(row.endIndex) && row.endIndex >= 0
      ? Math.min(row.endIndex, 100_000)
      : undefined;
    out.push({
      url: normalized,
      ...(title ? { title } : {}),
      ...(startIndex !== undefined ? { startIndex } : {}),
      ...(endIndex !== undefined ? { endIndex } : {}),
    });
  }
  return out;
}

/** Sanitizes provider search queries into bounded display metadata. */
function sanitizeResearchQueries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= 8) break;
    if (typeof entry !== "string") continue;
    const query = entry.trim().slice(0, 300);
    if (!query || /[\u0000-\u001f\u007f]/.test(query) || seen.has(query)) continue;
    seen.add(query);
    out.push(query);
  }
  return out;
}

/** Runs one bounded native-plan research turn through the trusted bridge. */
export async function researchWithChatGptPlan(options: {
  readonly accountKey?: string;
  readonly model: string;
  readonly prompt: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<AiResearchResult> {
  if (options.signal?.aborted) {
    throw new ProviderOperationError("CANCELLED", "The ChatGPT plan research request was cancelled.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage: "dispatch",
      domainCode: "CANCELLED",
      retryable: false,
      submitted: false,
      completion: "not_started",
    });
  }
  const payload = await bridgeRequest("/v1/research", {
    method: "POST",
    timeoutMs: options.timeoutMs ?? 130_000,
    signal: options.signal,
    stage: "dispatch",
    body: {
      ...(options.accountKey ? { accountKey: options.accountKey } : {}),
      model: options.model,
      input: [{ role: "user", content: options.prompt }],
    },
  });
  const value = payload.value as {
    text?: unknown;
    citations?: unknown;
    queries?: unknown;
    searchRequests?: unknown;
  } | undefined;
  const text = typeof value?.text === "string" ? value.text.trim() : "";
  if (!text) {
    throw new ProviderOperationError("INVALID_RESPONSE", "The ChatGPT plan research turn returned no text.", {
      providerId: CHATGPT_PLAN_PROVIDER_ID,
      stage: "response",
      domainCode: "INVALID_RESPONSE",
      retryable: false,
      submitted: true,
      completion: "failed",
    });
  }
  const searchRequests = typeof value?.searchRequests === "number" && Number.isInteger(value.searchRequests)
    ? Math.max(0, Math.min(10, value.searchRequests))
    : 0;
  return {
    text: text.slice(0, 32_000),
    citations: sanitizeResearchCitations(value?.citations),
    queries: sanitizeResearchQueries(value?.queries),
    searchRequests,
  };
}

/** Test-only reset (never used by production callers). */
export function resetChatGptPlanCatalogForTests(): void {
  cache = {
    models: [],
    connected: false,
    planEnabled: false,
    activeAccountKey: null,
    fetchedAt: 0,
    lastSuccessAt: 0,
    lastAttemptAt: 0,
    discovery: "unknown",
    persistence: "unknown",
    epoch: 0,
  };
  inFlightRefresh = new Map();
  refreshSequence = 0;
  committedSequence = 0;
}
