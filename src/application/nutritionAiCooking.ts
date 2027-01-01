/**
 * The Kitchen Codex — ASA-06 application orchestration for cooking-aware
 * nutrition.
 *
 * This module owns ONE bounded provider request boundary:
 * `requestCookingAdjustmentProposals` sends the resolved lines of the current
 * live review to `/api/nutrition/evaluate-cooking-adjustments`. The server
 * re-derives whole-recipe context; the selected culinary model returns bounded
 * decisions only; this client re-sanitizes them against its own line refs.
 * Nothing is applied here — bounded proposals reach the calculator only through
 * the Phase 4 dry-run builder.
 *
 * No local rule assigns a retention percentage. When a culinary model is
 * unavailable, `buildUnresolvedCookingRetentionFallbackProposals` can only
 * record an explicit unresolved-retention limitation for a conservatively
 * identified cooking-relevant line (never 0 or full source mass and never a
 * fabricated `shiso_estimate`).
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
  'SHISO culinary model is unavailable; no cooking-retention percentage was estimated.';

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
  /**
   * Optional exact authorized target set. When supplied, the request carries
   * exactly these eligible resolved lines (no priority-based substitution), so
   * request, evidence binding, response validation and execution agree.
   */
  readonly targetLineRefs?: ReadonlyArray<string>;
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

export interface LocalCookingProposalTarget {
  readonly line_ref: string;
  readonly original_text: string;
  readonly source_description?: string;
  readonly resolved_grams: number;
  /** True when this line already carries an authoritative cooking decision. */
  readonly has_cooking_decision?: boolean;
}

/**
 * Shared exact eligible-target selector. Both the cooking request builder and
 * SHISO's evidence binding use this ONE ordering/budget rule. Lines that
 * already carry a cooking adjustment or unresolved-retention issue are not
 * re-submitted, which prevents repeated analysis from compounding decisions.
 */
export function selectEligibleCookingDecisionTargets(args: {
  readonly recipe: { readonly instructions: ReadonlyArray<{ readonly text: string }> };
  readonly targets: ReadonlyArray<LocalCookingProposalTarget>;
}): ReadonlyArray<LocalCookingProposalTarget> {
  const eligible = args.targets
    .map((target, order) => ({ target, order }))
    .filter((entry) => entry.target.has_cooking_decision !== true);
  if (eligible.length === 0) return Object.freeze([]);
  const prioritized = eligible
    .map((entry) => ({
      ...entry,
      priority: cookingLinePriority(entry.target.original_text, entry.target.source_description ?? ''),
    }))
    .sort((a, b) => b.priority - a.priority || a.order - b.order)
    .slice(0, 25)
    .sort((a, b) => a.order - b.order);
  return Object.freeze(prioritized.map((entry) => entry.target));
}

function resolvedCookingTargetsFromPreview(
  session: AdvancedNutritionSession,
  state: Phase4State,
  preview: { readonly ingredients: ReadonlyArray<unknown> },
): ReadonlyArray<LocalCookingProposalTarget> {
  const targets: LocalCookingProposalTarget[] = [];
  const decisions = state.cookingAdjustments ?? {};
  const issues = state.cookingAdjustmentIssues ?? {};
  preview.ingredients.forEach((rawEntry) => {
    const entry = rawEntry as {
      readonly line_ref?: unknown;
      readonly original_text?: unknown;
      readonly outcome?: unknown;
      readonly fdc_id?: unknown;
      readonly resolved_grams?: unknown;
      readonly cooking_adjustment?: unknown;
      readonly cooking_adjustment_issue?: unknown;
    };
    if (
      typeof entry.line_ref !== 'string' ||
      typeof entry.original_text !== 'string' ||
      entry.outcome !== 'calculated' ||
      typeof entry.fdc_id !== 'number' ||
      typeof entry.resolved_grams !== 'number' ||
      !Number.isFinite(entry.resolved_grams) ||
      entry.resolved_grams <= 0
    ) {
      return;
    }
    const search = session.searchFoods(String(entry.fdc_id), 1);
    const hit = search.ok
      ? search.results.find((result) => result.fdc_id === entry.fdc_id)
      : undefined;
    const description = (hit?.description ?? `USDA food ${entry.fdc_id}`).slice(0, 240);
    const hasDecision =
      decisions[entry.line_ref] !== undefined ||
      issues[entry.line_ref] !== undefined ||
      entry.cooking_adjustment !== undefined ||
      entry.cooking_adjustment_issue !== undefined;
    targets.push(Object.freeze({
      line_ref: entry.line_ref,
      original_text: entry.original_text,
      source_description: description,
      resolved_grams: entry.resolved_grams,
      ...(hasDecision ? { has_cooking_decision: true } : {}),
    }));
  });
  return Object.freeze(targets);
}

