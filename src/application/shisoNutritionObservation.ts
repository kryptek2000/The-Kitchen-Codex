/**
 * The Kitchen Codex — SHISO canonical nutrition observation.
 *
 * NUT-INTEL-01-LA1 defect B:
 *   SHISO could see coverage and save confirmation, but the read-only tools had
 *   no canonical nutrient totals. It therefore could not answer ordinary
 *   questions about saved or working nutrition.
 *
 * This module is a PURE PROJECTION over the EXISTING authorities:
 *   - saved Advanced Nutrition: `resolveRecipeNutritionPresentation` +
 *     `deriveSavedReportNutrients` + `savedReportMeta`;
 *   - the live working review: the calculator's `AdvisoryNutritionPreview` +
 *     `deriveDisplayNutrients` + the existing coverage reducer;
 *   - legacy/simple nutrition: `nutritionForRequestedServings`.
 *
 * It is NOT a second calculator and NOT a parallel nutrition store. Missing
 * nutrients stay missing (never zero), partial nutrients stay partial (never a
 * complete total), and the stored base-serving denominator is preserved.
 */

import { deriveDisplayNutrients } from '../core/nutritionV2/phase4/display';
import type { DisplayNutrient } from '../core/nutritionV2/phase4/types';
import type { AdvisoryNutritionPreview } from '../core/nutritionV2/calculation/types';
import { NUTRIENT_IDS, NUTRIENT_REGISTRY, type NutrientId } from '../core/nutritionV2/nutrients';
import { resolveRecipeNutritionPresentation } from '../core/nutritionV2/phase5c/presentation';
import { deriveSavedReportNutrients, savedReportMeta } from '../core/nutritionV2/phase5c/savedReport';
import { hasUsableAiNutrientValue } from '../core/nutritionV2/aiContribution';
import type { NutritionCoverage } from '../core/shiso/nutritionCoverage';
import { adaptRecipe } from '../core/nutritionV2/phase4/adapt';
import type { RecipeNutrition } from '../types';
import { nutritionForRequestedServings, resolveNutritionBase, resolveRecipeBaseServings } from '../utils/nutrition';

export const SHISO_NUTRITION_OBSERVATION_VERSION = 'shiso_nutrition_observation_v1';

export type ShisoNutritionObservationState =
  | 'saved'
  | 'saved_stale'
  | 'working_unsaved'
  | 'working_applied'
  | 'legacy'
  | 'unavailable';

export interface ShisoNutritionObservationNutrient {
  readonly id: NutrientId;
  readonly label: string;
  readonly unit: string;
  /** `null` means unknown/missing. It is NEVER coerced to zero. */
  readonly amount: number | null;
  readonly coverage: 'complete' | 'partial' | 'missing';
  readonly explicit_zero: boolean;
}

export interface ShisoNutritionObservationCoverage {
  readonly total: number | null;
  readonly resolved: number | null;
  /** Resolved lines backed by an authenticated source (USDA/manual evidence). */
  readonly source_backed: number | null;
  /** Resolved lines backed only by an accepted AI estimate. */
  readonly ai_estimated: number | null;
  readonly unresolved: number | null;
  readonly excluded: number | null;
  readonly partial_known: number;
  readonly complete: boolean;
  readonly reconciled: boolean | null;
}

export interface ShisoNutritionObservationProvenance {
  readonly kind: 'advanced_saved' | 'advanced_working' | 'legacy' | 'unavailable';
  readonly status: string | null;
  readonly stale: boolean;
  readonly stale_reasons: readonly string[];
  readonly computed_at: string | null;
  readonly ingredient_digest: string | null;
  readonly source_releases: Readonly<Record<string, string>>;
  readonly verification_required: boolean;
  readonly schema: number | null;
}

