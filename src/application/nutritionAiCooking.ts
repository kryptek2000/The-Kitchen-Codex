/**
 * The Kitchen Codex — ASA-06 application orchestration for cooking-aware
 * nutrition.
 *
 * Two explicit layers:
 *   1. `requestCookingAdjustmentProposals` performs ONE bounded provider call
 *      to `/api/nutrition/evaluate-cooking-adjustments` for the resolved lines
 *      of the current live review. The server re-derives whole-recipe context;
 *      the model returns bounded decisions only; this client re-sanitizes
 *      against its own line refs.
 *   2. `deriveLocalCookingAdjustmentProposals` is a conservative, clearly
 *      disclosed rule-based culinary fallback for obvious cooking-medium
 *      situations when the model is unavailable or the owner explicitly asks
 *      SHISO to estimate. It never invents USDA evidence; proposals are always
 *      labeled `shiso_estimate` and applied through `applyCookingAdjustmentProposals`.
 *
 * Neither layer is a second nutrition engine. Both submit proposals to the
 * genuine Phase 4 calculator dry run before the working review changes.
 */

import type { NetworkAdapter } from './adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from './aiSelection';
import {
  AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
  AI_COOKING_ADJUSTMENT_REQUEST_VERSION,
  sanitizeAiCookingAdjustmentResponse,
  type AiCookingAdjustmentProposal,
} from '../core/nutritionV2/aiCookingAdjustment';
import { isAiInterpretationAvailable, type NutritionCapabilities } from '../core/nutritionV2/nutritionCapabilities';
import { buildCalculationRequest } from '../core/nutritionV2/phase4/rows';
import type {
  AdaptedIngredient,
  AdvancedNutritionSession,
  Phase4State,
} from '../core/nutritionV2/phase4';
import type { ObsidianRecipe } from '../types';

export const NUTRITION_AI_COOKING_ADJUSTMENT_ENDPOINT =
  '/api/nutrition/evaluate-cooking-adjustments';

export const COOKING_ADJUSTMENT_UNAVAILABLE_MESSAGE =
  'SHISO cooking analysis is unavailable. The deterministic review remains unchanged.';

export interface CookingAdjustmentTarget {
  readonly line_ref: string;
  readonly source_description?: string;
  readonly resolved_grams?: number;
}

export interface CookingAdjustmentRequestArgs {
  readonly network: NetworkAdapter;
  readonly recipe: ObsidianRecipe;
  readonly session: AdvancedNutritionSession;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
  readonly capabilities?: NutritionCapabilities;
  readonly signal?: AbortSignal;
  /** Internal test seam; production callers never set it. */
  readonly endpoints?: { readonly evaluate?: string };
}

export type CookingAdjustmentProposalResult =
  | {
      readonly ok: true;
      readonly proposals: ReadonlyArray<AiCookingAdjustmentProposal>;
      readonly message: string;
      readonly aiAttempted: boolean;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly aiAttempted: boolean;
      readonly code?: string;
    };

function cookingLinePriority(text: string, description: string): number {
  const combined = `${text} ${description}`.toLowerCase();
  let score = 0;
  if (/\b(?:oil|shortening|lard|ghee|frying fat)\b/.test(combined)) score += 10;
  if (/\b(?:fry|frying|fried|deep[- ]?fr|shallow[- ]?fr|skillet|depth)\b/.test(combined)) score += 4;
  if (/\b(?:marinade|marinat|dredg|coating|batter|breadcrumb|flour|cornmeal)\b/.test(combined)) score += 5;
  if (/\b(?:soy sauce|vinegar|buttermilk|yogurt|wine|beer|juice)\b/.test(combined)) score += 3;
  return score;
}

