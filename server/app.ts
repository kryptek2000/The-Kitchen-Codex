/**
 * The Kitchen Codex — HTTP API application factory.
 *
 * Builds the Express `app` with security headers, JSON parsing, every `/api`
 * route, and the centralized error handler. Vite (dev) and static (prod) asset
 * serving are intentionally NOT wired here so the API can be driven hermetically
 * in tests without booting a Vite server; `server.ts` attaches them after
 * `createApp()` and before `listen()`.
 */
import express from "express";
import { grabRecipeFromWeb } from "./recipeGrabber.js";
import { readShisoTurnRequest } from "./shiso/turnRequest.js";
import { runShisoTurn } from "./shiso/conversationTurn.js";
import {
  createShisoExecutionLease,
  joinShisoExecutionLease,
  type ShisoExecutionLease,
} from "./shiso/turnExecution.js";
import { estimateRecipeNutrientsWithAi } from "./shiso/aiNutrition.js";
import { estimateRecipeNutrition } from "./nutritionEstimator.js";
import { resolveIngredientFoodsOnServer } from "./nutritionResolve.js";
import { interpretIngredientsOnServer } from "./nutritionInterpret.js";
import { interpretWholeRecipeSemantics } from "./wholeRecipeSemanticInterpret.js";
import { bridgeAuthenticatedSemanticsToAdvisorySuggestions } from "./wholeRecipeSemanticUsdaBridge.js";
import { evaluateAiFirstCandidates } from "./aiFirstCandidateEvaluation.js";
import { evaluateCookingAdjustments } from "./cookingAdjustmentEvaluation.js";
import { researchNutritionOnServer } from "./nutritionResearch.js";
import { researchCulinaryOnServer } from "./culinaryResearch.js";
import { discoverRecipesOnServer } from "./recipeDiscovery.js";
import { lookupUsdaBrandedFoods, verifyUsdaBrandedContributions } from "./usdaBrandedFoods.js";
import {
  readBrandedLookupRequest,
  USDA_BRANDED_LOOKUP_RESPONSE_VERSION,
  USDA_BRANDED_VERIFICATION_RESPONSE_VERSION,
} from "../src/core/nutritionV2/brandedFoods.js";
import { planIngredientsOnServer } from "./nutritionPlan.js";
import { interpretRecipeContextOnServer } from "./nutritionContext.js";
import { reconcileRecipeContextOnServer } from "./recipeContextReconcile.js";
import {
  createRecipeContextOriginReceiptAuthority,
  readRecipeContextOriginEnvelope,
} from "./recipeContextOriginReceipt.js";
import { estimateMassOnServer } from "./nutritionEstimate.js";
import { recoverRecipeMetadata } from "./metadataRecovery.js";
import { synthesizeNativeVoice, isNativeVoiceEnabled, getNativeVoiceRuntimeStatus, promoteNativeVoiceRequest, getLastNativeVoiceTiming } from "./voiceNative.js";
import {
  recipeImportRateLimiter,
  nutritionEstimateRateLimiter,
  nutritionMassEstimateRateLimiter,
  nutritionResolveRateLimiter,
  nutritionInterpretRateLimiter,
  shisoConversationRateLimiter,
  shisoResearchRateLimiter,
  shisoRecipeDiscoveryRateLimiter,
  kitchenInterpretRateLimiter,
  nutritionPlanRateLimiter,
  nutritionContextRateLimiter,
  nutritionContextReconcileRateLimiter,
  usdaBrandedLookupRateLimiter,
  metadataRecoveryRateLimiter,
  createRecipeRateLimiter,
  imageGenerateRateLimiter,
  imagePreviewRateLimiter,
  representativeImageSearchRateLimiter,
  representativeImageThumbnailRateLimiter,
  representativeImageSelectRateLimiter,
  providerTestRateLimiter,
  capabilityVerifyRateLimiter,
  recipeVerifyRateLimiter,
  globalRequestRateLimiter,
  getClientIp,
} from "./rateLimiter.js";
import { interpretKitchenQuestionOnServer } from "./kitchenInterpret.js";
import { getAiProviderStatus } from "./ai/providerStatus.js";
import { providerReadinessView, normalizeReadinessOperation, resolveProviderReadiness } from "./ai/providerReadiness.js";
import { getRecentExecutionDiagnostics } from "./ai/executionDiagnostics.js";
import { buildProviderCatalog } from "./ai/providerCatalog.js";
import { refreshOpenRouterCatalog } from "./ai/openRouterCatalog.js";
import { refreshChatGptPlanCatalog } from "./ai/chatGptPlanBridge.js";
import { runConnectionTest } from "./ai/connectionTest.js";
import {
  verifyOpenRouterModelCapability,
  verifyOpenRouterRecipeGenerationCapability,
  type CapabilityVerificationErrorCode,
} from "./ai/capabilityVerification.js";
import {
  generateRecipeDraftOnServer,
  isRecipeGenerationNotVerifiedSelection,
  ChatGptPlanRecipeUnavailableError,
  ChatGptPlanRecipeInvalidDraftError,
  CreateRecipeValidationError,
} from "./createRecipe.js";
import {
  generateRecipeImagePreview,
  validateGenerateRecipeImageRequest,
  validateImageQuoteRequest,
  canonicalImageRequestBinding,
  imageVaultScope,
  GenerateRecipeImageValidationError,
} from "./recipeImage.js";
import { DeterministicImageProvider, type ImageProvider } from "./ai/imageProvider.js";
import {
  isNativePlanRequested,
  resolveEffectiveImageSelection,
  resolveExecutableTextCandidates,
  textSelectionPricingBlock,
} from "./ai/effectiveSelection.js";
import { resolveNativePlanNutritionCandidate } from "./ai/nativePlanNutrition.js";
import { getTextSelection } from "./ai/providerSelection.js";
import { getRegisteredProviders } from "./ai/providerRegistry.js";
import { findRegisteredImageProvider } from "./ai/imageProviderRegistry.js";
import { imagePricingTruth } from "./ai/imagePricing.js";
import type { CredentialSource } from "./ai/credentialResolver.js";
import {
  ImageGenerationAuthorizationStore,
  ImageGenerationAuthorizationCapacityError,
} from "./imageGenerationAuthorization.js";
import {
  parseTextSelectionHeader,
  parseImageSelectionHeader,
} from "./ai/parseSelectionMetadata.js";
import type { SelectionInput } from "./ai/effectiveSelection.js";
import {
  ImagePreviewStore,
  PreviewStoreCapacityError,
  type ImagePreviewReservation,
} from "./imagePreviewStore.js";
import { ImageSessionAuthority } from "./imageSessionAuthority.js";
import {
  imageSessionIdFor,
  isImageSessionDeploymentSupported,
  requireImageSession,
} from "./imageSession.js";
import { registerImageSessionRoutes } from "./imageSessionRoutes.js";
import { getCredentialGeneration } from "./ai/capabilityVerificationStore.js";
import { buildRepresentativeImageQuery, sanitizeRepresentativeSearchTerms } from "../src/core/representativeImage.js";
import {
  RepresentativeImageCandidateStore,
  RepresentativeImageSelectionError,
  fetchRepresentativeThumbnail,
  searchRepresentativeImages,
  selectRepresentativeImage,
} from "./representativeImage.js";
import {
  sniffGeneratedImageMime,
  MAX_GENERATED_IMAGE_BYTES,
} from "../src/core/recipeImage.js";
import { safeFetchImage, WafProtectionError } from "./ssrfGuard.js";
import { createSecurityMiddleware } from "./securityHeaders.js";
import {
  buildNutritionProductAccessStatus,
  buildNutritionProductAccessUnavailableStatusBody,
  NUTRITION_PRODUCT_ACCESS_STATUS_ENDPOINT,
  requireAdvancedNutritionEditing,
  requireNutritionProductFeature,
  resolveNutritionProductAccessDecision,
} from "./nutritionProductAccess.js";
import {
  createBasicNutritionProductAccessAuthority,
  type NutritionProductAccessAuthority,
} from "./nutritionProductAccessAuthority.js";
import { requireAiAccessToken } from "./aiEndpointAuth.js";
import { registerSessionKeyRoutes } from "./ai/sessionKeyRoutes.js";
import {
  createApiRuntimeGuard,
  resolveRuntimeSecurityConfig,
  resolveTrustProxySetting,
} from "./runtimeSecurity.js";
import { createApiErrorHandler } from "./errorHandler.js";
import { RELEASE_VERSION } from "../src/appVersion.js";
import { BUILD_COMMIT, BUILD_TIME } from "./buildInfo.js";
import { checkForUpdates, createUpdateCheckController } from "./updateCheck.js";
import { updateCheckRateLimiter } from "./rateLimiter.js";

export interface CreateAppOptions {
  isProduction: boolean;
  /**
   * TEST SEAM ONLY: overrides the image provider (and its model default).
   * Production default is ALWAYS the real GeminiImageProvider (availability
   * reflects the real GEMINI_API_KEY); the DeterministicImageProvider must never
   * be wired as a production default.
   */
  imageProvider?: ImageProvider;
  /**
   * TEST SEAM ONLY: overrides the transient preview store so capacity behavior
   * (reservations, full store) is exercisable at the route level. Production
   * always constructs its own bounded store.
   */
  imagePreviewStore?: ImagePreviewStore;
  /**
   * TEST SEAM ONLY: overrides the in-memory image-session authority so expiry,
   * revocation, and capacity behavior are exercisable deterministically. The
   * production app always constructs its own authority.
   */
  imageSessionAuthority?: ImageSessionAuthority;
  /**
   * AI-5E SERVER-OWNED PRODUCT-ACCESS AUTHORITY — the ONE production entitlement seam.
   *
   * This is a SERVER-COMPOSED authority object, not a raw configuration value and never
   * anything a client can select. Production builds it once from the single
   * non-secret environment read in `server.ts`; the app holds it for its lifetime and
   * every AI Advanced Nutrition gate and the product-status route ask THAT SAME object,
   * so product access is resolved from exactly one authority per request.
   *
   * FAIL CLOSED when omitted: `createApp({ isProduction })` with no authority is the
   * canonical Basic deployment authority, so an absent configuration can never mean AI
   * Advanced. There is no `disableEntitlementCheck` switch, no dev-only bypass and no
   * test-only bypass: tests exercise the SAME gate production uses and compose the real
   * deployment authority when they intend an entitled AI route.
   *
   * There is deliberately NO companion raw-tier option. Two live entitlement seams with
   * precedence rules would be ambiguous authority.
   */
  nutritionProductAccessAuthority?: NutritionProductAccessAuthority;
}

/**
 * Resolves the production image provider + model override for the generate-image
 * route. The DEFAULT (no `imageProvider` option, no server-managed image pin) is
 * ALWAYS the real GeminiImageProvider + its proven default model when image
 * selection is UNSET — the DeterministicImageProvider is a thin test seam and is
 * selected ONLY when explicitly injected via the createApp test option.
 * Server-managed selection (KITCHEN_CODEX_IMAGE_PROVIDER/MODEL) is validated
 * against the image registry; an EXPLICIT but INVALID pin FAILS CLOSED (provider
 * resolves to null, the route returns a distinct bounded not-configured/invalid
 * failure, ZERO provider execution — never a silent Gemini fallback). Being a
 * pure exported helper (exposed independently of `createApp`) makes the default
 * production wiring directly regression-testable without booting a server.
 */
export function resolveImageProvider(opts: Pick<CreateAppOptions, 'imageProvider'>, userSelection?: SelectionInput): {
  provider: ImageProvider | null;
  modelOverride: { model?: string };
  /** WHOSE credential authorizes the effective provider (never inferred). */
  credentialSource: CredentialSource;
  /** True when a PRESENT-but-malformed selection payload was rejected. */
  selectionInvalid: boolean;
  /** v0.8.0: set when a FREE-acknowledged selection is blocked (fail closed). */
  pricingBlocked?: string;
  pricingMessage?: string;
} {
  if (opts.imageProvider) {
    // Explicit test seam (DeterministicImageProvider in tests): keep the caller's
    // model default (the seam's own default), only signal a production model is
    // NOT in use.
    return {
      provider: opts.imageProvider,
      modelOverride: {},
      credentialSource: "server_environment",
      selectionInvalid: false,
    };
  }
  // Server-managed image selection (or the safe Gemini production default when
  // UNSET). An EXPLICIT invalid pin yields null (fail closed, zero execution).
  // A VALID user selection (no server-managed pin) is honored. An
  // invalid/incapable EXPLICIT user pick ALSO yields null (fail closed, zero
  // execution) — it never falls back to Gemini or any other provider.
  const effective = resolveEffectiveImageSelection(userSelection);
  if (!effective.provider) {
    return {
      provider: null,
      modelOverride: {},
      credentialSource: effective.credentialSource,
      selectionInvalid: effective.invalidIntent,
      ...(effective.pricingBlocked ? { pricingBlocked: effective.pricingBlocked } : {}),
      ...(effective.pricingMessage ? { pricingMessage: effective.pricingMessage } : {}),
    };
  }
  return {
    provider: effective.provider,
    modelOverride: { model: effective.model ?? "" },
    credentialSource: effective.credentialSource,
    selectionInvalid: false,
  };
}

/**
 * The exact model an effective image request will execute: the resolved override
 * when present, otherwise the registered provider's curated default model. Used
 * for pricing truth and authorization binding (never a client-supplied value).
 */
export function effectiveImageModel(provider: ImageProvider, modelOverride: { model?: string }): string {
  if (modelOverride.model) return modelOverride.model;
  return findRegisteredImageProvider(provider.id)?.defaultModel ?? "";
}

/**
 * v0.8.0 FLAG fix: a TEXT pricing guard middleware. When the client's TEXT
 * selection was acknowledged FREE but the current trusted catalog reports it as
 * non-free (or pricing cannot currently be verified), the request is rejected
 * with a bounded 409 BEFORE any provider work. This guarantees the reason
 * reaches the HTTP response for every text route instead of being dropped during
 * candidate resolution. No provider call, no fallback, no spend.
 */
const textPricingGuard: express.RequestHandler = (req, res, next) => {
  const block = textSelectionPricingBlock(parseTextSelectionHeader(req.headers));
  if (block) {
    res.status(409).json({ error: block.message, code: block.code });
    return;
  }
  next();
};

/**
 * Maps a normalized image-provider error to a distinct HTTP response shape.
 * Registered provider normalizations (classifyProviderError / ProviderOperationError
 * subclasses) are NOT collapsed: QUOTA / RATE_LIMIT / TIMEOUT / UNAVAILABLE /
 * BLOCKED / NO_IMAGE / AUTH each yield their own code + bounded message. Returns
 * undefined for anything the generic path should handle. Never leaks raw provider
 * text, prompts, keys, or image bytes.
 */
export function mapImageProviderErrorToHttp(error: unknown): {
  status: number;
  error: string;
  code: string;
  retryAfter?: string;
} | undefined {
  const code = typeof (error as { code?: unknown })?.code === "string"
    ? ((error as { code: string }).code as string)
    : "";
  switch (code) {
    case "QUOTA":
      return {
        status: 503,
        error: "The image provider account has insufficient credits or quota. Add credits in the provider account or choose another image model.",
        code: "IMAGE_PROVIDER_QUOTA",
      };
    case "RATE_LIMIT":
      return {
        status: 503,
        error: "Image generation is being rate limited. Please wait a moment and try again.",
        code: "IMAGE_PROVIDER_RATE_LIMIT",
        // Preserve the UPSTREAM Retry-After when the provider reported one; if the
        // provider reported a 429 without a header, fall back to the fixed "60".
        ...(typeof (error as { retryAfter?: unknown })?.retryAfter === "string" &&
        (error as { retryAfter?: string }).retryAfter
          ? { retryAfter: (error as { retryAfter: string }).retryAfter }
          : typeof (error as { status?: unknown })?.status === "number" && (error as { status: number }).status === 429
          ? { retryAfter: "60" }
          : {}),
      };
    case "TIMEOUT":
      return { status: 503, error: "Image generation timed out. Please try again.", code: "IMAGE_PROVIDER_TIMEOUT" };
    case "UNAVAILABLE":
      return { status: 503, error: "Image generation is temporarily unavailable. Please try again shortly.", code: "IMAGE_PROVIDER_TEMPORARILY_UNAVAILABLE" };
    case "BLOCKED":
      return { status: 502, error: "The image provider could not generate an image for this recipe. Try adjusting the recipe description or generating again.", code: "IMAGE_PROVIDER_BLOCKED" };
    case "NO_IMAGE":
      return { status: 502, error: "The image provider did not return an image for this recipe. Try generating again.", code: "IMAGE_PROVIDER_NO_IMAGE" };
    case "AUTH":
      return { status: 502, error: "Image generation could not be authorized. Please check the server configuration.", code: "IMAGE_PROVIDER_AUTH" };
    case "ORG_VERIFICATION_REQUIRED":
      return {
        status: 403,
        error:
          "Your OpenAI organization must be verified before this image model can be used. Complete organization verification in your OpenAI account settings, then try again.",
        code: "IMAGE_PROVIDER_ORGANIZATION_UNVERIFIED",
      };
    case "UNSUPPORTED_CAPABILITY":
      return {
        status: 400,
        error: "The selected image model is not supported by this provider. Choose a supported model and try again.",
        code: "IMAGE_PROVIDER_MODEL_UNSUPPORTED",
      };
    default:
      return undefined;
  }
}

/**
 * Bounded HTTP status for a failed capability-verification result. Gate failures
 * (pricing/model/credential) are 4xx/409; a probe that RAN but did not satisfy the
 * strict contract is a bounded 422. Never leaks provider text.
 */
