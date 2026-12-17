/**
 * Application-owned SHISO nutrition review.
 *
 * This is the same Phase 4 adaptation, analyzer, reducer and calculator used by
 * AdvancedNutritionCard, held behind a small imperative owner for a general
 * SHISO turn.  It exists so an asynchronous USDA load can be followed by an
 * analysis/apply operation without waiting for a component closure to refresh.
 * It never writes a Vault; the shell still owns Apply and Save.
 */

import type { ObsidianRecipe } from '../types';
import {
  INITIAL_PHASE4_STATE,
  adaptRecipe,
  analyzeRecipeFromRows,
  buildCalculationRequest,
  buildReviewRows,
  buildUserMassChoice,
  ingredientEvidenceViews,
  phase4Reducer,
  phase4SessionIdentity,
  projectLiveRows,
  hasDirectRecipeMass,
  projectCulinaryIngredient,
  applyCookingAdjustmentProposals,
  type AdvancedNutritionSession,
  type AnalyzedRow,
  type LiveRowState,
  type Phase4State,
} from '../core/nutritionV2/phase4';
import { combineAiContributionsWithPreview, type AiNutrientContribution, type AiNutrientSupplement } from '../core/nutritionV2/aiContribution';
import { hydrateWorkingReview } from '../core/nutritionV2/phase4/hydrate';
import type { AdvancedNutritionBlock } from '../core/nutritionV2/schema';
import { buildShisoNutrientCoverage, deriveNutritionCoverage, nutritionCoverageSummary } from '../core/shiso/nutritionCoverage';
import type { ShisoNutritionSnapshot } from '../application-ui/shisoEntryPoints';
import type {
  ShisoAnalysisOutcome,
  ShisoNutritionSourceSelectionOutcome,
  ShisoCookingAdjustmentOutcome,
  ShisoCookingBatchOutcome,
  ShisoCookingBatchProposal,
} from '../core/shiso/protocol';
import { applyAuthorizedCookingBatch } from '../core/shiso/cookingBatch';
import { buildPortionChoice } from '../core/nutritionV2/phase4/portion';
import { buildCountPortionChoice } from '../core/nutritionV2/phase4/countPortion';
import { selectionFromMatchChoice } from '../core/nutritionV2/phase4/rows';
import { selectAuthenticatedNutritionSource } from '../core/nutritionV2/phase4/sourceSelection';
import {
  captureCookingEvidenceFromPhase4,
  cookingEvidenceBindingMatchesForTarget,
  cookingReviewSourceRevision,
  type ShisoCookingEvidenceBinding,
} from '../core/shiso/cookingEvidenceBinding';

export interface ShisoNutritionReviewSeed {
  /**
   * The previous working review. Only evidence bound to a line reference that
   * still exists in the new adapted recipe survives; the corrected line's new
   * content-derived reference is never given the old selection.
   */
  readonly state: Phase4State;
}

