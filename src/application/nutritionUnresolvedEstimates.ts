/**
 * The Kitchen Codex — Advanced Nutrition intelligence: unresolved-line fallback.
 *
 * This is the APPLICATION OWNER for the Tier-C step of the authorized
 * NUT-INTEL-01 pipeline. It consumes the EXISTING whole-recipe nutrient
 * estimation contract (`POST /api/shiso/nutrition`) and the EXISTING
 * contribution validator. It does not create a second nutrition engine, a
 * second provider client, a second schema, or a second persistence path.
 *
 * WHAT IT DOES
 *   - accepts ONLY the exact ingredient lines the current review still cannot
 *     resolve from authenticated deterministic evidence;
 *   - sends the whole authored recipe context through the existing application
 *     transport, because nutrient estimates need culinary context;
 *   - re-validates every returned contribution against the exact authored
 *     lines and the server-declared recipe digest;
 *   - returns ONLY `ai_estimate` contributions for the requested unresolved
 *     lines. The caller combines them through the existing
 *     `combineAiContributionsWithPreview` owner.
 *
 * WHAT IT NEVER DOES
 *   - it never resolves food identity;
 *   - it never supplies an FDC id, gram weight, portion, digest, Apply grant or
 *     persistence authority;
 *   - it never overwrites an already source-resolved line;
 *   - it never estimates qualitative lines such as "salt to taste" or
 *     "optional garnish" (the caller must not request them);
 *   - it never calls a provider directly and never sees a credential.
 */

import type { NetworkAdapter } from './adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from './aiSelection';
import {
  mergeNutritionIntelligenceContributions,
  validateAiNutrientContributionsSkippingImplausible,
  type AiContributionRecipeBinding,
  type AiNutrientContribution,
} from '../core/nutritionV2/aiContribution';

export { mergeNutritionIntelligenceContributions };
import { adaptRecipe } from '../core/nutritionV2/phase4/adapt';
import { isQualitativeIngredientText } from '../utils/ingredientSemantics';
import type { ObsidianRecipe } from '../types';

/** The EXISTING server-owned AI nutrient estimation route. */
export const NUTRITION_INTELLIGENCE_ESTIMATE_ENDPOINT = '/api/shiso/nutrition';

export interface NutritionIntelligenceEstimateSuccess {
  readonly ok: true;
  readonly contributions: ReadonlyArray<AiNutrientContribution>;
  readonly recipeDigest: string;
  readonly servings: number;
  readonly message: string;
}

export interface NutritionIntelligenceEstimateFailure {
  readonly ok: false;
  readonly code:
    | 'no_recipe'
    | 'no_unresolved_lines'
    | 'unavailable'
    | 'provider_error'
    | 'invalid_response'
    | 'no_defensible_estimate'
    | 'cancelled';
  readonly message: string;
}

export type NutritionIntelligenceEstimateResult =
  | NutritionIntelligenceEstimateSuccess
  | NutritionIntelligenceEstimateFailure;

export interface NutritionIntelligenceEstimateArgs {
  readonly network: NetworkAdapter;
  readonly recipe: ObsidianRecipe;
  /** Exact line refs the current review still reports unresolved. */
  readonly unresolvedLineRefs: ReadonlyArray<string>;
  readonly signal?: AbortSignal;
}

function failure(
  code: NutritionIntelligenceEstimateFailure['code'],
  message: string,
): NutritionIntelligenceEstimateFailure {
  return Object.freeze({ ok: false, code, message });
}

function boundedMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 300 ? trimmed : undefined;
}

