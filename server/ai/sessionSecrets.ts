/**
 * The Kitchen Codex — per-provider BYOK secret store.
 *
 * Session-only by default. In the desktop application the server can be
 * configured with an AES-GCM store whose key is protected by the OS keyring;
 * persisted entries are restored after restart and never expire on the
 * session-only TTL. Without that adapter, the original in-memory behavior is
 * retained:
 *
 *   - session-only entries are never persisted (no disk / settings store)
 *   - never copied into `process.env`
 *   - never sent to the browser / vault / plugin store
 *   - lost on process restart
 *
 * SCOPE / TRUST:
 *   - Entries are keyed by EXACT provider execution id (never an arbitrary
 *     secret name, never an env-var name). Only provider ids present in the
 *     text/image provider registry are storable.
 *   - `openrouter` and `openrouter-image` are DISTINCT ids and remain isolated
 *     even though they share a vendor.
 *   - Writes are permitted only in an explicitly-trusted local/single-user
 *     deployment (see `isSessionByokSupportedDeployment`); a hosted multi-user
 *     deployment is blocked.
 *
 * LIFECYCLE:
 *   - Absolute TTL (30 minutes from creation) AND idle TTL (15 minutes since last
 *     successful read). An expired entry is removed before it can be returned.
 *   - A successful read refreshes the idle timer.
 *   - Rotation requires the caller's `expectedVersion` to match the current
 *     opaque version; a stale/missing version is a conflict and never overwrites
 *     a newer secret.
 *   - Revoke is idempotent and immediately prevents future reads.
 *
 * SECURITY:
 *   - No secret value is ever logged, serialized, hashed, or exposed in status.
 *   - Version tokens are random and NOT derived from the secret.
 *   - Status exposes only non-secret metadata (providerId, scope, configured,
 *     expiresAt, version).
 */

import { randomUUID } from "node:crypto";
import { getRegisteredProviders } from "./providerRegistry.js";
import { getRegisteredImageProviders } from "./imageProviderRegistry.js";
import { isSessionByokSupportedDeployment } from "./sessionByokDeployment.js";
import { bumpCredentialGeneration } from "./capabilityVerificationStore.js";
import type { SessionSecretPersistence } from "./sessionSecretPersistence.js";

/** Absolute session lifetime (30 minutes). */
export const SESSION_SECRET_ABSOLUTE_TTL_MS = 30 * 60 * 1000;
/** Idle session lifetime (15 minutes since last successful read). */
export const SESSION_SECRET_IDLE_TTL_MS = 15 * 60 * 1000;
/**
 * Maximum accepted secret size in UTF-8 BYTES (BYOK-5 contract §10: 4 KiB).
 * Enforced with `Buffer.byteLength(secret, "utf8")` — NOT JS string length — so
 * a multibyte key cannot exceed the byte ceiling. Keys are rejected outright,
 * never truncated.
 */
export const MAX_SESSION_SECRET_BYTES = 4096;

/**
 * Back-compat alias for `MAX_SESSION_SECRET_BYTES`. The bound is UTF-8 BYTES,
 * not JavaScript string length.
 */
export const MAX_SESSION_SECRET_LENGTH = MAX_SESSION_SECRET_BYTES;

/** A bounded, secret-free error code for session-secret failures. */
export type SessionSecretErrorCode =
  | "SESSION_BYOK_UNSUPPORTED"
  | "PROVIDER_NOT_ALLOWED"
  | "INVALID_SECRET"
  | "SECRET_TOO_LONG"
  | "VERSION_CONFLICT"
  /** The source provider has no live session secret to reuse. */
  | "SESSION_CREDENTIAL_MISSING"
  /** Secure desktop persistence could not be written; no plaintext fallback exists. */
  | "SESSION_PERSISTENCE_FAILED";

/**
 * Thrown by the session secret store. The message is a bounded, provider-neutral
 * explanation and NEVER contains a secret value.
 */
export class SessionSecretError extends Error {
  readonly code: SessionSecretErrorCode;
  constructor(code: SessionSecretErrorCode, message: string) {
    super(message);
    this.name = "SessionSecretError";
    this.code = code;
  }
}