export interface ShisoNutritionReviewController {
  readonly recipe: ObsidianRecipe;
  readonly session: AdvancedNutritionSession;
  readonly analyze: (signal?: AbortSignal) => ShisoAnalysisOutcome;
  readonly acceptAiNutrition: (
    contributions: readonly AiNutrientContribution[],
    supplements?: readonly AiNutrientSupplement[],
  ) => boolean;
  readonly selectUsdaNutritionSource: (input: {
    readonly lineRef: string;
    readonly fdcId: number;
    /** Omit for a line whose authored mass is already authoritative. */
    readonly portionIndex?: number;
    /**
     * ACI-LA1-F1: who made the selection. `shiso_user_directed` is an explicit
     * owner direction; `shiso_delegated` is SHISO's own judgment under the
     * owner's standing nutrition authority. Omitted keeps the historical
     * SHISO-directed behavior.
     */
    readonly selectionOrigin?: 'shiso_user_directed' | 'shiso_delegated';
    readonly edibleYieldPercent?: number;
    readonly edibleYieldRationale?: string;
  }) => ShisoNutritionSourceSelectionOutcome;
  readonly applyCookingAdjustment: (input: {
    readonly lineRef: string;
    readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
    readonly retentionPercent?: number;
    readonly rationale: string;
    readonly limitations?: string;
    readonly expectedEvidenceBinding?: ShisoCookingEvidenceBinding;
  }) => ShisoCookingAdjustmentOutcome;
  /** ASA-06-L2: one coherent all-or-nothing cooking-adjustment batch. */
  readonly applyCookingAdjustmentBatch: (input: {
    readonly proposals: readonly ShisoCookingBatchProposal[];
    readonly expectedTargetRefs: readonly string[];
    readonly expectedEvidenceBinding?: ShisoCookingEvidenceBinding;
  }) => ShisoCookingBatchOutcome;
  readonly getState: () => Phase4State;
  readonly getSnapshot: () => ShisoNutritionSnapshot | null;
  /** Application-controlled evidence binding for pending culinary judgments. */
  readonly getCookingEvidenceBinding?: (
    lineRefs?: readonly string[],
  ) => ShisoCookingEvidenceBinding | null;
}

function buildAnalysisOutcome(
  analysis: ReturnType<typeof analyzeRecipeFromRows>,
  signal?: AbortSignal,
): ShisoAnalysisOutcome {
  if (signal?.aborted) {
    return {
      ok: false,
      analyzed: false,
      summary: 'Nutrition analysis was cancelled.',
      matched: 0,
      needs_amount: 0,
      needs_match: 0,
      total_lines: analysis.rows.length,
      unresolved_line_refs: [],
      preview_state: 'absent',
      message: 'Nutrition analysis was cancelled.',
    };
  }
  const unresolved = analysis.rows
    .filter((row) => row.status === 'needs_amount' || row.status === 'needs_match' || row.status === 'unresolved')
    .map((row) => row.line_ref);
  return {
    ok: true,
    analyzed: true,
    summary: `${analysis.summary.matched} of ${analysis.summary.total} ingredient lines resolved`,
    matched: analysis.summary.matched,
    needs_amount: analysis.summary.needs_amount,
    needs_match: analysis.summary.needs_match + analysis.summary.unresolved,
    total_lines: analysis.summary.total,
    unresolved_line_refs: unresolved,
    preview_state: unresolved.length === 0 ? 'complete' : 'partial',
  };
}

/**
 * Re-analysis is a read of the CURRENT recipe/review, not a reset of explicit
 * decisions. Preserve reviewed matches/portions whose review binding is still
 * current, so a source selected through SHISO is not silently erased by the
 * next `analyze()`/`complete_nutrition` pass. Automatic analyzer choices are
 * always rebuilt.
 */
