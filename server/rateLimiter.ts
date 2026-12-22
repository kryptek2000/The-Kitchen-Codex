import { rateLimit, MemoryStore, ipKeyGenerator, type IncrementResponse } from 'express-rate-limit';
import type { Request, Response, NextFunction } from "express";

interface RateLimitEntry {
  count: number;
  resetTime: number;
}

const clientIpStore = new Map<string, RateLimitEntry>();
const updateCheckClientStore = new Map<string, RateLimitEntry>();

/**
 * Test seam: clears every rate-limit window. Never call from production code.
 * Lets tests assert the ACTUAL per-endpoint defaults without cross-test bleed.
 */
export function resetRateLimitersForTests(): void {
  clientIpStore.clear();
  updateCheckClientStore.clear();
  void shisoConversationStore.resetAll();
  void globalRequestStore.resetAll();
}

/**
 * A process-wide, per-client ceiling for every HTTP request. The in-memory
 * store expires inactive keys after the one-minute window; endpoint-specific
 * limiters below remain in place and continue to impose their tighter budgets.
 * Express's trusted-proxy configuration is applied before this middleware is
 * mounted, and X-Forwarded-For is ignored unless an operator configures it.
 */
class BoundedRequestStore extends MemoryStore {
  private readonly maxActiveClients = 50_000;

  override async increment(key: string): Promise<IncrementResponse> {
    const knownClient = this.current.has(key) || this.previous.has(key);
    if (!knownClient && this.current.size + this.previous.size >= this.maxActiveClients) {
      const now = Date.now();
      for (const clients of [this.current, this.previous]) {
        for (const [clientKey, client] of clients) {
          if (client.resetTime.getTime() <= now) clients.delete(clientKey);
        }
      }
      // Refuse new buckets when the bounded store is full. Returning an over-limit
      // result makes express-rate-limit issue its normal 429 and Retry-After headers.
      if (this.current.size + this.previous.size >= this.maxActiveClients) {
        return { totalHits: 601, resetTime: new Date(now + 60_000) };
      }
    }
    return super.increment(key);
  }
}

const globalRequestStore = new BoundedRequestStore();
export const globalRequestRateLimiter = rateLimit({
  windowMs: 60_000,
  limit: 600,
  store: globalRequestStore,
  keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again in a minute.' },
});

