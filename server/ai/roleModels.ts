/**
 * The Kitchen Codex — curated role-model resolution (v0.7 Phase 1B).
 *
 * The SINGLE source for the curated role models a provider can execute for an
 * AI operation. It is used by:
 *   - `roleCandidates.ts` (builds the ordered candidate list),
 *   - `effectiveSelection.ts` (validates user selections against the CURATED
 *     model set — an uncurated model is never selectable),
 *   - `providerCatalog.ts` (observability of curated models),
 *   - `providerSelection.ts` (server-managed pin model validation),
 *
 * This module is deliberately LEAF-LEVEL (no dependency on roleCandidates or
 * effectiveSelection) to avoid a module cycle between the two selection-aware
 * layers.
 *
 * OWNERSHIP:
 *   - `server/modelConfig.ts` remains authoritative for GEMINI role models.
 *   - Per-provider OFFSET role models (OpenRouter / DeepSeek) layer over the
 *     same operation shape without duplicating consumer-side logic.
 */

import type { AiOperation } from "./operations.js";
import { AI_OPERATIONS } from "./operations.js";
import { MODEL_CONFIG } from "../modelConfig.js";
import { OPENROUTER_STRUCTURED_MODEL } from "./openRouterProvider.js";
import { openRouterConversationTextModelIds, openRouterSelectableTextModelIds } from "./openRouterCatalog.js";
import { DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL } from "./deepSeekProvider.js";
import { OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL } from "./openAIProvider.js";
import { chatGptPlanModelIds } from "./chatGptPlanBridge.js";

/** Gemini role models per operation (unchanged v0.6 behavior). */
const GEMINI_ROLE_MODELS: Record<AiOperation, string[]> = {
  kitchenInterpret: [MODEL_CONFIG.kitchenPrimary, MODEL_CONFIG.kitchenFallback],
  kitchenRank: [MODEL_CONFIG.kitchenPrimary, MODEL_CONFIG.kitchenFallback],
  kitchenDiscover: [MODEL_CONFIG.kitchenDiscoveryPrimary, MODEL_CONFIG.kitchenDiscoveryFallback],
  // Research uses the discovery-capable models; capability selection still
  // requires the separate webResearch truth.
  culinaryResearch: [MODEL_CONFIG.kitchenDiscoveryPrimary, MODEL_CONFIG.kitchenDiscoveryFallback],
  shisoConversation: [MODEL_CONFIG.kitchenPrimary, MODEL_CONFIG.kitchenFallback],
  nutrition: [MODEL_CONFIG.nutritionPrimary, MODEL_CONFIG.nutritionFallback],
  metadataRecovery: [MODEL_CONFIG.metadataRecoveryPrimary, MODEL_CONFIG.metadataRecoveryFallback],
  recipeGrabber: [MODEL_CONFIG.recipeGrabberPrimary, MODEL_CONFIG.recipeGrabberFallback, MODEL_CONFIG.recipeGrabberAlias],
  // Create for Me is recipe generation: reuse the recipe-oriented Gemini models.
  createRecipe: [MODEL_CONFIG.recipeGrabberPrimary, MODEL_CONFIG.recipeGrabberFallback],
};

/** OpenRouter role models per operation (curated, cost-conscious structured-capable set). */
const OPENROUTER_ROLE_MODELS: Record<AiOperation, string[]> = {
  kitchenInterpret: [OPENROUTER_STRUCTURED_MODEL],
  kitchenRank: [OPENROUTER_STRUCTURED_MODEL],
  // Discovery candidates are resolved but capability-filtered out (webSearch:false).
  kitchenDiscover: [OPENROUTER_STRUCTURED_MODEL],
  culinaryResearch: [OPENROUTER_STRUCTURED_MODEL],
  shisoConversation: [],
  nutrition: [OPENROUTER_STRUCTURED_MODEL],
  metadataRecovery: [OPENROUTER_STRUCTURED_MODEL],
  recipeGrabber: [OPENROUTER_STRUCTURED_MODEL],
  // Create for Me: only the curated structured+recipe-capable model is a candidate.
  createRecipe: [OPENROUTER_STRUCTURED_MODEL],
};

/**
 * DeepSeek role models per operation (curated, cost-conscious). DeepSeek has NO
 * schema-constrained structured output and NO webSearch, so these candidates are
 * resolved but capability-filtered OUT of every structured operation and out of
 * `kitchenDiscover`. The flash model is preferred (cheaper/faster); pro is the
 * stronger fallback. Mapping is provider-neutral (like OpenRouter) — the
 * selector owns the real capability gate.
 */