export function buildCookingAdjustmentRequest(args: {
  readonly recipe: ObsidianRecipe;
  readonly session: AdvancedNutritionSession;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
}): { readonly ok: true; readonly body: Record<string, unknown>; readonly allowedLineRefs: ReadonlyArray<string> }
  | { readonly ok: false; readonly message: string } {
  const calculated = args.session.calculate(buildCalculationRequest(args.adapted, args.state));
  if (!calculated.ok) {
    return { ok: false, message: 'The current review could not be calculated before cooking analysis.' };
  }
  const candidates: Array<{
    readonly line_ref: string;
    readonly text: string;
    readonly description: string;
    readonly resolved_grams: number;
    readonly priority: number;
    readonly order: number;
  }> = [];
  calculated.preview.ingredients.forEach((entry, index) => {
    if (
      entry.outcome !== 'calculated' ||
      entry.fdc_id === undefined ||
      typeof entry.resolved_grams !== 'number' ||
      !Number.isFinite(entry.resolved_grams) ||
      entry.resolved_grams <= 0
    ) {
      return;
    }
    const search = args.session.searchFoods(String(entry.fdc_id), 1);
    const hit = search.ok
      ? search.results.find((result) => result.fdc_id === entry.fdc_id)
      : undefined;
    const description = (hit?.description ?? `USDA food ${entry.fdc_id}`).slice(0, 240);
    candidates.push({
      line_ref: entry.line_ref,
      text: entry.original_text,
      description,
      resolved_grams: entry.resolved_grams,
      priority: cookingLinePriority(entry.original_text, description),
      order: index,
    });
  });
  if (candidates.length === 0) {
    return { ok: true, body: { request_version: AI_COOKING_ADJUSTMENT_REQUEST_VERSION, recipe: { ingredients: [] }, instructions: [], targets: [] }, allowedLineRefs: [] };
  }
  // Whole-recipe context target budget is 25. Keep authored order among the
  // highest-priority cooking-relevant lines so an oil/marinade/coating line is
  // never dropped from a large recipe, while ordinary lines remain eligible.
  const selected = [...candidates]
    .sort((a, b) => b.priority - a.priority || a.order - b.order)
    .slice(0, 25)
    .sort((a, b) => a.order - b.order);
  const ingredients = args.recipe.ingredients
    .map((ingredient) => (ingredient as { original?: string; name?: string }).original ?? ingredient.name ?? '')
    .map((original) => original.trim())
    .filter((original) => original.length > 0);
  const body = {
    request_version: AI_COOKING_ADJUSTMENT_REQUEST_VERSION,
    recipe: { ingredients: ingredients.map((name) => ({ name })) },
    instructions: args.recipe.instructions.map((step) => ({ text: step.text })),
    targets: selected.map((entry) => ({
      line_ref: entry.line_ref,
      source_description: entry.description,
      resolved_grams: entry.resolved_grams,
    })),
  };
  return { ok: true, body, allowedLineRefs: selected.map((entry) => entry.line_ref) };
}

/**
 * ONE explicit bounded provider request for cooking adjustments. Returns
 * sanitized proposals only; nothing is applied here.
 */