export function buildCookingAdjustmentRequest(args: {
  readonly recipe: ObsidianRecipe;
  readonly session: AdvancedNutritionSession;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
  readonly targetLineRefs?: ReadonlyArray<string>;
}): { readonly ok: true; readonly body: Record<string, unknown>; readonly allowedLineRefs: ReadonlyArray<string> }
  | { readonly ok: false; readonly code?: 'invalid_request' | 'invalid_target'; readonly message: string } {
  const calculated = args.session.calculate(buildCalculationRequest(args.adapted, args.state));
  if (!calculated.ok) {
    return { ok: false, code: 'invalid_request', message: 'The current review could not be calculated before cooking analysis.' };
  }
  const allTargets = resolvedCookingTargetsFromPreview(args.session, args.state, calculated.preview);
  const eligibleByRef = new Map(
    allTargets
      .filter((target) => target.has_cooking_decision !== true)
      .map((target) => [target.line_ref, target] as const),
  );
  let selected: ReadonlyArray<LocalCookingProposalTarget>;
  if (args.targetLineRefs !== undefined) {
    const refs = args.targetLineRefs;
    if (
      !Array.isArray(refs) ||
      refs.length === 0 ||
      refs.length > 25 ||
      refs.some((ref) => typeof ref !== 'string' || ref.length === 0) ||
      new Set(refs).size !== refs.length ||
      refs.some((ref) => !eligibleByRef.has(ref))
    ) {
      return {
        ok: false,
        code: 'invalid_target',
        message: 'One or more requested cooking-retention targets are not eligible in the current review.',
      };
    }
    selected = refs.map((ref) => eligibleByRef.get(ref)!);
  } else {
    selected = selectEligibleCookingDecisionTargets({ recipe: args.recipe, targets: allTargets });
  }
  if (selected.length === 0) {
    return { ok: true, body: { request_version: AI_COOKING_ADJUSTMENT_REQUEST_VERSION, recipe: { ingredients: [] }, instructions: [], targets: [] }, allowedLineRefs: [] };
  }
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
      source_description: entry.source_description ?? 'USDA food',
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
    return {
      ok: false,
      message: built.message,
      aiAttempted: false,
      code: built.code ?? 'invalid_request',
    };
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
    const failureCode = response?.data !== null && typeof response?.data === 'object' && !Array.isArray(response.data)
      ? (response.data as Record<string, unknown>)['code']
      : undefined;
    if (failureCode === 'INVALID_COOKING_ADJUSTMENT_RESPONSE' || failureCode === 'invalid_response') {
      return {
        ok: false,
        message: 'SHISO returned an unusable cooking analysis. No cooking adjustment was applied; the working review is unchanged.',
        aiAttempted: true,
        code: 'invalid_response',
      };
    }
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
    if (sanitized.code === 'invalid_target') {
      return {
        ok: false,
        message: 'SHISO returned a cooking decision for an ingredient that was not authorized for this analysis. No cooking adjustment was applied; the working review is unchanged.',
        aiAttempted: true,
        code: 'invalid_target',
      };
    }
    return {
      ok: false,
      message: 'SHISO returned an unusable cooking analysis. No cooking adjustment was applied; the working review is unchanged.',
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

/** Resolved review lines with their authenticated source descriptions. */
export function buildResolvedCookingLineTargets(args: {
  readonly session: AdvancedNutritionSession;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
}): ReadonlyArray<LocalCookingProposalTarget> {
  const calculated = args.session.calculate(buildCalculationRequest(args.adapted, args.state));
  if (!calculated.ok) return Object.freeze([]);
  return resolvedCookingTargetsFromPreview(args.session, args.state, calculated.preview);
}

/**
 * Conservative candidate detection used ONLY to decide whether a missing
 * culinary model should record an unresolved-retention limitation or whether
 * SHISO should ask one clarification. It NEVER assigns a retention percentage
 * and never claims culinary judgment authority.
 */
export function selectCookingRetentionCandidateTargets(args: {
  readonly recipe: { readonly instructions: ReadonlyArray<{ readonly text: string }> } | null | undefined;
  readonly targets: ReadonlyArray<LocalCookingProposalTarget>;
}): Readonly<Array<LocalCookingProposalTarget>> {
  if (args.recipe === null || args.recipe === undefined) return Object.freeze([]);
  const instructions = args.recipe.instructions.map((step) => step.text).join(' ').toLowerCase();
  // NSR-01: distinguish an INCORPORATED cooking fat (oil whisked into a dressing,
  // or added to a sauté pan whose sauce/ingredients stay in the dish) from a
  // genuine cooking medium whose retained quantity is materially uncertain
  // (deep/shallow/pan frying, explicit frying oil, draining oil, or a discarded
  // marinade). A bare oven temperature (350/375) no longer makes every oil in a
  // baked or sautéed recipe look like an unresolved frying medium.
  const deepOrShallowFryingContext =
    /\b(?:deep[- ]?fr(?:y|ying|ied)|shallow[- ]?fr(?:y|ying|ied)|pan[- ]?fr(?:y|ying|ied)|fryer|\bfry\b|\bfrying\b|frying\s+oil|for\s+frying|drain(?:ed|ing)?\s+(?:on|well)\b|paper\s+towel|discard(?:ed|ing)?\s+(?:the\s+)?(?:oil|fat|frying))/i.test(instructions);
  const hasExplicitFryingLine = args.targets.some((target) =>
    /\b(?:for\s+frying|frying\s+oil|deep[- ]?fr(?:y|ying)|shallow[- ]?fr(?:y|ying)|depth\s+in\s+the)\b/i.test(target.original_text)
  );
  const marinatingContext = /\b(?:marinade|marinating|marinate)\b/i.test(instructions);
  const discardMarinadeContext = /\b(?:discard(?:ed|ing)?|throw\s+away)\s+(?:the\s+)?marinade\b|\bdrain\s+(?:and\s+)?discard\s+(?:the\s+)?marinade\b/.test(instructions);
  const coatingContext = /\b(?:dredg(?:e|ed|ing)?|bread(?:ed|ing)?|coat(?:ed|ing)?|batter(?:ed)?)\b/.test(instructions);
  const hasCookingContext =
    deepOrShallowFryingContext || hasExplicitFryingLine || marinatingContext || discardMarinadeContext || coatingContext;
  if (!hasCookingContext) return Object.freeze([]);
  return Object.freeze(args.targets.filter((target) => {
    const text = `${target.original_text} ${target.source_description ?? ''}`.toLowerCase();
    const isOilOrFat = /\b(?:oil|shortening|lard|ghee|frying fat)\b/.test(text);
    const explicitFrying = /\b(?:for\s+frying|frying\s+oil|deep[- ]?fr|shallow[- ]?fr|depth\s+in\s+the)\b/.test(text);
    if (isOilOrFat || explicitFrying) {
      return deepOrShallowFryingContext || explicitFrying ||
        (discardMarinadeContext && /\bmarinade\b/.test(text));
    }
    if (/\bmarinade\b/.test(text)) return true;
    if (discardMarinadeContext && /\b(?:buttermilk|soy sauce|tamari|vinegar|yogurt|wine|beer|juice|lemon|lime)\b/.test(text)) return true;
    if (coatingContext && /\b(?:flour|cornmeal|breadcrumbs?|panko|starch|breading|dredging)\b/.test(text)) return true;
    return false;
  }));
}

/**
 * Truthful disconnected-provider fallback: record an explicit UNRESOLVED
 * retention limitation for cooking-relevant lines. It never invents a
 * percentage, never claims `shiso_estimate`, and preserves partial coverage.
 */
export function buildUnresolvedCookingRetentionFallbackProposals(args: {
  readonly recipe: { readonly instructions: ReadonlyArray<{ readonly text: string }> } | null | undefined;
  readonly targets: ReadonlyArray<LocalCookingProposalTarget>;
}): ReadonlyArray<AiCookingAdjustmentProposal> {
  const candidates = selectCookingRetentionCandidateTargets(args);
  return Object.freeze(candidates.map((target) => Object.freeze({
    line_ref: target.line_ref,
    decision: 'unresolved' as const,
    retention_percent: null,
    rationale: 'A culinary model was unavailable to estimate how much of this ingredient is retained after cooking.',
    limitations: 'Retention is unknown; the line is withheld from definitive nutrient totals rather than treated as zero or fully eaten.',
  })));
}
