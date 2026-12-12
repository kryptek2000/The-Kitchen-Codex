/**
 * The Kitchen Codex — authenticated USDA source selection for ONE ingredient.
 *
 * ONE implementation shared by the Advanced Nutrition card and the independent
 * SHISO nutrition owner. Before this module existed, the card required a source
 * portion even for a line with an authored direct mass (the protocol correctly
 * omits the portion there) and could not select a count portion, while the
 * SHISO owner accepted both. Two validators for one contract is how a working
 * selection became "The USDA food or portion selection is invalid."
 *
 * This module never invents identity, grams, digests or provenance: every
 * identifier is re-authenticated against the live session, and the resulting
 * preview is calculated by the SAME deterministic engine.
 */

import {
  buildCalculationRequest,
  hasDirectRecipeMass,
  selectionFromMatchChoice,
} from './rows';
import { buildPortionChoice } from './portion';
import { buildCountPortionChoice } from './countPortion';
import { projectCulinaryIngredient } from './ingredientInvestigation';
import { phase4Reducer } from './state';
import type { AdaptedIngredient, AdvancedNutritionSession, MatchChoice, Phase4State } from './types';
import { combineAiContributionsWithPreview } from '../aiContribution';
import type { AdvisoryNutritionPreview } from '../calculation/types';

export interface ShisoSourceSelectionRequest {
  readonly lineRef: string;
  readonly fdcId: number;
  /** Omit for a line whose authored mass is already authoritative. */
  readonly portionIndex?: number;
  readonly selectionOrigin?: 'shiso_user_directed' | 'shiso_delegated';
}

export type ShisoSourceSelectionResult =
  | {
      readonly ok: true;
      readonly state: Phase4State;
      readonly description: string;
      readonly resolved_grams: number;
      readonly portion?: string;
      readonly changed: boolean;
      readonly recalculation: 'complete' | 'partial';
      readonly summary: string;
    }
  | { readonly ok: false; readonly code: string; readonly summary: string };