/** The exact authored source the server's contribution binding expects. */
function buildRecipeSource(recipe: ObsidianRecipe): {
  readonly title: string;
  readonly servings: number;
  readonly ingredients: ReadonlyArray<{ line_ref: string; text: string }>;
  readonly instructions: ReadonlyArray<string>;
} | null {
  const adapted = adaptRecipe(recipe);
  if (!adapted.ok) return null;
  const ingredients = adapted.recipe.adapted
    .map((entry) => ({
      line_ref: entry.line_ref,
      text: entry.ingredient.original.trim(),
    }))
    .filter((entry) => entry.line_ref.length > 0 && entry.text.length > 0);
  if (ingredients.length === 0) return null;
  const instructions = recipe.instructions
    .map((step) => (typeof step?.text === 'string' ? step.text.trim() : ''))
    .filter((text) => text.length > 0);
  return {
    title: recipe.title.trim().slice(0, 200),
    servings: adapted.recipe.base_servings,
    ingredients,
    instructions,
  };
}

function bindingFor(
  source: NonNullable<ReturnType<typeof buildRecipeSource>>,
  recipeDigest: string,
): AiContributionRecipeBinding {
  const lineTextByRef: Record<string, string> = {};
  for (const entry of source.ingredients) lineTextByRef[entry.line_ref] = entry.text;
  return {
    recipe_digest: recipeDigest,
    line_refs: source.ingredients.map((entry) => entry.line_ref),
    line_text_by_ref: lineTextByRef,
    instructions: source.instructions,
    requireExclusionContext: true,
    // This route returns only AI estimates. Branded evidence has its own
    // authenticated path and is never accepted here.
    requireTrustedBranded: false,
  };
}

/**
 * Requests a bounded AI nutrient estimate for the unresolved lines.
 *
 * The provider call is authorized by the user's explicit Advanced Nutrition
 * intelligent-analysis action. This function is a transport/binding adapter,
 * not a UI trigger and not a persistence owner.
 */