export interface ShisoNutritionObservation {
  readonly version: typeof SHISO_NUTRITION_OBSERVATION_VERSION;
  readonly available: boolean;
  readonly state: ShisoNutritionObservationState;
  /** All ingredient lines are accounted for (coverage completeness). */
  readonly complete: boolean;
  /** Every reported nutrient amount is complete, not a partial subtotal. */
  readonly totals_complete: boolean;
  /** The values belong to the current recipe revision and are safe to present as current. */
  readonly current: boolean;
  readonly servings: {
    /** The stored/canonical denominator used for per-serving math. */
    readonly base: number | null;
    readonly current_recipe: number | null;
  };
  readonly totals: {
    readonly entire_recipe: Readonly<Record<string, number | null>>;
    readonly per_serving: Readonly<Record<string, number | null>>;
  };
  readonly nutrients: {
    readonly entire_recipe: readonly ShisoNutritionObservationNutrient[];
    readonly per_serving: readonly ShisoNutritionObservationNutrient[];
  };
  readonly coverage: ShisoNutritionObservationCoverage;
  readonly provenance: ShisoNutritionObservationProvenance;
  /** Stable canonical ingredient handles for a cross-recipe identity check. */
  readonly line_refs: readonly string[];
  /** Bounded read-only labels for lines the review did not resolve. */
  readonly unresolved_lines?: ReadonlyArray<{
    readonly line_ref: string;
    readonly label: string;
    readonly reason: string;
  }>;
  readonly notes: readonly string[];
}

const COMPACT_IDS: readonly NutrientId[] = Object.freeze([
  'calories',
  'protein',
  'carbohydrates',
  'fat',
  'fiber',
  'sodium',
]);

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toObservationNutrients(
  rows: readonly DisplayNutrient[],
): ShisoNutritionObservationNutrient[] {
  return rows.map((row) => Object.freeze({
    id: row.nutrient,
    label: row.label,
    unit: row.unit,
    amount: finiteOrNull(row.amount),
    coverage: row.coverage,
    explicit_zero: row.explicit_zero,
  }));
}

/**
 * ACI-01 — presentation rounding for conversational observations.
 *
 * Internal calculation/storage precision is unchanged. This is the SAME
 * display convention the recipe UI uses: calories and sodium are whole numbers,
 * macro grams are one decimal, and other nutrients retain bounded three-decimal
 * precision. A model reading a tool result therefore sees `186`, not
 * `186.0009115`, while the underlying saved/working authority still holds the
 * exact value.
 */
export function roundNutrientAmountForPresentation(
  id: NutrientId | string,
  amount: number | null,
): number | null {
  if (amount === null || !Number.isFinite(amount)) return amount;
  if (id === 'calories' || id === 'sodium') return Math.round(amount);
  if (id === 'protein' || id === 'carbohydrates' || id === 'fat' || id === 'fiber') {
    return Math.round(amount * 10) / 10;
  }
  return Math.round(amount * 1000) / 1000;
}

function roundedTotals(
  totals: Readonly<Record<string, number | null>>,
): Readonly<Record<string, number | null>> {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(totals).map(([id, amount]) => [id, roundNutrientAmountForPresentation(id, amount)]),
    ),
  );
}

/** Returns a display-only copy; the source observation is never mutated. */
export function roundObservationTotalsForPresentation(
  observation: ShisoNutritionObservation,
): ShisoNutritionObservation {
  return Object.freeze({
    ...observation,
    totals: Object.freeze({
      entire_recipe: roundedTotals(observation.totals.entire_recipe),
      per_serving: roundedTotals(observation.totals.per_serving),
    }),
  });
}

function compactTotals(
  nutrients: readonly ShisoNutritionObservationNutrient[],
): Readonly<Record<string, number | null>> {
  const byId = new Map(nutrients.map((entry) => [entry.id, entry.amount]));
  // Canonical observation precision stays exact. Presentation rounding happens
  // only at the conversational tool boundary (`compactNutritionObservation` /
  // `roundObservationTotalsForPresentation`).
  return Object.freeze(Object.fromEntries(COMPACT_IDS.map((id) => [id, byId.get(id) ?? null])));
}

function partialKnown(nutrients: readonly ShisoNutritionObservationNutrient[]): number {
  return nutrients.filter((entry) => entry.coverage === 'partial').length;
}

function allNutrientsComplete(nutrients: readonly ShisoNutritionObservationNutrient[]): boolean {
  return nutrients.length > 0 && nutrients.every((entry) => entry.coverage === 'complete');
}

function lineRefsFromRecipe(recipe: unknown): string[] {
  try {
    const adapted = adaptRecipe(recipe as never);
    if (adapted.ok) return adapted.recipe.adapted.map((entry) => entry.line_ref);
  } catch {
    // Fall through to the saved block's own references.
  }
  return [];
}

