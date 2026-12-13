/**
 * The Kitchen Codex — provider registry + capability-aware selection (v0.7 1A).
 *
 * Extends the v0.6 registry from "default Gemini only" to a capability-aware,
 * ordered provider/model selection surface, while keeping `getDefaultAiProvider`
 * and `getAiProvider` exactly compatible for existing zero-config consumers.
 *
 * DESIGN:
 *   - capability TRUTH lives in the registry (provider descriptor defaults + an
 *     OPTIONAL per-model override). User/provider config must NEVER define
 *     capability truth.
 *   - selection filters by required capability + availability, preserving
 *     configured provider order. No scores/weights/randomization.
 *   - `runWithAiFallback` is the explicit fallback policy: it never executes a
 *     candidate that lacks the required capability, and never silently changes
 *     operation semantics (e.g. an ordinary text model can never satisfy
 *     `webSearch`).
 *
 * Phase 1A registers ONLY Gemini. OpenRouter (1B) and DeepSeek (1C) plug in by
 * appending a `RegisteredProvider` descriptor — no rewrite of selection logic.
 */

import { GeminiProvider } from "./geminiProvider.js";
import { OpenRouterProvider, OPENROUTER_MODEL_CAPABILITIES } from "./openRouterProvider.js";
import { openRouterDynamicCapabilities } from "./openRouterCatalog.js";
import { DeepSeekProvider, DEEPSEEK_MODEL_CAPABILITIES } from "./deepSeekProvider.js";
import { OpenAIProvider, OPENAI_MODEL_CAPABILITIES } from "./openAIProvider.js";
import { ChatGptPlanProvider } from "./chatGptPlanProvider.js";
import { isChatGptPlanBridgeConfigured } from "./chatGptPlanBridge.js";
import { getServerSecretSync } from "../platform/ServerEnvironmentSecretAdapter.js";
import type { AiCapabilities, AiProvider } from "./types.js";
import {
  normalizeProviderError,
  ProviderOperationError,
  isFallbackEligible,
  toProviderDiagnostic,
  throwIfCallerCancelled,
  callerCancellationError,
  type ProviderDiagnostic,
  type ProviderErrorCode,
} from "./providerErrors.js";
import { providerFailureFromError, isSafeToRetry } from "./providerFailure.js";
import { logFallbackAttempt } from "../providerDiagnostics.js";
import type { CredentialSource } from "./credentialResolver.js";

/** A single capability key (the shape of `AiCapabilities`). */
export type AiCapabilityKey = keyof AiCapabilities;

/** A registered provider with its authoritative capability description. */
export interface RegisteredProvider {
  provider: AiProvider;
  /** Authoritative provider-level capability baseline (registry-owned truth). */
  defaultCapabilities: AiCapabilities;
  /**
   * Optional per-MODEL capability override. It may NARROW or WIDEN a capability
   * for a specific model (the registry owns the truth; user/provider *config*
   * never controls capability truth). An unknown model falls back to
   * `defaultCapabilities` and never magically gains a capability.
   */
  modelCapabilities?: Record<string, Partial<AiCapabilities>>;
  /**
   * v0.8.0: optional DYNAMIC per-model capability resolver (e.g. the live
   * OpenRouter catalog). Consulted AFTER the provider baseline but BEFORE the
   * curated `modelCapabilities` override, so curated truth always wins. Never a
   * config/secret surface; returns undefined for unknown models.
   */
  dynamicCapabilities?: (model: string) => Partial<AiCapabilities> | undefined;
  /** When false, the provider is skipped by selection. Defaults to true. */
  enabled?: boolean;
  /**
   * When false, the provider is EXCLUDED from the implicit `server_default`
   * candidate chain, but remains selectable by an explicit user selection or a
   * server-managed pin. This is the opt-in policy for providers whose automatic
   * use could create surprising spend (e.g. OpenAI). Defaults to true.
   */
  defaultFallback?: boolean;
}