/** The non-secret status shape for one provider's session secret. */
export interface SessionSecretStatus {
  providerId: string;
  storageScope: "session_only" | "desktop_persistent";
  configured: boolean;
  /** ISO timestamp of absolute expiry (present only when configured). */
  expiresAt?: string;
  /** Opaque rotation version (present only when configured; never secret-derived). */
  version?: string;
}

interface SessionSecretEntry {
  providerId: string;
  secret: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  version: string;
  persistent: boolean;
}

const store = new Map<string, SessionSecretEntry>();
let persistence: SessionSecretPersistence | null = null;
let persistenceError: string | null = null;

/**
 * The allowlisted provider execution ids that may hold a session secret: exactly
 * the registered text providers + registered image providers. Text and image ids
 * stay DISTINCT (e.g. `openrouter` != `openrouter-image`).
 */
export function sessionSecretProviderAllowlist(): string[] {
  const ids = new Set<string>();
  for (const registered of getRegisteredProviders()) ids.add(registered.provider.id);
  for (const registered of getRegisteredImageProviders()) ids.add(registered.provider.id);
  return [...ids];
}

/** True when a provider id is an approved session-secret target. */
export function isSessionSecretProviderAllowed(providerId: string): boolean {
  return typeof providerId === "string" && sessionSecretProviderAllowlist().includes(providerId);
}

function isExpired(entry: SessionSecretEntry, now: number): boolean {
  if (entry.persistent) return false;
  return now >= entry.expiresAt || now - entry.lastUsedAt >= SESSION_SECRET_IDLE_TTL_MS;
}

function purgeExpired(now: number): number {
  let removed = 0;
  for (const [providerId, entry] of store) {
    if (isExpired(entry, now)) {
      store.delete(providerId);
      // A credential-lifecycle change invalidates dependent recipe authorization.
      bumpCredentialGeneration(providerId);
      removed += 1;
    }
  }
  return removed;
}

function statusFromEntry(entry: SessionSecretEntry): SessionSecretStatus {
  return {
    providerId: entry.providerId,
    storageScope: entry.persistent ? "desktop_persistent" : "session_only",
    configured: true,
    ...(entry.persistent ? {} : { expiresAt: new Date(entry.expiresAt).toISOString() }),
    version: entry.version,
  };
}

/**
 * Stores (creates or rotates) a session secret for an allowlisted provider and
 * returns the non-secret status.
 *
 * REPLACEMENT RULE: creating a NEW entry needs no version. Replacing a LIVE
 * entry REQUIRES the matching `expectedVersion`; a missing or stale version is a
 * `VERSION_CONFLICT` and never overwrites the newer secret. An expired/revoked
 * entry is purged first, so a subsequent create is treated as fresh.
 *
 * Throws `SessionSecretError` for unsupported deployments, non-allowlisted
 * providers, invalid/oversized secrets, or version conflicts.
 */
function persistenceSnapshot(): Record<string, { secret: string; version: string; createdAt: number }> {
  const entries: Record<string, { secret: string; version: string; createdAt: number }> = {};
  for (const [providerId, entry] of store) {
    entries[providerId] = { secret: entry.secret, version: entry.version, createdAt: entry.createdAt };
  }
  return entries;
}

/**
 * Configure encrypted desktop persistence. Called once at server startup when
 * the Electron parent supplied a keyring-protected key. Corrupt storage fails
 * closed: the loaded entries are ignored and the status reports the failure;
 * no plaintext or weak fallback is used.
 */
export function configureSessionSecretPersistence(
  adapter: SessionSecretPersistence | null,
  unavailableReason: string | null = null,
): void {
  persistence = adapter;
  persistenceError = adapter ? null : (unavailableReason || null);
  if (!adapter) return;
  try {
    const loaded = adapter.load();
    const now = Date.now();
    for (const [providerId, value] of Object.entries(loaded)) {
      if (!isSessionSecretProviderAllowed(providerId)) continue;
      if (!value || typeof value.secret !== "string" || value.secret.length === 0) continue;
      if (Buffer.byteLength(value.secret, "utf8") > MAX_SESSION_SECRET_BYTES) continue;
      store.set(providerId, {
        providerId,
        secret: value.secret,
        createdAt: value.createdAt,
        lastUsedAt: now,
        expiresAt: Number.POSITIVE_INFINITY,
        version: value.version,
        persistent: true,
      });
    }
  } catch {
    persistenceError = "The secure desktop credential store could not be loaded. Provider keys are not available for this run.";
    store.clear();
  }
}