function lineLabelsFromRecipe(recipe: unknown): ReadonlyMap<string, string> {
  try {
    const adapted = adaptRecipe(recipe as never);
    if (!adapted.ok) return new Map();
    return new Map(adapted.recipe.adapted.map((entry) => [
      entry.line_ref,
      (entry.ingredient.original || entry.ingredient.name || '').trim().slice(0, 160),
    ]));
  } catch {
    return new Map();
  }
}

function unresolvedLineEvidence(
  recipe: unknown,
  unresolved: readonly { readonly line_ref: string; readonly reason?: string }[],
  fallback: ReadonlyMap<string, string> = new Map(),
): ShisoNutritionObservation['unresolved_lines'] {
  const labels = new Map([...fallback, ...lineLabelsFromRecipe(recipe)]);
  return Object.freeze(unresolved.slice(0, 20).map((entry) => Object.freeze({
    line_ref: entry.line_ref,
    label: labels.get(entry.line_ref) || 'authored ingredient line',
    reason: typeof entry.reason === 'string' && entry.reason ? entry.reason : 'unresolved',
  })));
}

function emptyObservation(
  state: ShisoNutritionObservationState,
  note: string,
  currentRecipeServings: number | null,
): ShisoNutritionObservation {
  return Object.freeze({
    version: SHISO_NUTRITION_OBSERVATION_VERSION,
    available: false,
    state,
    complete: false,
    totals_complete: false,
    current: false,
    servings: Object.freeze({ base: null, current_recipe: currentRecipeServings }),
    totals: Object.freeze({
      entire_recipe: Object.freeze({}),
      per_serving: Object.freeze({}),
    }),
    nutrients: Object.freeze({
      entire_recipe: Object.freeze([]),
      per_serving: Object.freeze([]),
    }),
    coverage: Object.freeze({
      total: null,
      resolved: null,
      source_backed: null,
      ai_estimated: null,
      unresolved: null,
      excluded: null,
      partial_known: 0,
      complete: false,
      reconciled: null,
    }),
    provenance: Object.freeze({
      kind: 'unavailable',
      status: null,
      stale: false,
      stale_reasons: Object.freeze([]),
      computed_at: null,
      ingredient_digest: null,
      source_releases: Object.freeze({}),
      verification_required: false,
      schema: null,
    }),
    line_refs: Object.freeze([]),
    notes: Object.freeze([note]),
  });
}

/**
 * Projects the SAVED canonical nutrition authority. Returns `null` only when no
 * nutrition representation exists at all. Invalid/opaque saved blocks return an
 * explicit unavailable observation instead of invented values.
 */