/** A single (provider, model) execution candidate. */
export interface AiCandidate {
  provider: AiProvider;
  model: string;
  /**
   * BYOK-5C: the credential source this candidate must execute with. A
   * `session_only` candidate is selectable even when its provider is not enabled
   * by an operator env key, because availability is governed by the session
   * store instead (exact-provider scoped; never an env fallback).
   */
  credentialSource?: CredentialSource;
  /**
   * v0.8.x: when true, this candidate must receive EXACTLY ONE attempt — the
   * fallback runner NEVER retries it, regardless of the operation's retry policy.
   * Set from TRUSTED server state only (e.g. a verified-dynamic free model whose
   * output is not guaranteed); never from client input.
   */
  singleAttempt?: boolean;
  /**
   * v0.8.x: when true, failure of this candidate TERMINATES AI fallback for the
   * operation — no later model/provider/profile is attempted. Set from TRUSTED
   * server state only (verified-dynamic execution); never from client input.
   */
  terminalOnFailure?: boolean;
}

/** Result of a successful fallback run. */
export interface FallbackResult<T> {
  result: T;
  providerId: string;
  model: string;
  diagnostics: ProviderDiagnostic[];
  /** Total PHYSICAL adapter invocations (never model decisions). */
  physicalAttempts: number;
}

/** One observable physical attempt (sanitized; no payloads). */
export interface FallbackAttemptEvent {
  readonly attempt: number;
  readonly providerId: string;
  readonly model: string;
  readonly phase: "start" | "success" | "failure";
  readonly failure?: ReturnType<typeof providerFailureFromError>;
}

let defaultProvider: AiProvider | null = null;
let registry: RegisteredProvider[] | null = null;

function ensureDefault(): AiProvider {
  if (!defaultProvider) defaultProvider = new GeminiProvider();
  return defaultProvider;
}

/** True when an OpenRouter key is present (server operator env via allowlisted source). */
function openRouterConfigured(): boolean {
  return Boolean(getServerSecretSync("openrouter_api_key"));
}

/** True when a DeepSeek key is present (server operator env via allowlisted source). */
function deepSeekConfigured(): boolean {
  return Boolean(getServerSecretSync("deepseek_api_key"));
}

/** True when an OpenAI key is present (server operator env via allowlisted source). */
function openAIConfigured(): boolean {
  return Boolean(getServerSecretSync("openai_api_key"));
}

/**
 * The built-in registry. Built lazily (no import side effects). Provider ORDER
 * is the selection order: Gemini first (preserves zero-config behavior),
 * OpenRouter, DeepSeek, then OpenAI. The first three are INERT unless their
 * respective `*_API_KEY` is configured. OpenAI is INERT without its key and,
 * even when configured, is OPT-IN: it is excluded from the implicit
 * server-default chain and runs only when explicitly selected or operator-pinned.
 */
export function getRegisteredProviders(): RegisteredProvider[] {
  if (!registry) {
    const gemini = ensureDefault();
    const openRouter = new OpenRouterProvider();
    const deepSeek = new DeepSeekProvider();
    const openAI = new OpenAIProvider();
    registry = [
      {
        provider: gemini,
        defaultCapabilities: { ...gemini.capabilities },
        enabled: true,
      },
      {
        provider: openRouter,
        defaultCapabilities: { ...openRouter.capabilities },
        modelCapabilities: OPENROUTER_MODEL_CAPABILITIES,
        // v0.8.0: live catalog capability truth (structured output / reasoning)
        // for dynamically discovered OpenRouter models.
        dynamicCapabilities: openRouterDynamicCapabilities,
        // Config-driven in the sense that it reflects whether a key is configured;
        // it is NOT user-set capability truth, and it is never a raw secret.
        enabled: openRouterConfigured(),
      },
      {
        provider: deepSeek,
        defaultCapabilities: { ...deepSeek.capabilities },
        modelCapabilities: DEEPSEEK_MODEL_CAPABILITIES,
        // Same rule as OpenRouter: enabled only when its key is configured.
        enabled: deepSeekConfigured(),
      },
      {
        provider: openAI,
        defaultCapabilities: { ...openAI.capabilities },
        modelCapabilities: OPENAI_MODEL_CAPABILITIES,
        // Enabled only when its operator key is configured. It remains
        // SELECTABLE even without an env key through an exact-provider session
        // credential (the selector's session_only path).
        enabled: openAIConfigured(),
        // OPT-IN: OpenAI is never used by the implicit server-default chain. It
        // runs only when the user explicitly selects it or an operator pins it.
        defaultFallback: false,
      },
    ];
    // SHISO-C1.5: the native ChatGPT plan is registered ONLY when the desktop
    // main process supplied its loopback bridge. Web deployments never see this
    // provider. It is opt-in and plain-text-only (SHISO conversation).
    if (isChatGptPlanBridgeConfigured()) {
      const chatGptPlan = new ChatGptPlanProvider();
      registry.push({
        provider: chatGptPlan,
        defaultCapabilities: { ...chatGptPlan.capabilities },
        enabled: true,
        defaultFallback: false,
      });
    }
  }
  return registry;
}