export function getSessionSecretPersistenceStatus(): {
  enabled: boolean;
  filePath: string | null;
  error: string | null;
} {
  return {
    enabled: persistence !== null && persistenceError === null,
    filePath: persistence?.filePath ?? null,
    error: persistenceError,
  };
}

export function setSessionSecret(
  providerId: string,
  secret: string,
  expectedVersion?: string
): SessionSecretStatus {
  if (!isSessionByokSupportedDeployment()) {
    throw new SessionSecretError(
      "SESSION_BYOK_UNSUPPORTED",
      "Session-only BYOK is not supported in this deployment."
    );
  }
  if (!isSessionSecretProviderAllowed(providerId)) {
    throw new SessionSecretError(
      "PROVIDER_NOT_ALLOWED",
      "Session secrets are not allowed for this provider."
    );
  }
  if (typeof secret !== "string" || secret.length === 0) {
    throw new SessionSecretError("INVALID_SECRET", "A non-empty secret is required.");
  }
  // The ceiling is UTF-8 BYTES, not JS string length (multibyte keys included).
  if (Buffer.byteLength(secret, "utf8") > MAX_SESSION_SECRET_BYTES) {
    throw new SessionSecretError("SECRET_TOO_LONG", "The secret exceeds the maximum length.");
  }

  const now = Date.now();
  purgeExpired(now);
  const existing = store.get(providerId);
  // REPLACEMENT REQUIRES THE LIVE VERSION. This invariant lives in the STORE,
  // not in future route code:
  //   - existing live entry: `expectedVersion` is REQUIRED and must match.
  //     A missing or stale version is a conflict; the newer secret is untouched.
  //   - no live entry (never created, expired, or revoked): a fresh create is
  //     allowed WITHOUT a version. A version supplied with no live entry is
  //     stale (the referenced entry is gone) and conflicts.
  if (existing) {
    if (expectedVersion === undefined || expectedVersion !== existing.version) {
      throw new SessionSecretError(
        "VERSION_CONFLICT",
        "The session secret changed; refresh and try again."
      );
    }
  } else if (expectedVersion !== undefined) {
    throw new SessionSecretError(
      "VERSION_CONFLICT",
      "The session secret changed; refresh and try again."
    );
  }

  const entry: SessionSecretEntry = {
    providerId,
    secret,
    createdAt: now,
    lastUsedAt: now,
    expiresAt: persistence ? Number.POSITIVE_INFINITY : now + SESSION_SECRET_ABSOLUTE_TTL_MS,
    version: randomUUID(),
    persistent: persistence !== null,
  };
  if (persistence) {
    const next = new Map(store);
    next.set(providerId, entry);
    const snapshot: Record<string, { secret: string; version: string; createdAt: number }> = {};
    for (const [id, value] of next) snapshot[id] = { secret: value.secret, version: value.version, createdAt: value.createdAt };
    try {
      persistence.save(snapshot);
    } catch {
      persistenceError = "The API key could not be written to secure operating-system storage. No session-only fallback was used.";
      throw new SessionSecretError(
        "SESSION_PERSISTENCE_FAILED",
        persistenceError,
      );
    }
  }
  store.set(providerId, entry);
  // A new/replaced credential is a new generation: dependent recipe
  // authorization bound to the previous generation becomes invalid.
  bumpCredentialGeneration(providerId);
  return statusFromEntry(entry);
}

/**
 * Reads the live secret for an allowlisted provider, refreshing its idle timer.
 * Returns `undefined` when absent, expired, or in an unsupported deployment.
 * The returned value is for the provider boundary ONLY and must never be logged,
 * serialized, or surfaced to the UI.
 */
export function getSessionSecret(providerId: string): string | undefined {
  if (typeof providerId !== "string") return undefined;
  if (!isSessionByokSupportedDeployment()) return undefined;
  const now = Date.now();
  const entry = store.get(providerId);
  if (!entry) return undefined;
  if (isExpired(entry, now)) {
    store.delete(providerId);
    bumpCredentialGeneration(providerId);
    return undefined;
  }
  entry.lastUsedAt = now;
  return entry.secret;
}

