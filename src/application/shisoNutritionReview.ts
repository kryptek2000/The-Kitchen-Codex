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
  type AdvancedNutritionSession,
  type AnalyzedRow,
  type LiveRowState,
  type Phase4State,
} from '../core/nutritionV2/phase4';
import { combineAiContributionsWithPreview, type AiNutrientContribution, type AiNutrientSupplement } from '../core/nutritionV2/aiContribution';
import { buildShisoNutrientCoverage, deriveNutritionCoverage, nutritionCoverageSummary } from '../core/shiso/nutritionCoverage';
import type { ShisoNutritionSnapshot } from '../application-ui/shisoEntryPoints';
import type { ShisoAnalysisOutcome, ShisoNutritionSourceSelectionOutcome } from '../core/shiso/protocol';
import { buildPortionChoice } from '../core/nutritionV2/phase4/portion';
import { buildCountPortionChoice } from '../core/nutritionV2/phase4/countPortion';
import { selectionFromMatchChoice } from '../core/nutritionV2/phase4/rows';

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
  }) => ShisoNutritionSourceSelectionOutcome;
  readonly getState: () => Phase4State;
  readonly getSnapshot: () => ShisoNutritionSnapshot | null;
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
          preview: analysis.preview,
        });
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
    selectUsdaNutritionSource: ({ lineRef, fdcId, portionIndex, selectionOrigin }) => {
      const row = state.rows.find((candidate) => candidate.line_ref === lineRef);
      const entry = adapted.find((candidate) => candidate.line_ref === lineRef);
      const fail = (code: string, summary: string): ShisoNutritionSourceSelectionOutcome => ({
        ok: false,
        line_ref: lineRef,
        summary,
        recalculation: 'absent',
        working_unsaved: state.status === 'preview_stale' || state.status === 'preview_current',
        code,
      });

      const selectionFingerprint = (): string => JSON.stringify({
        match: state.matches[lineRef] ?? null,
        portion: state.portions[lineRef] ?? null,
        count: state.countPortions[lineRef] ?? null,
        userMass: state.userMasses[lineRef] ?? null,
        household: state.householdPortions[lineRef] ?? null,
        grams: state.preview?.ingredients.find((candidate) => candidate.line_ref === lineRef)?.resolved_grams ?? null,
      });
      const beforeSelection = selectionFingerprint();
      if (!row || !entry) return fail('stale_recipe', 'The ingredient line is no longer part of the current nutrition review.');
      if (!Number.isSafeInteger(fdcId) || fdcId <= 0) {
        return fail('invalid_request', 'The USDA food selection is invalid.');
      }
      if (portionIndex !== undefined && (!Number.isSafeInteger(portionIndex) || portionIndex < 0)) {
        return fail('invalid_request', 'The USDA portion selection is invalid.');
      }
      const exact = session.searchFoods(String(fdcId), 5);
      const hit = exact.ok ? exact.results.find((result) => result.fdc_id === fdcId && result.exact_fdc_id) : undefined;
      if (!hit) return fail('invalid_selection', 'That USDA record is not available in the authenticated catalog.');
      const match = Object.freeze({
        kind: 'manual' as const,
        fdc_id: fdcId,
        review_digest: row.review_digest ?? '',
        record_digest: hit.record_digest,
        catalog_digest: session.metadata().catalog_digest,
        selectionOrigin: selectionOrigin ?? 'shiso_user_directed',
        description: hit.description,
      });
      const selection = selectionFromMatchChoice(match, lineRef);
      const directMass = hasDirectRecipeMass(entry.ingredient);
      if (directMass) {
        // The authored mass is the effective mass authority. Binding a source
        // portion as well would create the calculator's direct-mass conflict;
        // identity-only selection is the correct Phase 4 operation.
        let next = phase4Reducer(state, { type: 'select_match', lineRef, choice: match });
        const calculated = session.calculate(buildCalculationRequest(adapted, next));
        if (!calculated.ok) return fail('invalid_selection', 'The authenticated nutrition review rejected that source selection.');
        const evidence = calculated.preview.ingredients.find((candidate) => candidate.line_ref === lineRef);
        if (!evidence || evidence.fdc_id !== fdcId || evidence.mass_source !== 'direct_mass' || evidence.resolved_grams === undefined) {
          return fail('invalid_selection', 'The selected USDA source did not produce a verified authored mass.');
        }
        next = phase4Reducer(next, {
          type: 'apply_analysis',
          matches: next.matches,
          portions: next.portions,
          countPortions: next.countPortions,
          householdPortions: next.householdPortions,
          userMasses: next.userMasses,
          aiEstimates: next.aiEstimates,
          preview: calculated.preview,
        });
        state = next;
        return {
          ok: true,
          line_ref: lineRef,
          fdc_id: fdcId,
          description: hit.description,
          resolved_grams: evidence.resolved_grams,
          changed: selectionFingerprint() !== beforeSelection,
        summary: `Verified ${hit.description} for ${lineRef}: authored mass ${evidence.resolved_grams} g (no source portion; the authored mass is authoritative). The working nutrition review was recalculated; nothing was saved.`,
          recalculation: calculated.preview.status === 'complete' ? 'complete' : 'partial',
          working_unsaved: true,
        };
      }
      if (portionIndex === undefined) {
        return fail('invalid_selection', 'This ingredient needs an authenticated source portion because it does not declare its own mass.');
      }
      const portionReview = session.reviewPortions(fdcId);
      const candidate = portionReview.ok
        ? portionReview.review.candidates.find((entry) => entry.index === portionIndex)
        : undefined;
      if (candidate === undefined) {
        return fail('invalid_selection', 'That USDA portion is not available for the authenticated food record.');
      }
      const measurementKind = projectCulinaryIngredient(
        entry.ingredient.original ?? entry.ingredient.name ?? ''
      ).measurement_kind;
      // A count-like line whose authored unit did not parse canonically (for
      // example `8 burrito-size tortillas`) still has an explicit amount and may
      // use an authenticated per-item count portion. The count builder performs
      // the stricter numerator/measure identity check below.
      if (
        (measurementKind === 'volume' && candidate.kind !== 'volume') ||
        (measurementKind === 'count' && candidate.kind !== 'count') ||
        (measurementKind === 'unknown' && candidate.kind !== 'count')
      ) {
        return fail('invalid_selection', 'That USDA portion does not match the authored measurement kind. Inspect the record and choose a compatible portion.');
      }
      let next = phase4Reducer(state, { type: 'select_match', lineRef, choice: match });
      if (candidate.kind === 'count') {
        // Count portions use the SAME count builder/action as Advanced Nutrition;
        // selecting one through the source-portion action would lose the count
        // requirement and fail closed for an otherwise valid authored count.
        const count = buildCountPortionChoice(session, {
          lineRef,
          ingredient: entry.ingredient,
          review: row.review,
          selection,
          fdcId,
          portionIndex: candidate.index,
          countRequirementHint: { unit: candidate.measure ?? null, size: null },
        });
        if (!count.ok) return fail('invalid_selection', 'That authenticated count portion could not be applied to this ingredient.');
        next = phase4Reducer(next, { type: 'select_count_portion', lineRef, choice: count.choice });
      } else {
        const portion = buildPortionChoice(session, {
          lineRef,
          ingredient: entry.ingredient,
          review: row.review,
          selection,
          fdcId,
          portionIndex,
        });
        if (!portion.ok) return fail('invalid_selection', 'That USDA portion could not be authenticated for this ingredient.');
        next = phase4Reducer(next, { type: 'select_portion', lineRef, choice: portion.choice });
      }
      const calculated = session.calculate(buildCalculationRequest(adapted, next));
      if (!calculated.ok) return fail('invalid_selection', 'The authenticated nutrition review rejected that source selection.');
      const evidence = calculated.preview.ingredients.find((candidate) => candidate.line_ref === lineRef);
      if (!evidence || evidence.fdc_id !== fdcId || evidence.resolved_grams === undefined) {
        return fail('invalid_selection', 'The selected USDA source did not produce a verified ingredient amount.');
      }
      next = phase4Reducer(next, {
        type: 'apply_analysis',
        matches: next.matches,
        portions: next.portions,
        countPortions: next.countPortions,
        householdPortions: next.householdPortions,
        userMasses: next.userMasses,
        aiEstimates: next.aiEstimates,
        preview: calculated.preview,
      });
      state = next;
      const portionResult = session.reviewPortions(fdcId);
      const portionCandidate = portionResult.ok
        ? portionResult.review.candidates.find((candidate) => candidate.index === portionIndex)
        : undefined;
      return {
        ok: true,
        line_ref: lineRef,
        fdc_id: fdcId,
        description: hit.description,
        resolved_grams: evidence.resolved_grams,
        ...(portionCandidate ? { portion: portionCandidate.display_label } : {}),
        changed: selectionFingerprint() !== beforeSelection,
        summary: `Verified ${hit.description} for ${lineRef}: ${portionCandidate?.display_label ?? 'authenticated USDA portion'} → ${evidence.resolved_grams} g. The working nutrition review was recalculated; nothing was saved.`,
        recalculation: calculated.preview.status === 'complete' ? 'complete' : 'partial',
        working_unsaved: true,
      };
    },
    getState: () => state,
    getSnapshot,
  };
}