function mergeReviewedSelections(
  state: Phase4State,
  analysis: ReturnType<typeof analyzeRecipeFromRows>,
): {
  readonly matches: Record<string, Phase4State['matches'][string]>;
  readonly portions: Phase4State['portions'];
  readonly countPortions: Phase4State['countPortions'];
  readonly householdPortions: Phase4State['householdPortions'];
  readonly userMasses: Phase4State['userMasses'];
  /** True when at least one explicit reviewed identity/portion survived. */
  readonly preservedExplicitDecision: boolean;
  /** True when at least one compatible user-entered mass survived. */
  readonly preservedUserMass: boolean;
} {
  const rows = new Map(analysis.rows.map((row) => [row.line_ref, row]));
  const matches: Record<string, Phase4State['matches'][string]> = { ...analysis.matches };
  const portions: Record<string, Phase4State['portions'][string]> = { ...analysis.portions };
  const countPortions: Record<string, Phase4State['countPortions'][string]> = { ...analysis.countPortions };
  const householdPortions: Record<string, Phase4State['householdPortions'][string]> = { ...analysis.householdPortions };
  const userMasses: Record<string, Phase4State['userMasses'][string]> = { ...state.userMasses };
  let preservedExplicitDecision = false;

  for (const [lineRef, choice] of Object.entries(state.matches)) {
    const row = rows.get(lineRef);
    if (row === undefined || choice.automatic === true) continue;
    if (choice.review_digest !== (row.review_digest ?? '')) continue;
    matches[lineRef] = choice;
    preservedExplicitDecision = true;
    // Never keep an automatic portion beside an explicit match. Preserve only
    // an explicit portion the user/SHISO actually chose.
    const portion = state.portions[lineRef];
    const count = state.countPortions[lineRef];
    const household = state.householdPortions[lineRef];
    delete portions[lineRef];
    delete countPortions[lineRef];
    delete householdPortions[lineRef];
    if (portion !== undefined && portion.automatic !== true) portions[lineRef] = portion;
    if (count !== undefined && count.automatic !== true) countPortions[lineRef] = count;
    if (household !== undefined && household.automatic !== true) householdPortions[lineRef] = household;
  }
  // An explicitly selected portion survives even when the food identity was
  // selected automatically. Identity and portion are INDEPENDENT decisions: the
  // automatic match stays automatic, while the user's portion keeps its
  // authority. Only a portion bound to a different FDC record is discarded.
  const preserveExplicitPortions = (
    source: Readonly<Record<string, { readonly automatic?: boolean; readonly fdc_id?: number }>>,
    target: Record<string, unknown>,
  ): void => {
    for (const [lineRef, choice] of Object.entries(source)) {
      if (choice.automatic === true) continue;
      if (userMasses[lineRef] !== undefined) continue;
      const row = rows.get(lineRef);
      const current = matches[lineRef];
      if (row === undefined || current?.fdc_id === undefined) continue;
      if (choice.fdc_id !== current.fdc_id) continue;
      target[lineRef] = choice;
      preservedExplicitDecision = true;
    }
  };
  preserveExplicitPortions(state.portions, portions);
  preserveExplicitPortions(state.countPortions, countPortions);
  preserveExplicitPortions(state.householdPortions, householdPortions);

  // Explicit user-entered masses survive re-analysis on their OWN authority,
  // even when no explicit match exists (the analyzer may have selected the
  // identity automatically). They stay exclusive of every source/count/household
  // portion so the effective-mass decision cannot fail on a stale conflict.
  let preservedUserMass = false;
  for (const lineRef of Object.keys(userMasses)) {
    if (!rows.has(lineRef)) {
      delete userMasses[lineRef];
      continue;
    }
    preservedUserMass = true;
    delete portions[lineRef];
    delete countPortions[lineRef];
    delete householdPortions[lineRef];
  }
  return {
    matches,
    portions,
    countPortions,
    householdPortions,
    userMasses,
    preservedExplicitDecision,
    preservedUserMass,
  };
}

/**
 * Rebuilds a preserved user-mass choice against the identity that will actually
 * be used after reanalysis. If an automatic match was promoted to the user's
 * explicit identity, the old mass selection was bound to the automatic identity
 * digest and would fail the calculator's re-authentication even though its
 * quantity is valid. Rebuilding it is evidence-preserving, not a new authority.
 */
