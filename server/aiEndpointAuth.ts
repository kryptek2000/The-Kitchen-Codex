import type { Request, Response, NextFunction } from "express";
import { isPublicExposure } from "./runtimeSecurity.js";

const TOKEN_ENV = "AI_ENDPOINT_TOKEN";

/**
 * Reads the optional shared API token used to protect AI endpoints on public
 * deployments. Returns undefined when unset (local development mode).
 */
export function getAiAccessToken(): string | undefined {
  const raw = (process.env[TOKEN_ENV] || "").trim();
  return raw ? raw : undefined;
}

/**
 * True when an AI access token is configured, i.e. AI endpoints are protected.
 */
export function aiAccessTokenConfigured(): boolean {
  return getAiAccessToken() !== undefined;
}

/**
 * Express middleware that guards privileged AI endpoints behind a shared
 * bearer token.
 *
 * Local/native runs with no token remain fully usable. A public/hosted runtime
 * (Cloud Run, explicit public mode, or a non-loopback bind) FAILS CLOSED with
 * a bounded 503 when no token is configured: a deployment must explicitly
 * enable endpoint authentication before exposing provider-consuming routes.
 * When a token IS set, the client must send
 * `Authorization: Bearer <token>`; otherwise the request is rejected with 401
 * before it can consume the server-side provider key.
 *
 * The token comparison uses a constant-time equality check to avoid timing
 * side-channels.
 */
export function requireAiAccessToken(req: Request, res: Response, next: NextFunction) {
  const token = getAiAccessToken();
  if (!token) {
    if (isPublicExposure()) {
      return res.status(503).json({
        error:
          "This public deployment requires AI endpoint authentication, but no token is configured.",
        code: "AI_AUTH_NOT_CONFIGURED",
      });
    }
    return next();
  }
  return verifyBearerToken(req, res, next, token);
}

/**
 * Token guard for routes that already have their own fail-closed deployment
 * authority (image sessions and BYOK session-key storage). When no shared
 * token is configured these routes remain governed by that authority; they do
 * not become public just because the deployment is hosted.
 */
export function requireAiAccessTokenIfConfigured(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const token = getAiAccessToken();
  if (!token) return next();
  return verifyBearerToken(req, res, next, token);
}

function verifyBearerToken(
  req: Request,
  res: Response,
  next: NextFunction,
  token: string
) {
  const header = req.get("Authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const provided = match ? match[1].trim() : "";

  if (provided && constantTimeEqual(provided, token)) {
    return next();
  }

  return res.status(401).json({
    error: "Unauthorized: a valid API token is required to access this endpoint.",
    code: "UNAUTHORIZED",
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}
