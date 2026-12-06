/**
 * The Kitchen Codex — BYOK-5B session-key API routes.
 *
 * Minimal, server-enforced routes over the BYOK-5A in-memory session secret
 * store. This module adds NO credential routing, NO provider execution, and NO
 * connection-test integration — it only stores/reads/revokes an in-memory key.
 *
 * ROUTES:
 *   POST   /api/providers/session-key            set/rotate (8 KiB body ceiling)
 *   DELETE /api/providers/session-key/:providerId revoke
 *   GET    /api/providers/session-key/status      non-secret status (allowlisted)
 *
 * SECURITY:
 *   - Every route enforces the BYOK-5A deployment guard; unsupported deployments
 *     get a bounded `BYOK_SESSION_UNAVAILABLE` (503) — never a hidden UI gate.
 *   - Every route uses the shared endpoint auth middleware when configured,
 *     plus a dedicated per-client rate limiter (limiting happens before body
 *     parse). These routes have their own fail-closed deployment authority
 *     (`isSessionByokSupportedDeployment`), so an unset token does not make a
 *     hosted deployment usable here.
 *   - The POST body is parsed with an 8 KiB ceiling (this route is registered
 *     BEFORE the global 2 MiB parser, so the small limit actually applies).
 *   - The secret is NEVER echoed in any response, error, or log. Status exposes
 *     only non-secret metadata.
 *   - No provider network call happens here.
 */

import express, { type Express, type Request, type Response, type NextFunction } from "express";
import { requireAiAccessTokenIfConfigured } from "../aiEndpointAuth.js";
import {
  sessionKeySetRateLimiter,
  sessionKeyRevokeRateLimiter,
  sessionKeyStatusRateLimiter,
} from "../rateLimiter.js";
import { isSessionByokSupportedDeployment } from "./sessionByokDeployment.js";
import {
  setSessionSecret,
  revokeSessionSecret,
  getSessionSecretStatus,
  getSessionSecretPersistenceStatus,
  isSessionSecretProviderAllowed,
  sessionSecretProviderAllowlist,
  reuseSessionSecret,
  SessionSecretError,
  MAX_SESSION_SECRET_BYTES,
} from "./sessionSecrets.js";
import { getTextSelection } from "./providerSelection.js";
import { getRegisteredProviders } from "./providerRegistry.js";
import { resolveExecutableTextCandidates } from "./effectiveSelection.js";

/** Bounded identifier lengths (rejected, never truncated). */
const PROVIDER_ID_MAX_LENGTH = 64;
const EXPECTED_VERSION_MAX_LENGTH = 128;
/** Reject C0 control characters and DEL in the key (never trim into a valid key). */
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * The effective operator pin, described with the SAME execution authority the
 * nutrition readiness path uses. This grants no session storage and is only a
 * non-secret provider id + boolean.
 */
function effectivePinnedSelection():
  | { readonly providerId: string; readonly ready: boolean }
  | undefined {
  const pinned = getTextSelection();
  if (pinned.selectionMode !== "server_managed") return undefined;
  return {
    providerId: pinned.selectedProviderId ?? "server_managed",
    ready: pinned.valid && resolveExecutableTextCandidates(
      "nutrition",
      getRegisteredProviders(),
    ).length > 0,
  };
}

/**
 * The bounded unsupported-deployment response.
 *
 * Session storage remains disabled. When an independent operator pin is
 * executable, its non-secret readiness is included so the status surface can
 * still describe the effective provider. No providers, credentials or session
 * capabilities are added.
 */
function sessionByokUnavailable(
  res: Response,
  selection?: { readonly providerId: string; readonly ready: boolean },
) {
  return res.status(503).json({
    error: "Session-only BYOK is not available in this deployment.",
    code: "BYOK_SESSION_UNAVAILABLE",
    ...(selection !== undefined ? { selection } : {}),
  });
}

/** Maps a BYOK-5A store error to a bounded, secret-free HTTP response. */
function mapSessionSecretError(res: Response, err: unknown) {
  if (err instanceof SessionSecretError) {
    switch (err.code) {
      case "SESSION_BYOK_UNSUPPORTED":
        return sessionByokUnavailable(res);
      case "PROVIDER_NOT_ALLOWED":
        return res.status(400).json({
          error: "Session secrets are not allowed for this provider.",
          code: "PROVIDER_NOT_ALLOWED",
        });
      case "INVALID_SECRET":
        return res.status(400).json({ error: "A non-empty API key is required.", code: "INVALID_SECRET" });
      case "SECRET_TOO_LONG":
        return res.status(413).json({
          error: "The API key exceeds the maximum length.",
          code: "SECRET_TOO_LONG",
        });
      case "VERSION_CONFLICT":
        return res.status(409).json({
          error: "The session key changed; refresh and try again.",
          code: "VERSION_CONFLICT",
        });
      case "SESSION_CREDENTIAL_MISSING":
        return res.status(409).json({
          error: "No session key is configured for the source provider.",
          code: "SESSION_CREDENTIAL_MISSING",
        });
      case "SESSION_PERSISTENCE_FAILED":
        return res.status(503).json({
          error: "The API key could not be stored in secure operating-system storage. No session-only fallback was used.",
          code: "SESSION_PERSISTENCE_FAILED",
        });
      default:
        return res.status(400).json({ error: "Invalid session key request.", code: "INVALID_REQUEST" });
    }
  }
  // Unexpected: bounded, secret-free. Never leak a stack or raw exception text.
  return res.status(500).json({ error: "Session key request failed unexpectedly." });
}