function rebuildUserMassSelections(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<{ readonly line_ref: string; readonly ingredient: unknown }>,
  rows: ReadonlyArray<{ readonly line_ref: string; readonly review: unknown }>,
  preserved: ReturnType<typeof mergeReviewedSelections>,
): Phase4State['userMasses'] {
  const adaptedByRef = new Map(adapted.map((entry) => [entry.line_ref, entry]));
  const rowByRef = new Map(rows.map((row) => [row.line_ref, row]));
  const rebuilt: Record<string, Phase4State['userMasses'][string]> = {};
  for (const [lineRef, choice] of Object.entries(preserved.userMasses)) {
    const entry = adaptedByRef.get(lineRef);
    const row = rowByRef.get(lineRef);
    const match = preserved.matches[lineRef];
    if (entry === undefined || row === undefined || match?.fdc_id === undefined) {
      rebuilt[lineRef] = choice;
      continue;
    }
    const automatic = match.automatic === true;
    const selection = automatic
      ? {
          kind: 'candidate' as const,
          fdc_id: match.fdc_id,
          review_digest: match.review_digest,
        }
      : {
          kind: 'manual' as const,
          fdc_id: match.fdc_id,
          line_ref: lineRef,
          review_digest: match.review_digest,
          ...(match.record_digest !== undefined ? { record_digest: match.record_digest } : {}),
          catalog_digest: match.catalog_digest ?? session.metadata().catalog_digest,
          ...(match.selectionOrigin !== undefined ? { selection_origin: match.selectionOrigin } : {}),
        };
    const next = buildUserMassChoice(session, {
      lineRef,
      ingredient: entry.ingredient,
      review: row.review,
      selection,
      ...(automatic ? { automaticSelection: true } : {}),
      fdcId: match.fdc_id,
      quantity: choice.quantity,
      unit: choice.unit,
    });
    if (next.ok) rebuilt[lineRef] = next.choice;
  }
  return rebuilt;
}

/**
 * Rebuilds the analyzer outcome from the POST-merge live rows so the reported
 * totals, unresolved refs, preview and coverage all describe the decisions the
 * working review actually holds. The analyzer preview was calculated from its
 * own automatic choices; after an explicit selection survives re-analysis, that
 * preview no longer describes the working review.
 */
function analysisFromMergedState(
  analysis: ReturnType<typeof analyzeRecipeFromRows>,
  live: readonly LiveRowState[],
  preserved: ReturnType<typeof mergeReviewedSelections>,
  preview: ReturnType<typeof analyzeRecipeFromRows>['preview'],
): ReturnType<typeof analyzeRecipeFromRows> {
  const liveByRef = new Map(live.map((row) => [row.line_ref, row]));
  const rows = analysis.rows.map((row) => {
    const current = liveByRef.get(row.line_ref);
    if (current === undefined) return row;
    // The live projection calls a review-suggested automatic match
    // "review_suggested"; the analyzer calls the same state "matched_check".
    const status: AnalyzedRow['status'] =
      current.status === 'review_suggested' ? 'matched_check' : current.status;
    return status === row.status ? row : Object.freeze({ ...row, status });
  });
  const count = (status: AnalyzedRow['status']): number =>
    rows.filter((row) => row.status === status).length;
  return Object.freeze({
    ...analysis,
    rows: Object.freeze(rows),
    matches: preserved.matches,
    portions: preserved.portions,
    countPortions: preserved.countPortions,
    householdPortions: preserved.householdPortions,
    preview,
    summary: Object.freeze({
      ...analysis.summary,
      total: rows.length,
      matched: count('matched'),
      matched_check: count('matched_check'),
      needs_amount: count('needs_amount'),
      needs_match: count('needs_match'),
      unresolved: count('unresolved'),
      qualitative: count('qualitative'),
    }),
  });
}

