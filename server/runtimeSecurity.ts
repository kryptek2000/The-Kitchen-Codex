/**
 * SEC-01 — runtime exposure and request-boundary policy.
 *
 * The application has three supported runtime shapes:
 *
 *   native-desktop  Electron sets `TKC_DESKTOP_SESSION_TOKEN`; the global
 *                   `/api` cookie gate remains the authentication authority.
 *   local-browser   A loopback standalone server used from the same machine.
 *   public          Cloud Run/AI Studio, an explicit public runtime, or any
 *                   non-loopback bind. Privileged endpoints must be
 *                   authenticated and hosts must be explicitly configured.
 *
 * Host and Origin checks are SUPPLEMENTAL. They are never a substitute for the
 * desktop session cookie or `AI_ENDPOINT_TOKEN`; `aiEndpointAuth.ts` owns the
 * authentication decision. This module only narrows reachability:
 *
 *   - a request Host must be loopback or an operator-configured hostname;
 *   - a browser Origin, when present, must match the request Host;
 *   - cross-site browser state changes are rejected even if Origin is absent.
 *
 * The native desktop runtime deliberately accepts loopback Hosts only. The
 * Electron renderer is loaded from `http://127.0.0.1:<port>` and has no reason
 * to use any other name.
 */

import type { NextFunction, Request, RequestHandler, Response } from "express";

export type RuntimeMode = "native-desktop" | "local-browser" | "public";

export interface RuntimeSecurityConfig {
  readonly mode: RuntimeMode;
  /** True for public/hosted exposure. Privileged routes must fail closed. */
  readonly publicExposure: boolean;
  /** Normalized hostnames accepted in the Host header. */
  readonly allowedHostnames: ReadonlySet<string>;
}

const LOOPBACK_HOSTNAMES = ["127.0.0.1", "localhost", "::1"] as const;
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function hasInvalidHostChars(value: string): boolean {
  return /[\s/@\\%]/.test(value);
}

/** Normalizes one configured hostname (optionally a URL or host:port). */
function normalizeConfiguredHostname(entry: string): string | null {
  const raw = entry.trim().toLowerCase();
  if (!raw) return null;

  let hostname: string;
  if (raw.includes("://")) {
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") return null;
      hostname = url.hostname;
    } catch {
      return null;
    }
  } else if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    if (end < 0) return null;
    hostname = raw.slice(1, end);
  } else {
    // A bare IPv6 literal has more than one colon; otherwise this is a
    // hostname or hostname:port and the port is not part of the match.
    hostname = (raw.match(/:/g) || []).length > 1 ? raw : raw.split(":")[0];
  }

  hostname = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!hostname || hasInvalidHostChars(hostname)) return null;
  return hostname;
}

/**
 * Parses a Host header into a normalized hostname. Rejects ambiguous shapes
 * (userinfo, path, whitespace, encoded characters) before any comparison.
 */
export function parseHostHeader(rawHost: string | undefined): string | null {
  const raw = String(rawHost || "").trim();
  if (!raw || hasInvalidHostChars(raw)) return null;
  try {
    const url = new URL(`http://${raw}`);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return null;
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    return hostname || null;
  } catch {
    return null;
  }
}

function isLoopbackBindHost(value: string): boolean {
  const normalized = value.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

/**
 * Validates the explicit runtime mode before any inference. Invalid values are
 * rejected even when a desktop session token is present; a token must never
 * downgrade an invalid configuration into native policy.
 */
function parseExplicitRuntimeMode(
  env: NodeJS.ProcessEnv
): "public" | "local-browser" | undefined {
  const raw = String(env.TKC_RUNTIME_MODE || "").trim().toLowerCase();
  if (!raw) return undefined;
  if (raw === "public") return "public";
  if (raw === "local" || raw === "local-browser") return "local-browser";
  throw new Error(
    'Invalid TKC_RUNTIME_MODE. Leave it unset, or use "local" / "local-browser" for a loopback-only server, or "public" for a hosted/exposed deployment. This is rejected even when TKC_DESKTOP_SESSION_TOKEN is present.'
  );
}

function hasHostedRuntimeMarker(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.K_SERVICE || env.K_REVISION || env.K_CONFIGURATION);
}

function isNonLoopbackBind(env: NodeJS.ProcessEnv): boolean {
  const bindHost = String(env.HOST || "").trim();
  return bindHost !== "" && !isLoopbackBindHost(bindHost);
}