export function capabilityVerificationHttpStatus(code: CapabilityVerificationErrorCode): number {
  switch (code) {
    case "INVALID_MODEL":
    case "CREDENTIAL_SOURCE_INVALID":
      return 400;
    case "MODEL_NOT_FOUND":
      return 404;
    case "MODEL_CAPABILITY_UNVERIFIED":
      return 422;
    case "CREDENTIAL_SOURCE_UNAVAILABLE":
    case "SESSION_BYOK_UNAVAILABLE":
      return 503;
    case "MODEL_NOT_VERIFIED_FREE":
    case "MODEL_PRICING_UNVERIFIED":
    case "MODEL_PRICING_CHANGED":
    case "MODEL_ROUTER_NOT_SUPPORTED":
    case "OPERATOR_PIN":
    case "SESSION_CREDENTIAL_MISSING":
    default:
      return 409;
  }
}

type RouteCancellation = { readonly controller: AbortController; cleanup: () => void };
const routeCancellations = new WeakMap<express.Request, RouteCancellation>();

/**
 * Install disconnect handling before any route gate can await (in particular,
 * product-entitlement resolution). Register listeners first, then inspect the
 * live socket state in this synchronous middleware turn so a disconnect
 * between middleware and handler cannot escape cancellation.
 */
function routeCancellationMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction,
): void {
  const controller = new AbortController();
  let cleaned = false;
  let cleanup: () => void;
  const abortOnRequestAborted = () => {
    controller.abort();
    cleanup();
  };
  const abortOnIncompleteResponseClose = () => {
    if (!res.writableFinished) controller.abort();
    cleanup();
  };
  cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    req.off("aborted", abortOnRequestAborted);
    res.off("close", abortOnIncompleteResponseClose);
    res.off("finish", cleanup);
  };
  req.once("aborted", abortOnRequestAborted);
  res.once("close", abortOnIncompleteResponseClose);
  res.once("finish", cleanup);
  const state = { controller, cleanup };
  routeCancellations.set(req, state);

  // `req.aborted` is the IncomingMessage cancellation signal. A destroyed or
  // already-ended response cannot accept a result. Do not use `req.complete`
  // or a normally finished response as cancellation: both are ordinary HTTP.
  if (req.aborted || res.destroyed || res.writableEnded) controller.abort();
  next();
}

function cancellationFor(req: express.Request): RouteCancellation {
  const state = routeCancellations.get(req);
  if (!state) throw new Error("Route cancellation middleware was not installed.");
  return state;
}

/**
 * Builds the configured Express application containing security headers, JSON
 * parsing, all `/api` routes, and the final centralized error handler.
 */