export async function requestCookingAdjustmentProposals(
  args: CookingAdjustmentRequestArgs,
): Promise<CookingAdjustmentProposalResult> {
  if (args.capabilities !== undefined && !isAiInterpretationAvailable(args.capabilities)) {
    return {
      ok: false,
      message: COOKING_ADJUSTMENT_UNAVAILABLE_MESSAGE,
      aiAttempted: false,
      code: 'unavailable',
    };
  }
  const built = buildCookingAdjustmentRequest(args);
  if (built.ok === false) {
    return { ok: false, message: built.message, aiAttempted: false, code: 'invalid_request' };
  }
  if (built.allowedLineRefs.length === 0) {
    return {
      ok: true,
      proposals: Object.freeze([]),
      message: 'No resolved ingredient line needed cooking analysis.',
      aiAttempted: false,
    };
  }
  let response;
  try {
    response = await args.network.post<Record<string, unknown>>(
      args.endpoints?.evaluate ?? NUTRITION_AI_COOKING_ADJUSTMENT_ENDPOINT,
      built.body,
      await buildAiSelectionRequestOptions(args.signal !== undefined ? { signal: args.signal } : undefined),
    );
  } catch {
    return {
      ok: false,
      message: COOKING_ADJUSTMENT_UNAVAILABLE_MESSAGE,
      aiAttempted: true,
      code: 'unavailable',
    };
  }
  if (!response || response.ok !== true) {
    return {
      ok: false,
      message: COOKING_ADJUSTMENT_UNAVAILABLE_MESSAGE,
      aiAttempted: true,
      code: response?.status === 429 ? 'rate_limited' : 'unavailable',
    };
  }
  const data = response.data;
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return {
      ok: false,
      message: 'SHISO returned an unusable cooking analysis. The deterministic review is unchanged.',
      aiAttempted: true,
      code: 'invalid_response',
    };
  }
  const sanitized = sanitizeAiCookingAdjustmentResponse(
    {
      contract_version: data['contract_version'] ?? AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: data['adjustments'],
    },
    built.allowedLineRefs,
  );
  if (sanitized.ok !== true) {
    return {
      ok: false,
      message: 'SHISO returned an unusable cooking analysis. The deterministic review is unchanged.',
      aiAttempted: true,
      code: 'invalid_response',
    };
  }
  return {
    ok: true,
    proposals: sanitized.adjustments,
    message: `SHISO evaluated cooking retention for ${built.allowedLineRefs.length} resolved ingredient line${built.allowedLineRefs.length === 1 ? '' : 's'}.`,
    aiAttempted: true,
  };
}

export interface LocalCookingProposalTarget {
  readonly line_ref: string;
  readonly original_text: string;
  readonly source_description?: string;
  readonly resolved_grams: number;
}

/**
 * Conservative rule-based culinary proposals used ONLY when the owner
 * explicitly asks SHISO to estimate/analyze cooking retention without a model
 * (or when the provider is unavailable). Every output is a disclosed
 * `shiso_estimate`; ordinary dishes return no proposals so no blanket factors
 * are applied.
 */