/** The single active/default provider (Gemini). Lazily constructed once. */
export function getDefaultAiProvider(): AiProvider {
  return ensureDefault();
}

/** Resolves a known registered provider by id. Unknown ids return undefined safely. */
export function getAiProvider(id: string): AiProvider | undefined {
  return findRegisteredProvider(getRegisteredProviders(), id)?.provider;
}

/** Finds the registered provider descriptor for a provider id. */
export function findRegisteredProvider(
  regs: RegisteredProvider[],
  id: string | undefined
): RegisteredProvider | undefined {
  return regs.find((r) => r.provider.id === id);
}

/** Resolves the EFFECTIVE capabilities for a provider + model (defaults + model override). */
export function effectiveCapabilities(
  registered: RegisteredProvider,
  model: string
): AiCapabilities {
  let caps: AiCapabilities = { ...registered.defaultCapabilities };
  // Dynamic catalog truth (if any) is applied BEFORE the curated override so the
  // curated per-model truth always remains authoritative.
  const dynamic = registered.dynamicCapabilities?.(model);
  if (dynamic) {
    for (const key of Object.keys(dynamic) as AiCapabilityKey[]) {
      caps = { ...caps, [key]: Boolean(dynamic[key]) };
    }
  }
  const override = registered.modelCapabilities?.[model];
  if (override) {
    for (const key of Object.keys(override) as AiCapabilityKey[]) {
      caps = { ...caps, [key]: Boolean(override[key]) };
    }
  }
  return caps;
}

/** True when a capability set satisfies every required capability. */
export function hasAllCapabilities(caps: AiCapabilities, required: AiCapabilityKey[]): boolean {
  return required.every((k) => caps[k] === true);
}

/**
 * Filters an ordered candidate list down to those that satisfy the required
 * capabilities and are available, PRESERVING order. Unknown, disabled,
 * capability-mismatched, and unavailable providers/models are skipped.
 */
export function selectCandidates(
  regs: RegisteredProvider[],
  candidates: AiCandidate[],
  requiredCapabilities: AiCapabilityKey[]
): AiCandidate[] {
  const out: AiCandidate[] = [];
  for (const candidate of candidates) {
    const registered = findRegisteredProvider(regs, candidate.provider.id);
    if (!registered) continue; // unknown provider -> skip
    // A session_only candidate's availability is governed by the SESSION store,
    // not by the operator env-key enablement; it still must satisfy capabilities
    // and its own runtime availability check below.
    if (
      registered.enabled === false &&
      candidate.credentialSource !== "session_only" &&
      candidate.credentialSource !== "native_plan"
    ) {
      continue;
    }
    if (!hasAllCapabilities(effectiveCapabilities(registered, candidate.model), requiredCapabilities)) {
      continue; // capability mismatch -> skip (never execute)
    }
    if (!candidate.provider.isAvailable()) continue; // unavailable -> skip
    out.push(candidate);
  }
  return out;
}

