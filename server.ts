import path from "path";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import { createApp } from "./server/app.js";
import { configureSessionSecretPersistence } from "./server/ai/sessionSecrets.js";
import { createSessionSecretPersistenceFromEnv, SESSION_SECRET_KEY_ENV } from "./server/ai/sessionSecretPersistence.js";
import { installProductionStatic } from "./server/staticAssets.js";
import { usdaBundleDevAssetMiddleware } from "./server/usdaBundleDevAssets.js";
import {
  createDeploymentNutritionProductAccessAuthority,
  NUTRITION_PRODUCT_TIER_ENV,
} from "./server/nutritionProductAccessAuthority.js";
import { publicRuntimeSecurityWarnings } from "./server/runtimeSecurity.js";

dotenv.config();

// Desktop-only encrypted BYOK persistence. The Electron parent supplies a key
// that it protects with the OS keyring. If anything is unavailable, the server
// remains session-only; there is no plaintext fallback. The key is removed from
// this process environment immediately after the store is configured.
configureSessionSecretPersistence(
  createSessionSecretPersistenceFromEnv(process.env),
  typeof process.env.TKC_SESSION_SECRET_PERSISTENCE_REASON === "string"
    ? process.env.TKC_SESSION_SECRET_PERSISTENCE_REASON
    : null,
);
delete process.env[SESSION_SECRET_KEY_ENV];
delete process.env.TKC_SESSION_SECRET_PERSISTENCE_REASON;

const PORT = Number(process.env.PORT) || 3000;

// Cloud Run (used by AI Studio) injects K_SERVICE / K_REVISION / K_CONFIGURATION
// and requires the process to listen on all interfaces (0.0.0.0) so the
// platform's ingress proxy can reach it. Detect it automatically so deploys
// start without extra configuration. Otherwise default to loopback so a local
// run stays local-only unless the user opts in. An explicit HOST always wins.
const isCloudRun =
  !!process.env.K_SERVICE ||
  !!process.env.K_REVISION ||
  !!process.env.K_CONFIGURATION;
const HOST =
  (process.env.HOST || "").trim() ||
  (isCloudRun ? "0.0.0.0" : "127.0.0.1");

// The production build is bundled into dist/server.cjs (esbuild bakes
// NODE_ENV="production" into it). This defensive check also treats any run
// of the compiled bundle — detected via its `dist` path — as production so
// `node dist/server.cjs` never accidentally boots the Vite dev middleware.
const entryPath = process.argv[1] || "";
const isCompiledBundle = entryPath.split(path.sep).includes("dist");
const isProduction = process.env.NODE_ENV === "production" || isCompiledBundle;

// Build the API (security headers, JSON parsing, all routes, error handler).
// Asset serving (Vite dev middleware vs. prod static + SPA fallback) is attached
// below so it can differ per mode and the API stays independently testable.
//
// AI-5E SERVER PRODUCT-ACCESS AUTHORITY — this is the ONE and ONLY place the
// deployment reads product-access configuration, and the ONE place it COMPOSES the
// authority. `KITCHEN_CODEX_NUTRITION_PRODUCT_TIER` is a non-secret, server-owned,
// deployment-scoped input; the RAW value is read here exactly once, resolved through
// the unchanged AI-5A contract exactly once inside the deployment-authority factory,
// and the resulting authority is injected into `createApp()`.
//
// Only the exact string `ai_advanced` grants AI Advanced, so an absent, empty,
// malformed, wrong-case, whitespace-padded or aliased value is FAIL-CLOSED Basic. The
// raw value is never reparsed per request: changing the environment after startup
// cannot change this process's authority.
//
// The authority is REQUEST-CAPABLE but the deployment implementation is
// REQUEST-INDEPENDENT: it ignores headers, cookies, query, body, IP and Authorization
// content entirely, and no request field can select an authority implementation, its
// source, a raw tier, or a product access value. SERVER COMPOSITION selects the
// authority; the REQUEST never can.
//
// Identity is NEVER inferred from an IP address, from AI_ENDPOINT_TOKEN, from browser
// state, from Provider Settings, from an API key, from a vault, or from any header,
// cookie or localStorage value. A shared environment tier is NOT per-user
// authorization: this server currently has no authenticated account identity, and
// hosted per-user entitlement must replace this source (see
// docs/Advanced-Nutrition-Architecture.md §56 and §59).
const nutritionProductAccessAuthority =
  createDeploymentNutritionProductAccessAuthority(process.env[NUTRITION_PRODUCT_TIER_ENV]);

// SEC-01/SEC-04: public/hosted deployments get explicit, actionable startup
// diagnostics. Missing endpoint auth fails closed at request time; the warning
// makes the necessary configuration visible without printing any secret.
for (const warning of publicRuntimeSecurityWarnings(process.env)) {
  console.warn(`[security] ${warning}`);
}

const app = createApp({
  isProduction,
  nutritionProductAccessAuthority,
});

// Serve frontend with Vite in dev, static files in prod
async function start() {
  if (!isProduction) {
    // H1-A: Vite's dev static server marks `.gz` files with `Content-Encoding:
    // gzip`, so the browser transparently DECOMPRESSES the locked USDA shards and
    // the bytes handed to JavaScript stop being the authenticated artifacts. This
    // development-only middleware is mounted FIRST so the five locked files are
    // served verbatim (no Content-Encoding), after verifying each against the
    // source-controlled release lock. It matches ONLY those exact locked filenames
    // under the one fixed bundle directory and passes everything else to Vite
    // untouched. Production never mounts it.
    app.use(usdaBundleDevAssetMiddleware());
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    // One guarded static surface: public frontend assets plus the exact approved
    // Starter image allowlist. Internal bundles, source maps, voice scripts and
    // unknown asset-like paths never reach express.static.
    installProductionStatic(app, distPath);
  }

  // Bind to HOST: autodetected 0.0.0.0 on Cloud Run/AI Studio, else 127.0.0.1.
  // Set HOST explicitly to override.
  app.listen(PORT, HOST, () => {
    console.log(`The Kitchen Codex Server running on http://${HOST}:${PORT}`);
  });
}

start();