const DEEPSEEK_ROLE_MODELS: Record<AiOperation, string[]> = {
  kitchenInterpret: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  kitchenRank: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  // Discovery candidates are resolved but capability-filtered out (webSearch:false).
  kitchenDiscover: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  culinaryResearch: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  shisoConversation: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  nutrition: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  metadataRecovery: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  recipeGrabber: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
  // Create for Me: candidates are resolved but filtered out (no schema-constrained
  // structured output and no recipe-generation capability).
  createRecipe: [DEEPSEEK_FLASH_MODEL, DEEPSEEK_PRO_MODEL],
};

/**
 * OpenAI role models per operation (P1). Terra is the primary structured-recipe
 * candidate; Luna is the lower-cost selectable alternative. OpenAI is OPT-IN:
 * the registry excludes it from the implicit server-default chain, so these
 * models execute only when explicitly selected or operator-pinned.
 *
 * `kitchenDiscover` candidates are resolved but capability-filtered out because
 * TKC does not yet implement a trusted OpenAI web-search adapter (webSearch:false).
 */
const OPENAI_ROLE_MODELS: Record<AiOperation, string[]> = {
  kitchenInterpret: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  kitchenRank: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  kitchenDiscover: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  culinaryResearch: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  shisoConversation: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  nutrition: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  metadataRecovery: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  recipeGrabber: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
  createRecipe: [OPENAI_DEFAULT_MODEL, OPENAI_FALLBACK_MODEL],
};

function geminiModels(operation: AiOperation): string[] {
  return GEMINI_ROLE_MODELS[operation] ?? [];
}

function openRouterModels(operation: AiOperation): string[] {
  if (operation === "shisoConversation") return openRouterConversationTextModelIds();
  return OPENROUTER_ROLE_MODELS[operation] ?? [];
}

function deepSeekModels(operation: AiOperation): string[] {
  return DEEPSEEK_ROLE_MODELS[operation] ?? [];
}

/** Resolves the curated model list for a provider + operation (empty for unknown provider). */
export function roleModelsForProvider(providerId: string, operation: AiOperation): string[] {
  if (providerId === "gemini") return geminiModels(operation);
  if (providerId === "openrouter") return openRouterModels(operation);
  if (providerId === "deepseek") return deepSeekModels(operation);
  if (providerId === "openai") return OPENAI_ROLE_MODELS[operation] ?? [];
  // ChatGPT plan is a live, account-scoped catalog. It exposes the same bounded
  // plain-text model set for every operation; capability selection then filters
  // it out of structured/web-search operations.
  if (providerId === "chatgpt-plan") return chatGptPlanModelIds();
  return [];
}

/**
 * The SINGLE server-owned "curated text model" truth: the union of every
 * operation's curated role models for a provider, structurally deduped in stable
 * operation/model order. This is the exact source used by:
 *
 *   - the provider catalog (observability of curated models),
 *   - the connection-test allowlist (`curatedConnectionTestModels`),
 *   - user-selection validation (`validateUserTextSelection`),
 *   - server-managed pin validation (`getTextSelection` / `textCuratedModels`).
 *
 * An uncurated model is NEVER a member, so all four consumers agree by
 * construction. Unknown providers return `[]`.
 */
export function curatedTextModels(providerId: string): string[] {
  const models: string[] = [];
  for (const operation of AI_OPERATIONS) {
    // OpenRouter's ordinary free chat tier is selected from the live text
    // catalog. It is executable by Shiso's validated JSON-text adapter, but is
    // not part of the curated structured-model / connection-test allowlist.
    if (providerId === "openrouter" && operation === "shisoConversation") continue;
    for (const model of roleModelsForProvider(providerId, operation)) {
      if (!models.includes(model)) models.push(model);
    }
  }
  return models;
}

/**
 * The models a provider may be USER-SELECTED with. For OpenRouter this is the
 * union of curated role models, live structured-capable models, and the verified
 * free ordinary-chat tier. Every other provider uses the curated set unchanged.
 * All dynamic sets are server-owned and bounded: arbitrary client model ids are
 * never members.
 */
export function selectableTextModels(providerId: string): string[] {
  if (providerId !== "openrouter") return curatedTextModels(providerId);
  const models: string[] = [];
  for (const id of [...openRouterSelectableTextModelIds(), ...openRouterConversationTextModelIds()]) {
    if (!models.includes(id)) models.push(id);
  }
  for (const id of curatedTextModels(providerId)) {
    if (!models.includes(id)) models.push(id);
  }
  return models;
}