/** An 8 KiB JSON parser with a bounded error response (registered pre-global-parser). */
const sessionKeyJsonParser = express.json({ limit: "8kb" });
function parseSessionKeyBody(req: Request, res: Response, next: NextFunction) {
  sessionKeyJsonParser(req, res, (err: unknown) => {
    if (!err) return next();
    const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 400;
    if (status === 413) {
      return res.status(413).json({ error: "Request body is too large.", code: "INVALID_REQUEST" });
    }
    return res.status(400).json({ error: "Invalid JSON payload.", code: "INVALID_REQUEST" });
  });
}

/**
 * Registers the BYOK-5B session-key routes on the app. MUST be called BEFORE the
 * global `express.json()` middleware so the POST 8 KiB ceiling is effective.
 */
export function registerSessionKeyRoutes(app: Express): void {
  // --- POST set/rotate -------------------------------------------------------
  app.post(
    "/api/providers/session-key",
    requireAiAccessTokenIfConfigured,
    sessionKeySetRateLimiter,
    parseSessionKeyBody,
    (req: Request, res: Response) => {
      if (!isSessionByokSupportedDeployment()) return sessionByokUnavailable(res);
      try {
        if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
          return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
        }
        const { providerId, apiKey, expectedVersion } = req.body as Record<string, unknown>;

        // providerId: string, non-empty, bounded, exact allowlisted (no trim/case).
        if (typeof providerId !== "string") {
          return res.status(400).json({ error: '"providerId" must be a string.', code: "INVALID_REQUEST" });
        }
        if (providerId.length === 0) {
          return res.status(400).json({ error: '"providerId" is required.', code: "INVALID_REQUEST" });
        }
        if (providerId.length > PROVIDER_ID_MAX_LENGTH) {
          return res.status(400).json({ error: '"providerId" is too long.', code: "INVALID_REQUEST" });
        }
        if (!isSessionSecretProviderAllowed(providerId)) {
          return res.status(400).json({
            error: "Session secrets are not allowed for this provider.",
            code: "PROVIDER_NOT_ALLOWED",
          });
        }

        // apiKey: string, non-empty/whitespace-only rejected, bounded, no control
        // chars. The RAW value is stored (never trimmed into a different secret).
        if (typeof apiKey !== "string") {
          return res.status(400).json({ error: '"apiKey" must be a string.', code: "INVALID_REQUEST" });
        }
        if (apiKey.length === 0 || apiKey.trim().length === 0) {
          return res.status(400).json({ error: "A non-empty API key is required.", code: "INVALID_SECRET" });
        }
        // The ceiling is UTF-8 BYTES (not JS string length), so a multibyte key
        // cannot slip past the 4 KiB contract bound.
        if (Buffer.byteLength(apiKey, "utf8") > MAX_SESSION_SECRET_BYTES) {
          return res.status(413).json({
            error: "The API key exceeds the maximum length.",
            code: "SECRET_TOO_LONG",
          });
        }
        if (CONTROL_CHAR_RE.test(apiKey)) {
          return res.status(400).json({
            error: "The API key contains invalid control characters.",
            code: "INVALID_SECRET",
          });
        }

        // expectedVersion: optional string, bounded, never derived from the secret.
        let expectedVersionValue: string | undefined;
        if (expectedVersion !== undefined) {
          if (typeof expectedVersion !== "string") {
            return res.status(400).json({ error: '"expectedVersion" must be a string.', code: "INVALID_REQUEST" });
          }
          if (expectedVersion.length === 0 || expectedVersion.length > EXPECTED_VERSION_MAX_LENGTH) {
            return res.status(400).json({ error: '"expectedVersion" is invalid.', code: "INVALID_REQUEST" });
          }
          expectedVersionValue = expectedVersion;
        }

        const status = setSessionSecret(providerId, apiKey, expectedVersionValue);
        // Non-secret status only (providerId, storageScope, configured, expiresAt, version).
        return res.json(status);
      } catch (err) {
        return mapSessionSecretError(res, err);
      }
    }
  );

  // --- POST explicit credential reuse (P2) -----------------------------------
  // Copies a live session key between an EXACT reviewed provider pair (OpenAI
  // text <-> OpenAI image). It is user-initiated only; separate entries remain
  // independently revocable. The key never leaves server memory.
  app.post(
    "/api/providers/session-key/reuse",
    requireAiAccessTokenIfConfigured,
    sessionKeySetRateLimiter,
    parseSessionKeyBody,
    (req: Request, res: Response) => {
      if (!isSessionByokSupportedDeployment()) return sessionByokUnavailable(res);
      try {
        if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
          return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
        }
        const { fromProviderId, toProviderId, expectedVersion } = req.body as Record<string, unknown>;

        // Exact ids only (no trim/case normalization); the pair allowlist below
        // is authoritative.
        if (typeof fromProviderId !== "string" || typeof toProviderId !== "string") {
          return res.status(400).json({
            error: '"fromProviderId" and "toProviderId" must be strings.',
            code: "INVALID_REQUEST",
          });
        }
        if (
          fromProviderId.length === 0 ||
          fromProviderId.length > PROVIDER_ID_MAX_LENGTH ||
          toProviderId.length === 0 ||
          toProviderId.length > PROVIDER_ID_MAX_LENGTH
        ) {
          return res.status(400).json({ error: "Invalid provider id.", code: "INVALID_REQUEST" });
        }
        if (
          !isSessionSecretProviderAllowed(fromProviderId) ||
          !isSessionSecretProviderAllowed(toProviderId)
        ) {
          return res.status(400).json({
            error: "Session secrets are not allowed for this provider.",
            code: "PROVIDER_NOT_ALLOWED",
          });
        }

        let expectedVersionValue: string | undefined;
        if (expectedVersion !== undefined) {
          if (typeof expectedVersion !== "string") {
            return res.status(400).json({ error: '"expectedVersion" must be a string.', code: "INVALID_REQUEST" });
          }
          if (expectedVersion.length === 0 || expectedVersion.length > EXPECTED_VERSION_MAX_LENGTH) {
            return res.status(400).json({ error: '"expectedVersion" is invalid.', code: "INVALID_REQUEST" });
          }
          expectedVersionValue = expectedVersion;
        }

        const status = reuseSessionSecret(fromProviderId, toProviderId, expectedVersionValue);
        // Non-secret status only (same shape as create/rotate).
        return res.json(status);
      } catch (err) {
        return mapSessionSecretError(res, err);
      }
    }
  );

  // --- DELETE revoke ---------------------------------------------------------
  app.delete(
    "/api/providers/session-key/:providerId",
    requireAiAccessTokenIfConfigured,
    sessionKeyRevokeRateLimiter,
    (req: Request, res: Response) => {
      if (!isSessionByokSupportedDeployment()) return sessionByokUnavailable(res);
      const providerId = req.params?.providerId;
      if (typeof providerId !== "string" || providerId.length === 0 || providerId.length > PROVIDER_ID_MAX_LENGTH) {
        return res.status(400).json({ error: "Invalid provider id.", code: "INVALID_REQUEST" });
      }
      if (!isSessionSecretProviderAllowed(providerId)) {
        return res.status(400).json({
          error: "Session secrets are not allowed for this provider.",
          code: "PROVIDER_NOT_ALLOWED",
        });
      }
      // Idempotent: deleting an absent entry is a success. A persistent store
      // must confirm deletion; a failure is not reported as forgotten.
      try {
        revokeSessionSecret(providerId);
      } catch (err) {
        return mapSessionSecretError(res, err);
      }
      return res.json({ providerId, configured: false });
    }
  );

  // --- GET status ------------------------------------------------------------
  app.get(
    "/api/providers/session-key/status",
    requireAiAccessTokenIfConfigured,
    sessionKeyStatusRateLimiter,
    (_req: Request, res: Response) => {
      // A server-managed operator pin overrides a session credential at
      // execution. Expose the SAME effective selection authority here so the
      // session-only readiness path can honor that precedence without a second
      // status surface or a parallel selection algorithm. Non-secret ids and a
      // boolean only; no provider call, no inference.
      const selection = effectivePinnedSelection();
      // Session storage remains disabled in this deployment. The pin block is
      // still truthful and does not enable any session capability.
      if (!isSessionByokSupportedDeployment()) return sessionByokUnavailable(res, selection);
      // Allowlisted providers only; non-secret status; never refreshes idle TTL.
      const providers = sessionSecretProviderAllowlist().map((providerId) => getSessionSecretStatus(providerId));
      const persistence = getSessionSecretPersistenceStatus();
      return res.json({
        providers,
        persistence: {
          enabled: persistence.enabled,
          error: persistence.error,
        },
        ...(selection !== undefined ? { selection } : {}),
      });
    }
  );
}