function hasDesktopSessionToken(env: NodeJS.ProcessEnv): boolean {
  return String(env.TKC_DESKTOP_SESSION_TOKEN || "").trim() !== "";
}

/**
 * Convenience predicate over the full authority order. It throws for invalid
 * or contradictory configuration rather than reporting a weaker mode.
 */
export function isNativeDesktopRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveRuntimeMode(env) === "native-desktop";
}

/**
 * Resolves the runtime mode from server-owned deployment values.
 *
 * AUTHORITY ORDER (fail closed):
 *   1. Parse and validate `TKC_RUNTIME_MODE` before any inference.
 *   2. Reject contradictory desktop-token + public/hosted/non-loopback
 *      configurations with an actionable startup error.
 *   3. Reject explicit `local` combined with a hosted marker or non-loopback
 *      bind; an explicit local claim cannot hide an exposed bind.
 *   4. Explicit `public`, hosted markers and non-loopback binds select public.
 *   5. Explicit `local` selects local-browser.
 *   6. A desktop token on a loopback/unset bind selects native-desktop.
 *   7. Otherwise select local-browser.
 *
 * A desktop token never silently overrides explicit public mode, a hosted
 * marker, or a non-loopback bind. Nothing here weakens the Electron cookie
 * boundary or the public bearer-token authority; those remain enforced by the
 * application and route middleware.
 */
export function resolveRuntimeMode(env: NodeJS.ProcessEnv = process.env): RuntimeMode {
  const explicit = parseExplicitRuntimeMode(env);
  const hosted = hasHostedRuntimeMarker(env);
  const nonLoopbackBind = isNonLoopbackBind(env);
  const desktopToken = hasDesktopSessionToken(env);

  if (desktopToken && (explicit === "public" || hosted || nonLoopbackBind)) {
    const publicReason =
      explicit === "public"
        ? "TKC_RUNTIME_MODE=public is set"
        : hosted
          ? "Cloud Run/AI Studio hosted markers are present"
          : "HOST is not loopback";
    throw new Error(
      `Contradictory runtime configuration: TKC_DESKTOP_SESSION_TOKEN is present but the deployment is public because ${publicReason}. A desktop-token boundary must not be combined with public, hosted, or non-loopback exposure. Unset TKC_DESKTOP_SESSION_TOKEN for public operation, or use a loopback bind with no public runtime mode for native desktop.`
    );
  }

  if (explicit === "local-browser" && (hosted || nonLoopbackBind)) {
    throw new Error(
      "Contradictory runtime configuration: TKC_RUNTIME_MODE=local requires a loopback bind and no hosted-runtime markers, but the deployment is hosted or HOST is not loopback. Select TKC_RUNTIME_MODE=public (or leave it unset for an exposed bind) and configure the public hostname/authentication."
    );
  }

  if (explicit === "public") return "public";
  if (hosted) return "public";
  if (nonLoopbackBind) return "public";
  if (explicit === "local-browser") return "local-browser";
  if (desktopToken) return "native-desktop";
  return "local-browser";
}

/** True when privileged HTTP routes must fail closed without authentication. */
export function isPublicExposure(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveRuntimeMode(env) === "public";
}

/**
 * Builds the per-process Host allowlist. `TKC_ALLOWED_HOSTS` is a
 * comma-separated list of hostnames (ports are ignored); `APP_URL` contributes
 * its hostname. Loopback is always accepted so health checks and the native
 * renderer keep working. Native desktop intentionally ignores configured
 * hostnames and remains loopback-only.
 */
export function resolveRuntimeSecurityConfig(
  env: NodeJS.ProcessEnv = process.env
): RuntimeSecurityConfig {
  const mode = resolveRuntimeMode(env);
  const allowed = new Set<string>(LOOPBACK_HOSTNAMES);

  if (mode !== "native-desktop") {
    for (const entry of String(env.TKC_ALLOWED_HOSTS || "").split(",")) {
      const hostname = normalizeConfiguredHostname(entry);
      if (hostname) allowed.add(hostname);
    }
    const appUrl = String(env.APP_URL || "").trim();
    if (appUrl) {
      const hostname = normalizeConfiguredHostname(appUrl);
      if (hostname) allowed.add(hostname);
    }
  }

  return {
    mode,
    publicExposure: mode === "public",
    allowedHostnames: allowed,
  };
}