export async function requestUnresolvedNutrientEstimates(
  args: NutritionIntelligenceEstimateArgs,
): Promise<NutritionIntelligenceEstimateResult> {
  const requested = new Set(
    args.unresolvedLineRefs.filter(
      (ref): ref is string => typeof ref === 'string' && ref.trim().length > 0,
    ),
  );
  if (requested.size === 0) {
    return failure('no_unresolved_lines', 'No unresolved ingredients need an AI estimate.');
  }
  if (args.signal?.aborted) {
    return failure('cancelled', 'The nutrition estimate was cancelled.');
  }
  const source = buildRecipeSource(args.recipe);
  if (source === null) {
    return failure('no_recipe', 'The recipe could not be prepared for an AI estimate.');
  }
  // A caller must not turn an intentionally qualitative line into a fabricated
  // quantity. The card already filters these; this is the same closed rule at
  // the application boundary.
  for (const entry of source.ingredients) {
    if (isQualitativeIngredientText(entry.text)
      || /^\s*(?:optional\s+)?garnish\s*$/i.test(entry.text)) {
      requested.delete(entry.line_ref);
    }
  }
  if (requested.size === 0) {
    return failure('no_unresolved_lines', 'No unresolved ingredient has a defensible estimate basis.');
  }

  let response;
  try {
    response = await args.network.post<
      Record<string, unknown>,
      {
        recipe: {
          title: string;
          servings: number;
          ingredients: ReadonlyArray<{ line_ref: string; text: string }>;
          instructions: ReadonlyArray<string>;
        };
        target_line_refs: ReadonlyArray<string>;
      }
    >(
      NUTRITION_INTELLIGENCE_ESTIMATE_ENDPOINT,
      {
        recipe: source,
        // ACI-01: the whole recipe remains context, but the estimate output is
        // bounded to the exact lines still unresolved. This is the existing
        // unresolved-line transport, not a second nutrition engine.
        target_line_refs: [...requested],
      },
      {
        ...(await buildAiSelectionRequestOptions(
          args.signal !== undefined ? { signal: args.signal } : undefined,
        )),
        ...(args.signal !== undefined ? { signal: args.signal } : {}),
      },
    );
  } catch {
    return failure('unavailable', 'SHISO nutrition estimation is unavailable. The deterministic review is unchanged.');
  }
  if (args.signal?.aborted) {
    return failure('cancelled', 'The nutrition estimate was cancelled.');
  }
  const data = response.data;
  if (!response.ok || !data || data['ok'] !== true) {
    const code = data?.['code'];
    const reason = data?.['reason'];
    if (code === 'invalid_response' && reason === 'no_defensible_estimate') {
      return failure(
        'no_defensible_estimate',
        'SHISO returned no defensible estimate for the unresolved lines. Nothing was added.',
      );
    }
    return failure(
      code === 'provider_error' ? 'provider_error' : 'unavailable',
      code === 'provider_error'
        ? 'SHISO nutrition estimation failed. The deterministic review is unchanged.'
        : 'SHISO nutrition estimation is unavailable. The deterministic review is unchanged.',
    );
  }

  const recipeDigest = data['recipe_digest'];
  const servings = data['servings'];
  if (typeof recipeDigest !== 'string' || recipeDigest.length === 0 || recipeDigest.length > 200) {
    return failure('invalid_response', 'SHISO returned an unusable nutrition estimate. Nothing was added.');
  }
  if (typeof servings !== 'number' || !Number.isFinite(servings) || servings !== source.servings) {
    return failure('invalid_response', 'SHISO returned an unusable nutrition estimate. Nothing was added.');
  }
  const rawContributions = data['contributions'];
  if (!Array.isArray(rawContributions) || rawContributions.length === 0) {
    return failure('invalid_response', 'SHISO returned no usable nutrition estimate. Nothing was added.');
  }

  // Defense in depth: the server returns sanitized contributions, but a forged
  // or substituted response must never smuggle authority-shaped keys into the
  // client validator. The validator already rebuilds a closed object; rejecting
  // the response here makes the trust boundary explicit.
  const FORBIDDEN_CONTRIBUTION_KEYS = new Set([
    'fdc_id',
    'food_id',
    'source_food_id',
    'source_release',
    'record_digest',
    'catalog_digest',
    'review_digest',
    'portion_index',
    'portion_ref',
    'grams',
    'mass_g',
    'authorization',
    'apply',
    'persist',
    'user_confirmed',
    'codex_nutrition',
  ]);
  for (const entry of rawContributions) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return failure('invalid_response', 'SHISO returned an unusable nutrition estimate. Nothing was added.');
    }
    if (Object.keys(entry as object).some((key) => FORBIDDEN_CONTRIBUTION_KEYS.has(key))) {
      return failure('invalid_response', 'SHISO returned an unusable nutrition estimate. Nothing was added.');
    }
  }

  const validated = validateAiNutrientContributionsSkippingImplausible(
    rawContributions,
    bindingFor(source, recipeDigest),
  );
  if (validated.ok !== true) {
    return failure(
      validated.code === 'invalid_contributions' ? 'no_defensible_estimate' : 'invalid_response',
      validated.code === 'invalid_contributions'
        ? 'SHISO returned no defensible estimate for the unresolved lines. Nothing was added.'
        : 'SHISO returned an unusable nutrition estimate. Nothing was added.',
    );
  }

  const contributions = validated.contributions.filter((contribution) =>
    requested.has(contribution.line_ref)
    && contribution.classification === 'ai_estimate'
    && contribution.sources.length === 0,
  );
  if (contributions.length === 0) {
    return failure('invalid_response', 'SHISO returned no usable estimate for the unresolved lines. Nothing was added.');
  }

  const estimated = contributions.filter((entry) => entry.disposition === 'edible').length;
  const excluded = contributions.length - estimated;
  const message = [
    `SHISO estimated nutrition for ${estimated} unresolved ingredient${estimated === 1 ? '' : 's'}.`,
    excluded > 0 ? `${excluded} non-edible line${excluded === 1 ? ' was' : 's were'} excluded.` : '',
    'Estimates are labeled and remain separate from USDA-authenticated values.',
  ].filter(Boolean).join(' ');

  return Object.freeze({
    ok: true,
    contributions: Object.freeze(contributions),
    recipeDigest,
    servings,
    message: boundedMessage(message) ?? 'SHISO added labeled AI estimates for unresolved ingredients.',
  });
}