/** Revokes a provider's session secret. Idempotent; future reads return undefined. */
export function revokeSessionSecret(providerId: string): void {
  if (typeof providerId !== "string" || !store.has(providerId)) return;
  if (persistence) {
    const next = new Map(store);
    next.delete(providerId);
    const snapshot: Record<string, { secret: string; version: string; createdAt: number }> = {};
    for (const [id, value] of next) snapshot[id] = { secret: value.secret, version: value.version, createdAt: value.createdAt };
    try {
      persistence.save(snapshot);
    } catch {
      persistenceError = "The API key could not be removed from secure operating-system storage. It was not reported as forgotten.";
      throw new SessionSecretError("SESSION_PERSISTENCE_FAILED", persistenceError);
    }
  }
  store.delete(providerId);
  bumpCredentialGeneration(providerId);
}

/**
 * Returns the non-secret status for one provider's session secret. An expired
 * entry is removed first, so `configured` is always truthful. Never exposes the
 * secret, a key fragment, or a secret-derived hash.
 */
export function getSessionSecretStatus(providerId: string): SessionSecretStatus {
  const base: SessionSecretStatus = {
    providerId,
    storageScope: persistence ? "desktop_persistent" : "session_only",
    configured: false,
  };
  if (!isSessionByokSupportedDeployment() || typeof providerId !== "string") return base;
  const now = Date.now();
  const entry = store.get(providerId);
  if (!entry) return base;
  if (isExpired(entry, now)) {
    store.delete(providerId);
    bumpCredentialGeneration(providerId);
    return base;
  }
  return statusFromEntry(entry);
}

/** Removes every expired session secret. Returns the number removed. */
export function clearExpiredSessionSecrets(): number {
  return purgeExpired(Date.now());
}

/**
 * P2 — EXPLICIT, PAIR-LIMITED credential reuse.
 *
 * A user who already saved an OpenAI key for Text AI should not have to paste the
 * same key again for Image AI. This copies the live source secret into a SEPARATE
 * target entry in the same server-memory store. It is:
 *   - EXPLICIT only (never automatic; no execution path calls it),
 *   - limited to an exact, reviewed pair allowlist (currently the OpenAI text and
 *     image ids), so no arbitrary/cross-vendor credential sharing exists,
 *   - still ISOLATED: each provider keeps its own entry and rotation version, and
 *     either can be revoked independently,
 *   - secret-free at the boundary: the value never leaves server memory.
 */
export const SESSION_SECRET_REUSE_PAIRS: ReadonlyArray<{ fromProviderId: string; toProviderId: string }> = [
  { fromProviderId: "openai", toProviderId: "openai-image" },
  { fromProviderId: "openai-image", toProviderId: "openai" },
];

/** True only for an EXACT reviewed reuse pair (target must be allowlisted too). */
export function canReuseSessionSecret(fromProviderId: string, toProviderId: string): boolean {
  if (!isSessionSecretProviderAllowed(toProviderId)) return false;
  return SESSION_SECRET_REUSE_PAIRS.some(
    (pair) => pair.fromProviderId === fromProviderId && pair.toProviderId === toProviderId
  );
}

/**
 * Copies a live session secret between an EXACT reviewed provider pair. The
 * source and target remain separate entries with separate versions; this never
 * mutates the source and never returns the secret.
 */
export function reuseSessionSecret(
  fromProviderId: string,
  toProviderId: string,
  expectedVersion?: string
): SessionSecretStatus {
  if (!isSessionByokSupportedDeployment()) {
    throw new SessionSecretError(
      "SESSION_BYOK_UNSUPPORTED",
      "Session-only BYOK is not supported in this deployment."
    );
  }
  if (!canReuseSessionSecret(fromProviderId, toProviderId)) {
    throw new SessionSecretError(
      "PROVIDER_NOT_ALLOWED",
      "Session secrets cannot be reused between these providers."
    );
  }
  const source = getSessionSecret(fromProviderId);
  if (!source) {
    throw new SessionSecretError(
      "SESSION_CREDENTIAL_MISSING",
      "No session key is configured for the source provider."
    );
  }
  // Delegates all validation + rotation rules to the ONE store implementation.
  return setSessionSecret(toProviderId, source, expectedVersion);
}

/** Test seam: clears the entire in-memory store. Never call in production code. */
export function resetSessionSecretsForTests(): void {
  store.clear();
  persistence = null;
  persistenceError = null;
}