export function deriveLocalCookingAdjustmentProposals(args: {
  readonly recipe: { readonly instructions: ReadonlyArray<{ readonly text: string }> };
  readonly targets: ReadonlyArray<LocalCookingProposalTarget>;
}): ReadonlyArray<AiCookingAdjustmentProposal> {
  const instructions = args.recipe.instructions
    .map((step) => step.text)
    .join(' ')
    .toLowerCase();
  const fryingContext = /\b(?:deep[- ]?fr(?:y|ied|ying)|shallow[- ]?fr(?:y|ied|ying)|pan[- ]?fr(?:y|ied|ying)|fry(?:ing)?|fried|skillet|dutch\s+oven|fryer|half[- ]?inch\s+depth|inch\s+depth)\b/.test(instructions);
  const deepFrying = /\b(?:deep[- ]?fr(?:y|ied|ying)|deep\s+fryer|submerged|filled?\s+(?:halfway|to\s+half)|350\s*°|360\s*°|375\s*°)\b/.test(instructions);
  const marinadeDiscarded = /\b(?:discard(?:ed|ing)?|throw\s+away)\s+(?:the\s+)?marinade\b|\bdrain\s+(?:and\s+)?discard\s+(?:the\s+)?marinade\b/.test(instructions);
  const marinadeRetained = /\b(?:use|using|reduce|boil|simmer|serve|reserved?|reserve)\b[^.]{0,60}\bmarinade\b/.test(instructions);
  const dredgeContext = /\b(?:dredg(?:e|ing|ed)|bread(?:ed|ing)?|coat(?:ed|ing)?|batter(?:ed)?)\b/.test(instructions);
  const proposals: AiCookingAdjustmentProposal[] = [];
  const seen = new Set<string>();

  for (const target of args.targets) {
    if (seen.has(target.line_ref)) continue;
    if (!Number.isFinite(target.resolved_grams) || target.resolved_grams <= 0) continue;
    const text = `${target.original_text} ${target.source_description ?? ''}`.toLowerCase();
    const isOil = /\b(?:canola|vegetable|peanut|soybean|corn|sunflower|safflower|avocado|sesame|olive|coconut)?\s*oil\b|\bshortening\b|\blard\b|\bfrying fat\b/.test(text);
    if (isOil && fryingContext) {
      const explicitlyForFrying = /\b(?:for\s+frying|frying\s+oil|deep[- ]?fr|shallow[- ]?fr|depth\s+in\s+the)\b/.test(text);
      if (target.resolved_grams >= 100 || explicitlyForFrying) {
        const preservation = deepFrying ? 5 : 10;
        proposals.push(Object.freeze({
          line_ref: target.line_ref,
          decision: 'retained_percent',
          retention_percent: preservation,
          rationale: deepFrying
            ? 'Estimated about 5% of deep-frying oil is retained on drained food; most remains in the fryer.'
            : 'Estimated about 10% of shallow-frying oil is absorbed/retained by the food; most remains in the skillet.',
          limitations:
            'Generic culinary estimate; oil uptake varies with food, temperature, and draining. Water loss is not nutrient loss and nutrient-specific cooking losses are not modeled.',
        }));
        seen.add(target.line_ref);
        continue;
      }
    }
    if (marinadeDiscarded && !marinadeRetained) {
      const isMarinadeComponent = /\b(?:soy sauce|tamari|vinegar|lemon juice|lime juice|orange juice|yogurt|buttermilk|wine|beer|oil|honey|maple syrup|mustard|worcestershire|hot sauce|milk)\b/.test(text);
      if (isMarinadeComponent) {
        proposals.push(Object.freeze({
          line_ref: target.line_ref,
          decision: 'retained_percent',
          retention_percent: 10,
          rationale: 'Estimated about 10% of this marinade component remains on the food after the marinade is discarded.',
          limitations:
            'Generic estimate; residue depends on the food surface, marinade viscosity, and draining. Discarded marinade is never assumed to be fully eaten or automatically zero.',
        }));
        seen.add(target.line_ref);
        continue;
      }
    }
    if (dredgeContext && fryingContext) {
      const isCoating = /\b(?:flour|cornmeal|breadcrumbs?|panko|starch|breading|dredging)\b/.test(text);
      if (isCoating) {
        proposals.push(Object.freeze({
          line_ref: target.line_ref,
          decision: 'retained_percent',
          retention_percent: 50,
          rationale: 'Estimated about half of the dredging/coating ingredient adheres to the food; the remainder stays in the dish or oil.',
          limitations:
            'Generic estimate; adherence varies with moisture, coating thickness, and handling. Excess coating left behind is not counted as eaten.',
        }));
        seen.add(target.line_ref);
      }
    }
  }
  return Object.freeze(proposals);
}

export function buildLocalCookingProposalTargets(args: {
  readonly session: AdvancedNutritionSession;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
}): ReadonlyArray<LocalCookingProposalTarget> {
  const calculated = args.session.calculate(buildCalculationRequest(args.adapted, args.state));
  if (!calculated.ok) return Object.freeze([]);
  const targets: LocalCookingProposalTarget[] = [];
  for (const entry of calculated.preview.ingredients) {
    if (
      entry.outcome !== 'calculated' ||
      entry.fdc_id === undefined ||
      typeof entry.resolved_grams !== 'number' ||
      !Number.isFinite(entry.resolved_grams) ||
      entry.resolved_grams <= 0
    ) {
      continue;
    }
    const search = args.session.searchFoods(String(entry.fdc_id), 1);
    const hit = search.ok
      ? search.results.find((result) => result.fdc_id === entry.fdc_id)
      : undefined;
    targets.push({
      line_ref: entry.line_ref,
      original_text: entry.original_text,
      ...(hit?.description !== undefined ? { source_description: hit.description } : {}),
      resolved_grams: entry.resolved_grams,
    });
  }
  return Object.freeze(targets);
}