export function createShisoNutritionReviewController(
  recipe: ObsidianRecipe,
  session: AdvancedNutritionSession,
  seed?: ShisoNutritionReviewSeed,
  savedBlock?: AdvancedNutritionBlock,
): ShisoNutritionReviewController | null {
  const adaptedResult = adaptRecipe(recipe);
  if (!adaptedResult.ok) return null;
  const adapted = adaptedResult.recipe.adapted;
  const rows = buildReviewRows(session, adapted);
  const identity = phase4SessionIdentity(session.metadata());
  const recipeKey = adaptedResult.recipe.recipe_key;
  let state = phase4Reducer(INITIAL_PHASE4_STATE, {
    type: 'initialize',
    recipeKey,
    sessionIdentity: identity,
    rows,
    baseServings: adaptedResult.recipe.base_servings,
  });
  let analysis = analyzeRecipeFromRows(session, adapted, rows, adaptedResult.recipe.base_servings);
  state = phase4Reducer(state, {
    type: 'apply_analysis',
    matches: analysis.matches,
    portions: analysis.portions,
    countPortions: analysis.countPortions,
    householdPortions: analysis.householdPortions,
    edibleYields: state.edibleYields,
    cookingAdjustments: state.cookingAdjustments,
    cookingAdjustmentIssues: state.cookingAdjustmentIssues,
    preview: analysis.preview,
  });

  const recalculate = (): boolean => {
    const calculated = session.calculate(buildCalculationRequest(adapted, state));
    if (!calculated.ok) return false;
    const nutrition = state.aiNutrition;
    const preview = nutrition && nutrition.recipe_key === recipeKey && nutrition.servings === state.baseServings
      ? combineAiContributionsWithPreview(calculated.preview, nutrition.contributions, nutrition.supplements)
      : calculated.preview;
    state = phase4Reducer(state, {
      type: 'preview_succeeded',
      seq: state.operationSeq,
      recipeKey,
      preview,
    });
    return state.status === 'preview_current';
  };

  const getLiveRows = (): readonly LiveRowState[] => {
    const analyzedByRef = new Map<string, AnalyzedRow>(analysis.rows.map((row) => [row.line_ref, row]));
    const rows = projectLiveRows(
      state,
      analyzedByRef,
      adapted,
      session,
      state.preview ? ingredientEvidenceViews(state.preview) : null,
      analysis.portions,
      analysis.countPortions,
    );
    // The core calculator preserves an automatically discovered equal-
    // alternative as raw diagnostic evidence, but SHISO's working review must
    // present that line as unresolved until the user chooses a branch. This is
    // a presentation-level projection only; Phase 5 independently enforces the
    // same boundary before Apply/Save.
    return rows.map((row) => {
      const evidence = state.preview?.ingredients.find((entry) => entry.line_ref === row.line_ref);
      if (
        evidence?.outcome !== 'ambiguous' ||
        evidence.match_status === 'user_confirmed' ||
        evidence.match_status === 'assistant_user_directed' ||
        evidence.match_status === 'assistant_delegated'
      ) return row;
      return {
        ...row,
        status: 'needs_match' as const,
        resolved_grams: undefined,
        mass_source: undefined,
        portion_index: undefined,
      };
    });
  };

  /**
   * One Review: hydrate the saved canonical block through the SAME Phase 4
   * contract the visible Advanced Nutrition card uses. This preserves valid
   * source selections and accepted AI contributions when general SHISO opens a
   * recipe that already has saved nutrition. An opaque/unknown block is never
   * interpreted. A block for a different recipe revision simply fails to bind
   * line-by-line, so no stale evidence is invented.
   */
  const hydratableBlock = savedBlock !== undefined
    && !(typeof savedBlock === 'object' && savedBlock !== null && 'kind' in savedBlock && savedBlock.kind === 'opaque')
    ? savedBlock as Exclude<AdvancedNutritionBlock, { readonly kind: 'opaque' }>
    : undefined;
  if (hydratableBlock !== undefined) {
    const hydrated = hydrateWorkingReview({
      session,
      recipeKey,
      baseServings: adaptedResult.recipe.base_servings,
      adapted,
      instructions: recipe.instructions.map((step) => step.text),
      rows,
      savedBlock: hydratableBlock,
    });
    if (hydrated !== undefined) {
      state = phase4Reducer(state, {
        type: 'hydrate',
        aiEstimates: hydrated.aiEstimates,
        matches: hydrated.matches,
        portions: hydrated.portions,
        countPortions: hydrated.countPortions,
        userMasses: hydrated.userMasses,
        householdPortions: hydrated.householdPortions,
        edibleYields: hydrated.edibleYields,
        cookingAdjustments: hydrated.cookingAdjustments,
        cookingAdjustmentIssues: hydrated.cookingAdjustmentIssues,
        ...(hydrated.aiNutrition !== undefined ? { aiNutrition: hydrated.aiNutrition } : {}),
      });
      if (recalculate()) {
        analysis = analysisFromMergedState(
          analysis,
          getLiveRows(),
          {
            matches: hydrated.matches,
            portions: hydrated.portions,
            countPortions: hydrated.countPortions,
            householdPortions: hydrated.householdPortions,
            userMasses: hydrated.userMasses,
            preservedExplicitDecision: hydrated.hydrated_count > 0,
            preservedUserMass: Object.keys(hydrated.userMasses).length > 0,
          },
          state.preview ?? undefined,
        );
      }
    }
  }

  /**
   * Targeted correction seeding. A corrected ingredient line receives a new
   * content-derived line_ref, so its old match/portion/estimate cannot bind to
   * the new line. Every UNCHANGED line keeps its reference, and its explicit
   * reviewed decisions and accepted AI contributions remain valid evidence.
   * This prevents a one-line correction from silently discarding the other
   * resolved lines (the observed 10/10 -> 8/10 regression).
   */
  if (seed !== undefined) {
    const preserved = mergeReviewedSelections(seed.state, analysis);
    if (preserved.preservedExplicitDecision || preserved.preservedUserMass) {
      state = phase4Reducer(state, {
        type: 'apply_analysis',
        matches: preserved.matches,
        portions: preserved.portions,
        countPortions: preserved.countPortions,
        householdPortions: preserved.householdPortions,
        userMasses: rebuildUserMassSelections(session, adapted, analysis.rows, preserved),
        edibleYields: state.edibleYields,
        cookingAdjustments: state.cookingAdjustments,
        cookingAdjustmentIssues: state.cookingAdjustmentIssues,
        preview: analysis.preview,
      });
      if (recalculate()) {
        analysis = analysisFromMergedState(
          analysis,
          getLiveRows(),
          preserved,
          state.preview ?? undefined,
        );
      }
    }
    const previousAi = seed.state.aiNutrition;
    if (previousAi !== undefined) {
      // AI nutrient contributions are per-line and carry no recipe digest of
      // their own; re-bind only the contributions whose line still exists.
      // A line whose authored text changed has a new line_ref and is excluded.
      // Supplements carry an old recipe digest binding and are not re-bound.
      const allowed = new Set(state.rows.map((row) => row.line_ref));
      const contributions = previousAi.contributions.filter((entry) => allowed.has(entry.line_ref));
      if (contributions.length > 0) {
        state = phase4Reducer(state, {
          type: 'accept_ai_nutrition',
          recipeKey,
          servings: state.baseServings,
          contributions,
        });
        recalculate();
      }
    }
  }

  const getCookingEvidenceBinding = (
    lineRefs?: readonly string[],
  ): ShisoCookingEvidenceBinding | null => {
    const refs = lineRefs !== undefined
      ? lineRefs
      : (state.preview?.ingredients.map((entry) => entry.line_ref) ?? []);
    if (refs.length === 0) return null;
    return captureCookingEvidenceFromPhase4({
      state,
      recipe,
      reviewIdentity: `${identity}|${recipeKey}|${state.baseServings}`,
      lineRefs: refs,
    });
  };

  const getSnapshot = (): ShisoNutritionSnapshot => {
    const rowsForDisplay = getLiveRows();
    const contributions = state.aiNutrition?.recipe_key === recipeKey && state.aiNutrition.servings === state.baseServings
      ? state.aiNutrition.contributions
      : [];
    const coverage = deriveNutritionCoverage(rowsForDisplay, contributions);
    const nutrientCoverage = buildShisoNutrientCoverage(state.preview);
    return {
      rows: rowsForDisplay,
      summary: nutritionCoverageSummary(coverage),
      unsaved: state.status === 'preview_stale' || state.status === 'preview_current',
      recipeKey,
      sessionIdentity: identity,
      reviewRows: state.rows,
      aiContributions: contributions,
      recipeDigest: state.preview?.ingredient_digest ?? null,
      reviewIdentity: `${identity}|${recipeKey}|${state.baseServings}`,
      reviewRevision: cookingReviewSourceRevision(state, recipeKey),
      nutrientCoverage,
      preview: state.preview,
    };
  };

  return {
    recipe,
    session,
    analyze: (signal) => {
      if (signal?.aborted) return buildAnalysisOutcome(analysis, signal);
      analysis = analyzeRecipeFromRows(session, adapted, state.rows, adaptedResult.recipe.base_servings);
      const preserved = mergeReviewedSelections(state, analysis);
      if (!preserved.preservedExplicitDecision && !preserved.preservedUserMass) {
        state = phase4Reducer(state, {
          type: 'apply_analysis',
          matches: preserved.matches,
          portions: preserved.portions,
          countPortions: preserved.countPortions,
          householdPortions: preserved.householdPortions,
          edibleYields: state.edibleYields,
          cookingAdjustments: state.cookingAdjustments,
          cookingAdjustmentIssues: state.cookingAdjustmentIssues,
          preview: analysis.preview,
        });
        if (
          Object.keys(state.cookingAdjustments ?? {}).length > 0 ||
          Object.keys(state.cookingAdjustmentIssues ?? {}).length > 0
        ) {
          recalculate();
        }
        return buildAnalysisOutcome(analysis, signal);
      }
      // An explicit reviewed selection survived. Recalculate the preview from
      // the MERGED state: `analysis.preview` was calculated from the analyzer's
      // own automatic source, so publishing it beside the preserved row would
      // make the working row, preview, coverage and persistence disagree.
      state = phase4Reducer(state, {
        type: 'apply_analysis',
        matches: preserved.matches,
        portions: preserved.portions,
        countPortions: preserved.countPortions,
        householdPortions: preserved.householdPortions,
        userMasses: rebuildUserMassSelections(session, adapted, analysis.rows, preserved),
        edibleYields: state.edibleYields,
        cookingAdjustments: state.cookingAdjustments,
        cookingAdjustmentIssues: state.cookingAdjustmentIssues,
        preview: analysis.preview,
      });
      if (recalculate()) {
        analysis = analysisFromMergedState(
          analysis,
          getLiveRows(),
          preserved,
          state.preview ?? undefined,
        );
      }
      return buildAnalysisOutcome(analysis, signal);
    },
    acceptAiNutrition: (contributions, supplements) => {
      const next = phase4Reducer(state, {
        type: 'accept_ai_nutrition',
        recipeKey,
        servings: state.baseServings,
        contributions,
        ...(supplements !== undefined ? { supplements } : {}),
      });
      if (next === state) return false;
      state = next;
      return recalculate();
    },
    selectUsdaNutritionSource: ({ lineRef, fdcId, portionIndex, selectionOrigin, edibleYieldPercent, edibleYieldRationale }) => {
      // ONE implementation shared with the Advanced Nutrition card. The card
      // and this owner previously validated the same contract differently.
      const outcome = selectAuthenticatedNutritionSource(session, adapted, state, {
        lineRef,
        fdcId,
        ...(portionIndex !== undefined ? { portionIndex } : {}),
        ...(selectionOrigin !== undefined ? { selectionOrigin } : {}),
        ...(edibleYieldPercent !== undefined
          ? { edibleYieldPercent, edibleYieldRationale: edibleYieldRationale ?? '' }
          : {}),
      });
      if (!outcome.ok) {
        return {
          ok: false,
          line_ref: lineRef,
          summary: outcome.summary,
          recalculation: 'absent',
          working_unsaved: state.status === 'preview_stale' || state.status === 'preview_current',
          code: (outcome as { code?: string }).code ?? 'selection_rejected',
        };
      }
      state = outcome.state;
      return {
        ok: true,
        line_ref: lineRef,
        fdc_id: fdcId,
        description: outcome.description,
        resolved_grams: outcome.resolved_grams,
        ...(outcome.portion !== undefined ? { portion: outcome.portion } : {}),
        ...(outcome.edible_yield !== undefined ? { edible_yield: outcome.edible_yield } : {}),
        changed: outcome.changed,
        summary: outcome.summary,
        recalculation: outcome.recalculation,
        working_unsaved: true,
      };
    },
    applyCookingAdjustment: ({
      lineRef,
      decision,
      retentionPercent,
      rationale,
      limitations,
      expectedEvidenceBinding,
    }) => {
      const failed = (code: string, summary: string): ShisoCookingAdjustmentOutcome => ({
        ok: false,
        line_ref: lineRef,
        summary,
        recalculation: 'absent',
        working_unsaved: state.status === 'preview_stale' || state.status === 'preview_current',
        code,
      });
      if (!state.rows.some((row) => row.line_ref === lineRef)) {
        return failed('stale_recipe', 'That ingredient line is no longer part of the current nutrition review.');
      }
      if (expectedEvidenceBinding !== undefined) {
        const currentBinding = getCookingEvidenceBinding([lineRef]);
        if (
          currentBinding === null ||
          !cookingEvidenceBindingMatchesForTarget(expectedEvidenceBinding, currentBinding, lineRef)
        ) {
          return failed(
            'stale_recipe',
            'The nutrition evidence changed while the culinary estimate was running; the obsolete cooking-retention decision was discarded and nothing was applied or saved.',
          );
        }
      }
      const result = applyCookingAdjustmentProposals(session, adapted, state, [{
        line_ref: lineRef,
        decision,
        retention_percent: retentionPercent ?? null,
        rationale,
        ...(limitations !== undefined ? { limitations } : {}),
      }], { basis: 'shiso_estimate' });
      if (result.applied.length === 0) {
        return failed('selection_rejected', result.rejected[0]?.reason ?? result.message);
      }
      state = result.state;
      const applied = result.applied[0];
      const ingredientLabel = state.rows.find((row) => row.line_ref === lineRef)?.original_text ?? 'ingredient line';
      const summary = decision === 'unresolved'
        ? `Recorded cooking retention as unresolved for ${ingredientLabel}: ${applied.rationale}. The line is withheld from definitive totals and reported as partial coverage. The working review was recalculated; nothing was applied or saved.`
        : decision === 'discarded'
          ? `Recorded ${ingredientLabel} as discarded/not consumed (0 g of ${Math.round(applied.source_grams * 10) / 10} g contributes). Rationale: ${applied.rationale} This is a disclosed culinary estimate, not USDA evidence. The working review was recalculated; nothing was applied or saved.`
          : `Recorded cooking retention for ${ingredientLabel}: ${Math.round((applied.consumed_grams ?? 0) * 10) / 10} g of ${Math.round(applied.source_grams * 10) / 10} g retained (${applied.retention_percent}%). Rationale: ${applied.rationale} This is a disclosed culinary estimate, not USDA evidence. The working review was recalculated; nothing was applied or saved.`;
      return {
        ok: true,
        line_ref: lineRef,
        decision,
        source_grams: applied.source_grams,
        retention_percent: applied.retention_percent,
        consumed_grams: applied.consumed_grams,
        ...(applied.basis !== undefined ? { basis: applied.basis } : {}),
        rationale: applied.rationale,
        ...(applied.limitations !== undefined ? { limitations: applied.limitations } : {}),
        summary,
        recalculation: state.preview?.status === 'complete' ? 'complete' : 'partial',
        working_unsaved: true,
      };
    },
    applyCookingAdjustmentBatch: ({
      proposals,
      expectedTargetRefs,
      expectedEvidenceBinding,
    }) => {
      const batch = applyAuthorizedCookingBatch({
        session,
        adapted,
        recipe,
        state,
        proposals,
        expectedTargetRefs,
        ...(expectedEvidenceBinding !== undefined ? { expectedEvidenceBinding } : {}),
      });
      if (batch.outcome.ok && batch.nextState !== undefined && batch.nextState !== state) {
        state = batch.nextState;
      }
      return batch.outcome;
    },
    getState: () => state,
    getSnapshot,
    getCookingEvidenceBinding,
  };
}