/** True when a Host header is loopback or explicitly allowlisted. */
export function isRequestHostAllowed(
  config: RuntimeSecurityConfig,
  rawHost: string | undefined
): boolean {
  const hostname = parseHostHeader(rawHost);
  return hostname !== null && config.allowedHostnames.has(hostname);
}

/**
 * A browser Origin, when present, must exactly match the request Host.
 * Non-browser callers normally omit Origin and remain governed by
 * authentication; a literal `Origin: null` fails closed.
 */
export function requestOriginMatchesHost(req: Request): boolean {
  const origin = String(req.get("origin") || "").trim();
  if (!origin) return true;
  const host = String(req.get("host") || "").trim();
  if (!host) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return url.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Supplemental Host/Origin/CSRF guard for `/api`.
 *
 * `/api/health` is exempt because it exposes only status/build metadata and is
 * used by supervised startup and platform health checks. Authentication and
 * the desktop session boundary are installed separately and still apply.
 */
export function createApiRuntimeGuard(config: RuntimeSecurityConfig): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.path === "/health") return next();

    if (!isRequestHostAllowed(config, req.get("host"))) {
      return res.status(403).json({
        error: "This request host is not allowed for the current runtime.",
        code: "HOST_NOT_ALLOWED",
      });
    }

    if (!requestOriginMatchesHost(req)) {
      return res.status(403).json({
        error: "Cross-origin API requests are not allowed.",
        code: "ORIGIN_NOT_ALLOWED",
      });
    }

    if (!SAFE_METHODS.has(req.method.toUpperCase())) {
      const site = String(req.get("sec-fetch-site") || "").trim().toLowerCase();
      if (site === "cross-site" || site === "same-site") {
        return res.status(403).json({
          error: "Cross-site API state changes are not allowed.",
          code: "CROSS_SITE_REQUEST_BLOCKED",
        });
      }
    }

    next();
  };
}

/**
 * SEC-04 — parses `TRUST_PROXY`.
 *
 * The native/local default is no proxy trust. Only an explicit positive hop
 * count is accepted. `true`, `false`, `0`, wildcard/address-range values and
 * arbitrary Express trust strings are rejected because a directly reachable
 * server would then accept client-supplied forwarding headers as identity.
 */
export function resolveTrustProxySetting(rawValue: string | undefined): false | number {
  const raw = String(rawValue ?? "").trim();
  if (!raw) return false;

  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(
      "Invalid TRUST_PROXY configuration. Leave it unset for a direct/native server, or set it to the exact positive number of trusted reverse-proxy hops (for example \"1\"). Trust-all, wildcard, address-range and zero-hop values are not accepted because a directly reachable server would allow client-IP spoofing."
    );
  }

  const hops = Number(raw);
  if (!Number.isSafeInteger(hops)) {
    throw new Error(
      "Invalid TRUST_PROXY configuration. The trusted proxy hop count must be a positive safe integer."
    );
  }
  return hops;
}

/**
 * Startup diagnostics for public deployments. These messages describe the
 * configuration contract; they do not claim that an actual proxy topology is
 * secure.
 */
export function publicRuntimeSecurityWarnings(
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const warnings: string[] = [];
  if (!isPublicExposure(env)) return warnings;

  if (!String(env.AI_ENDPOINT_TOKEN || "").trim()) {
    warnings.push(
      "AI_ENDPOINT_TOKEN is not set. Privileged AI, voice and image-relay endpoints will fail closed on this public deployment."
    );
  }

  const trustProxy = String(env.TRUST_PROXY || "").trim();
  if (!trustProxy) {
    warnings.push(
      "TRUST_PROXY is unset. Forwarded client identity (X-Forwarded-For) is ignored; all proxied clients share the proxy's rate-limit identity. Set the exact trusted hop count only when every request arrives through a trusted proxy that overwrites forwarding headers."
    );
  } else {
    warnings.push(
      `TRUST_PROXY=${trustProxy}. This assumes every request arrives through exactly that many trusted proxy hops and that the outermost proxy overwrites client-supplied forwarding headers. Direct public reachability invalidates this assumption.`
    );
  }

  if (!String(env.TKC_ALLOWED_HOSTS || "").trim() && !String(env.APP_URL || "").trim()) {
    warnings.push(
      "No TKC_ALLOWED_HOSTS or APP_URL is configured. Requests whose Host is not a loopback name will be rejected; configure the public hostname explicitly."
    );
  }

  return warnings;
}