export function selectAuthenticatedNutritionSource(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
  request: ShisoSourceSelectionRequest,
): ShisoSourceSelectionResult {
  const { lineRef, fdcId, portionIndex, selectionOrigin } = request;
  const fail = (code: string, summary: string): ShisoSourceSelectionResult => ({ ok: false, code, summary });
  const row = state.rows.find((candidate) => candidate.line_ref === lineRef);
  const entry = adapted.find((candidate) => candidate.line_ref === lineRef);
  const selectionFingerprint = (value: Phase4State): string => JSON.stringify({
    match: value.matches[lineRef] ?? null,
    portion: value.portions[lineRef] ?? null,
    count: value.countPortions[lineRef] ?? null,
    userMass: value.userMasses[lineRef] ?? null,
    household: value.householdPortions[lineRef] ?? null,
    grams: value.preview?.ingredients.find((candidate) => candidate.line_ref === lineRef)?.resolved_grams ?? null,
  });
  const beforeSelection = selectionFingerprint(state);
  if (!row || !entry) return fail('stale_recipe', 'That ingredient line is no longer part of the current nutrition review.');
  if (!Number.isSafeInteger(fdcId) || fdcId <= 0) return fail('invalid_request', 'The USDA food selection is invalid.');
  if (portionIndex !== undefined && (!Number.isSafeInteger(portionIndex) || portionIndex < 0)) {
    return fail('invalid_request', 'The USDA portion selection is invalid.');
  }
  const exact = session.searchFoods(String(fdcId), 5);
  const hit = exact.ok ? exact.results.find((result) => result.fdc_id === fdcId && result.exact_fdc_id) : undefined;
  if (!hit) return fail('invalid_selection', 'That USDA record is not available in the authenticated catalog.');
  const match: MatchChoice = Object.freeze({
    kind: 'manual' as const,
    fdc_id: fdcId,
    review_digest: row.review_digest ?? '',
    record_digest: hit.record_digest,
    catalog_digest: session.metadata().catalog_digest,
    selectionOrigin: selectionOrigin ?? 'shiso_user_directed',
    description: hit.description,
  });
  const selection = selectionFromMatchChoice(match, lineRef);
  const combine = (preview: AdvisoryNutritionPreview): AdvisoryNutritionPreview => {
    const nutrition = state.aiNutrition;
    return nutrition && nutrition.recipe_key === state.recipeKey && nutrition.servings === state.baseServings
      ? combineAiContributionsWithPreview(preview, nutrition.contributions, nutrition.supplements)
      : preview;
  };

  let next = phase4Reducer(state, { type: 'select_match', lineRef, choice: match });
  let portionLabel: string | undefined;

  if (hasDirectRecipeMass(entry.ingredient)) {
    // The authored mass is the effective mass authority. Binding a source
    // portion as well would create the calculator's direct-mass conflict;
    // identity-only selection is the correct Phase 4 operation.
  } else {
    if (portionIndex === undefined) {
      return fail('invalid_selection', 'This ingredient needs an authenticated source portion because it does not declare its own mass.');
    }
    const portionReview = session.reviewPortions(fdcId);
    const candidate = portionReview.ok
      ? portionReview.review.candidates.find((portion) => portion.index === portionIndex)
      : undefined;
    if (candidate === undefined) {
      return fail('invalid_selection', 'That USDA portion is not available for the authenticated food record.');
    }
    const measurementKind = projectCulinaryIngredient(
      entry.ingredient.original ?? entry.ingredient.name ?? ''
    ).measurement_kind;
    if (
      (measurementKind === 'volume' && candidate.kind !== 'volume') ||
      (measurementKind === 'count' && candidate.kind !== 'count') ||
      (measurementKind === 'unknown' && candidate.kind !== 'count')
    ) {
      return fail('invalid_selection', 'That USDA portion does not match the authored measurement kind. Inspect the record and choose a compatible portion.');
    }
    portionLabel = candidate.display_label;
    if (candidate.kind === 'count') {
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
  }

  const calculated = session.calculate(buildCalculationRequest(adapted, next));
  if (!calculated.ok) return fail('invalid_selection', 'The authenticated nutrition review rejected that source selection.');
  const evidence = calculated.preview.ingredients.find((candidate) => candidate.line_ref === lineRef);
  if (!evidence || evidence.fdc_id !== fdcId || evidence.resolved_grams === undefined) {
    return fail('invalid_selection', 'The selected USDA source did not produce a verified ingredient amount.');
  }
  if (hasDirectRecipeMass(entry.ingredient) && evidence.mass_source !== 'direct_mass') {
    return fail('invalid_selection', 'The selected USDA source did not produce a verified authored mass.');
  }
  const preview = combine(calculated.preview);
  next = phase4Reducer(next, {
    type: 'apply_analysis',
    matches: next.matches,
    portions: next.portions,
    countPortions: next.countPortions,
    householdPortions: next.householdPortions,
    userMasses: next.userMasses,
    aiEstimates: next.aiEstimates,
    preview,
  });
  return {
    ok: true,
    state: next,
    description: hit.description,
    resolved_grams: evidence.resolved_grams,
    ...(portionLabel !== undefined ? { portion: portionLabel } : {}),
    changed: selectionFingerprint(next) !== beforeSelection,
    recalculation: preview.status === 'complete' ? 'complete' : 'partial',
    summary: hasDirectRecipeMass(entry.ingredient)
      ? `Verified ${hit.description}: authored mass ${evidence.resolved_grams} g (no source portion; the authored mass is authoritative). The working nutrition review was recalculated; nothing was saved.`
      : `Verified ${hit.description}: ${portionLabel ?? 'authenticated USDA portion'} → ${evidence.resolved_grams} g. The working nutrition review was recalculated; nothing was saved.`,
  };
}