export function buildSavedNutritionObservation(
  recipe: unknown,
  currentRecipeServings?: number | null,
): ShisoNutritionObservation | null {
  const presentation = resolveRecipeNutritionPresentation(recipe);
  const currentServings = finiteOrNull(currentRecipeServings);

  if (presentation.kind === 'advanced_invalid' || presentation.kind === 'advanced_unsupported') {
    return emptyObservation(
      'unavailable',
      presentation.kind === 'advanced_unsupported'
        ? 'The saved nutrition block uses an unsupported future schema. Its values are not interpreted.'
        : 'The saved nutrition block is malformed. Its values are not interpreted.',
      currentServings,
    );
  }

  if (presentation.advanced_preferred && presentation.advanced) {
    const block = presentation.advanced;
    const meta = savedReportMeta(block);
    const savedAiLines = new Set(
      (block.schema === 5 ? block.ai_contributions : block.schema === 6 || block.schema === 7 || block.schema === 8 ? block.ai_contributions ?? [] : [])
        .filter((entry) => entry.disposition !== 'excluded' && hasUsableAiNutrientValue(entry))
        .map((entry) => entry.line_ref),
    );
    const savedAiEstimated = savedAiLines.size;
    const savedSourceBacked = Math.max(0, meta.resolved_count - savedAiEstimated);
    const entireRows = deriveSavedReportNutrients(block, 'entire_recipe', block.servings);
    const perServingRows = deriveSavedReportNutrients(block, 'per_serving', block.servings);
    const entire = toObservationNutrients(entireRows);
    const perServing = toObservationNutrients(perServingRows);
    const stale = presentation.advanced_stale;
    const state: ShisoNutritionObservationState = stale ? 'saved_stale' : 'saved';
    const coverageComplete = meta.unresolved_count === 0 && !presentation.advanced_verification_required;
    const notes = [
      'Entire-recipe totals are the canonical saved values.',
      `Per-serving values use the saved base serving count of ${block.servings}.`,
      'A missing nutrient is unknown, not zero; a partial nutrient is a subtotal, not a complete total.',
    ];
    if (stale) {
      notes.push(
        `These saved values are stale relative to the current recipe (${presentation.stale_reasons.join(', ')}); recalculate before presenting them as current.`,
      );
    }
    if (presentation.advanced_verification_required) {
      notes.push('Supplemental AI estimates require verification; saved totals are not authoritative yet.');
    }
    return Object.freeze({
      version: SHISO_NUTRITION_OBSERVATION_VERSION,
      available: true,
      state,
      complete: coverageComplete,
      totals_complete: allNutrientsComplete(entire),
      current: !stale && !presentation.advanced_verification_required,
      servings: Object.freeze({ base: block.servings, current_recipe: currentServings }),
      totals: Object.freeze({
        entire_recipe: compactTotals(entire),
        per_serving: compactTotals(perServing),
      }),
      nutrients: Object.freeze({
        entire_recipe: Object.freeze(entire),
        per_serving: Object.freeze(perServing),
      }),
      coverage: Object.freeze({
        total: meta.ingredient_count,
        resolved: meta.resolved_count,
        source_backed: savedSourceBacked,
        ai_estimated: savedAiEstimated,
        unresolved: meta.unresolved_count,
        excluded: meta.excluded_count,
        partial_known: partialKnown(entire),
        complete: coverageComplete,
        reconciled: true,
      }),
      provenance: Object.freeze({
        kind: 'advanced_saved',
        status: block.status,
        stale,
        stale_reasons: Object.freeze([...presentation.stale_reasons]),
        computed_at: block.computed_at,
        ingredient_digest: block.ingredient_digest,
        source_releases: Object.freeze({ ...block.source_releases }),
        verification_required: presentation.advanced_verification_required,
        schema: block.schema,
      }),
      line_refs: Object.freeze(lineRefsFromRecipe(recipe)),
      ...(Array.isArray(block.unresolved) && block.unresolved.length > 0
        ? { unresolved_lines: unresolvedLineEvidence(recipe, block.unresolved) }
        : {}),
      notes: Object.freeze(notes),
    });
  }

  if (presentation.kind === 'legacy') {
    const legacy = presentation.legacy_nutrition as RecipeNutrition | undefined;
    if (legacy === undefined && presentation.legacy_calories === undefined) return null;
    const source = legacy ?? { calories: presentation.legacy_calories as number | string | undefined };
    // Legacy/simple blocks without a serving denominator are PER-SERVING
    // values under the existing nutrition contract (`resolveNutritionBase`
    // returns 1). The recipe UI displays them scaled to the recipe's current
    // serving count. Match that authoritative projection: entire-recipe
    // totals cover the recipe's current yield (defaulting to 4 when yield is
    // unknown), while per-serving values stay at the stored one-serving basis.
    // Blocks that carry an explicit denominator already store entire-recipe
    // totals and continue to use that stored base unchanged.
    const storedHasDenominator =
      typeof (source as RecipeNutrition).servings === 'number' &&
      Number.isFinite((source as RecipeNutrition).servings) &&
      (source as RecipeNutrition).servings! > 0;
    const storedBase = resolveNutritionBase(source as RecipeNutrition);
    const displayServings = resolveRecipeBaseServings(currentServings);
    const base = storedHasDenominator ? storedBase : displayServings;
    const entire = nutritionForRequestedServings(source as RecipeNutrition, base);
    const perServing = nutritionForRequestedServings(source as RecipeNutrition, 1);
    const legacyEntry = (id: NutrientId, amount: unknown): ShisoNutritionObservationNutrient => {
      const def = NUTRIENT_REGISTRY[id];
      return Object.freeze({
        id,
        label: def.label,
        unit: def.unit,
        amount: finiteOrNull(amount),
        coverage: finiteOrNull(amount) === null ? 'missing' : 'partial',
        explicit_zero: amount === 0,
      });
    };
    const entireNutrients = NUTRIENT_IDS.map((id) => legacyEntry(id, entire[id as keyof RecipeNutrition]));
    const perServingNutrients = NUTRIENT_IDS.map((id) => legacyEntry(id, perServing[id as keyof RecipeNutrition]));
    return Object.freeze({
      version: SHISO_NUTRITION_OBSERVATION_VERSION,
      available: true,
      state: 'legacy',
      complete: false,
      totals_complete: false,
      current: true,
      servings: Object.freeze({ base, current_recipe: currentServings }),
      totals: Object.freeze({
        entire_recipe: compactTotals(entireNutrients),
        per_serving: compactTotals(perServingNutrients),
      }),
      nutrients: Object.freeze({
        entire_recipe: Object.freeze(entireNutrients),
        per_serving: Object.freeze(perServingNutrients),
      }),
      coverage: Object.freeze({
        total: null,
        resolved: null,
        source_backed: null,
        ai_estimated: null,
        unresolved: null,
        excluded: null,
        partial_known: partialKnown(entireNutrients),
        complete: false,
        reconciled: null,
      }),
      provenance: Object.freeze({
        kind: 'legacy',
        status: 'legacy',
        stale: false,
        stale_reasons: Object.freeze([]),
        computed_at: null,
        ingredient_digest: null,
        source_releases: Object.freeze({}),
        verification_required: false,
        schema: null,
      }),
      line_refs: Object.freeze(lineRefsFromRecipe(recipe)),
      notes: Object.freeze([
        'This is legacy/simple nutrition, not a reviewed Advanced Nutrition result.',
        storedHasDenominator
          ? `Entire-recipe legacy totals use the stored ${base}-serving denominator.`
          : `Legacy values were recorded per serving without a denominator; entire-recipe totals are scaled to the current recipe yield of ${base} serving${base === 1 ? '' : 's'}.`,
        'Only the six compact nutrients may be present; detailed nutrient coverage is unavailable.',
        'Missing values are unknown, not zero.',
      ]),
    });
  }

  return null;
}