/** Convenience: selects capable candidates against the built-in registry. */
export function selectAiCandidates(
  candidates: AiCandidate[],
  requiredCapabilities: AiCapabilityKey[]
): AiCandidate[] {
  return selectCandidates(getRegisteredProviders(), candidates, requiredCapabilities);
}

/** Bounded, opt-in same-model transient retry policy. */
export interface FallbackRetryPolicy {
  /**
   * Maximum execution attempts for a SINGLE (provider, model) candidate.
   * `1` (or omitted) = no same-model retry (the default).
   */
  maxAttemptsPerCandidate: number;
  /** Bounded deterministic backoff between attempts of the same candidate (ms). */
  backoffMs?: number;
  /**
   * Error codes eligible for same-model retry. Defaults to `[]` (no same-model
   * retry). AUTH and UNSUPPORTED_CAPABILITY are NEVER retried, regardless.
   */
  retryableCodes?: ProviderErrorCode[];
  /**
   * Test seam for the delay function; defaults to a bounded `setTimeout`
   * promise. Present only to keep unit tests fast (no real sleeps).
   */
  sleep?: (ms: number) => Promise<void>;
}

export interface FallbackRunOptions<T> {
  /** Ordered (provider, model) candidates. */
  candidates: AiCandidate[];
  /** Required capability; a candidate lacking it is NEVER executed. */
  requiredCapabilities: AiCapabilityKey[];
  /** Optional registry (defaults to the built-in Gemini-only registry). */
  registry?: RegisteredProvider[];
  /** Executes one candidate. Throws on failure. */
  run: (candidate: AiCandidate) => Promise<T>;
  /** Caller cancellation; checked before every physical dispatch and backoff. */
  signal?: AbortSignal;
  /** Absolute wall-clock deadline for the whole run (ms since epoch). */
  deadlineAt?: number;
  /**
   * Absolute physical attempt ceiling for the whole run. When omitted the
   * per-candidate policy is the only bound.
   */
  maxPhysicalAttempts?: number;
  /** Sanitized attempt observer for local diagnostics. */
  onAttempt?: (event: FallbackAttemptEvent) => void;
  /**
   * ASA-02-F1: revalidate current credential/account/policy authority
   * immediately before each physical dispatch. Throwing stops the operation.
   */
  preDispatch?: (candidate: AiCandidate) => void | Promise<void>;
  /**
   * When true, an AUTH failure on one provider may fall back to a DIFFERENT
   * provider if one remains. The primary AUTH failure stays in `diagnostics`.
   */
  allowAuthFallback?: boolean;
  /**
   * OPT-IN bounded same-model retry. When omitted, behavior is EXACTLY one
   * attempt per candidate (no retry, no delay) — the default for every consumer.
   */
  retry?: FallbackRetryPolicy;
}

/**
 * Maps an already-normalized error into a typed terminal error carrying the full
 * sanitized attempt trail (non-enumerable so it never serializes into logs, UI,
 * or settings). Returns the error (adding the trail) or a default.
 */
function terminalError(
  last: ProviderOperationError | undefined,
  diagnostics: ProviderDiagnostic[]
): ProviderOperationError {
  const terminal = last ?? new ProviderOperationError("PROVIDER_ERROR", "All AI candidates failed.", {});
  if (diagnostics.length > 0) {
    Object.defineProperty(terminal, "diagnostics", {
      value: diagnostics.slice(),
      enumerable: false,
      writable: false,
      configurable: false,
    });
  }
  return terminal;
}

/**
 * Explicit bounded execution policy: executes capable candidates in order,
 * falling back only on positively transient, safe errors; never on capability,
 * policy, validation, auth, quota, cancellation, invalid output or an ambiguous
 * submission. Same-model retry is OPT-IN and capped at ONE retry.
 *
 * Every physical adapter invocation is counted. Cancellation and the deadline
 * are checked immediately before dispatch and throughout backoff. A successful
 * result also carries the total attempt count.
 */