// Periodic cleanup every 5 minutes to prevent memory accumulation
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of clientIpStore.entries()) {
    if (entry.resetTime <= now) {
      clientIpStore.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Extracts a normalized client IP address from the request.
 *
 * We rely on Express's `trust proxy` setting (configured in server.ts) rather
 * than reading the raw `X-Forwarded-For` header directly. When no trusted proxy
 * is configured, Express exposes the direct socket address and ignores the
 * client-supplied `X-Forwarded-For` header — preventing header spoofing from
 * rotating the source IP to bypass rate limiting. When a trusted proxy is
 * configured, Express resolves the real client IP correctly.
 */
export function getClientIp(req: Request): string {
  const resolved = req.ip || req.socket.remoteAddress;
  if (!resolved) return "127.0.0.1";
  // Normalize IPv6 loopback / IPv4-mapped loopback to a stable, non-empty key.
  if (resolved === "::1" || resolved === "::ffff:127.0.0.1") return "127.0.0.1";
  return resolved;
}

/**
 * Express middleware for in-memory rate limiting on recipe import endpoints.
 * Configurable via `RECIPE_IMPORT_RATE_LIMIT` (default 15 requests per minute).
 */
export function recipeImportRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.RECIPE_IMPORT_RATE_LIMIT || "15", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 15 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(clientIp);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(clientIp, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many recipe import requests from your IP. Please try again in a minute.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on AI nutrition estimation endpoints.
 * Configurable via `NUTRITION_RATE_LIMIT` (default 20 requests per minute).
 */
export function nutritionEstimateRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.NUTRITION_RATE_LIMIT || "20", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 20 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`nutr_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many nutrition estimation requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the AI-assisted USDA resolution
 * endpoint. Configurable via `NUTRITION_RESOLVE_RATE_LIMIT` (default 20 requests
 * per minute). Separate bucket from the legacy estimator so a resolver storm can
 * never starve estimator calls (and vice versa).
 */
export function nutritionResolveRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.NUTRITION_RESOLVE_RATE_LIMIT || "20", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 20 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_resolve_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`nutr_resolve_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      error: "Too many nutrition resolution requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the AI Advanced Nutrition canonical
 * semantic interpretation endpoint. Configurable via
 * `NUTRITION_INTERPRET_RATE_LIMIT` (default 20 requests per minute). Its OWN
 * bucket: a semantic-interpretation storm can never starve (or be starved by) the
 * legacy estimator or the v4 resolution endpoint.
 */
export function nutritionInterpretRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.NUTRITION_INTERPRET_RATE_LIMIT || "20", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 20 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_interpret_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`nutr_interpret_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      error: "Too many AI interpretation requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the AI Advanced Nutrition canonical
 * candidate-PLANNING endpoint (`/api/nutrition/plan-ingredients`, AI-2B).
 * Configurable via `NUTRITION_PLAN_RATE_LIMIT` (default 12 requests per minute).
 * Its OWN bucket: plan traffic can never starve (or be starved by) canonical
 * interpretation, the legacy estimator, or the v4 resolution endpoint. The AI-1
 * interpretation limiter is untouched.
 */
/**
 * SHISO conversational turns. A conversation turn is the most frequent AI action
 * in the product — a single user message may legitimately drive several tool
 * steps — so it has its OWN bucket rather than borrowing the one-shot
 * interpretation limiter, and it is more generous than it. It is still a real
 * limit: the per-turn model/tool budgets bound each individual turn, and this
 * bounds how many turns one client may start per window.
 */
const shisoConversationStore = new MemoryStore();
export const shisoConversationRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => {
    const parsed = parseInt(process.env.SHISO_CONVERSATION_RATE_LIMIT || '60', 10);
    return Number.isNaN(parsed) || parsed <= 0 ? 60 : parsed;
  },
  store: shisoConversationStore,
  keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
  standardHeaders: 'draft-6',
  legacyHeaders: false,
  message: { error: 'Too many chat requests. Please slow down and try again shortly.' },
});

/**
 * ACI-04 autonomous culinary research. Research is materially more expensive
 * than an ordinary turn (a provider web-search turn plus bounded page
 * retrieval), so it has its own conservative bucket. The per-turn SHISO
 * research cap is enforced separately by the conversation contract.
 */
const shisoResearchStore = new MemoryStore();
export const shisoResearchRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => {
    const parsed = parseInt(process.env.SHISO_RESEARCH_RATE_LIMIT || '12', 10);
    return Number.isNaN(parsed) || parsed <= 0 ? 12 : parsed;
  },
  store: shisoResearchStore,
  keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
  standardHeaders: 'draft-6',
  legacyHeaders: false,
  message: { error: 'Too many research requests. Please slow down and try again shortly.' },
});

/**
 * KCI-01 bounded recipe discovery. A provider web-research turn costs more
 * than an ordinary response, so discovery uses its own conservative bucket
 * separate from claim research. The per-turn SHISO cap is enforced separately.
 */
const shisoRecipeDiscoveryStore = new MemoryStore();
export const shisoRecipeDiscoveryRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => {
    const parsed = parseInt(process.env.SHISO_RECIPE_DISCOVERY_RATE_LIMIT || '12', 10);
    return Number.isNaN(parsed) || parsed <= 0 ? 12 : parsed;
  },
  store: shisoRecipeDiscoveryStore,
  keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
  standardHeaders: 'draft-6',
  legacyHeaders: false,
  message: { error: 'Too many recipe discovery requests. Please slow down and try again shortly.' },
});

export function nutritionPlanRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.NUTRITION_PLAN_RATE_LIMIT || "12", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 12 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_plan_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`nutr_plan_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      error: "Too many AI planning requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the AI-3 BOUNDED MASS ESTIMATE
 * endpoint (`/api/nutrition/estimate-mass`).
 *
 * It is a DEDICATED bucket with a distinct name, store key and store key
 * prefix, separate from BOTH the AI-2B planning limiter AND the pre-existing
 * `nutritionEstimateRateLimiter` (which guards the legacy
 * `/api/estimate-nutrition` route). Estimate traffic can therefore never
 * exhaust identity-planning capacity, and the legacy limiter is untouched.
 * Configurable via `NUTRITION_MASS_ESTIMATE_RATE_LIMIT` (default 8 per minute).
 */
export function nutritionMassEstimateRateLimiter(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const parsedLimit = parseInt(process.env.NUTRITION_MASS_ESTIMATE_RATE_LIMIT || "8", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 8 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_mass_estimate_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(`nutr_mass_estimate_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      error: "Too many AI mass estimate requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the AI-4C WHOLE-RECIPE SEMANTIC
 * INTERPRETATION endpoint (`/api/nutrition/recipe-context`).
 *
 * A DEDICATED bucket with a distinct name and store key prefix, separate from the
 * AI-3 mass-estimate bucket, the AI-2B planning bucket, the AI-1 interpretation
 * bucket and the legacy estimator bucket, so whole-recipe interpretation traffic
 * can never exhaust (or be exhausted by) any other Advanced Nutrition surface.
 *
 * The default is deliberately SMALL (8/min/IP) because ONE request performs ONE
 * whole-recipe provider interpretation — the most expensive AI-4 operation — and
 * the limiter is the only per-request budget the transport has.
 * Configurable via `NUTRITION_CONTEXT_RATE_LIMIT`.
 */
export function nutritionContextRateLimiter(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const parsedLimit = parseInt(process.env.NUTRITION_CONTEXT_RATE_LIMIT || "8", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 8 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_context_${clientIp}`);
  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(`nutr_context_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      error: "Too many AI recipe-context requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the AI-4D2 RECIPE-CONTEXT
 * RECONCILIATION endpoint (`/api/nutrition/recipe-context/reconcile`).
 *
 * Reconciliation is PURE DETERMINISTIC CODE: it performs NO provider call, so it
 * must never consume, deplete or be blocked by the AI-4C interpretation bucket.
 * This is therefore its own bucket with a distinct name and store key prefix,
 * separate from `nutritionContextRateLimiter` (the provider budget) and from every
 * other Advanced Nutrition surface. Reconciling is cheap, so the default is
 * generous (30/min/IP): a user legitimately reconciles once per explicit AI-4C
 * interpretation, and the budget exists only to bound abusive CPU work.
 *
 * Configurable via `NUTRITION_CONTEXT_RECONCILE_RATE_LIMIT`.
 */
export function nutritionContextReconcileRateLimiter(
  req: Request,
  res: Response,
  next: NextFunction
) {
  const parsedLimit = parseInt(process.env.NUTRITION_CONTEXT_RECONCILE_RATE_LIMIT || "30", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 30 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`nutr_context_reconcile_${clientIp}`);
  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(`nutr_context_reconcile_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      error: "Too many recipe-context reconciliation requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on AI metadata recovery endpoints.
 * Configurable via `METADATA_RECOVERY_RATE_LIMIT` (default 25 requests per minute).
 */
export function metadataRecoveryRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.METADATA_RECOVERY_RATE_LIMIT || "25", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 25 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`recovery_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`recovery_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many metadata recovery requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the Ask My Kitchen question
 * interpretation endpoint. Configurable via `KITCHEN_RATE_LIMIT`
 * (default 10 requests per minute).
 */
export function kitchenInterpretRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.KITCHEN_RATE_LIMIT || "10", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 10 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`kitchen_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`kitchen_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many kitchen questions. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the Ask My Kitchen candidate ranking
 * endpoint. Configurable via `KITCHEN_RANK_RATE_LIMIT` (default 15 requests per
 * minute).
 */
export function kitchenRankRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.KITCHEN_RANK_RATE_LIMIT || "15", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 15 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`kitchenrank_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`kitchenrank_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many ranking requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the Ask My Kitchen web discovery
 * endpoint. Configurable via `KITCHEN_DISCOVER_RATE_LIMIT` (default 10 requests
 * per minute).
 */
export function kitchenDiscoverRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.KITCHEN_DISCOVER_RATE_LIMIT || "10", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 10 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`kitchendiscover_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`kitchendiscover_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many discovery requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the Create for Me recipe generation
 * endpoint. Configurable via `CREATE_RECIPE_RATE_LIMIT` (default 10 requests per
 * minute) — this is an interactive, potentially costly AI generation request.
 */
export function createRecipeRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.CREATE_RECIPE_RATE_LIMIT || "10", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 10 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`createrecipe_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    clientIpStore.set(`createrecipe_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many recipe generation requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on the generated-image generation endpoint.
 * Configurable via `IMAGE_GENERATE_RATE_LIMIT` (default 6 requests per minute) —
 * image generation is a costly AI operation.
 */
export function imageGenerateRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.IMAGE_GENERATE_RATE_LIMIT || "6", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 6 : parsedLimit;
  const windowMs = 60 * 1000; // 1 minute window

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`imggen_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(`imggen_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many image generation requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Shared bounded per-IP limiter factory for the representative-image surface.
 * Failures count (every request increments). Trusted-proxy behavior is preserved
 * by `getClientIp`.
 */
function representativeRateLimiter(
  keyPrefix: string,
  envName: string,
  defaultLimit: number,
  message: string
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const parsedLimit = parseInt(process.env[envName] || String(defaultLimit), 10);
    const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? defaultLimit : parsedLimit;
    const windowMs = 60 * 1000;

    const clientIp = getClientIp(req);
    const now = Date.now();

    let entry = clientIpStore.get(`${keyPrefix}_${clientIp}`);
    if (!entry || entry.resetTime <= now) {
      entry = { count: 1, resetTime: now + windowMs };
      clientIpStore.set(`${keyPrefix}_${clientIp}`, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
    const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

    res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
    res.setHeader("RateLimit-Remaining", remaining);
    res.setHeader("RateLimit-Reset", resetSeconds);

    if (entry.count > maxRequestsPerWindow) {
      res.setHeader("Retry-After", resetSeconds);
      res.status(429).json({ error: message, retryAfterSeconds: resetSeconds });
      return;
    }
    next();
  };
}

/**
 * Catalog SEARCH limiter (small, explicit allowance). Default 12/min/IP
 * (configurable via `REPRESENTATIVE_IMAGE_SEARCH_RATE_LIMIT`).
 */
export function representativeImageSearchRateLimiter(req: Request, res: Response, next: NextFunction) {
  return representativeRateLimiter(
    "repimgsearch",
    "REPRESENTATIVE_IMAGE_SEARCH_RATE_LIMIT",
    12,
    "Too many representative image searches. Please wait a moment before trying again."
  )(req, res, next);
}

/**
 * Thumbnail LOADING limiter (six thumbnails must not consume the search
 * allowance). Default 60/min/IP (configurable via
 * `REPRESENTATIVE_IMAGE_THUMBNAIL_RATE_LIMIT`).
 */
export function representativeImageThumbnailRateLimiter(req: Request, res: Response, next: NextFunction) {
  return representativeRateLimiter(
    "repimgthumb",
    "REPRESENTATIVE_IMAGE_THUMBNAIL_RATE_LIMIT",
    60,
    "Too many representative image thumbnail requests. Please wait a moment before trying again."
  )(req, res, next);
}

/**
 * Final SELECTION/download limiter (the costly path). Default 12/min/IP
 * (configurable via `REPRESENTATIVE_IMAGE_SELECT_RATE_LIMIT`).
 */
export function representativeImageSelectRateLimiter(req: Request, res: Response, next: NextFunction) {
  return representativeRateLimiter(
    "repimgselect",
    "REPRESENTATIVE_IMAGE_SELECT_RATE_LIMIT",
    12,
    "Too many representative image selections. Please wait a moment before trying again."
  )(req, res, next);
}

/**
 * Back-compat alias: the SEARCH limiter (existing callers/tests).
 */
export function representativeImageRateLimiter(req: Request, res: Response, next: NextFunction) {
  return representativeImageSearchRateLimiter(req, res, next);
}

/**
 * Express middleware for rate limiting on provider connection-test requests.
 * Bounded: 6 requests per minute per IP (configurable via
 * `PROVIDER_TEST_RATE_LIMIT`). The connection test makes a real, bounded
 * network call, so it must be rate-limited to prevent abuse.
 */
export function providerTestRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.PROVIDER_TEST_RATE_LIMIT || "6", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 6 : parsedLimit;
  const windowMs = 60 * 1000;

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`providertest_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(`providertest_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many connection test requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Express middleware for rate limiting on generated-image preview fetches. Generous
 * enough for an <img> element (multi-read until token expiry), still bounded.
 * Configurable via `IMAGE_PREVIEW_RATE_LIMIT` (default 60 requests per minute).
 */
export function imagePreviewRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.IMAGE_PREVIEW_RATE_LIMIT || "60", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 60 : parsedLimit;
  const windowMs = 60 * 1000;

  const clientIp = getClientIp(req);
  const now = Date.now();

  let entry = clientIpStore.get(`imgpreview_${clientIp}`);

  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(`imgpreview_${clientIp}`, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many image preview requests. Please wait a moment before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * BYOK-5B session-key mutation limiter factory. The mutation routes are tiny but
 * sensitive, so they get dedicated per-client windows separate from every other
 * endpoint. Rate limiting runs BEFORE any body parse or store mutation.
 */
function sessionKeyRateLimiter(
  envName: string,
  defaultLimit: number,
  bucket: string,
  message: string
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const parsedLimit = parseInt(process.env[envName] || String(defaultLimit), 10);
    const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? defaultLimit : parsedLimit;
    const windowMs = 60 * 1000;

    const clientIp = getClientIp(req);
    const now = Date.now();
    const key = `${bucket}_${clientIp}`;

    let entry = clientIpStore.get(key);
    if (!entry || entry.resetTime <= now) {
      entry = { count: 1, resetTime: now + windowMs };
      clientIpStore.set(key, entry);
    } else {
      entry.count += 1;
    }

    const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
    const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

    res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
    res.setHeader("RateLimit-Remaining", remaining);
    res.setHeader("RateLimit-Reset", resetSeconds);

    if (entry.count > maxRequestsPerWindow) {
      res.setHeader("Retry-After", resetSeconds);
      return res.status(429).json({ error: message, retryAfterSeconds: resetSeconds });
    }

    next();
  };
}

/** Session-key set/rotate limiter (default 10/min per client). */
export const sessionKeySetRateLimiter = sessionKeyRateLimiter(
  "SESSION_KEY_SET_RATE_LIMIT",
  10,
  "sessionkeyset",
  "Too many session key requests. Please wait a moment before trying again."
);

/** Session-key revoke limiter (default 20/min per client). */
export const sessionKeyRevokeRateLimiter = sessionKeyRateLimiter(
  "SESSION_KEY_REVOKE_RATE_LIMIT",
  20,
  "sessionkeyrevoke",
  "Too many session key revocation requests. Please wait a moment before trying again."
);

/** Session-key status read limiter (default 60/min per client). */
export const sessionKeyStatusRateLimiter = sessionKeyRateLimiter(
  "SESSION_KEY_STATUS_RATE_LIMIT",
  60,
  "sessionkeystatus",
  "Too many session key status requests. Please wait a moment before trying again."
);

/** Image-session bootstrap limiter (default 30/min per client). */
export const imageSessionBootstrapRateLimiter = sessionKeyRateLimiter(
  "IMAGE_SESSION_BOOTSTRAP_RATE_LIMIT",
  30,
  "imagesessionbootstrap",
  "Too many image session requests. Please wait a moment before trying again."
);

/**
 * Explicit OpenRouter capability-verification limiter (v0.8.x). A verification
 * makes a real (free-gated) provider request, so it is tightly bounded to a few
 * attempts per model/provider per minute per client. Configurable via
 * `CAPABILITY_VERIFY_RATE_LIMIT` (default 4/min).
 */
export const capabilityVerifyRateLimiter = sessionKeyRateLimiter(
  "CAPABILITY_VERIFY_RATE_LIMIT",
  4,
  "capverify",
  "Too many model verification requests. Please wait a moment before trying again."
);

/**
 * Explicit OpenRouter RECIPE-GENERATION verification limiter (v0.8.x). Like the
 * profile verification, this makes a real (free-gated) provider request, so it is
 * tightly bounded. Configurable via `RECIPE_VERIFY_RATE_LIMIT` (default 4/min).
 */
export const recipeVerifyRateLimiter = sessionKeyRateLimiter(
  "RECIPE_VERIFY_RATE_LIMIT",
  4,
  "recipeverify",
  "Too many recipe verification requests. Please wait a moment before trying again."
);

/**
 * Express middleware for rate limiting on the read-only update-check endpoint.
 * Configurable via `UPDATE_CHECK_RATE_LIMIT` (default 20 requests per minute).
 */
const UPDATE_CHECK_MAX_CLIENTS = 5000;

export function updateCheckRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.UPDATE_CHECK_RATE_LIMIT || "20", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 20 : parsedLimit;
  const windowMs = 60 * 1000;

  const clientIp = getClientIp(req);
  const now = Date.now();

  // Expire stale entries before enforcing capacity.
  for (const [key, entry] of updateCheckClientStore.entries()) {
    if (entry.resetTime <= now) updateCheckClientStore.delete(key);
  }

  let entry = updateCheckClientStore.get(clientIp);

  if (!entry || entry.resetTime <= now) {
    if (updateCheckClientStore.size >= UPDATE_CHECK_MAX_CLIENTS) {
      // Fail closed for new clients when the bounded store is full, preventing
      // unbounded growth and bypass through eviction.
      res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
      res.setHeader("RateLimit-Remaining", 0);
      res.setHeader("RateLimit-Reset", 60);
      res.setHeader("Retry-After", 60);
      return res.status(429).json({
        error: "Too many update check clients. Please try again later.",
        retryAfterSeconds: 60,
      });
    }
    entry = {
      count: 1,
      resetTime: now + windowMs,
    };
    updateCheckClientStore.set(clientIp, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      error: "Too many update check requests from your IP. Please try again in a minute.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}

/**
 * Dedicated limiter for the explicit USDA Branded Foods lookup.
 *
 * A lookup can perform one official search plus up to three product-detail
 * requests, so this bucket is deliberately tighter than ordinary AI endpoints.
 * It is separate from every AI provider budget: a branded lookup does not call
 * an AI model and must not consume the user's AI quota. Default 6 per minute;
 * configurable via USDA_BRANDED_LOOKUP_RATE_LIMIT.
 */
export function usdaBrandedLookupRateLimiter(req: Request, res: Response, next: NextFunction) {
  const parsedLimit = parseInt(process.env.USDA_BRANDED_LOOKUP_RATE_LIMIT || "6", 10);
  const maxRequestsPerWindow = isNaN(parsedLimit) || parsedLimit <= 0 ? 6 : parsedLimit;
  const windowMs = 60 * 1000;

  const clientIp = getClientIp(req);
  const now = Date.now();
  const key = `usda_branded_${clientIp}`;
  let entry = clientIpStore.get(key);

  if (!entry || entry.resetTime <= now) {
    entry = { count: 1, resetTime: now + windowMs };
    clientIpStore.set(key, entry);
  } else {
    entry.count += 1;
  }

  const remaining = Math.max(0, maxRequestsPerWindow - entry.count);
  const resetSeconds = Math.ceil((entry.resetTime - now) / 1000);

  res.setHeader("RateLimit-Limit", maxRequestsPerWindow);
  res.setHeader("RateLimit-Remaining", remaining);
  res.setHeader("RateLimit-Reset", resetSeconds);

  if (entry.count > maxRequestsPerWindow) {
    res.setHeader("Retry-After", resetSeconds);
    return res.status(429).json({
      ok: false,
      code: "USDA_BRANDED_LOOKUP_RATE_LIMITED",
      error: "Too many USDA Branded Foods lookups. Please wait before trying again.",
      retryAfterSeconds: resetSeconds,
    });
  }

  next();
}