/**
 * Projects the LIVE working review. `applied` distinguishes an applied working
 * copy from a merely calculated/unsaved review. The caller owns that truth.
 */
export function buildWorkingNutritionObservation(args: {
  readonly preview: AdvisoryNutritionPreview;
  readonly currentRecipeServings: number | null;
  readonly applied: boolean;
  readonly coverage?: NutritionCoverage | null;
}): ShisoNutritionObservation {
  const preview = args.preview;
  const entireRows = deriveDisplayNutrients(preview, 'entire_recipe', preview.servings, preview.servings);
  const perServingRows = deriveDisplayNutrients(preview, 'per_serving', preview.servings, preview.servings);
  const entire = toObservationNutrients(entireRows);
  const perServing = toObservationNutrients(perServingRows);
  const coverage = args.coverage ?? null;
  const complete = preview.status === 'complete' && preview.unresolved.length === 0;
  const state: ShisoNutritionObservationState = args.applied ? 'working_applied' : 'working_unsaved';
  const notes = [
    'Entire-recipe totals are the canonical working-review values.',
    `Per-serving values use the working review base serving count of ${preview.servings}.`,
    'A missing nutrient is unknown, not zero; a partial nutrient is a subtotal, not a complete total.',
    args.applied
      ? 'These values have been applied to the UNSAVED working recipe. They are not saved until the recipe save succeeds.'
      : 'These values are a calculated review only; they are not applied or saved.',
  ];
  return Object.freeze({
    version: SHISO_NUTRITION_OBSERVATION_VERSION,
    available: true,
    state,
    complete,
    totals_complete: allNutrientsComplete(entire),
    current: true,
    servings: Object.freeze({ base: preview.servings, current_recipe: args.currentRecipeServings }),
    totals: Object.freeze({
      entire_recipe: compactTotals(entire),
      per_serving: compactTotals(perServing),
    }),
    nutrients: Object.freeze({
      entire_recipe: Object.freeze(entire),
      per_serving: Object.freeze(perServing),
    }),
    coverage: Object.freeze({
      total: coverage?.total ?? null,
      resolved: coverage?.resolved ?? null,
      source_backed: coverage?.source_backed ?? null,
      ai_estimated: coverage?.ai_estimated ?? null,
      unresolved: coverage?.unresolved ?? preview.unresolved.length,
      excluded: coverage?.excluded ?? null,
      partial_known: coverage?.partial_known ?? partialKnown(entire),
      complete: coverage !== null
        ? complete && coverage.unresolved === 0
        : complete && preview.unresolved.length === 0,
      reconciled: coverage?.reconciled ?? null,
    }),
    provenance: Object.freeze({
      kind: 'advanced_working',
      status: preview.status,
      stale: false,
      stale_reasons: Object.freeze([]),
      computed_at: null,
      ingredient_digest: preview.ingredient_digest,
      source_releases: Object.freeze({ usda_fdc: preview.bundle_release }),
      verification_required: false,
      schema: null,
    }),
    line_refs: Object.freeze(preview.ingredients.map((entry) => entry.line_ref)),
    ...(preview.unresolved.length > 0
      ? { unresolved_lines: unresolvedLineEvidence(null, preview.unresolved, new Map(preview.ingredients.map((entry) => [entry.line_ref, entry.original_text.slice(0, 160)]))) }
      : {}),
    notes: Object.freeze(notes),
  });
}