export async function runWithAiFallback<T>(
  options: FallbackRunOptions<T>
): Promise<FallbackResult<T>> {
  const regs = options.registry ?? getRegisteredProviders();
  const capable = selectCandidates(regs, options.candidates, options.requiredCapabilities);
  const diagnostics: ProviderDiagnostic[] = [];
  let last: ProviderOperationError | undefined;
  let physicalAttempts = 0;

  if (capable.length === 0) {
    throw new ProviderOperationError(
      "UNSUPPORTED_CAPABILITY",
      "No configured provider/model supports the required capability.",
      {
        stage: "selection",
        domainCode: "MODEL_UNSUPPORTED",
        retryable: false,
        submitted: false,
        completion: "not_started",
      }
    );
  }

  const retry = options.retry;
  // One physical retry maximum, regardless of a larger configured value.
  const maxAttempts =
    retry && Number.isInteger(retry.maxAttemptsPerCandidate) && retry.maxAttemptsPerCandidate > 0
      ? Math.min(retry.maxAttemptsPerCandidate, 2)
      : 1;
  const retryableCodes = retry?.retryableCodes ?? [];
  const backoffMs = retry?.backoffMs ?? 600;
  const sleep = retry?.sleep;
  const deadlineAt = options.deadlineAt;
  const maxPhysicalAttempts =
    typeof options.maxPhysicalAttempts === "number" && Number.isInteger(options.maxPhysicalAttempts) && options.maxPhysicalAttempts > 0
      ? options.maxPhysicalAttempts
      : Number.POSITIVE_INFINITY;

  const deadlineExceeded = (): ProviderOperationError =>
    new ProviderOperationError("TIMEOUT", "The provider execution deadline expired before dispatch.", {
      stage: "preflight",
      domainCode: "TIMEOUT",
      retryable: false,
      submitted: false,
      completion: "not_started",
    });

  const preDispatchCheck = async (candidate: AiCandidate): Promise<void> => {
    throwIfCallerCancelled(options.signal);
    if (typeof deadlineAt === "number" && Date.now() >= deadlineAt) throw deadlineExceeded();
    if (physicalAttempts >= maxPhysicalAttempts) {
      throw new ProviderOperationError(
        "PROVIDER_ERROR",
        "The provider attempt budget was exhausted.",
        {
          stage: "preflight",
          domainCode: "SUBMISSION_UNCERTAIN",
          retryable: false,
          submitted: false,
          completion: "not_started",
        }
      );
    }
    // Revalidate authority immediately before dispatch. A credential store,
    // account generation, managed policy or native catalog may have changed
    // during backoff.
    await options.preDispatch?.(candidate);
    if (!candidate.provider.isAvailable()) {
      const native = candidate.credentialSource === "native_plan";
      throw new ProviderOperationError(
        native ? "AUTH" : "UNAVAILABLE",
        "The selected provider is no longer available for execution.",
        {
          stage: "preflight",
          domainCode: native
            ? "AUTHORIZATION_REJECTED"
            : candidate.credentialSource === "session_only"
              ? "CREDENTIAL_MISSING"
              : "TEMPORARY_UNAVAILABLE",
          retryable: false,
          submitted: false,
          completion: "not_started",
          ...(native ? { terminal: true } : {}),
        }
      );
    }
  };

  const wait = async (ms: number): Promise<void> => {
    const effectiveMs = typeof deadlineAt === "number"
      ? Math.max(0, Math.min(ms, deadlineAt - Date.now()))
      : Math.max(0, ms);
    if (typeof deadlineAt === "number" && Date.now() >= deadlineAt) throw deadlineExceeded();
    if (options.signal?.aborted) throw callerCancellationError();
    if (sleep) {
      await sleep(effectiveMs);
      throwIfCallerCancelled(options.signal);
      if (typeof deadlineAt === "number" && Date.now() >= deadlineAt) throw deadlineExceeded();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const signal = options.signal;
      if (signal?.aborted) {
        reject(callerCancellationError());
        return;
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, effectiveMs);
      const onAbort = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(callerCancellationError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  for (let i = 0; i < capable.length; i++) {
    const candidate = capable[i];
    // A `singleAttempt` candidate (trusted server state) is NEVER retried. The
    // flag is never cleared by an operation-level retry policy.
    const candidateMaxAttempts = candidate.singleAttempt ? 1 : maxAttempts;
    for (let attempt = 1; attempt <= candidateMaxAttempts; attempt++) {
      await preDispatchCheck(candidate);
      physicalAttempts += 1;
      const attemptNumber = physicalAttempts;
      options.onAttempt?.({
        attempt: attemptNumber,
        providerId: candidate.provider.id,
        model: candidate.model,
        phase: "start",
      });
      try {
        const result = await options.run(candidate);
        throwIfCallerCancelled(options.signal);
        if (typeof deadlineAt === "number" && Date.now() >= deadlineAt) {
          throw new ProviderOperationError(
            "TIMEOUT",
            "The provider returned after the execution deadline.",
            {
              stage: "transport",
              domainCode: "TIMEOUT",
              retryable: false,
              submitted: true,
              completion: "uncertain",
              terminal: true,
            }
          );
        }
        options.onAttempt?.({
          attempt: attemptNumber,
          providerId: candidate.provider.id,
          model: candidate.model,
          phase: "success",
        });
        // Successful fallback: surface intermediate attempt failures (sanitized)
        // so visibility is not discarded when a later provider/model recovers.
        for (const diag of diagnostics) logFallbackAttempt(diag);
        return {
          result,
          providerId: candidate.provider.id,
          model: candidate.model,
          diagnostics,
          physicalAttempts,
        };
      } catch (err) {
        const normalized = normalizeProviderError(err, {
          providerId: candidate.provider.id,
          model: candidate.model,
        });
        const failure = providerFailureFromError(normalized, {
          providerId: candidate.provider.id,
          model: candidate.model,
        });
        diagnostics.push(toProviderDiagnostic(normalized));
        last = normalized;
        options.onAttempt?.({
          attempt: attemptNumber,
          providerId: candidate.provider.id,
          model: candidate.model,
          phase: "failure",
          failure,
        });

        // Capability mismatch must never be treated as an ordinary runtime fallback.
        if (normalized.code === "UNSUPPORTED_CAPABILITY") throw normalized;
        // Adapter/request/policy failures marked terminal are final.
        if (normalized.terminal === true || normalized.code === "CANCELLED") throw normalized;

        // ASA-02-F1: an ambiguous submission or uncertain completion stops the
        // ENTIRE automatic inference operation. No same-model retry, alternate
        // model, alternate provider or silent replay is permitted.
        if (failure.completion === "uncertain") {
          throw terminalError(normalized, diagnostics);
        }

        // A TRUSTED terminal candidate ends AI fallback for this operation: no
        // later model/provider/profile is attempted after it fails.
        if (candidate.terminalOnFailure) throw normalized;

        if (normalized.code === "AUTH") {
          // AUTH is NEVER retried (same-model). Fallback to a DIFFERENT provider
          // is allowed only when explicitly permitted and one remains.
          const differentProviderRemains = capable
            .slice(i + 1)
            .some((x) => x.provider.id !== candidate.provider.id);
          if (!differentProviderRemains || !options.allowAuthFallback) {
            // The primary auth failure stays visible (no silent key swap).
            throw normalized;
          }
          break; // move to the next candidate (no same-model auth retry).
        }

        if (!isFallbackEligible(normalized.code)) throw normalized;

        // Same-model transient retry: bounded, only when opted in, only for a
        // positively safe failure, and only while attempts and time remain.
        const canRetry =
          candidateMaxAttempts > 1 &&
          attempt < candidateMaxAttempts &&
          retryableCodes.includes(normalized.code) &&
          failure.retryable &&
          isSafeToRetry(failure) &&
          physicalAttempts < maxPhysicalAttempts &&
          (typeof deadlineAt !== "number" || Date.now() < deadlineAt);
        if (canRetry) {
          await wait(backoffMs);
          continue; // retry the SAME provider/model candidate.
        }
        break; // fallback-eligible but not safely retryable -> next candidate.
      }
    }
  }

  throw terminalError(last, diagnostics);
}