export function createApp(opts: CreateAppOptions): express.Express {
  const app = express();
  const updateCheckController = createUpdateCheckController({
    installed: { version: RELEASE_VERSION, commit: BUILD_COMMIT, buildTime: BUILD_TIME },
  });
  // P2-R2: per-client image-session authority. Process-memory only; restart
  // revokes every session. Hosted/non-loopback deployments fail closed. In
  // production, image sessions are supported only when the existing global
  // desktop access gate has a server-held secret; standalone loopback mode is
  // intentionally disabled because Host/Origin are not authentication.
  const imageSessionAuthority = opts.imageSessionAuthority ?? new ImageSessionAuthority();
  const imageSessionDeploymentSupported = isImageSessionDeploymentSupported(process.env, {
    isProduction: opts.isProduction,
  });
  const imageSessionGate = requireImageSession(imageSessionAuthority, {
    deploymentSupported: imageSessionDeploymentSupported,
  });

  // AI-4E ORIGIN RECEIPT AUTHORITY — ONE instance for THIS application instance.
  //
  // It is created here, not at module scope, so every `createApp()` call gets its
  // own 256-bit key and the key is owned by the same lifetime as the app. The AI-4C
  // route uses it to ISSUE and the AI-4 reconcile route uses it to VERIFY, so there
  // is exactly one signing/verifying implementation and no loose global helper.
  const recipeContextOriginReceipts = createRecipeContextOriginReceiptAuthority();

  // AI-5E SERVER-OWNED PRODUCT-ACCESS AUTHORITY — ONE authority for THIS application
  // instance, resolved EXACTLY ONCE PER REQUEST at each use site.
  //
  // `server.ts` performs the single `process.env[KITCHEN_CODEX_NUTRITION_PRODUCT_TIER]`
  // read and builds the deployment authority once; `createApp()` merely receives it.
  // Every AI Advanced Nutrition gate below and the product-status route consult THIS
  // ONE object, so no route reads `process.env`, no route re-parses a raw tier, and no
  // two routes can disagree about product access.
  //
  // FAIL CLOSED: when no authority is supplied, the canonical Basic deployment
  // authority is used. Absent configuration must NEVER mean AI Advanced, and there is
  // no second entitlement seam to fall back to. Production behaviour for a Basic
  // deployment is therefore: every gated route refuses with a bounded 403
  // `NUTRITION_AI_NOT_ENTITLED` before pricing, rate limiting, provider selection,
  // credential resolution or any model execution; and an authority that cannot be
  // consulted refuses with a bounded 503 `NUTRITION_PRODUCT_ACCESS_UNAVAILABLE` at the
  // same point in the chain.
  const nutritionProductAccessAuthority =
    opts.nutritionProductAccessAuthority ?? createBasicNutritionProductAccessAuthority();

  // Security headers (X-Content-Type-Options, clickjacking protection, referrer
  // policy, and a production-only Content Security Policy).
  app.use(createSecurityMiddleware(opts.isProduction));

  // SEC-01: supplemental Host/Origin/CSRF boundary for the API. This is NOT
  // authentication; the desktop cookie and endpoint bearer token below/at each
  // route remain the authorities. It narrows DNS-rebinding and cross-site
  // reachability before authentication or body parsing can run.
  const runtimeSecurity = resolveRuntimeSecurityConfig(process.env);
  app.use("/api", createApiRuntimeGuard(runtimeSecurity));

  // Desktop-only loopback session boundary. The Electron main process sets an
  // HttpOnly SameSite=Strict cookie in the application session; unrelated local
  // processes that merely discover the loopback port do not possess it. Health
  // remains available for supervised startup.
  const desktopSessionToken = String(process.env.TKC_DESKTOP_SESSION_TOKEN || '').trim();
  if (desktopSessionToken) {
    app.use('/api', (req, res, next) => {
      if (req.path === '/health') return next();
      const cookie = String(req.headers.cookie || '');
      const match = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('tkc_desktop_session='));
      const supplied = match ? decodeURIComponent(match.slice('tkc_desktop_session='.length)) : '';
      if (!supplied || supplied !== desktopSessionToken) {
        return res.status(403).json({ error: 'Desktop session required.' });
      }
      next();
    });
  }

  // Trust proxy configuration (SEC-04).
  //
  // X-Forwarded-For is client-supplied and must NOT be trusted by default, or a
  // client can spoof it to rotate the source IP and bypass rate limiting.
  // - Locally/native: leave TRUST_PROXY unset -> Express uses the direct socket
  //   IP; X-Forwarded-For is ignored entirely.
  // - Behind a controlled reverse proxy: set TRUST_PROXY to the EXACT positive
  //   number of trusted proxy hops. The outermost proxy must overwrite the
  //   forwarding headers, and direct public reachability invalidates the hop
  //   count. Unsafe/ambiguous values fail startup with an actionable message.
  app.set("trust proxy", resolveTrustProxySetting(process.env.TRUST_PROXY));

  // Bound total request volume before route authentication and body parsing.
  // Narrower route limiters below remain active as an additional control.
  //
  // In production, every request (including static assets and navigation) is
  // subject to the global ceiling. In development, the Vite dev middleware
  // serves a large number of module/asset requests per page load, and applying
  // the global ceiling there produces false 429s during ordinary refreshes and
  // testing. Development therefore applies the global ceiling only to API
  // requests; endpoint-specific limiters below still protect sensitive
  // operations. Production behavior is unchanged.
  if (opts.isProduction) {
    app.use(globalRequestRateLimiter);
  } else {
    app.use((req, res, next) => {
      if (req.path.startsWith('/api')) {
        return globalRequestRateLimiter(req, res, next);
      }
      next();
    });
  }

  // BYOK-5B session-key routes are registered BEFORE the global JSON parser so
  // their dedicated 8 KiB body ceiling is actually enforced (a second
  // `express.json()` after the global 2 MiB parser would be skipped).
  registerSessionKeyRoutes(app);
  // P2-R1 image-session bootstrap/revoke. No request body is parsed here.
  registerImageSessionRoutes(app, {
    authority: imageSessionAuthority,
    deploymentSupported: imageSessionDeploymentSupported,
  });

  // Middleware for parsing JSON with request size bounds
  app.use(express.json({ limit: "2mb" }));

  // Health check endpoint
  app.get("/api/health", (req, res) => {
    res.json({
      status: "ok",
      version: RELEASE_VERSION,
      buildCommit: BUILD_COMMIT,
      buildTime: BUILD_TIME,
      timestamp: new Date().toISOString(),
    });
  });

  // Read-only update check. Never installs, pulls, rebuilds, or restarts.
  app.get("/api/update-check", updateCheckRateLimiter, async (req, res) => {
    const channelRaw = String(req.query?.channel || "stable").toLowerCase();
    if (channelRaw !== "stable" && channelRaw !== "development") {
      res.status(400).json({ error: "Invalid update channel" });
      return;
    }
    const channel = channelRaw === "development" ? "development" : "stable";
    const result = await updateCheckController.check(channel);
    res.json(result);
  });

  // Experimental native voice status (disabled by default).
  app.get("/api/voice/status", (req, res) => {
    const configured = isNativeVoiceEnabled();
    if (!configured) {
      return res.json({
        enabled: false,
        configured: false,
        available: false,
        reason: "Native voice is disabled.",
        voices: ["af_bella", "af_heart"],
      });
    }
    const runtime = getNativeVoiceRuntimeStatus();
    res.json({
      enabled: runtime.available,
      configured,
      available: runtime.available,
      reason: runtime.reason,
      voices: ["af_bella", "af_heart"],
    });
  });

  // Promote an in-flight preparation to foreground priority without creating
  // a second inference request. If the speak request has not arrived yet, the
  // bridge remembers the request id so the subsequent enqueue starts first.
  app.post("/api/voice/prioritize", requireAiAccessToken, (req, res) => {
    if (!isNativeVoiceEnabled()) {
      return res.status(503).json({ error: "Native voice is disabled." });
    }
    const requestId = typeof req.body?.requestId === "string" ? req.body.requestId.trim() : "";
    if (!requestId || requestId.length > 200) {
      return res.status(400).json({ error: "Invalid requestId" });
    }
    res.json(promoteNativeVoiceRequest(requestId));
  });

  // Experimental native voice synthesis (opt-in, same-origin, bounded).
  app.post("/api/voice/speak", requireAiAccessToken, async (req, res) => {
    if (!isNativeVoiceEnabled()) {
      return res.status(503).json({ error: "Native voice is disabled." });
    }
    const { text, voice } = req.body || {};
    if (typeof text !== "string" || text.length === 0 || text.length > 500) {
      return res.status(400).json({ error: "Invalid text" });
    }
    if (!["af_bella", "af_heart"].includes(voice)) {
      return res.status(400).json({ error: "Invalid voice" });
    }
    try {
      const requestId = typeof req.get("X-TKC-Voice-Request") === "string" ? req.get("X-TKC-Voice-Request") : undefined;
      const kind = typeof req.get("X-TKC-Voice-Kind") === "string" ? req.get("X-TKC-Voice-Kind") : undefined;
      const voiceAbortController = new AbortController();
      const abortVoice = () => voiceAbortController.abort();
      req.once("aborted", abortVoice);
      res.once("close", () => { if (!res.writableEnded) abortVoice(); });
      try {
        const buf = await synthesizeNativeVoice(text, voice, { requestId, kind, signal: voiceAbortController.signal });
        if (process.env.TKC_VOICE_TIMING === "1") {
          const timing = getLastNativeVoiceTiming();
          if (timing) res.set("X-TKC-Voice-Timing", JSON.stringify(timing));
        }
        res.set("Content-Type", "audio/wav");
        res.send(buf);
      } finally {
        req.removeListener("aborted", abortVoice);
      }
    } catch (err) {
      if ((err as any)?.name === "AbortError") return;
      res.status(500).json({ error: String((err as any)?.message || err) });
    }
  });

  // Recipe Grabber Web Importer endpoint with rate limiting & input validation
  app.post("/api/grab-recipe", requireAiAccessToken, textPricingGuard, recipeImportRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({
          success: false,
          code: "INVALID_REQUEST",
          error: "Invalid request payload.",
          message: "Invalid request payload.",
        });
      }

      const { url, rawText, html } = req.body;

      // Validate URL field if provided
      let cleanUrl: string | undefined;
      if (url !== undefined && url !== null) {
        if (typeof url !== "string") {
          return res.status(400).json({ success: false, code: "INVALID_URL", error: "URL parameter must be a string.", message: "URL parameter must be a string." });
        }
        const trimmedUrl = url.trim();
        if (trimmedUrl.length > 2048) {
          return res.status(400).json({ success: false, code: "INVALID_URL", error: "URL exceeds maximum allowed length (2048 characters).", message: "URL exceeds maximum allowed length (2048 characters)." });
        }
        if (trimmedUrl.length > 0) {
          if (!/^https?:\/\//i.test(trimmedUrl)) {
            return res.status(400).json({ success: false, code: "INVALID_URL", error: "Only HTTP and HTTPS URLs are supported.", message: "Only HTTP and HTTPS URLs are supported." });
          }
          cleanUrl = trimmedUrl;
        }
      }

      // Validate rawText field if provided
      let cleanRawText: string | undefined;
      if (rawText !== undefined && rawText !== null) {
        if (typeof rawText !== "string") {
          return res.status(400).json({ success: false, code: "INVALID_REQUEST", error: "rawText parameter must be a string.", message: "rawText parameter must be a string." });
        }
        const trimmedText = rawText.trim();
        if (trimmedText.length > 100000) {
          return res.status(400).json({ success: false, code: "SOURCE_TOO_LARGE", error: "Recipe text exceeds maximum allowed length (100,000 characters).", message: "Recipe text exceeds maximum allowed length (100,000 characters)." });
        }
        if (trimmedText.length > 0) {
          cleanRawText = trimmedText;
        }
      }

      // Validate html field if provided
      let cleanHtml: string | undefined;
      if (html !== undefined && html !== null) {
        if (typeof html !== "string") {
          return res.status(400).json({ success: false, code: "INVALID_REQUEST", error: "html parameter must be a string.", message: "html parameter must be a string." });
        }
        const trimmedHtml = html.trim();
        if (trimmedHtml.length > 500000) {
          return res.status(400).json({ success: false, code: "SOURCE_TOO_LARGE", error: "HTML content exceeds maximum allowed length (500,000 characters).", message: "HTML content exceeds maximum allowed length (500,000 characters)." });
        }
        if (trimmedHtml.length > 0) {
          cleanHtml = trimmedHtml;
        }
      }

      if (!cleanUrl && !cleanRawText && !cleanHtml) {
        return res.status(400).json({
          success: false,
          code: "INVALID_REQUEST",
          error: "Please provide a valid website URL or recipe text to import.",
          message: "Please provide a valid website URL or recipe text to import.",
        });
      }

      const userSelection = parseTextSelectionHeader(req.headers);

      const recipe = await grabRecipeFromWeb({
        url: cleanUrl,
        rawText: cleanRawText,
        html: cleanHtml,
      }, userSelection);

      const hasRecoveredRecipeContent =
        recipe.ingredients.length > 0 ||
        recipe.instructions.length > 0 ||
        Boolean(
          recipe.ingredientChoices?.some((choice) =>
            choice.options.some((option) => option.ingredients.length > 0)
          )
        );

      if (recipe.extractionStatus === "incomplete") {
        const issues = recipe.extractionIssues?.length
          ? recipe.extractionIssues
          : ["The imported recipe is missing required details."];
        if (hasRecoveredRecipeContent) {
          // Preserve recoverable content for review, but do not label the
          // import as a successful complete extraction. The UI disables direct
          // Save and offers Editor completion / paste-text fallback.
          return res.status(200).json({
            success: false,
            status: "incomplete",
            code: "INCOMPLETE_EXTRACTION",
            error: "Part of this recipe was recovered, but it is incomplete and needs review before saving.",
            message: "Review the recovered recipe, complete the missing details in the Editor, or paste the full recipe.",
            issues,
            recipe,
          });
        }
        if (recipe.providerFailure) {
          return res.status(502).json({
            success: false,
            status: "incomplete",
            code: "PROVIDER_FAILURE",
            error: "The recipe needed AI assistance, but the extraction provider did not return a usable result. Please try again or paste the recipe text directly.",
            issues,
          });
        }
        return res.status(422).json({
          success: false,
          status: "incomplete",
          code: "EXTRACTION_FAILED",
          error: "We could not extract a usable recipe from this source. Please verify the URL or paste the recipe text directly.",
          issues,
        });
      }

      return res.json({
        success: true,
        status: "complete",
        recipe,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      const rawCode = typeof error?.code === "string" ? error.code : "";
      const isWafBlock =
        error instanceof WafProtectionError ||
        error?.code === "WAF_PROTECTION_BLOCKED" ||
        errorMsg.includes("WAF_PROTECTION_BLOCKED") ||
        errorMsg.includes("bot protection") ||
        errorMsg.includes("HTTP 402") ||
        errorMsg.includes("HTTP 403") ||
        errorMsg.includes("HTTP 429");

      const isSecurityOrClientError =
        isWafBlock ||
        errorMsg.includes("restricted") ||
        errorMsg.includes("permitted") ||
        errorMsg.includes("Invalid URL") ||
        errorMsg.includes("credentials") ||
        errorMsg.includes("resolve") ||
        errorMsg.includes("timed out") ||
        errorMsg.includes("8s limit") ||
        errorMsg.includes("2MB limit") ||
        errorMsg.includes("size exceeds");

      if (isSecurityOrClientError) {
        console.warn(`[${new Date().toISOString()}] [Client: ${clientIp}] Recipe Import Blocked/Rejected: ${errorMsg}`);
      } else {
        console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Recipe Import Unexpected Error:`, error);
      }

      if (isWafBlock) {
        return res.status(403).json({
          success: false,
          error: "WAF_PROTECTION_BLOCKED",
          code: "WAF_PROTECTION_BLOCKED",
          message:
            "This recipe website is protected by automated bot protection or a Web Application Firewall (Cloudflare/Akamai). Please use the 'Paste Recipe Text / HTML' tab to import directly.",
        });
      }

      if (
        errorMsg.includes("timed out") ||
        errorMsg.includes("8s limit") ||
        rawCode === "TIMEOUT" ||
        rawCode === "ETIMEDOUT"
      ) {
        return res.status(504).json({
          success: false,
          code: "FETCH_TIMEOUT",
          error: "The recipe website took too long to respond. Please try pasting the recipe text directly.",
          message: "The recipe website took too long to respond. Please try pasting the recipe text directly.",
        });
      }

      if (errorMsg.includes("2MB limit") || errorMsg.includes("size exceeds")) {
        return res.status(413).json({
          success: false,
          code: "SOURCE_TOO_LARGE",
          error: "The target website response is too large to process. Please try pasting the recipe text directly.",
          message: "The target website response is too large to process. Please try pasting the recipe text directly.",
        });
      }

      if (
        errorMsg.includes("restricted") ||
        errorMsg.includes("permitted") ||
        errorMsg.includes("Invalid URL") ||
        errorMsg.includes("credentials")
      ) {
        return res.status(400).json({
          success: false,
          code: "INVALID_URL",
          error: "The provided URL is invalid or cannot be fetched.",
          message: "The provided URL is invalid or cannot be fetched.",
        });
      }

      if (
        /(?:failed|unable) to resolve|fetch failed|econnrefused|enotfound|eai_again|econnreset|socket hang up|network/i.test(errorMsg)
      ) {
        return res.status(502).json({
          success: false,
          code: "NETWORK_ERROR",
          error: "The recipe website could not be reached. Check the link or paste the recipe text directly.",
          message: "The recipe website could not be reached. Check the link or paste the recipe text directly.",
        });
      }

      return res.status(500).json({
        success: false,
        code: "EXTRACTION_FAILED",
        error: "Failed to extract recipe from the provided source. Please verify the URL or paste the recipe text directly.",
        message: "Failed to extract recipe from the provided source. Please verify the URL or paste the recipe text directly.",
      });
    }
  });

  // Safe Image Downloader & Proxy endpoint with rate limiting & SSRF protection.
  // SEC-05: the relay consumes outbound bandwidth, so it uses the same runtime
  // authentication policy as the AI routes. Public deployments without an
  // endpoint token fail closed; native/local image importing is unchanged.
  app.post("/api/download-image", requireAiAccessToken, recipeImportRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      const rawUrl = req.body?.imageUrl || req.body?.url;
      if (!rawUrl || typeof rawUrl !== "string" || !rawUrl.trim()) {
        return res.status(400).json({ error: "Missing or invalid imageUrl parameter." });
      }

      const trimmedUrl = rawUrl.trim();
      if (!/^https?:\/\//i.test(trimmedUrl)) {
        return res.status(400).json({ error: "Only HTTP and HTTPS URLs are supported." });
      }

      const { buffer, contentType } = await safeFetchImage(trimmedUrl);

      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Length", buffer.length);
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.status(200).send(buffer);
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.warn(`[${new Date().toISOString()}] [Client: ${clientIp}] Image download failed:`, errorMsg);

      if (
        errorMsg.includes("restricted") ||
        errorMsg.includes("permitted") ||
        errorMsg.includes("Invalid URL") ||
        errorMsg.includes("credentials") ||
        errorMsg.includes("resolve")
      ) {
        return res.status(400).json({ error: "The provided image URL is invalid or restricted." });
      }

      if (errorMsg.includes("non-image response")) {
        return res.status(415).json({
          error:
            "The remote server did not return an image file. Please provide a direct link to a JPEG, PNG, WebP, GIF, or AVIF image.",
        });
      }

      if (errorMsg.includes("timed out") || errorMsg.includes("limit")) {
        return res.status(504).json({ error: errorMsg });
      }

      return res.status(500).json({ error: "Failed to download image from the remote server." });
    }
  });

  // SEC-05: legacy proxy route. It has no current application caller, so it is
  // disabled entirely on public/hosted exposure while remaining available for
  // the supported native/local-browser workflows.
  app.get(
    "/api/proxy-image",
    (_req, res, next) => {
      if (runtimeSecurity.publicExposure) {
        return res.status(404).json({ error: "Not found." });
      }
      return next();
    },
    requireAiAccessToken,
    recipeImportRateLimiter,
    async (req, res) => {
      const rawUrl = req.query?.url;
      if (!rawUrl || typeof rawUrl !== "string" || !rawUrl.trim()) {
        return res.status(400).json({ error: "Missing url parameter." });
      }

      try {
        const { buffer, contentType } = await safeFetchImage(rawUrl.trim());
        res.setHeader("Content-Type", contentType);
        res.setHeader("Content-Length", buffer.length);
        res.setHeader("Cache-Control", "public, max-age=86400");
        return res.status(200).send(buffer);
      } catch (err: any) {
        return res.status(400).json({ error: "Could not proxy image." });
      }
    }
  );

  // AI Nutrition Estimator endpoint with rate limiting & input validation
  app.post("/api/estimate-nutrition", requireAiAccessToken, textPricingGuard, nutritionEstimateRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({
          error: "Invalid request payload.",
        });
      }

      const { servings, ingredients } = req.body;
      const rawTitle = req.body.title || req.body.recipeTitle;
      const title = typeof rawTitle === "string" ? rawTitle.slice(0, 200) : undefined;

      if (!ingredients || !Array.isArray(ingredients) || ingredients.length === 0) {
        return res.status(400).json({
          error: "Please provide a list of ingredients to estimate nutrition.",
        });
      }

      if (ingredients.length > 100) {
        return res.status(400).json({
          error: "Too many ingredients provided. Maximum allowed is 100 ingredients.",
        });
      }

      const userSelection = parseTextSelectionHeader(req.headers);

      const nutrition = await estimateRecipeNutrition({
        title: typeof title === "string" ? title.slice(0, 200) : undefined,
        servings: typeof servings === "number" ? servings : undefined,
        ingredients,
      }, userSelection);

      return res.json({ success: true, nutrition });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Estimation Error:`, errorMsg);

      if (errorMsg.includes("not configured") || errorMsg.includes("GEMINI_API_KEY")) {
        return res.status(503).json({
          error: "Nutrition estimation service is not configured on the server. Please check your environment variables.",
        });
      }

      if (errorMsg.includes("provide a list") || errorMsg.includes("valid ingredient") || errorMsg.includes("Maximum allowed")) {
        return res.status(400).json({
          error: errorMsg,
        });
      }

      if (errorMsg.includes("quota") || errorMsg.includes("demand") || errorMsg.includes("temporarily unavailable") || errorMsg.includes("RESOURCE_EXHAUSTED")) {
        return res.status(503).json({
          error: "Nutrition estimation is temporarily unavailable. Please try again in a moment.",
        });
      }

      return res.status(500).json({
        error: "An unexpected error occurred during nutrition estimation. Please try again.",
      });
    }
  });

  // ==========================================================================
  // AI-5C — READ-ONLY PRODUCT-ACCESS STATUS (INFORMATIONAL, NOT AN AUTHORITY)
  // ==========================================================================
  //
  // AI-5B shipped no such endpoint. AI-5C adds ONE so the client can tell three
  // genuinely different states apart — Basic product access, AI Advanced product
  // access with no usable provider, and an unverifiable status — instead of
  // collapsing them into one generic "not configured" message.
  //
  // THIS ROUTE AUTHORIZES NOTHING.
  //   * It is NOT consulted by any of the seven AI-5B gates below. Those gates ask the
  //     same server-owned AI-5E authority themselves and refuse work independently.
  //   * It mints no receipt, no token, no capability and no signature, and it
  //     never appears in any AI request path.
  //   * A forged, stale or structurally fabricated client belief of `ai_advanced`
  //     changes NOTHING here or on any gated POST: the server already owns the
  //     authoritative decision and never asks the browser for it.
  //   * It never discloses the authority's SOURCE, implementation, environment
  //     variable name or raw value, account source, or any future billing provider.
  //
  // AUTH FIRST: `requireAiAccessToken` runs before the handler, exactly like
  // `/api/providers`, so an unauthenticated caller learns nothing about product
  // state — not Basic, not AI Advanced, not even the contract version — and the
  // authority is invoked ZERO times for an unauthenticated request.
  //
  // EXACTLY ONCE: this handler resolves the authority once per request, reads the
  // resulting canonical access value, and returns. It never asks the authority again.
  //
  // ZERO PROVIDER WORK: no provider selection, no credential resolution, no BYOK
  // lease, no model lookup, no network probe, and no AI route rate-limit bucket is
  // consumed.
  //
  // NO STORE: product access is runtime deployment policy, so BOTH the successful and
  // the authority-unavailable response are explicitly non-cacheable and must never
  // become stale browser/proxy state.
  app.get(
    NUTRITION_PRODUCT_ACCESS_STATUS_ENDPOINT,
    requireAiAccessToken,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const decision = await resolveNutritionProductAccessDecision(
        nutritionProductAccessAuthority,
        req,
      );
      if (decision.status !== "resolved") {
        // TRUTHFUL FAILURE, not a fake Basic: a non-2xx body with NO `tier` and NO
        // `version` is exactly what the unchanged AI-5C reader composes to
        // `product_access_unverified`.
        res.status(503).json(buildNutritionProductAccessUnavailableStatusBody());
        return;
      }
      res.json(buildNutritionProductAccessStatus(decision.access));
    },
  );

  // AI-assisted USDA resolution endpoint (advisory only) with rate limiting &
  // input validation. The client sends ONLY bounded unresolved-ingredient text;
  // the response carries advisory interpretation + USDA search phrases and NO
  // authority (no FDC id, nutrient amount, mass, portion, digest, or Apply
  // token). The client feeds the phrases back through the pinned local USDA
  // catalog + the existing deterministic confidence contract.
  //
  // AI-5B: `ai_interpretation`. This older advisory transport is gated exactly like the
  // canonical AI-1 route below — being the older route is not a reason to remain an
  // entitlement bypass. Order: endpoint auth -> product entitlement -> pricing ->
  // limiter -> handler, so a Basic denial costs zero provider calls.
  app.post("/api/nutrition/resolve-ingredients", requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionResolveRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({ ok: false, error: "Invalid request payload." });
      }
      if (!Array.isArray(req.body.ingredients) || req.body.ingredients.length === 0) {
        return res.status(400).json({ ok: false, error: '"ingredients" must be a non-empty array.' });
      }
      if (req.body.ingredients.length > 25) {
        return res.status(400).json({ ok: false, error: '"ingredients" exceeds maximum length (25).' });
      }

      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await resolveIngredientFoodsOnServer(req.body.ingredients, userSelection);

      if (result.ok !== true) {
        const failure = result as {
          readonly ok: false;
          readonly code: string;
          readonly aiAttempted: boolean;
          readonly aiFailed: boolean;
        };
        if (failure.code === "invalid_request") {
          return res.status(400).json({ ok: false, error: "Invalid resolution request." });
        }
        // AI is an optional assistant: an unavailable/failed resolver is a
        // degradable service state, never a hard failure of the nutrition flow.
        return res.status(503).json({
          ok: false,
          aiAttempted: failure.aiAttempted === true,
          aiFailed: failure.aiFailed === true,
          error: "AI assistance is unavailable. You can continue with USDA search manually.",
        });
      }

      return res.json({
        ok: true,
        version: result.version,
        suggestions: result.suggestions,
        aiAttempted: true,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Resolve Error:`, errorMsg);
      return res.status(500).json({
        ok: false,
        error: "An unexpected error occurred during ingredient resolution.",
      });
    }
  });

  // AI Advanced Nutrition — canonical SEMANTIC INGREDIENT INTERPRETATION (AI-1).
  // The LIVE canonical route: it owns the provider-neutral semantic
  // interpretation contract (`nutrition_ai_advanced_interpretation_v1`) and
  // returns it ONLY after server-side canonical sanitization; the application
  // re-sanitizes the same payload against the exact line refs it requested.
  // The model interprets wording and nothing else — the response can carry no
  // FDC id, gram/mass/density, nutrient, portion, digest, schema, provenance,
  // authorization, or persistence field, at any nesting depth. The v4 advisory
  // resolution route above is unchanged and remains a separate contract.
  //
  // AI-5B: `ai_interpretation`. Entitlement only permits an ATTEMPT: it grants no
  // authority over FDC identity, grams, nutrients, Apply or persistence, so every
  // canonical sanitization and line-ref check below is unchanged.
  app.post("/api/nutrition/interpret-ingredients", requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionInterpretRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({ ok: false, error: "Invalid request payload." });
      }
      if (!Array.isArray(req.body.ingredients) || req.body.ingredients.length === 0) {
        return res.status(400).json({ ok: false, error: '"ingredients" must be a non-empty array.' });
      }
      if (req.body.ingredients.length > 25) {
        return res.status(400).json({ ok: false, error: '"ingredients" exceeds maximum length (25).' });
      }

      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await interpretIngredientsOnServer(req.body.ingredients, userSelection);

      if (result.ok !== true) {
        const failure = result as {
          readonly ok: false;
          readonly code: string;
          readonly aiAttempted: boolean;
          readonly aiFailed: boolean;
        };
        if (failure.code === "invalid_request") {
          return res.status(400).json({ ok: false, error: "Invalid interpretation request." });
        }
        // Semantic interpretation is an optional assistant: an unavailable or
        // failed interpreter degrades to the deterministic/manual workflow.
        return res.status(503).json({
          ok: false,
          aiAttempted: failure.aiAttempted === true,
          aiFailed: failure.aiFailed === true,
          error: "AI assistance is unavailable. You can continue with the deterministic analyzer and manual review.",
        });
      }

      const accepted = result as {
        readonly ok: true;
        readonly contractVersion: string;
        readonly interpretations: ReadonlyArray<unknown>;
      };
      return res.json({
        ok: true,
        contract_version: accepted.contractVersion,
        interpretations: accepted.interpretations,
        aiAttempted: true,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Interpret Error:`, errorMsg);
      return res.status(500).json({
        ok: false,
        error: "An unexpected error occurred during ingredient interpretation.",
      });
    }
  });

  // Phase 9B-2C — TRUE WHOLE-RECIPE AI SEMANTIC INTERPRETATION transport.
  //
  // This route is a TRANSPORT ONLY. Every semantic security boundary lives in the
  // internal operation (`server/wholeRecipeSemanticInterpret.ts`):
  //   closed request sanitization -> server-derived whole-recipe context (F-02)
  //   -> process-scoped semantic authority (F-05) -> server-minted operation id
  //   (F-04) -> ONE provider fallback chain -> strict semantic sanitizer ->
  //   exact target reconciliation (F-03) -> canonical target ordering ->
  //   authenticated `wsem1` semantic-origin receipt.
  // The route deliberately does NOT reproduce any of that, and it does NOT feed
  // the result to the deterministic matcher: the response is INERT authenticated
  // semantics. Matcher consumption, verification and client/UI wiring are 9B-3.
  //
  // AI-5B: `ai_interpretation`. This is another TRANSPORT for AI semantic
  // interpretation under the EXISTING product entitlement — the closed
  // four-feature vocabulary and `nutrition_product_access_v1` are unchanged, and
  // one product feature truthfully gates more than one HTTP route. Entitlement
  // permits an ATTEMPT only: it grants no authority over FDC identity, grams,
  // nutrients, Apply or persistence.
  //
  // MIDDLEWARE ORDER IS MANDATORY and matches the historical semantic route:
  //   auth -> product feature gate -> pricing guard -> SHARED semantic limiter.
  // The product gate runs before pricing, rate limiting, provider selection,
  // credential resolution and model execution, so a Basic caller learns nothing
  // about request validation and consumes no AI budget. Reusing
  // `nutritionInterpretRateLimiter` keeps both semantic transports in ONE
  // cost/rate category so route-switching cannot double the quota.
  app.post("/api/nutrition/interpret-whole-recipe", routeCancellationMiddleware, requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionInterpretRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    // The response carries freshness-bound semantics, execution identity and an
    // origin receipt. It must never become reusable HTTP cache state.
    res.setHeader("Cache-Control", "no-store");

    try {
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      // F-02 / §14: the route NEVER derives or trusts context. It passes the RAW
      // body straight through so the operation's CLOSED request sanitizer can SEE
      // and REFUSE forbidden or unknown fields. Rebuilding only recipe /
      // instructions / targets here would silently DISCARD hostile
      // `context_binding`, `provider_context`, `operation_id`, `origin_receipt`,
      // fdc_id, ... — turning a refusal into a silent success.
      const userSelection = parseTextSelectionHeader(req.headers);
      // The ONLY server options the route may supply are the strictly-parsed,
      // non-secret provider selection and the route-owned abort signal. The
      // internal `registry` / `candidates` / `authority` test seams are NOT
      // reachable from HTTP.
      const result = await interpretWholeRecipeSemantics(req.body, {
        userSelection,
        signal: cancellation.signal,
      });

      if (result.ok !== true) {
        const failure = result as {
          readonly ok: false;
          readonly code: string;
          readonly aiAttempted: boolean;
        };
        // A client-authored request the operation refuses is a 400. Every
        // execution-side failure collapses into ONE generic service class so the
        // route is not an oracle for which internal gate failed.
        if (failure.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_WHOLE_RECIPE_SEMANTIC_REQUEST",
            error: "Invalid whole-recipe semantic interpretation request.",
            aiAttempted: false,
          });
        }
        // Semantic interpretation is an optional assistant: an unavailable or
        // failed interpreter degrades to the deterministic/manual workflow.
        return res.status(503).json({
          ok: false,
          code: "WHOLE_RECIPE_SEMANTIC_UNAVAILABLE",
          error:
            "AI whole-recipe interpretation is unavailable. You can continue with the deterministic analyzer and manual review.",
          aiAttempted: failure.aiAttempted === true,
        });
      }

      const accepted = result as {
        readonly ok: true;
        readonly contract_version: string;
        readonly request_version: string;
        readonly request_id: string;
        readonly context_binding: string;
        readonly semantic_response: ReadonlyArray<unknown>;
        readonly provider_id: string;
        readonly model_id: string;
        readonly operation_id: string;
        readonly origin_receipt: string;
        readonly aiAttempted: true;
      };

      // Field-by-field projection. A spread would leak any future internal field
      // the operation grows, so the response wire is CLOSED by construction.
      return res.status(200).json({
        ok: true,
        contract_version: accepted.contract_version,
        request_version: accepted.request_version,
        request_id: accepted.request_id,
        context_binding: accepted.context_binding,
        semantic_response: accepted.semantic_response,
        provider_id: accepted.provider_id,
        model_id: accepted.model_id,
        operation_id: accepted.operation_id,
        origin_receipt: accepted.origin_receipt,
        aiAttempted: true,
      });
    } catch {
      // Final boundary. The operation normalizes ordinary failures itself; an
      // UNEXPECTED throw is a generic bounded 500. No raw error text, stack,
      // provider payload, credential or request body is ever echoed.
      return res.status(500).json({
        ok: false,
        code: "WHOLE_RECIPE_SEMANTIC_INTERNAL_ERROR",
        error: "An unexpected error occurred during whole-recipe semantic interpretation.",
        aiAttempted: false,
      });
    }
  });

  // Phase 9B-3C — ATOMIC AUTHENTICATED WHOLE-RECIPE RESOLUTION.
  //
  // ONE request performs the whole trust chain inside ONE process execution:
  //   released request materialization -> whole-recipe semantic operation ->
  //   genuine `wsem1` issuance -> Phase 9B-3A same-process MAC verification ->
  //   Phase 9B-3B advisory bridge -> bounded advisory suggestion response.
  //
  // The browser NEVER receives the signing key, NEVER issues a receipt, and
  // NEVER claims to have cryptographically verified anything: it receives
  // advisory SEARCH WORDING only and runs its own local deterministic USDA
  // verification. Issuance and verification share one process-scoped authority,
  // so no second browser round-trip and no cross-process receipt is required.
  //
  // `/api/nutrition/interpret-whole-recipe` above is UNCHANGED and remains the
  // raw signed-semantics contract; this route is additive.
  //
  // AI-5B: `ai_interpretation`. Entitlement only permits an ATTEMPT, so a Basic
  // caller costs ZERO provider work. `authoritativeByLineRef` is deliberately
  // NOT accepted from HTTP: a serialized amount-observation map must never
  // become an authority a client can forge. Amount reconciliation therefore runs
  // in the browser against its own deterministic source evidence.
  app.post("/api/nutrition/resolve-whole-recipe", requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionInterpretRateLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");

    try {
      const userSelection = parseTextSelectionHeader(req.headers);

      // STEP 1 — the released operation. This is the ONLY provider work, and it
      // runs at most one application-level fallback chain.
      const result = await interpretWholeRecipeSemantics(req.body, { userSelection });
      if (result.ok !== true) {
        const failure = result as { readonly code: string; readonly aiAttempted: boolean };
        if (failure.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_WHOLE_RECIPE_RESOLUTION_REQUEST",
            error: "Invalid whole-recipe resolution request.",
            aiAttempted: false,
          });
        }
        return res.status(503).json({
          ok: false,
          code: "WHOLE_RECIPE_RESOLUTION_UNAVAILABLE",
          error:
            "AI whole-recipe resolution is unavailable. You can continue with the deterministic analyzer and manual review.",
          aiAttempted: failure.aiAttempted === true,
        });
      }

      // STEP 2 — the issued envelope, projected field-by-field. A spread would
      // leak any future internal field, so the transport is CLOSED by
      // construction.
      const issued = result as {
        readonly request_id: string;
        readonly context_binding: string;
        readonly semantic_response: ReadonlyArray<unknown>;
        readonly provider_id: string;
        readonly model_id: string;
        readonly operation_id: string;
        readonly origin_receipt: string;
      };
      const bridge = bridgeAuthenticatedSemanticsToAdvisorySuggestions({
        rawRequest: req.body,
        issuedEnvelope: {
          request_id: issued.request_id,
          context_binding: issued.context_binding,
          semantic_response: issued.semantic_response,
          provider_id: issued.provider_id,
          model_id: issued.model_id,
          operation_id: issued.operation_id,
          origin_receipt: issued.origin_receipt,
        },
      });

      // STEP 3 — a verification or adaptation failure yields ZERO suggestions and
      // collapses into the SAME generic service class, so the route is never an
      // oracle for which internal gate refused. No MAC detail, provider
      // exception, prompt, credential, receipt or binding is ever echoed.
      if (bridge.ok !== true) {
        return res.status(503).json({
          ok: false,
          code: "WHOLE_RECIPE_RESOLUTION_UNAVAILABLE",
          error:
            "AI whole-recipe resolution is unavailable. You can continue with the deterministic analyzer and manual review.",
          aiAttempted: true,
        });
      }

      // ADVISORY ONLY. This response carries search WORDING, never an FDC id,
      // catalog or record digest, gram/portion value, nutrient, calorie,
      // acceptance threshold, Apply token or persistence permission.
      //
      // CLOSED PUBLIC ALLOWLIST. The object below is a field-by-field literal
      // with NO spread of the bridge result, so no bridge field — present or
      // added later — can reach the wire. Exactly these keys are public:
      //
      //   ok, contract_version, request_version,
      //   suggestions, withheld, contradicted, inadaptable, aiAttempted
      //
      // The six IDENTITY/AUTHORITY fields stay strictly inside the server:
      //   context_binding  the sha256 digest of the exact context the model saw
      //   operation_id     server-side correlation
      //   origin_receipt   the wsem1 MAC — verified above and never echoed
      //   provider_id      provider identity
      //   model_id         model identity
      //   request_id       request correlation
      //
      // They remain available internally via the bridge for genuine
      // authentication, reconciliation, logging and diagnostics. The browser
      // needs none of them: freshness and mid-flight protection are owned by
      // the application's own request sequence, generation counter, recipe key,
      // session identity and open flag.
      const publicAdvisoryResolution: Record<string, unknown> = {
        ok: true,
        contract_version: "nutrition_ai_authenticated_advisory_suggestions_v1",
        request_version: "nutrition_ai_whole_recipe_interpretation_request_v1",
        suggestions: bridge.suggestions,
        withheld: bridge.withheld,
        contradicted: bridge.contradicted,
        inadaptable: bridge.inadaptable,
        aiAttempted: true,
      };
      return res.status(200).json(publicAdvisoryResolution);
    } catch {
      return res.status(500).json({
        ok: false,
        code: "WHOLE_RECIPE_RESOLUTION_INTERNAL_ERROR",
        error: "An unexpected error occurred during whole-recipe resolution.",
        aiAttempted: false,
      });
    }
  });

  // AI-FIRST ADVANCED NUTRITION — candidate evaluation (pass 2 of Generate).
  //
  // The browser owns the authenticated USDA catalog. It sends the authored recipe
  // source plus bounded, opaque candidate DESCRIPTIONS it discovered locally. The
  // server re-derives the recipe context itself, runs ONE structured provider
  // operation, and returns one bounded decision per target. No FDC id, record
  // digest, gram weight, nutrient, portion, Apply token, provider id or model id
  // crosses the public boundary.
  //
  // Middleware order is the SAME released nutrition-AI order: auth -> product
  // feature gate -> pricing guard -> shared semantic limiter.
  app.post("/api/nutrition/evaluate-candidates", routeCancellationMiddleware, requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionInterpretRateLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await evaluateAiFirstCandidates(req.body, {
        userSelection,
        signal: cancellation.signal,
      });
      if (result.ok !== true) {
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_AI_FIRST_CANDIDATE_REQUEST",
            error: "Invalid AI-first candidate evaluation request.",
            aiAttempted: false,
          });
        }
        return res.status(503).json({
          ok: false,
          code: "AI_FIRST_CANDIDATE_EVALUATION_UNAVAILABLE",
          error:
            "AI candidate evaluation is unavailable. The deterministic review and manual USDA search remain available.",
          aiAttempted: result.aiAttempted === true,
        });
      }
      return res.status(200).json({
        ok: true,
        contract_version: result.contract_version,
        decisions: result.decisions,
        aiAttempted: true,
      });
    } catch {
      return res.status(500).json({
        ok: false,
        code: "AI_FIRST_CANDIDATE_EVALUATION_INTERNAL_ERROR",
        error: "An unexpected error occurred during AI candidate evaluation.",
        aiAttempted: false,
      });
    }
  });

  // ASA-06 COOKING-ADJUSTMENT EVALUATION — ONE bounded whole-recipe culinary
  // pass. The browser sends authored recipe/instructions plus local resolved
  // source descriptions/masses for up to 25 targets; the server re-derives the
  // whole-recipe context and returns bounded retention decisions only. The
  // model never receives an FDC id, digest, nutrient, Apply or save authority;
  // the browser converts each proposal through the genuine Phase 4 dry run.
  //
  // Middleware order is the SAME released nutrition-AI order:
  // auth -> product feature gate -> pricing guard -> shared semantic limiter.
  app.post("/api/nutrition/evaluate-cooking-adjustments", routeCancellationMiddleware, requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionInterpretRateLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await evaluateCookingAdjustments(req.body, {
        userSelection,
        signal: cancellation.signal,
      });
      if (result.ok !== true) {
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_COOKING_ADJUSTMENT_REQUEST",
            error: "Invalid cooking-adjustment evaluation request.",
            aiAttempted: false,
          });
        }
        if (result.code === "invalid_response") {
          return res.status(422).json({
            ok: false,
            code: "INVALID_COOKING_ADJUSTMENT_RESPONSE",
            error: "SHISO returned an unusable cooking analysis. No cooking adjustment was applied; the working review is unchanged.",
            aiAttempted: result.aiAttempted === true,
          });
        }
        return res.status(503).json({
          ok: false,
          code: "COOKING_ADJUSTMENT_EVALUATION_UNAVAILABLE",
          error:
            "Cooking-adjustment evaluation is unavailable. The deterministic review and manual USDA search remain available.",
          aiAttempted: result.aiAttempted === true,
        });
      }
      return res.status(200).json({
        ok: true,
        contract_version: result.contract_version,
        adjustments: result.adjustments,
        aiAttempted: true,
      });
    } catch {
      return res.status(500).json({
        ok: false,
        code: "COOKING_ADJUSTMENT_EVALUATION_INTERNAL_ERROR",
        error: "An unexpected error occurred during cooking-adjustment evaluation.",
        aiAttempted: false,
      });
    }
  });

  // AI NUTRITION RESEARCH — bounded external evidence for locally unresolved foods.
  //
  // The route is a TRANSPORT. The operation owns provider selection, grounded
  // search, SSRF-safe retrieval, extraction, and deterministic scaling. A search
  // URL is never evidence until the server retrieves and inspects the page.
  app.post("/api/nutrition/research-ingredients", routeCancellationMiddleware, requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, nutritionInterpretRateLimiter, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await researchNutritionOnServer(req.body, userSelection, cancellation.signal);
      if (result.ok !== true) {
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_NUTRITION_RESEARCH_REQUEST",
            error: "Invalid nutrition research request.",
            aiAttempted: false,
          });
        }
        if (result.code === "no_supported_evidence") {
          return res.status(200).json({
            ok: false,
            code: "NO_SUPPORTED_RESEARCH_EVIDENCE",
            error: "No reliable external nutrition evidence could be verified for the unresolved ingredients.",
            aiAttempted: result.aiAttempted === true,
            skipped: result.skipped ?? [],
          });
        }
        return res.status(503).json({
          ok: false,
          code: result.code === "web_unavailable"
            ? "WEB_RESEARCH_UNAVAILABLE"
            : "NUTRITION_RESEARCH_UNAVAILABLE",
          error: result.code === "web_unavailable"
            ? "The selected AI provider does not support grounded web research."
            : "Nutrition research is unavailable. The deterministic review and manual USDA search remain available.",
          aiAttempted: result.aiAttempted === true,
          skipped: result.skipped ?? [],
        });
      }
      return res.status(200).json({
        ok: true,
        request_version: result.request_version,
        recipe_digest: result.recipe_digest,
        contributions: result.contributions,
        evidence: result.evidence,
        skipped: result.skipped,
        sources: result.sources,
        aiAttempted: true,
      });
    } catch {
      return res.status(500).json({
        ok: false,
        code: "NUTRITION_RESEARCH_INTERNAL_ERROR",
        error: "An unexpected error occurred during nutrition research.",
        aiAttempted: false,
      });
    }
  });

  // USDA BRANDED FOODS — explicit Advanced-only external lookup.
  //
  // This is NOT an AI route and NOT Basic Nutrition. The user explicitly asks
  // for manufacturer-supplied USDA records for one selected food term. The
  // server reads the key from its own environment, contacts only the fixed
  // official origin, rejects redirects, keeps at most three validated records,
  // and returns canonical source snapshots. Nothing is applied or saved here.
  //
  // Gate order: route cancellation -> endpoint auth -> Advanced entitlement ->
  // dedicated lookup limiter -> handler. A Basic caller costs ZERO upstream
  // requests. No recipe, Vault content, or quantity is sent to USDA.
  app.post(
    "/api/nutrition/branded-foods/search",
    routeCancellationMiddleware,
    requireAiAccessToken,
    requireAdvancedNutritionEditing(nutritionProductAccessAuthority),
    usdaBrandedLookupRateLimiter,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const request = readBrandedLookupRequest(req.body);
      if (!request) {
        return res.status(400).json({
          ok: false,
          code: "USDA_BRANDED_LOOKUP_INVALID_REQUEST",
          error: "Invalid USDA Branded Foods lookup request.",
          aiAttempted: false,
        });
      }
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;

      const result = await lookupUsdaBrandedFoods(request.query, { signal: cancellation.signal });
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;

      if (result.ok !== true) {
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "USDA_BRANDED_LOOKUP_INVALID_REQUEST",
            error: "Invalid USDA Branded Foods lookup request.",
            aiAttempted: false,
          });
        }
        if (result.code === "not_configured") {
          return res.status(503).json({
            ok: false,
            code: "USDA_BRANDED_LOOKUP_NOT_CONFIGURED",
            error: "USDA Branded Foods lookup is not configured on this server.",
            aiAttempted: false,
          });
        }
        if (result.code === "rate_limited") {
          const retryAfter = result.retry_after_seconds;
          if (retryAfter !== undefined) res.setHeader("Retry-After", String(retryAfter));
          return res.status(429).json({
            ok: false,
            code: "USDA_BRANDED_LOOKUP_RATE_LIMITED",
            error: "USDA Branded Foods lookup is temporarily rate limited. Please wait before trying again.",
            aiAttempted: false,
            ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}),
          });
        }
        if (result.code === "timeout") {
          return res.status(504).json({
            ok: false,
            code: "USDA_BRANDED_LOOKUP_TIMEOUT",
            error: "USDA Branded Foods lookup timed out. The ingredient remains unresolved.",
            aiAttempted: false,
          });
        }
        if (result.code === "not_found") {
          return res.status(404).json({
            ok: false,
            code: "USDA_BRANDED_LOOKUP_NOT_FOUND",
            error: "No USDA Branded Foods record was found for that request.",
            aiAttempted: false,
          });
        }
        return res.status(503).json({
          ok: false,
          code: result.code === "auth_failed"
            ? "USDA_BRANDED_LOOKUP_AUTH_FAILED"
            : result.code === "invalid_response"
              ? "USDA_BRANDED_LOOKUP_INVALID_RESPONSE"
              : "USDA_BRANDED_LOOKUP_UNAVAILABLE",
          error: result.code === "auth_failed"
            ? "USDA Branded Foods lookup is not authorized by the server configuration."
            : result.code === "invalid_response"
              ? "USDA Branded Foods returned an unusable response. The ingredient remains unresolved."
              : "USDA Branded Foods lookup is temporarily unavailable. The ingredient remains unresolved.",
          aiAttempted: false,
        });
      }

      return res.status(200).json({
        ok: true,
        request_version: USDA_BRANDED_LOOKUP_RESPONSE_VERSION,
        line_ref: request.line_ref,
        query: result.query,
        total_hits: result.total_hits,
        candidates: result.candidates,
        cache_status: result.cache_status,
        retrieved_at: result.retrieved_at,
        signing_public_key: result.signing_public_key,
        signing_key_id: result.signing_key_id,
        limitations: [
          "USDA Branded Foods are manufacturer-supplied label records, not analytically measured generic foods.",
          "A branded product is a representative estimate unless the authored ingredient names the brand.",
          "USDA is not sent the recipe, the Vault, or the recipe quantity.",
        ],
      });
    }
  );

  // USDA BRANDED FOODS — server-authoritative verification at Apply.
  //
  // The client may have shown a branded contribution in the working review, but
  // it cannot make it trusted. This route looks up the SERVER-HELD verified source
  // snapshot, deterministically recomputes the contribution from that snapshot
  // and the exact local target, and rejects any mismatch. On success it returns a
  // fresh verification bound to the canonical contribution digest. No USDA call
  // and no browser nutrient value is trusted here.
  app.post(
    "/api/nutrition/branded-foods/verify",
    routeCancellationMiddleware,
    requireAiAccessToken,
    requireAdvancedNutritionEditing(nutritionProductAccessAuthority),
    usdaBrandedLookupRateLimiter,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      const result = verifyUsdaBrandedContributions(req.body);
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      if (result.ok !== true) {
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "USDA_BRANDED_VERIFICATION_INVALID_REQUEST",
            error: "Invalid USDA Branded Foods verification request.",
            aiAttempted: false,
          });
        }
        if (result.code === "not_configured") {
          return res.status(503).json({
            ok: false,
            code: "USDA_BRANDED_VERIFICATION_NOT_CONFIGURED",
            error: "USDA Branded Foods signing is not configured on this server. Branded Apply is unavailable.",
            aiAttempted: false,
          });
        }
        if (result.code === "evidence_expired") {
          return res.status(409).json({
            ok: false,
            code: "USDA_BRANDED_VERIFICATION_EXPIRED",
            error: "The USDA Branded Foods source evidence is no longer available. Search again before applying.",
            aiAttempted: false,
          });
        }
        if (result.code === "evidence_mismatch") {
          return res.status(409).json({
            ok: false,
            code: "USDA_BRANDED_VERIFICATION_EVIDENCE_MISMATCH",
            error: "The USDA Branded Foods evidence changed and was not applied. Review the product again.",
            aiAttempted: false,
          });
        }
        return res.status(422).json({
          ok: false,
          code: "USDA_BRANDED_VERIFICATION_UNSUPPORTED_TARGET",
          error: "This branded product cannot be scaled for the current ingredient quantity.",
          aiAttempted: false,
        });
      }
      return res.status(200).json({
        ok: true,
        request_version: USDA_BRANDED_VERIFICATION_RESPONSE_VERSION,
        signing_public_key: result.signing_public_key,
        signing_key_id: result.signing_key_id,
        items: result.items,
      });
    }
  );

  // SHISO — the conversational companion.
  //
  // This route is deliberately THIN. It owns exactly one decision: given a
  // bounded turn, what should Shiso say or ask for next? It has no recipe state,
  // no nutrition state and NO USDA access, because the pinned bundle is
  // authenticated in the browser. A model response can only be a bounded reply
  // or a request for one of the closed tools in `src/core/shiso/protocol.ts`;
  // there is no path from model output to JavaScript, a shell command, a
  // filesystem path, a database query or an external URL.
  //
  // Gate order keeps authentication first, then applies the tighter SHISO
  // bucket before product authority and pricing work:
  //   auth -> rate limit -> product entitlement -> pricing guard -> handler.
  // `ai_interpretation` is reused because Shiso interprets; this introduces no
  // fifth entitlement feature.
  app.post(
    "/api/shiso/turn",
    routeCancellationMiddleware,
    requireAiAccessToken,
    shisoConversationRateLimiter,
    requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"),
    textPricingGuard,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      try {
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        const body = readShisoTurnRequest(req.body);
        if (body === null) {
          return res.status(400).json({
            ok: false,
            code: "invalid_request",
            message: "That chat message could not be read.",
            aiAttempted: false,
          });
        }
        const userSelection = parseTextSelectionHeader(req.headers);
        // ASA-02-F1: one authoritative objective-turn lease spans every decision.
        let execution: ShisoExecutionLease | null = null;
        if (body.execution_turn_id) {
          execution = joinShisoExecutionLease(body.execution_turn_id);
          if (!execution) {
            return res.status(400).json({
              ok: false,
              code: "invalid_request",
              message: "This Shiso turn has expired. Start a new message.",
              aiAttempted: false,
            });
          }
        } else {
          // A mid-turn request without its server-issued lease must not silently
          // receive a fresh physical allowance or deadline. Backward counters are
          // not execution authority.
          if (body.model_invocations_used > 0 || body.observation !== undefined) {
            return res.status(400).json({
              ok: false,
              code: "invalid_request",
              message: "This Shiso turn has expired. Start a new message.",
              aiAttempted: false,
            });
          }
          execution = createShisoExecutionLease();
        }
        if (Date.now() >= execution.deadlineAt || execution.remainingAttempts() <= 0) {
          const expired = {
            ok: false as const,
            code: "budget_exhausted" as const,
            message: "This Shiso turn reached its execution deadline or physical attempt budget. Start a new message.",
            aiAttempted: false,
            execution_turn_id: execution.id,
            execution_attempts_remaining: execution.remainingAttempts(),
            execution_deadline_at: execution.deadlineAt,
          };
          execution.release();
          return res.status(429).json(expired);
        }
        let result: Awaited<ReturnType<typeof runShisoTurn>>;
        try {
          result = await runShisoTurn(body, {
            userSelection,
            signal: cancellation.signal,
            execution,
          });
        } catch (error) {
          execution.release();
          throw error;
        }
        const executionView = {
          execution_turn_id: execution.id,
          execution_attempts_remaining: execution.remainingAttempts(),
          execution_deadline_at: execution.deadlineAt,
        };
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) {
          execution.release();
          return;
        }
        const terminal = result.ok !== true || result.kind === "reply";
        if (terminal) execution.release();
        if (result.ok !== true) {
          const status = result.code === "budget_exhausted" ? 429 : 503;
          return res.status(status).json({
            ok: false,
            code: result.code,
            message: result.message,
            aiAttempted: result.aiAttempted,
            ...(typeof result.aiAttempts === "number" ? { aiAttempts: result.aiAttempts } : {}),
            ...executionView,
          });
        }
        if (result.kind === "reply") {
          return res.status(200).json({
            ok: true,
            kind: "reply",
            text: result.text,
            proposals: result.proposals,
            model_invocations_used: result.model_invocations_used,
            tool_calls_used: result.tool_calls_used,
            ...(typeof result.research_calls_used === "number" ? { research_calls_used: result.research_calls_used } : {}),
            ...(typeof result.aiAttempts === "number" ? { aiAttempts: result.aiAttempts } : {}),
            ...executionView,
          });
        }
        return res.status(200).json({
          ok: true,
          kind: "tool_request",
          tool: result.tool,
          args: result.args,
          model_invocations_used: result.model_invocations_used,
          tool_calls_used: result.tool_calls_used,
          ...(typeof result.research_calls_used === "number" ? { research_calls_used: result.research_calls_used } : {}),
          ...(typeof result.aiAttempts === "number" ? { aiAttempts: result.aiAttempts } : {}),
          ...executionView,
        });
      } catch {
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        return res.status(500).json({
          ok: false,
          code: "internal_error",
          message: "Shiso hit an application error before completing this turn. No Vault changes were made; try again or report the issue.",
          aiAttempted: false,
        });
      } finally {
        routeState.cleanup();
      }
    },
  );

  // ACI-04 — autonomous culinary research. The route is a TRANSPORT. The
  // operation owns provider selection, the bounded research turn, SSRF-safe
  // retrieval of EVERY cited page, verbatim quote verification and Guardian
  // Pass. A citation is a lead, never evidence. The result is read-only and
  // carries no Vault, recipe, nutrition or save authority.
  app.post(
    "/api/shiso/research",
    routeCancellationMiddleware,
    requireAiAccessToken,
    shisoResearchRateLimiter,
  kitchenInterpretRateLimiter,
    textPricingGuard,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      try {
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        const userSelection = parseTextSelectionHeader(req.headers);
        const result = await researchCulinaryOnServer(req.body, userSelection, cancellation.signal);
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        if (result.ok === true) return res.status(200).json(result);
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_CULINARY_RESEARCH_REQUEST",
            message: "Invalid culinary research request.",
            aiAttempted: false,
          });
        }
        if (result.code === "web_unavailable") {
          return res.status(200).json({
            ok: false,
            code: "WEB_RESEARCH_UNAVAILABLE",
            message: result.message,
            aiAttempted: false,
          });
        }
        if (result.code === "no_supported_evidence") {
          return res.status(200).json({
            ok: false,
            code: "NO_SUPPORTED_RESEARCH_EVIDENCE",
            message: result.message,
            aiAttempted: result.aiAttempted === true,
            ...(result.skipped_sources ? { skipped_sources: result.skipped_sources } : {}),
          });
        }
        return res.status(503).json({
          ok: false,
          code: "CULINARY_RESEARCH_UNAVAILABLE",
          message: result.message,
          aiAttempted: result.aiAttempted === true,
          ...(result.skipped_sources ? { skipped_sources: result.skipped_sources } : {}),
        });
      } catch {
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        return res.status(500).json({
          ok: false,
          code: "CULINARY_RESEARCH_INTERNAL_ERROR",
          message: "An unexpected error occurred during culinary research.",
          aiAttempted: false,
        });
      } finally {
        routeState.cleanup();
      }
    },
  );

  // KCI-01 — bounded provider-backed recipe discovery. This route is the
  // discovery transport only: it returns provider-cited search CANDIDATES and
  // never retrieves/extracts a recipe or writes to the Vault. The existing
  // Recipe Grabber and canonical save owners remain the only retrieval/save
  // authorities.
  app.post(
    "/api/shiso/recipe-discovery",
    routeCancellationMiddleware,
    requireAiAccessToken,
    shisoRecipeDiscoveryRateLimiter,
    kitchenInterpretRateLimiter,
    textPricingGuard,
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      const routeState = cancellationFor(req);
      const cancellation = routeState.controller;
      try {
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        const userSelection = parseTextSelectionHeader(req.headers);
        const result = await discoverRecipesOnServer(req.body, userSelection, cancellation.signal);
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        if (result.ok === true) return res.status(200).json(result);
        if (result.code === "invalid_request") {
          return res.status(400).json({
            ok: false,
            code: "INVALID_RECIPE_DISCOVERY_REQUEST",
            message: "Invalid recipe discovery request.",
            aiAttempted: false,
          });
        }
        if (result.code === "web_unavailable") {
          return res.status(200).json({
            ok: false,
            code: "WEB_RESEARCH_UNAVAILABLE",
            message: result.message,
            aiAttempted: false,
          });
        }
        if (result.code === "no_candidates") {
          return res.status(200).json({
            ok: false,
            code: "NO_RECIPE_CANDIDATES",
            message: result.message,
            aiAttempted: result.aiAttempted === true,
          });
        }
        if (result.code === "cancelled") {
          return res.status(503).json({
            ok: false,
            code: "RECIPE_DISCOVERY_CANCELLED",
            message: result.message,
            aiAttempted: result.aiAttempted === true,
          });
        }
        return res.status(503).json({
          ok: false,
          code: "RECIPE_DISCOVERY_UNAVAILABLE",
          message: result.message,
          aiAttempted: result.aiAttempted === true,
        });
      } catch {
        if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
        return res.status(500).json({
          ok: false,
          code: "RECIPE_DISCOVERY_INTERNAL_ERROR",
          message: "An unexpected error occurred during recipe discovery.",
          aiAttempted: false,
        });
      } finally {
        routeState.cleanup();
      }
    },
  );

  // SHISO AI-first nutrient analysis. This is a bounded structured estimate,
  // kept separate from the deterministic USDA mass-estimate endpoint. Its
  // output carries no USDA identity and remains advisory until reviewed/applied.
  app.post("/api/shiso/nutrition", routeCancellationMiddleware, requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_interpretation"), textPricingGuard, shisoConversationRateLimiter, async (req, res) => {
    const routeState = cancellationFor(req);
    const cancellation = routeState.controller;
    try {
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      const selection = parseTextSelectionHeader(req.headers);
      const result = await estimateRecipeNutrientsWithAi(req.body, selection, cancellation.signal);
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      if (result.ok === true) return res.json(result);
      const status = result.code === 'unavailable' ? 503 : result.code === 'provider_error' ? 502 : result.code === 'request_too_large' ? 413 : 400;
      return res.status(status).json({ ok: false, code: result.code, ...(result.reason ? { reason: result.reason } : {}) });
    } catch (error) {
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      throw error;
    } finally {
      routeState.cleanup();
    }
  });

  // AI-2B — live provider-neutral candidate PLANNING for the frozen
  // `nutrition_ai_advanced_plan_v1` contract. Deliberately SEPARATE from the
  // canonical interpretation route above: no shared request state, no shared
  // response schema, no mixed discriminator, and its own rate-limit bucket. The
  // model receives ONLY opaque candidate refs, display descriptions and
  // semantic tags as untrusted data; the response is rebuilt field-by-field
  // against the frozen WIRE keys after canonical sanitization (envelope-only
  // `plan_version`), the request identity echoed back is the SERVER-VALIDATED id
  // and never a model-produced value, and the returned plan is INERT: this route
  // never applies a plan, mutates working state, persists, or resolves nutrition.
  //
  // AI-5B: `ai_candidate_orchestration`.
  app.post("/api/nutrition/plan-ingredients", requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_candidate_orchestration"), textPricingGuard, nutritionPlanRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await planIngredientsOnServer(req.body, userSelection);

      if (result.ok !== true) {
        const failure = result as {
          readonly ok: false;
          readonly code: string;
          readonly aiAttempted: boolean;
          readonly aiFailed: boolean;
        };
        if (failure.code === "invalid_request") {
          return res.status(400).json({ ok: false, error: "Invalid planning request." });
        }
        // Candidate planning is an optional assistant: an unavailable, failed or
        // unusable planner degrades to the deterministic/manual workflow. There is
        // no fallback to an invented candidate, the AI-1 text resolver, an
        // automatic manual search, or an arbitrary FDC lookup.
        return res.status(503).json({
          ok: false,
          aiAttempted: failure.aiAttempted === true,
          aiFailed: failure.aiFailed === true,
          error: "AI planning is unavailable. You can continue with the deterministic analyzer and manual review.",
        });
      }

      const accepted = result as {
        readonly ok: true;
        readonly requestId: string;
        readonly plan: unknown;
      };
      // `request_id` is transport identity only: it is echoed from the
      // server-validated request and never sent to the model. The plan payload
      // itself carries no request id and no per-entry `plan_version`.
      return res.json({
        ok: true,
        request_id: accepted.requestId,
        plan: accepted.plan,
        aiAttempted: true,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Plan Error:`, errorMsg);
      return res.status(500).json({
        ok: false,
        error: "An unexpected error occurred during ingredient planning.",
      });
    }
  });

  // AI-3 bounded mass estimate endpoint. DEDICATED route, limiter and wire
  // owner: it never shares the AI-2B planning route, and it grants no identity,
  // portion, nutrient, persistence or Apply authority.
  //
  // AI-5B: `ai_bounded_mass_estimation`. Entitlement is not mass authority: a genuine
  // AI Advanced pass-through here still cannot decide grams.
  app.post("/api/nutrition/estimate-mass", requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_bounded_mass_estimation"), textPricingGuard, nutritionMassEstimateRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await estimateMassOnServer(req.body, userSelection);

      if (result.ok !== true) {
        const failure = result as {
          readonly ok: false;
          readonly code: string;
          readonly aiAttempted: boolean;
          readonly aiFailed: boolean;
        };
        if (failure.code === "invalid_request" || failure.code === "too_many_lines" || failure.code === "request_too_large") {
          return res.status(400).json({ ok: false, error: "Invalid estimate request." });
        }
        // Estimation is an optional assistant. There is no fallback to an
        // invented gram value, an authenticated portion, or a manual estimate.
        return res.status(503).json({
          ok: false,
          aiAttempted: failure.aiAttempted === true,
          aiFailed: failure.aiFailed === true,
          error: "AI mass estimation is unavailable. You can continue with the deterministic analyzer and manual review.",
        });
      }

      const accepted = result as {
        readonly ok: true;
        readonly request_id: string;
        readonly estimates: unknown;
      };
      // `request_id` is transport identity only: it is echoed from the
      // server-validated request and never sent to the model.
      return res.json({
        ok: true,
        request_id: accepted.request_id,
        estimates: accepted.estimates,
        aiAttempted: true,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Estimate Error:`, errorMsg);
      return res.status(500).json({
        ok: false,
        error: "An unexpected error occurred during mass estimation.",
      });
    }
  });

  // AI-4C WHOLE-RECIPE SEMANTIC INTERPRETATION (transport only). DEDICATED
  // route, limiter and wire owner: it never shares the AI-3 estimate route, the
  // AI-2B planning route or the AI-1 interpretation route, and it grants no
  // identity, mass, nutrient, eligibility, persistence or Apply authority.
  //
  // The client supplies AUTHORED RECIPE SOURCE DATA ONLY (ingredients + steps).
  // It does NOT supply, choose, order, extend or annotate the model-facing
  // evidence: the server runs the real Phase 4 adaptation and the real AI-4B
  // deterministic extractor, so the AI-4A context the model sees is SERVER-
  // DERIVED. A caller-supplied envelope/targets payload is refused by name.
  // There is no generic provider proxy here: the model cannot be given arbitrary
  // instructions, an arbitrary recipe object, or any application state.
  //
  // The response is a bounded semantic PROPOSAL plus the deterministic CONTEXT
  // BINDING of the exact model input (a freshness/equality binding — NOT
  // authenticated nutrition provenance). This route NEVER applies the proposal,
  // reconciles it with nutrition state, mutates working state, persists, or
  // changes serving counts; reconciliation is AI-4D.
  //
  // AI-4E: on SUCCESS ONLY it also issues an opaque server-authenticated ORIGIN
  // RECEIPT over the exact canonical wire, so the reconciliation route can prove
  // the wire really came through THIS authorized execution path. The receipt is not
  // in the proposal, not in the prompt, and not something the model ever sees.
  //
  // AI-5B: `ai_recipe_context_review`.
  app.post("/api/nutrition/recipe-context", requireAiAccessToken, requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_recipe_context_review"), textPricingGuard, nutritionContextRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      const userSelection = parseTextSelectionHeader(req.headers);
      const result = await interpretRecipeContextOnServer(req.body, { userSelection });

      if (result.ok !== true) {
        const failure = result as {
          readonly ok: false;
          readonly code: string;
          readonly aiAttempted: boolean;
          readonly aiFailed: boolean;
        };
        // Deterministic refusals (malformed request, unsafe context, bounds) are
        // 400 and cost ZERO provider calls. Interpretation is an optional
        // assistant: there is no fallback to an invented reading, a
        // deterministic-signal copy, or any nutrition authority.
        if (
          failure.code === "invalid_request" ||
          failure.code === "unsupported_request_version" ||
          failure.code === "invalid_recipe" ||
          failure.code === "no_targets" ||
          failure.code === "too_many_targets" ||
          failure.code === "request_too_large" ||
          failure.code === "capability_unavailable"
        ) {
          return res.status(400).json({ ok: false, error: "Invalid recipe-context request." });
        }
        return res.status(503).json({
          ok: false,
          aiAttempted: failure.aiAttempted === true,
          aiFailed: failure.aiFailed === true,
          error: "AI recipe-context interpretation is unavailable. You can continue with the deterministic analyzer and manual review.",
        });
      }

      const accepted = result as {
        readonly ok: true;
        readonly requestId: string;
        readonly wire: unknown;
      };
      // AI-4E ORIGIN RECEIPT — issued on SUCCESS ONLY, after provider bounds, the
      // AI-4A proposal sanitizer, line-ref validation, relation-graph validation and
      // the canonical wire rebuild all accepted this wire. No failure path above
      // reaches this line, so a refused request never receives a receipt.
      //
      // `origin_receipt` is a SERVER TRANSPORT AUTHENTICATION ARTIFACT that travels
      // as a SIBLING of the wire, never inside the AI-4A proposal, never into the
      // provider prompt, and never into the model. It is NOT a provider signature and
      // NOT nutrition provenance: `ai_recipe_context` stays non-authenticated.
      const origin = recipeContextOriginReceipts.issue(accepted.wire);
      if (!origin.ok) {
        // An internal invariant: the authorized AI-4C path always yields a canonical
        // wire. Fail closed rather than ship an unauthenticated review.
        console.error(
          `[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Recipe Context: refusing to issue an origin receipt for a non-canonical wire`,
        );
        return res.status(500).json({
          ok: false,
          error: "An unexpected error occurred during recipe-context interpretation.",
        });
      }
      // `request_id` and `context_binding` are transport-local: the id is echoed
      // from the server-validated request, and the context binding is computed
      // locally by deterministic code over the exact server-derived model input.
      // Neither is ever model-produced or sent to the model, and the binding form
      // keeps recipe text out of the response body.
      return res.json({
        ok: true,
        request_id: accepted.requestId,
        proposal: (accepted.wire as { proposal: unknown }).proposal,
        context_binding: (accepted.wire as { context_binding: string }).context_binding,
        origin_receipt: origin.receipt,
        aiAttempted: true,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Recipe Context Error:`, errorMsg);
      return res.status(500).json({
        ok: false,
        error: "An unexpected error occurred during recipe-context interpretation.",
      });
    }
  });

  // AI-4D2 EXPLICIT-REVIEW RECONCILIATION endpoint, ORIGIN-GATED by AI-4E and
  // PRODUCT-GATED by AI-5B.
  //
  // AI-5B — RECONCILE STILL REQUIRES CURRENT ENTITLEMENT. This route performs no
  // provider call, but it is part of the entitled AI-4 review feature, so a receipt
  // from an earlier entitled request must NOT become a permanent entitlement bypass
  // after product access is absent. Product access is therefore re-checked on EVERY
  // reconcile request, not carried by the receipt and not inherited from the AI-4C
  // response. Entitlement is an ADDITIONAL product gate; it does not replace, weaken
  // or reorder origin authentication.
  //
  // ORDER: endpoint auth -> AI-5B product entitlement -> origin-receipt verification ->
  // D1 reconciliation. `textPricingGuard` remains deliberately absent (no model, no
  // spend), and the pre-existing reconcile limiter is untouched.
  //
  // This is the ONLY transport for turning an untrusted AI-4C wire into an inert
  // AI-4D1 CURRENT review plan. It is PURE DETERMINISTIC CODE: the server re-
  // derives the CURRENT context from the authored recipe source data and
  // reconciles the wire against it. NO PROVIDER IS INVOLVED, so this route
  // deliberately omits `textPricingGuard` (there is no model, no spend and no
  // pricing to verify) and uses its own small bucket so reconciling can neither
  // consume nor be blocked by the AI-4C interpretation budget. Receipt verification
  // is LOCAL CRYPTOGRAPHY inside that existing budget: no new endpoint, no new
  // limiter.
  //
  // AI-4E TRUST CHAIN — BOTH GATES ARE REQUIRED, IN THIS ORDER
  //   0. AI-5B PRODUCT ENTITLEMENT: `requireAiAccessToken`, then the AI-5B gate. Both
  //      run before any receipt work, and neither is client-controlled.
  //   1. closed-key validation of the public body
  //   2. SERVER-AUTHENTICATED AI-4C ORIGIN: the receipt is verified against the EXACT
  //      submitted wire, and the wire is strictly re-read and canonicalized first, so
  //      a fabricated wire can never be authenticated
  //   3. only then AI-4D1 CURRENTNESS: fresh context derivation + request correlation
  //
  // This closes audit finding I-1: before AI-4E, a knowledgeable authenticated caller
  // could fabricate a contract-valid wire and be told CURRENT. Origin failure is NOT
  // staleness, so it never reuses `stale_context`.
  //
  // It NEVER applies anything: the response is an inert plan the client can only
  // show to the user. Acceptance is a separate, later, USER-initiated step in the
  // client, and nothing here mutates nutrition state, persists, or changes Apply.
  app.post(
    "/api/nutrition/recipe-context/reconcile",
    requireAiAccessToken,
    requireNutritionProductFeature(nutritionProductAccessAuthority, "ai_recipe_context_review"),
    nutritionContextReconcileRateLimiter,
    async (req, res) => {
      const clientIp = getClientIp(req);

      try {
        // ORIGIN AUTHENTICATION FIRST. `readRecipeContextOriginEnvelope` consumes the
        // receipt and returns a field-by-field rebuild of the EXISTING closed D1 body,
        // so the receipt never flows into the adapter and the adapter keeps its pure,
        // offline, provider-free contract.
        const envelope = readRecipeContextOriginEnvelope(req.body, recipeContextOriginReceipts);
        if (envelope.ok !== true) {
          // Non-strict narrowing: read the bounded code through an accessor.
          const envelopeCode = (envelope as { readonly code: string }).code;
          if (envelopeCode === "origin_unverified") {
            // ONE bounded public class for a missing, malformed and wrong receipt, and
            // for a wire the server never issued. No MAC, secret, payload, hash,
            // parser detail, provider text, stack or path is ever echoed, and no
            // provider call is made.
            return res.status(400).json({
              ok: false,
              code: "origin_unverified",
              error:
                "This AI review was not issued by this server. Run the review again.",
            });
          }
          return res.status(400).json({
            ok: false,
            code: envelopeCode,
            error: "Invalid recipe-context reconciliation request.",
          });
        }

        const result = reconcileRecipeContextOnServer(envelope.body);
        if (result.ok !== true) {
          // Non-strict narrowing: read the bounded code through an accessor.
          const code = (result as { ok: false; code: string }).code;
          // Deterministic refusals cost nothing. A MISMATCH or STALE context is a
          // 409 because the client's review is out of date, not malformed.
          if (code === "request_mismatch") {
            return res.status(409).json({
              ok: false,
              code,
              error: "This AI review answers a different request. Run the review again.",
            });
          }
          if (code === "stale_context") {
            return res.status(409).json({
              ok: false,
              code,
              error: "The recipe changed while AI was reviewing it. Run the review again.",
            });
          }
          if (code === "invalid_context") {
            return res.status(400).json({
              ok: false,
              code,
              error: "The recipe context could not be prepared for review.",
            });
          }
          // `invalid_input` (shape/keys/bounds) and `invalid_wire` (unusable model
          // output) are both deterministic refusals with no provider text echoed.
          return res.status(400).json({
            ok: false,
            code,
            error:
              code === "invalid_wire"
                ? "AI returned an unusable recipe interpretation. Run the review again."
                : "Invalid recipe-context reconciliation request.",
          });
        }

        const accepted = result as { readonly ok: true; readonly reconciliation: unknown };
        return res.json({ ok: true, reconciliation: accepted.reconciliation });
      } catch (error: any) {
        const errorMsg = error?.message || "";
        console.error(
          `[${new Date().toISOString()}] [Client: ${clientIp}] Nutrition Recipe Context Reconcile Error:`,
          errorMsg,
        );
        return res.status(500).json({
          ok: false,
          error: "An unexpected error occurred during recipe-context reconciliation.",
        });
      }
    },
  );

  // AI Vault Intelligence Metadata Recovery endpoint with rate limiting & validation
  app.post("/api/recover-metadata", requireAiAccessToken, textPricingGuard, metadataRecoveryRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({
          error: "Invalid request payload.",
        });
      }

      const { title, rawMarkdown, ingredients, instructions, notes, existingMetadata, targetFields } = req.body;

      if (!title && !rawMarkdown && (!ingredients || ingredients.length === 0)) {
        return res.status(400).json({
          error: "Please provide a recipe title, raw markdown, or ingredients to recover metadata.",
        });
      }

      // Protect against oversized payloads
      if (rawMarkdown && typeof rawMarkdown === "string" && rawMarkdown.length > 100000) {
        return res.status(400).json({
          error: "Recipe content exceeds maximum allowed length (100,000 characters).",
        });
      }

      const userSelection = parseTextSelectionHeader(req.headers);

      const result = await recoverRecipeMetadata({
        title: typeof title === "string" ? title.slice(0, 300) : undefined,
        rawMarkdown: typeof rawMarkdown === "string" ? rawMarkdown : undefined,
        ingredients: Array.isArray(ingredients) ? ingredients.slice(0, 100) : undefined,
        instructions: Array.isArray(instructions) ? instructions.slice(0, 100) : undefined,
        notes: typeof notes === "string" ? notes.slice(0, 10000) : undefined,
        existingMetadata: typeof existingMetadata === "object" && existingMetadata !== null ? existingMetadata : undefined,
        targetFields: Array.isArray(targetFields) ? targetFields : undefined,
      }, userSelection);

      return res.json({ success: true, recovered: result });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Metadata Recovery Error:`, errorMsg);

      return res.status(500).json({
        error: "An unexpected error occurred during metadata recovery. Please try again.",
      });
    }
  });

  // Ask My Kitchen question interpretation endpoint with rate limiting & input
  // validation. Accepts ONLY a question (no recipe/vault data), interprets it
  // into a structured KitchenQuery, and returns it: the client performs the
  // deterministic local retrieval (searchKitchenRecipes).
  app.post("/api/kitchen/interpret", requireAiAccessToken, textPricingGuard, kitchenInterpretRateLimiter, async (req, res) => {
    const clientIp = getClientIp(req);

    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({
          ok: false,
          error: "Invalid request payload.",
        });
      }

      const rawQuestion = req.body.question;
      if (typeof rawQuestion !== "string") {
        return res.status(400).json({
          ok: false,
          error: '"question" must be a string.',
        });
      }

      const question = rawQuestion.trim();
      if (!question) {
        return res.status(400).json({
          ok: false,
          error: '"question" is required.',
        });
      }
      if (question.length > 500) {
        return res.status(400).json({
          ok: false,
          error: '"question" exceeds maximum length (500 characters).',
        });
      }

      const userSelection = parseTextSelectionHeader(req.headers);

      const result = await interpretKitchenQuestionOnServer(question, userSelection);
      if (!result.ok) {
        // If the AI interpreter was present but failed to produce a usable query,
        // the problem is an upstream/model failure, not the user's wording — so
        // surface an unavailable-service status instead of "could not understand".
        if (result.aiAttempted && result.aiFailed) {
          return res.status(503).json({
            ok: false,
            source: result.source,
            error: "The interpretation service is temporarily unavailable. Please try again.",
          });
        }
        return res.status(422).json({
          ok: false,
          source: result.source,
          error: result.error,
        });
      }

      return res.json({
        ok: true,
        source: result.source,
        intent: result.intent,
        aiAttempted: result.aiAttempted === true,
        aiFailed: result.aiFailed === true,
      });
    } catch (error: any) {
      const errorMsg = error?.message || "";
      console.error(`[${new Date().toISOString()}] [Client: ${clientIp}] Kitchen Interpretation Error:`, errorMsg);
      return res.status(500).json({
        ok: false,
        error: "An unexpected error occurred while interpreting the question. Please try again.",
      });
    }
  });

  // Read-only AI provider status/config surface (boolean/capability metadata
  // ONLY — never secrets, token values, or masked substrings). No network probe
  // is performed. Gated like the other AI endpoints so a public host requires a
  // bearer token; when unset (local) it is open.
  app.get("/api/providers", requireAiAccessToken, async (req, res) => {
    // NUT-INTEL-01-LA1-F2: readiness is described by the SAME effective
    // selection authority execution uses. A valid operator pin wins for every
    // client preference. With no pin, an exact native request is validated
    // against its account/model; a cold bridge catalog is refreshed through the
    // existing bounded, authenticated, non-spending status path first. No
    // inference occurs here.
    const selection = parseTextSelectionHeader(req.headers);
    const pinned = getTextSelection();
    let selectionTruth: { providerId: string; ready: boolean } | undefined;

    if (pinned.selectionMode === "server_managed") {
      // Operator pin precedence is the SAME authority execution uses. Readiness
      // must follow the effective pinned provider for every client preference
      // (native, environment BYOK, session BYOK, or server-default), not only
      // when the inert preference happens to be native.
      const providerId = pinned.selectedProviderId ?? "server_managed";
      const ready = pinned.valid && resolveExecutableTextCandidates(
        "nutrition",
        getRegisteredProviders(),
        selection,
      ).length > 0;
      selectionTruth = { providerId, ready };
    } else if (isNativePlanRequested(selection)) {
      // With no pin, the exact native account/model is the effective selection.
      // A cold catalog is refreshed through the bounded, authenticated,
      // non-spending status path before readiness is reported.
      await refreshChatGptPlanCatalog({ maxAgeMs: 15_000 });
      const ready = (await resolveNativePlanNutritionCandidate(selection)) !== null;
      selectionTruth = { providerId: "chatgpt-plan", ready };
    }

    res.json({
      providers: getAiProviderStatus(),
      // ASA-02: the SAME readiness contract SHISO uses at execution time.
      readiness: providerReadinessView(
        resolveProviderReadiness(
          normalizeReadinessOperation(req.query.operation),
          selection,
          getRegisteredProviders(),
        ),
      ),
      ...(selectionTruth !== undefined ? { selection: selectionTruth } : {}),
    });
  });

  // Read-only provider + model CATALOG (BYOK-1 / v0.8.0): the models each text
  // provider can execute (with per-model effective capabilities) plus the
  // production image provider's models/formats/byte limits. Secret-free. The
  // OpenRouter dynamic catalog is refreshed (bounded, cached, fail-safe) before
  // building so the response reflects live truth when available and the safe
  // last-known/baseline truth otherwise. Never throws, never spends.
  app.get("/api/providers/catalog", requireAiAccessToken, async (_req, res) => {
    await Promise.all([refreshOpenRouterCatalog(), refreshChatGptPlanCatalog()]);
    res.json({ catalog: buildProviderCatalog() });
  });

  // ASA-02: bounded local execution diagnostics. Operational metadata only
  // (anonymous correlation id, operation, provider/model ids, stage, elapsed
  // time, attempt counts, completion stage). No prompts, recipes, credential
  // values, account identifiers or raw provider payloads.
  app.get("/api/providers/diagnostics", requireAiAccessToken, async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ traces: getRecentExecutionDiagnostics(50) });
  });

  // Provider connection test (BYOK-4): performs a REAL, bounded probe against
  // the requested provider's fixed endpoint. Auth-gated + rate-limited. NO
  // retries, NO raw error leakage, NO secret in response. Text providers get a
  // real (minimal) chat call; image providers get a credential check (no
  // generation). Returns { ok, providerId, model, latencyMs } or a bounded
  // { ok:false, providerId, model, code, message }.
  app.post("/api/providers/test-connection", requireAiAccessToken, providerTestRateLimiter, async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({ error: "Invalid request payload." });
      }

      const {
        providerId,
        kind: rawKind,
        modelId: rawModelId,
        credentialSource: rawCredentialSource,
      } = req.body;

      // STRICT request schema: wrong types are bounded 400 (never coerced), and
      // identifiers are NEVER truncated into valid-looking values.
      if (typeof providerId !== "string") {
        return res.status(400).json({ error: '"providerId" must be a string.' });
      }
      const cleanProviderId = providerId.trim();
      if (!cleanProviderId) {
        return res.status(400).json({ error: '"providerId" is required.' });
      }
      if (cleanProviderId.length > 64) {
        return res.status(400).json({ error: '"providerId" is too long.' });
      }

      // STRICT kind validation: only the two canonical surfaces are valid. A
      // wrong type / unknown / omitted kind is a bounded 400 — never silently
      // normalized to "text" (which could probe a text provider for an image
      // request).
      if (rawKind !== "text" && rawKind !== "image") {
        return res.status(400).json({ error: '"kind" must be "text" or "image".' });
      }
      const kind = rawKind;

      let modelId: string | undefined;
      if (rawModelId !== undefined) {
        if (typeof rawModelId !== "string") {
          return res.status(400).json({ error: '"modelId" must be a string.' });
        }
        const cleanModelId = rawModelId.trim();
        if (cleanModelId.length > 128) {
          return res.status(400).json({ error: '"modelId" is too long.' });
        }
        modelId = cleanModelId || undefined;
      }

      // BYOK-5D: optional credentialSource. STRICT: wrong type / empty / unknown
      // value is a bounded 400 — a malformed PRESENT value is NEVER treated as
      // absent. Absent preserves the existing server_environment behavior.
      let credentialSource: "server_environment" | "session_only" | undefined;
      if (rawCredentialSource !== undefined) {
        if (typeof rawCredentialSource !== "string") {
          return res.status(400).json({
            error: '"credentialSource" must be a string.',
            code: "INVALID_REQUEST",
          });
        }
        if (rawCredentialSource !== "server_environment" && rawCredentialSource !== "session_only") {
          return res.status(400).json({
            error: '"credentialSource" must be "server_environment" or "session_only".',
            code: "INVALID_REQUEST",
          });
        }
        credentialSource = rawCredentialSource;
      }

      const result = await runConnectionTest({ providerId: cleanProviderId, kind, modelId, credentialSource });
      // Client-validation failures (arbitrary/unknown model ids) are bounded 4xx:
      // rejected against the server-owned curated model set BEFORE any provider or
      // SDK network call. Operational probe failures stay 200 with a bounded body.
      if (result.ok === false && result.code === "INVALID_MODEL") {
        return res.status(400).json(result);
      }
      return res.json(result);
    } catch {
      return res.status(500).json({
        ok: false,
        providerId: "",
        model: "",
        credentialSource: "server_environment",
        code: "PROVIDER_ERROR",
        message: "Connection test failed unexpectedly.",
      });
    }
  });

  // Explicit, zero-cost OpenRouter capability verification (v0.8.x). A dynamic
  // model becomes executable ONLY after this succeeds. The provider is FIXED to
  // `openrouter` (never caller-controlled), the model id is the wildcard tail of
  // the route (e.g. `openai/gpt-4o-mini`), and the CURRENT trusted catalog must
  // prove fresh, verified FREE pricing BEFORE any provider request. Auth-gated +
  // rate-limited; bounded timeout/response; never returns a secret or raw provider
  // error. The client must click an explicit "Verify" control — nothing here runs
  // automatically.
  app.post(
    "/api/providers/openrouter/models/*modelId/verify",
    requireAiAccessToken,
    capabilityVerifyRateLimiter,
    async (req, res) => {
      try {
        if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
          return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
        }
        // Express 5 wildcard params arrive as a segment array; join with "/".
        const rawModelId = (req.params as Record<string, unknown>)["modelId"];
        const modelId = Array.isArray(rawModelId)
          ? rawModelId.join("/")
          : typeof rawModelId === "string"
          ? rawModelId
          : "";
        if (!modelId || modelId.length > 200) {
          return res.status(400).json({ error: "A valid model id is required.", code: "INVALID_MODEL" });
        }

        // Optional credentialSource: STRICT. A present-but-malformed value is a
        // bounded 400 — never silently treated as absent.
        const rawCredentialSource = (req.body as Record<string, unknown>)["credentialSource"];
        let credentialSource: "server_environment" | "session_only" | undefined;
        if (rawCredentialSource !== undefined) {
          if (rawCredentialSource !== "server_environment" && rawCredentialSource !== "session_only") {
            return res.status(400).json({
              error: '"credentialSource" must be "server_environment" or "session_only".',
              code: "CREDENTIAL_SOURCE_INVALID",
            });
          }
          credentialSource = rawCredentialSource;
        }

        const profile = req.body.profile;
        if (profile !== undefined && profile !== 'strict_json_schema_v1' && profile !== 'application_validated_json_v1') {
          return res.status(400).json({ code: 'INVALID_REQUEST', error: 'Unknown verification mode.' });
        }
        const result = await verifyOpenRouterModelCapability({ modelId, credentialSource, profile });
        if (result.ok === true) {
          return res.json({
            ok: true,
            providerId: result.providerId,
            modelId: result.modelId,
            profile: result.profile,
            verifiedAt: result.verifiedAt,
          });
        }
        const status = capabilityVerificationHttpStatus(result.code);
        return res.status(status).json({
          ok: false,
          providerId: result.providerId,
          modelId: result.modelId,
          code: result.code,
          message: result.message,
          // Additive, bounded, non-secret diagnosis (present only when the probe ran).
          ...(result.probeClassification ? { probeClassification: result.probeClassification } : {}),
        });
      } catch {
        return res.status(500).json({
          ok: false,
          providerId: "openrouter",
          modelId: "",
          code: "PROVIDER_ERROR",
          message: "Model verification failed unexpectedly.",
        });
      }
    }
  );

  // Explicit, zero-cost OpenRouter RECIPE-GENERATION capability verification
  // (`recipe_generation_v1`). A dynamic model becomes eligible for Create for Me
  // ONLY after this succeeds. It REQUIRES a current structured-text profile
  // verification and runs the REAL recipe schema/sanitizer probe. The client may
  // supply only the credential-source choice — never a profile, capability,
  // fingerprint, pricing class, or verification identity. Auth-gated +
  // rate-limited; bounded timeout/response; never returns a secret or raw
  // provider error. The client must click an explicit control — nothing here runs
  // automatically.
  app.post(
    "/api/providers/openrouter/models/*modelId/verify-recipe",
    requireAiAccessToken,
    recipeVerifyRateLimiter,
    async (req, res) => {
      try {
        if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
          return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
        }
        const rawModelId = (req.params as Record<string, unknown>)["modelId"];
        const modelId = Array.isArray(rawModelId)
          ? rawModelId.join("/")
          : typeof rawModelId === "string"
          ? rawModelId
          : "";
        if (!modelId || modelId.length > 200) {
          return res.status(400).json({ error: "A valid model id is required.", code: "INVALID_MODEL" });
        }

        const rawCredentialSource = (req.body as Record<string, unknown>)["credentialSource"];
        let credentialSource: "server_environment" | "session_only" | undefined;
        if (rawCredentialSource !== undefined) {
          if (rawCredentialSource !== "server_environment" && rawCredentialSource !== "session_only") {
            return res.status(400).json({
              error: '"credentialSource" must be "server_environment" or "session_only".',
              code: "CREDENTIAL_SOURCE_INVALID",
            });
          }
          credentialSource = rawCredentialSource;
        }

        const result = await verifyOpenRouterRecipeGenerationCapability({ modelId, credentialSource });
        if (result.ok === true) {
          return res.json({
            ok: true,
            providerId: result.providerId,
            modelId: result.modelId,
            capability: result.capability,
            profile: result.profile,
            verifiedAt: result.verifiedAt,
          });
        }
        const status = capabilityVerificationHttpStatus(result.code);
        return res.status(status).json({
          ok: false,
          providerId: result.providerId,
          modelId: result.modelId,
          code: result.code,
          message: result.message,
          ...(result.probeClassification ? { probeClassification: result.probeClassification } : {}),
        });
      } catch {
        return res.status(500).json({
          ok: false,
          providerId: "openrouter",
          modelId: "",
          code: "PROVIDER_ERROR",
          message: "Recipe verification failed unexpectedly.",
        });
      }
    }
  );

  // Transient generated-image preview store (bounded, TTL 5min, 50MB cap).
  // Foundation for Vault Intelligence Image Recovery: generation ONLY — the
  // canonical asset write + Markdown `image` update belong to the later Save pass.
  const imagePreviewStore = opts.imagePreviewStore ?? new ImagePreviewStore();
  // Phase 2: server-owned, single-use authorizations for paid/variable image
  // generation. Bounded, process-memory, TTL-bound. A client boolean is never
  // authority; only a token issued here (after resolving the effective selection
  // + trusted pricing truth) authorizes exactly one provider call.
  const imageGenerationAuthorizations = new ImageGenerationAuthorizationStore();
  // Server-owned representative-image candidate authority (Phase 1): opaque ids,
  // short TTL, bounded count, bound to a SERVER-DERIVED requester identity.
  const representativeImageCandidates = new RepresentativeImageCandidateStore();
  // P2-R1: image authority is the SERVER-VERIFIED session id, never the client
  // IP. Two clients sharing an IP now have independent authorization/preview
  // scopes. The image-session middleware is applied to every image route below.
  const imageRequesterId = (req: import("express").Request): string => {
    const sessionId = imageSessionIdFor(req);
    if (!sessionId) {
      // Programming error: an image route was registered without the gate.
      throw new Error("Image session middleware was not applied to this route.");
    }
    return sessionId;
  };
  // Bounded thumbnail byte cache (strict memory limit; short TTL). Keyed by
  // REQUESTER + candidate so a cache hit can never bypass requester ownership.
  const REPRESENTATIVE_THUMB_CACHE_MAX_ENTRIES = 48;
  const REPRESENTATIVE_THUMB_CACHE_MAX_BYTES = 8 * 1024 * 1024;
  const representativeThumbCache = new Map<string, { bytes: Buffer; contentType: string; expiresAt: number }>();
  let representativeThumbCacheBytes = 0;
  const representativeThumbCacheKey = (requesterId: string, candidateId: string): string =>
    `${requesterId}\u0000${candidateId}`;
  const cacheRepresentativeThumb = (requesterId: string, candidateId: string, bytes: Buffer, contentType: string): void => {
    const now = Date.now();
    for (const [key, value] of representativeThumbCache) {
      if (now >= value.expiresAt) {
        representativeThumbCache.delete(key);
        representativeThumbCacheBytes -= value.bytes.length;
      }
    }
    if (representativeThumbCache.size >= REPRESENTATIVE_THUMB_CACHE_MAX_ENTRIES) return;
    if (representativeThumbCacheBytes + bytes.length > REPRESENTATIVE_THUMB_CACHE_MAX_BYTES) return;
    representativeThumbCache.set(representativeThumbCacheKey(requesterId, candidateId), {
      bytes,
      contentType,
      expiresAt: now + 60 * 1000,
    });
    representativeThumbCacheBytes += bytes.length;
  };

  // Create for Me — explicit recipe invention. Generates a schema-constrained
  // DRAFT and returns it (the client previews/edits and saves via the existing
  // vault write path). NEVER saves, NEVER mutates the vault, NEVER returns a
  // prompt, secret, or raw provider response. Gated + rate-limited like other AI
  // endpoints; no semantic downgrade (unsupported capability -> explicit 503).
  app.post("/api/recipes/generate", routeCancellationMiddleware, requireAiAccessToken, textPricingGuard, createRecipeRateLimiter, async (req, res) => {
    const routeState = cancellationFor(req);
    const cancellation = routeState.controller;
    try {
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
      }
      const userSelection = parseTextSelectionHeader(req.headers);

      // A profile-verified but recipe-unverified free model gets a SPECIFIC,
      // bounded message instead of the generic no-capable-provider error.
      if (isRecipeGenerationNotVerifiedSelection(userSelection)) {
        return res.status(503).json({
          error:
            "This free model is verified for structured text but not for recipe creation. Verify recipe creation in AI Settings first.",
          code: "RECIPE_GENERATION_NOT_VERIFIED",
        });
      }

      const result = await generateRecipeDraftOnServer(req.body as any, {
        userSelection,
        signal: cancellation.signal,
        // Bounded, non-sensitive phase timing for Create for Me. The callback
        // receives durations/outcome/provider/model only — never prompts, recipe
        // content, raw responses, tokens, or bridge secrets.
        onTiming: (timing) => {
          console.info(`[create-for-me] timing ${JSON.stringify(timing)}`);
        },
      });
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      return res.json(result);
    } catch (error: any) {
      if (cancellation.signal.aborted || res.destroyed || res.writableEnded) return;
      if (error instanceof CreateRecipeValidationError || error?.name === "CreateRecipeValidationError") {
        return res.status(400).json({ error: error?.message || "Invalid generation request.", code: "INVALID_REQUEST" });
      }
      if (
        error instanceof ChatGptPlanRecipeUnavailableError ||
        error?.code === "CHATGPT_PLAN_UNAVAILABLE"
      ) {
        return res.status(503).json({
          error:
            "ChatGPT plan is selected for recipe creation, but it is not connected or its plan usage is unavailable. Reconnect the account in AI Studio → ChatGPT plan. No other provider was used.",
          code: "CHATGPT_PLAN_UNAVAILABLE",
        });
      }
      if (
        error instanceof ChatGptPlanRecipeInvalidDraftError ||
        error?.code === "CHATGPT_PLAN_INVALID_RESPONSE"
      ) {
        return res.status(502).json({
          error:
            "ChatGPT plan returned a recipe draft that could not be validated. Nothing was saved; no other provider was used.",
          code: "CHATGPT_PLAN_INVALID_RESPONSE",
        });
      }
      if (error?.code === "UNSUPPORTED_CAPABILITY") {
        return res.status(503).json({
          error: "No configured AI provider supports recipe generation.",
          code: "UNSUPPORTED_CAPABILITY",
        });
      }
      // Generic, secret-safe error. Never leak provider secrets / raw errors.
      return res.status(502).json({ error: "Couldn't generate a recipe right now." });
    } finally {
      routeState.cleanup();
    }
  });

  // Phase 2: server-owned image generation QUOTE. Resolves the effective image
  // provider/model + credential source and the CURRENT trusted pricing truth, and
  // issues an opaque, single-use confirmation token ONLY for a paid/variable
  // model. Makes ZERO provider inference calls. Gated + rate-limited like the
  // generation route.
  app.post("/api/recipes/image/quote", requireAiAccessToken, imageSessionGate, imageGenerateRateLimiter, async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
      }
      const body = req.body as Record<string, unknown>;
      const userSelection = parseImageSelectionHeader(req.headers);
      const {
        provider: imageProvider,
        modelOverride: imageModelOverride,
        credentialSource,
        selectionInvalid,
        pricingBlocked,
        pricingMessage,
      } = resolveImageProvider(opts, userSelection);
      if (!imageProvider) {
        if (pricingBlocked) {
          return res.status(409).json({
            error: pricingMessage ?? "This model is no longer free. Review and re-select it before using it.",
            code: pricingBlocked,
          });
        }
        return res.status(503).json({
          error: selectionInvalid
            ? "The AI provider selection was invalid. No image was generated."
            : "The configured image provider selection is invalid. No image was generated.",
          code: selectionInvalid ? "IMAGE_SELECTION_INVALID" : "IMAGE_PROVIDER_NOT_CONFIGURED",
        });
      }
      if (!imageProvider.isAvailable()) {
        return res.status(503).json({
          error: "No image generation provider is configured on the server.",
          code: "IMAGE_PROVIDER_NOT_CONFIGURED",
        });
      }

      // Canonical server-verifiable binding (I4): the quote requires the SAME
      // bounded generation inputs the generate route requires. The server
      // recomputes the binding from the VALIDATED fields here and again at
      // generate time; a client-supplied hash is never authority. Malformed or
      // missing inputs fail closed BEFORE any authorization is issued.
      const quoteValidation = validateImageQuoteRequest(body);
      if (!quoteValidation.ok || !quoteValidation.value) {
        return res.status(400).json({ error: "Invalid image generation request.", code: "INVALID_REQUEST" });
      }
      const quoteFields = quoteValidation.value;
      const recipeBinding = canonicalImageRequestBinding(quoteFields);
      const vaultScope = imageVaultScope(quoteFields.vaultSessionId);

      const model = effectiveImageModel(imageProvider, imageModelOverride);
      const pricing = imagePricingTruth(imageProvider.id, model);
      const base = {
        ok: true,
        provider: { id: imageProvider.id, name: imageProvider.name },
        model,
        credentialSource,
        costClass: pricing.costClass,
        costLabel: pricing.label,
        requiresConfirmation: pricing.requiresConfirmation,
      };
      if (!pricing.requiresConfirmation) {
        // Verified zero price: explicit generation may skip confirmation.
        return res.json(base);
      }
      const issued = imageGenerationAuthorizations.issue(imageRequesterId(req), {
        providerId: imageProvider.id,
        modelId: model,
        credentialSource,
        // Opaque server-owned credential lifecycle counter for the EXACT provider.
        credentialGeneration: getCredentialGeneration(imageProvider.id),
        costClass: pricing.costClass,
        ...(pricing.pricingFingerprint ? { pricingFingerprint: pricing.pricingFingerprint } : {}),
        recipeBinding,
        vaultScope,
      });
      return res.json({
        ...base,
        confirmationToken: issued.token,
        confirmationExpiresAt: issued.expiresAt,
      });
    } catch (error) {
      if (error instanceof ImageGenerationAuthorizationCapacityError) {
        return res.status(503).json({
          error: "Image generation confirmation is temporarily unavailable. Please try again shortly.",
          code: "IMAGE_CONFIRMATION_CAPACITY",
        });
      }
      return res.status(502).json({ error: "Couldn't prepare image generation right now.", code: "IMAGE_QUOTE_FAILED" });
    }
  });

  // Vault Intelligence Image Recovery (Phase 2B): generate a TRANSIENT validated
  // image preview from MINIMUM grounded recipe fields. No canonical save, no
  // Markdown mutation, no prompt persisted/logged. Returns tiny token metadata
  // only (never base64/data-URL bytes). Gated + rate-limited like other AI
  // endpoints.
  //
  // PROVIDER SELECTION (truthful): unset image selection uses the real
  // GeminiImageProvider; availability reflects the actual GEMINI_API_KEY and an
  // unavailable provider is an explicit 503 with a DISTINCT not-configured code
  // (never a silent deterministic fallback). An EXPLICIT but INVALID server-managed
  // image pin FAILS CLOSED the same way (no provider resolves -> bounded
  // not-configured/invalid 503, ZERO Gemini invocation). The DeterministicImageProvider is
  // reachable ONLY through the createApp test seam. A VALID per-request USER
  // selection (header) is honored ONLY when no server-managed pin exists; an
  // invalid/incapable EXPLICIT user pick ALSO FAILS CLOSED (no provider
  // resolves, ZERO execution) — it never falls back to Gemini or any other
  // provider.
  app.post("/api/recipes/image/generate", routeCancellationMiddleware, requireAiAccessToken, imageSessionGate, imageGenerateRateLimiter, async (req, res) => {
    // Capacity reservation for this in-flight generation. It is released on every
    // path that does not commit it, so a failed/aborted call never leaks capacity.
    let reservation: ImagePreviewReservation | undefined;
    try {
      if (!req.body || typeof req.body !== "object") {
        return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
      }
      const userSelection = parseImageSelectionHeader(req.headers);
      const {
        provider: imageProvider,
        modelOverride: imageModelOverride,
        credentialSource,
        selectionInvalid,
        pricingBlocked,
        pricingMessage,
      } = resolveImageProvider(opts, userSelection);
      if (!imageProvider) {
        if (pricingBlocked) {
          // v0.8.0 FREE -> PAID spend protection: the acknowledged FREE model is
          // no longer verified free (or pricing could not be verified). FAIL
          // CLOSED with a distinct bounded code — never a silent paid execution.
          return res.status(409).json({
            error: pricingMessage ?? "This model is no longer free. Review and re-select it before using it.",
            code: pricingBlocked,
          });
        }
        // A PRESENT-but-malformed selection payload is a distinct bounded
        // selection-invalid failure (never a provider attempt). Otherwise an
        // EXPLICIT but invalid server-managed image pin (unknown/disabled
        // provider or uncurated model) FAILS CLOSED. Bounded, distinct from
        // transient upstream failures; ZERO provider execution — never a silent
        // Gemini fallback and no surprise cross-provider cost.
        return res.status(503).json({
          error: selectionInvalid
            ? "The AI provider selection was invalid. No image was generated."
            : "The configured image provider selection is invalid. No image was generated.",
          code: selectionInvalid ? "IMAGE_SELECTION_INVALID" : "IMAGE_PROVIDER_NOT_CONFIGURED",
        });
      }
      if (!imageProvider.isAvailable()) {
        // Distinct code from the transient-upstream failure below: the client can
        // truthfully tell "provider not configured" from "provider temporarily
        // unavailable" (a real Gemini key may be configured but the upstream call
        // hit a QUOTA/RATE_LIMIT/TIMEOUT/UNAVAILABLE condition).
        return res.status(503).json({
          error: "No image generation provider is configured on the server.",
          code: "IMAGE_PROVIDER_NOT_CONFIGURED",
        });
      }

      // Phase 2: paid/variable image models require a valid, server-issued,
      // single-use confirmation token. The bounded request is validated FIRST so
      // an invalid request never consumes a token; bindings are verified and the
      // token is consumed atomically immediately before the sole provider call.
      const model = effectiveImageModel(imageProvider, imageModelOverride);
      const pricing = imagePricingTruth(imageProvider.id, model);

      // RESERVE preview capacity BEFORE consuming the token or calling the
      // provider. A full store fails closed with ZERO provider calls and does NOT
      // consume the confirmation token (so a retry after freeing space is safe).
      // The reservation is requester-scoped: per-requester and global reservation
      // bounds both apply.
      try {
        reservation = imagePreviewStore.reserve(MAX_GENERATED_IMAGE_BYTES, imageRequesterId(req));
      } catch (capacityError: any) {
        if (
          capacityError instanceof PreviewStoreCapacityError ||
          capacityError?.name === "PreviewStoreCapacityError"
        ) {
          return res.status(503).json({
            error: "Image preview store is at capacity. Try again shortly.",
            code: "PREVIEW_CAPACITY",
          });
        }
        throw capacityError;
      }

      if (pricing.requiresConfirmation) {
        const rawToken = (req.body as Record<string, unknown>)["confirmationToken"];
        if (rawToken === undefined) {
          imagePreviewStore.release(reservation);
          return res.status(409).json({
            error: "This image model requires an explicit per-generation confirmation.",
            code: "IMAGE_CONFIRMATION_REQUIRED",
          });
        }
        if (typeof rawToken !== "string" || rawToken.length === 0 || rawToken.length > 512) {
          imagePreviewStore.release(reservation);
          return res.status(409).json({
            error: "Image generation confirmation is invalid or expired. Please request a new quote.",
            code: "IMAGE_CONFIRMATION_INVALID",
          });
        }
        const validatedRequest = validateGenerateRecipeImageRequest(req.body);
        if (!validatedRequest.ok || !validatedRequest.value) {
          imagePreviewStore.release(reservation);
          return res.status(400).json({ error: "Invalid image generation request.", code: "INVALID_REQUEST" });
        }
        // Recompute the canonical binding from the ACTUAL validated generation
        // request and compare it with the authorization record: substituted,
        // stale, cross-recipe, or cross-vault inputs fail closed here with zero
        // provider calls and without consuming a still-valid token.
        const generateBinding = canonicalImageRequestBinding(validatedRequest.value);
        const generateScope = imageVaultScope(validatedRequest.value.vaultSessionId);
        const consumed = imageGenerationAuthorizations.consume(
          rawToken,
          imageRequesterId(req),
          {
            providerId: imageProvider.id,
            modelId: model,
            credentialSource,
            // Re-read the CURRENT credential generation immediately before
            // dispatch: a replaced/revoked/expired/purged session key or a
            // source switch fails closed with zero provider calls.
            credentialGeneration: getCredentialGeneration(imageProvider.id),
            costClass: pricing.costClass,
            ...(pricing.pricingFingerprint ? { pricingFingerprint: pricing.pricingFingerprint } : {}),
            recipeBinding: generateBinding,
            vaultScope: generateScope,
          }
        );
        if (!consumed.ok) {
          imagePreviewStore.release(reservation);
          return res.status(409).json({
            error: "Image generation confirmation is invalid or expired. Please request a new quote.",
            code: "IMAGE_CONFIRMATION_INVALID",
          });
        }
      }
      const result = await generateRecipeImagePreview(
        req.body,
        imageProvider,
        imagePreviewStore,
        // P2: forward the request-disconnect cancellation signal so a departed
        // client stops the provider call instead of letting it run to timeout.
        { ...imageModelOverride, signal: cancellationFor(req).controller.signal },
        reservation,
        imageRequesterId(req)
      );
      return res.json(result);
    } catch (error: any) {
      // Release the reservation exactly once on any failure (commit already
      // released it on success; release is idempotent).
      if (reservation) imagePreviewStore.release(reservation);
      if (error instanceof GenerateRecipeImageValidationError || error?.name === "GenerateRecipeImageValidationError") {
        return res.status(400).json({ error: error?.message || "Invalid image generation request.", code: "INVALID_REQUEST" });
      }
      if (error instanceof PreviewStoreCapacityError || error?.name === "PreviewStoreCapacityError") {
        return res.status(503).json({ error: "Image preview store is at capacity. Try again shortly.", code: "PREVIEW_CAPACITY" });
      }
      if (error?.name === "ImageValidationError" || error?.code === "INVALID_RESPONSE") {
        return res.status(502).json({ error: "Generated image was not usable.", code: "INVALID_IMAGE" });
      }
      // Distinct normalized outcomes are mapped to DISTINCT codes (never collapsed
      // into one broad "temporarily unavailable"), so the client can tell quota vs
      // rate-limit vs timeout vs unavailable vs blocked/no-image apart.
      // All provider error subclasses carry a normalized code in `error.code`.
      const mapped = mapImageProviderErrorToHttp(error);
      if (mapped) {
        if (mapped.retryAfter) res.setHeader("Retry-After", mapped.retryAfter);
        return res.status(mapped.status).json({ error: mapped.error, code: mapped.code });
      }
      // Generic, secret-safe error. Never leak provider secrets / raw errors / prompt.
      return res.status(502).json({ error: "Couldn't generate an image right now." });
    }
  });

  // Streams a transient generated-image preview by opaque token. Multi-read until
  // the token expires; exact safe Content-Type (never caller-supplied MIME);
  // Cache-Control: no-store + nosniff; unknown/expired/foreign-requester tokens
  // are 404. Records are image-SESSION-bound at insert: token possession alone
  // never crosses session boundaries, even when two clients share one IP.
  app.get("/api/recipes/image/preview/:token", requireAiAccessToken, imageSessionGate, imagePreviewRateLimiter, (req, res) => {
    const token = String(req.params?.token ?? "");
    if (!token || token.length > 512) {
      return res.status(404).json({ error: "Preview not found." });
    }
    const record = imagePreviewStore.get(token, imageRequesterId(req));
    if (!record) {
      // Unknown, expired, and foreign-requester tokens are all inaccessible; no
      // state oracle is exposed, so inaccessible previews always return 404.
      return res.status(404).json({ error: "Preview not found or expired." });
    }
    const detected = sniffGeneratedImageMime(record.bytes);
    const contentType = detected ?? record.contentType;
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", String(record.bytes.length));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).end(Buffer.from(record.bytes));
  });

  // Invalidates a transient generated-image preview token (preview lifecycle
  // after a successful canonical save). Token-shaped lookups only; the response
  // never distinguishes unknown vs removed vs expired vs foreign-requester (no
  // existence oracle). A foreign requester cannot invalidate another requester's
  // record. Gated + rate-limited like the other preview operations.
  app.delete("/api/recipes/image/preview/:token", requireAiAccessToken, imageSessionGate, imagePreviewRateLimiter, (req, res) => {
    const token = String(req.params?.token ?? "");
    if (!token || token.length > 512) {
      return res.status(404).json({ error: "Preview not found." });
    }
    imagePreviewStore.remove(token, imageRequesterId(req));
    return res.status(200).json({ ok: true });
  });

  // EXPLICIT representative-image search (Phase 1). User-initiated only. The
  // deterministic query is built server-side from bounded recipe-owned fields;
  // only approved-license Openverse/Wikimedia candidates are returned. Bounded
  // metadata fetch through the hardened SSRF JSON path; never returns raw
  // upstream errors. Gated + rate-limited; no AI, no generation.
  app.post("/api/recipes/image/find-representative", requireAiAccessToken, imageSessionGate, representativeImageSearchRateLimiter, async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
      }
      const body = req.body as Record<string, unknown>;
      // Explicit user-submitted search terms (editable in the chooser) are
      // re-sanitized and bounded HERE; client sanitization is never authority.
      const submittedTerms = typeof body['query'] === "string" ? body['query'] : "";
      const query = submittedTerms.trim()
        ? sanitizeRepresentativeSearchTerms(submittedTerms)
        : buildRepresentativeImageQuery({
            title: typeof body['title'] === "string" ? body['title'] : undefined,
            cuisine: typeof body['cuisine'] === "string" ? body['cuisine'] : undefined,
            category: typeof body['category'] === "string" ? body['category'] : undefined,
            tags: Array.isArray(body['tags']) ? (body['tags'] as string[]) : undefined,
            ingredients: Array.isArray(body['ingredients']) ? (body['ingredients'] as Array<string | { name?: string | null }>) : undefined,
          });
      // No safe visual term -> ZERO external calls, bounded local error.
      if (!query) {
        return res.status(422).json({
          error: "This recipe does not contain safe visual search terms. No external search was performed.",
          code: "IMAGE_QUERY_UNSAFE",
        });
      }
      const requesterId = imageRequesterId(req);
      const found = await searchRepresentativeImages(query);
      const candidates = representativeImageCandidates.insertAll(requesterId, found);
      // The public response contains NO external thumbnail/full-resolution URL.
      return res.json({ query, candidates });
    } catch {
      return res.status(502).json({
        error: "Representative image search is temporarily unavailable. Please try again.",
        code: "IMAGE_SEARCH_UNAVAILABLE",
      });
    }
  });

  // App-local THUMBNAIL proxy. The browser NEVER receives or renders an external
  // thumbnail URL: it requests this route, and the server fetches the EXACT
  // stored thumbnail through the hardened SSRF-safe image path, validates it, and
  // returns raster bytes with nosniff + a short private cache. Requester-bound;
  // does NOT consume the candidate.
  app.get(
    "/api/recipes/image/representative-thumbnail/:candidateId",
    requireAiAccessToken,
    imageSessionGate,
    representativeImageThumbnailRateLimiter,
    async (req, res) => {
      const candidateId = String(req.params?.candidateId ?? "");
      const requesterId = imageRequesterId(req);
      // OWNERSHIP + EXPIRY ARE CHECKED BEFORE ANY CACHE HIT. A cached byte
      // response must never bypass `store.get(candidateId, requesterId)`.
      const owned = representativeImageCandidates.get(candidateId, requesterId);
      if (!owned) {
        representativeThumbCache.delete(representativeThumbCacheKey(requesterId, candidateId));
        // Unknown/expired/cross-requester all look identical (no existence oracle).
        return res.status(404).json({ error: "Thumbnail not found.", code: "CANDIDATE_NOT_FOUND" });
      }
      const cached = representativeThumbCache.get(representativeThumbCacheKey(requesterId, candidateId));
      if (cached && Date.now() < cached.expiresAt) {
        res.setHeader("Content-Type", cached.contentType);
        res.setHeader("Content-Length", String(cached.bytes.length));
        res.setHeader("Cache-Control", "private, max-age=60");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.status(200).end(cached.bytes);
      }
      try {
        const thumb = await fetchRepresentativeThumbnail(candidateId, {
          store: representativeImageCandidates,
          requesterId,
        });
        const buffer = Buffer.from(thumb.bytes);
        cacheRepresentativeThumb(requesterId, candidateId, buffer, thumb.contentType);
        res.setHeader("Content-Type", thumb.contentType);
        res.setHeader("Content-Length", String(buffer.length));
        res.setHeader("Cache-Control", "private, max-age=60");
        res.setHeader("X-Content-Type-Options", "nosniff");
        return res.status(200).end(buffer);
      } catch (error: any) {
        if (error instanceof RepresentativeImageSelectionError) {
          // Unknown/expired/cross-requester all look identical (no existence oracle).
          return res.status(404).json({ error: "Thumbnail not found.", code: "CANDIDATE_NOT_FOUND" });
        }
        return res.status(502).json({ error: "That thumbnail could not be loaded.", code: "THUMBNAIL_FAILED" });
      }
    }
  );

  // EXPLICIT representative-image selection (Phase 1). The client submits ONLY
  // the opaque server-owned candidate id; the server recovers the exact stored
  // candidate (requester-bound), revalidates its license, downloads the exact
  // stored remote URL through the hardened SSRF image path, validates the bytes,
  // CONSUMES the candidate, and stores a short-lived preview token carrying the
  // representative provenance.
  app.post("/api/recipes/image/select-representative", requireAiAccessToken, imageSessionGate, representativeImageSelectRateLimiter, async (req, res) => {
    try {
      if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
        return res.status(400).json({ error: "Invalid request payload.", code: "INVALID_REQUEST" });
      }
      const candidateId = (req.body as Record<string, unknown>)['candidateId'];
      const selected = await selectRepresentativeImage(candidateId, {
        store: representativeImageCandidates,
        requesterId: imageRequesterId(req),
      });
      const metadata = imagePreviewStore.insert({
        bytes: selected.bytes,
        contentType: selected.contentType,
        provider: "representative",
        model: selected.provenance.source,
        provenance: selected.provenance,
      }, imageRequesterId(req));
      return res.json({
        token: metadata.token,
        contentType: metadata.contentType,
        bytes: metadata.bytes,
        expiresAt: metadata.expiresAt,
        provenance: selected.provenance,
      });
    } catch (error: any) {
      if (error instanceof RepresentativeImageSelectionError) {
        const status =
          error.code === "CANDIDATE_NOT_FOUND" ? 404 : error.code === "LICENSE_NOT_ALLOWED" ? 403 : 422;
        return res.status(status).json({ error: error.message, code: error.code });
      }
      if (error instanceof PreviewStoreCapacityError) {
        return res.status(503).json({ error: "Image preview store is at capacity. Try again shortly.", code: "PREVIEW_CAPACITY" });
      }
      return res.status(502).json({ error: "That image could not be prepared.", code: "IMAGE_SELECTION_FAILED" });
    }
  });

  // JSON 404 for unknown API routes so the client always gets JSON, never an
  // Express HTML error page.
  app.use("/api", (req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Centralized error handler must be the last middleware so it also catches
  // malformed-JSON errors thrown by `express.json()` above.
  app.use(createApiErrorHandler());

  return app;
}