/**
 * Resolves the active presentation:
 *   - an APPLIED working copy (recipe.codexNutrition changed, unsaved) wins;
 *   - otherwise the saved result wins;
 *   - a calculated-but-not-applied working review is returned separately;
 *   - no saved result falls back to the working review.
 */
export function buildActiveNutritionObservation(args: {
  readonly recipe: unknown;
  readonly currentRecipeServings: number | null;
  readonly preview?: AdvisoryNutritionPreview | null;
  readonly coverage?: NutritionCoverage | null;
  readonly workingApplied?: boolean;
}): {
  readonly active: ShisoNutritionObservation | null;
  readonly saved: ShisoNutritionObservation | null;
  readonly working: ShisoNutritionObservation | null;
} {
  const saved = buildSavedNutritionObservation(args.recipe, args.currentRecipeServings);
  const working = args.preview
    ? buildWorkingNutritionObservation({
        preview: args.preview,
        currentRecipeServings: args.currentRecipeServings,
        applied: args.workingApplied === true,
        ...(args.coverage !== undefined ? { coverage: args.coverage } : {}),
      })
    : null;
  const active = working?.state === 'working_applied'
    ? working
    : saved ?? working;
  return Object.freeze({ active, saved, working });
}

export interface CompactShisoNutritionObservation {
  readonly available: boolean;
  readonly state: ShisoNutritionObservationState;
  readonly complete: boolean;
  readonly totals_complete: boolean;
  readonly current: boolean;
  readonly servings: ShisoNutritionObservation['servings'];
  readonly entire_recipe: Readonly<Record<string, number | null>>;
  readonly per_serving: Readonly<Record<string, number | null>>;
  readonly coverage: ShisoNutritionObservationCoverage;
  readonly stale: boolean;
  readonly notes: readonly string[];
}

export function compactNutritionObservation(
  observation: ShisoNutritionObservation | null,
): CompactShisoNutritionObservation {
  if (observation === null) {
    return Object.freeze({
      available: false,
      state: 'unavailable',
      complete: false,
      totals_complete: false,
      current: false,
      servings: Object.freeze({ base: null, current_recipe: null }),
      entire_recipe: Object.freeze({}),
      per_serving: Object.freeze({}),
      coverage: Object.freeze({
        total: null,
        resolved: null,
        source_backed: null,
        ai_estimated: null,
        unresolved: null,
        excluded: null,
        partial_known: 0,
        complete: false,
        reconciled: null,
      }),
      stale: false,
      notes: Object.freeze(['No nutrition is recorded for the current recipe.']),
    });
  }
  return Object.freeze({
    available: observation.available,
    state: observation.state,
    complete: observation.complete,
    totals_complete: observation.totals_complete,
    current: observation.current,
    servings: observation.servings,
    entire_recipe: roundedTotals(observation.totals.entire_recipe),
    per_serving: roundedTotals(observation.totals.per_serving),
    coverage: observation.coverage,
    stale: observation.provenance.stale,
    notes: observation.notes,
  });
}
