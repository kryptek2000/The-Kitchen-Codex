/**
 * The Kitchen Codex — ASA-06 Phase 4 cooking-adjustment choice builder.
 *
 * Converts SHISO's bounded culinary judgment (retained percentage, rationale,
 * limitations) or an explicit unresolved-retention decision into the ONE
 * digest-bound selection the calculator independently re-verifies. Every
 * identifier, source gram value, identity digest and record binding comes from
 * a genuine dry run through the existing session/calculator.
 *
 * The authored recipe and `resolved_grams` source/edible mass are never
 * rewritten. This is a post-mass contribution adjustment, not a new mass
 * authority.
 */

import { canonicalStringify, sha256Hex } from '../usda/digest';
import {
  CALCULATION_VERSION,
  type CookingAdjustmentBasis,
} from '../calculation/types';
import {
  COOKING_ADJUSTMENT_ISSUE_VERSION,
  COOKING_ADJUSTMENT_SELECTION_VERSION,
  MAX_COOKING_ADJUSTMENT_TEXT_CHARS,
  computeCookingAdjustmentIssueDigest,
  computeCookingAdjustmentSelectionDigest,
  cookingAdjustedGrams,
  cookingAdjustmentRationaleDigest,
} from '../calculation/cookingAdjustment';
import { buildCalculationRequest, lineCalculationInput } from './rows';
import { phase4Reducer } from './state';
import type {
  AdaptedIngredient,
  AdvancedNutritionSession,
  CookingAdjustmentChoice,
  CookingAdjustmentIssueChoice,
  Phase4Row,
  Phase4State,
} from './types';

/**
 * Pure advisory projection for application read-only disclosure paths that
 * already hold a calculator-authenticated source mass. It delegates to the ONE
 * authoritative post-mass retention helper in the calculation layer so callers
 * outside the Phase 4 boundary never import the isolated calculation modules
 * directly and no second arithmetic implementation exists.
 */
export function cookingAdvisoryConsumedGrams(
  sourceGrams: number,
  retentionPercent: number,
): number | undefined {
  return cookingAdjustedGrams(sourceGrams, retentionPercent);
}

export interface CookingAdjustmentBuildInput {
  readonly lineRef: string;
  readonly retentionPercent: number;
  readonly rationale: string;
  readonly limitations?: string;
  readonly basis?: CookingAdjustmentBasis;
}

export type CookingAdjustmentBuildResult =
  | { readonly ok: true; readonly choice: CookingAdjustmentChoice }
  | { readonly ok: false; readonly reason: string };

export interface CookingAdjustmentIssueBuildInput {
  readonly lineRef: string;
  readonly reason: string;
}

export type CookingAdjustmentIssueBuildResult =
  | { readonly ok: true; readonly choice: CookingAdjustmentIssueChoice }
  | { readonly ok: false; readonly reason: string };

function boundedText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_COOKING_ADJUSTMENT_TEXT_CHARS) return undefined;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) return undefined;
  return trimmed;
}

/** State copy with this line's prior cooking decision removed for baseline derivation. */
function baselineStateWithoutLineDecision(state: Phase4State, lineRef: string): Phase4State {
  const cookingAdjustments = state.cookingAdjustments ? { ...state.cookingAdjustments } : undefined;
  const cookingAdjustmentIssues = state.cookingAdjustmentIssues
    ? { ...state.cookingAdjustmentIssues }
    : undefined;
  if (cookingAdjustments) delete cookingAdjustments[lineRef];
  if (cookingAdjustmentIssues) delete cookingAdjustmentIssues[lineRef];
  return {
    ...state,
    ...(cookingAdjustments !== undefined ? { cookingAdjustments } : {}),
    ...(cookingAdjustmentIssues !== undefined ? { cookingAdjustmentIssues } : {}),
  };
}

function buildBaseline(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
  lineRef: string,
): {
  readonly ok: true;
  readonly row: Phase4Row;
  readonly entry: AdaptedIngredient;
  readonly baselineState: Phase4State;
  readonly sourceGrams: number;
  readonly fdcId: number;
  readonly recordDigest: string;
  readonly identityDigest: string;
  readonly bundleRelease: string;
  readonly massSource: string | undefined;
  readonly reviewDigest: string;
} | { readonly ok: false; readonly reason: string } {
  const row = state.rows.find((candidate) => candidate.line_ref === lineRef);
  const entry = adapted.find((candidate) => candidate.line_ref === lineRef);
  if (!row || !entry) {
    return { ok: false, reason: 'That ingredient line is no longer part of the current review.' };
  }
  const baselineState = baselineStateWithoutLineDecision(state, lineRef);
  const input = lineCalculationInput(entry, baselineState, row);
  const baseline = session.calculate({
    servings: 1,
    nutrient_scope: ['calories'],
    ingredients: [input],
  });
  if (!baseline.ok) {
    return { ok: false, reason: 'The current source line could not be verified before applying the cooking adjustment.' };
  }
  const evidence = baseline.preview.ingredients[0];
  if (
    !evidence ||
    evidence.outcome !== 'calculated' ||
    evidence.fdc_id === undefined ||
    typeof evidence.record_digest !== 'string' ||
    typeof evidence.resolved_grams !== 'number' ||
    !Number.isFinite(evidence.resolved_grams) ||
    evidence.resolved_grams <= 0 ||
    typeof evidence.ingredient_identity_digest !== 'string'
  ) {
    return {
      ok: false,
      reason: 'A cooking adjustment needs a resolved source/edible mass and authenticated food record for that line.',
    };
  }
  return {
    ok: true,
    row,
    entry,
    baselineState,
    sourceGrams: evidence.resolved_grams,
    fdcId: evidence.fdc_id,
    recordDigest: evidence.record_digest,
    identityDigest: evidence.ingredient_identity_digest,
    bundleRelease: baseline.preview.bundle_release,
    massSource: evidence.mass_source,
    reviewDigest: row.review_digest ?? '',
  };
}

/**
 * Builds one numeric post-mass cooking adjustment through two dry runs: the
 * current source evidence, then the candidate selection re-verified by the
 * calculator. The calculator remains the final authority.
 */
export function buildCookingAdjustmentChoice(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
  input: CookingAdjustmentBuildInput,
): CookingAdjustmentBuildResult {
  const rationale = boundedText(input.rationale);
  if (rationale === undefined) {
    return { ok: false, reason: 'A concise culinary rationale (240 characters or fewer) is required.' };
  }
  let limitations: string | undefined;
  if (input.limitations !== undefined && input.limitations.trim().length > 0) {
    limitations = boundedText(input.limitations);
    if (limitations === undefined) {
      return { ok: false, reason: 'Cooking limitations must be concise (240 characters or fewer).' };
    }
  }
  const basis: CookingAdjustmentBasis = input.basis ?? 'shiso_estimate';
  if (
    basis !== 'owner_measurement' &&
    basis !== 'authenticated_reference' &&
    basis !== 'sourced_reference' &&
    basis !== 'shiso_estimate'
  ) {
    return { ok: false, reason: 'That cooking-adjustment evidence classification is not supported.' };
  }
  const base = buildBaseline(session, adapted, state, input.lineRef);
  if (base.ok !== true) return { ok: false, reason: base.reason };
  const consumed = cookingAdjustedGrams(base.sourceGrams, input.retentionPercent);
  if (consumed === undefined) {
    return { ok: false, reason: 'The retained percentage must be between 0 and 100 and produce a valid consumed quantity.' };
  }
  const rationaleDigest = cookingAdjustmentRationaleDigest(rationale);
  const limitationsDigest = limitations !== undefined
    ? cookingAdjustmentRationaleDigest(limitations)
    : undefined;
  const selectionBase = {
    calculation_version: CALCULATION_VERSION,
    line_ref: input.lineRef,
    ingredient_identity_digest: base.identityDigest,
    bundle_release: base.bundleRelease,
    fdc_id: base.fdcId,
    record_digest: base.recordDigest,
    source_grams: base.sourceGrams,
    retention_percent: input.retentionPercent,
    consumed_grams: consumed,
    basis,
    rationale_digest: rationaleDigest,
    ...(limitationsDigest !== undefined ? { limitations_digest: limitationsDigest } : {}),
  };
  const selection = Object.freeze({
    adjustment_version: COOKING_ADJUSTMENT_SELECTION_VERSION,
    ...selectionBase,
    selection_digest: computeCookingAdjustmentSelectionDigest(selectionBase),
  });
  const dryInput = lineCalculationInput(base.entry, base.baselineState, base.row);
  const verified = session.calculate({
    servings: 1,
    nutrient_scope: ['calories'],
    ingredients: [{ ...(dryInput as Record<string, unknown>), cooking_adjustment_selection: selection }],
  });
  if (!verified.ok) {
    return { ok: false, reason: 'The calculator rejected that cooking-retention adjustment.' };
  }
  const applied = verified.preview.ingredients[0];
  if (
    !applied ||
    applied.outcome !== 'calculated' ||
    applied.fdc_id !== base.fdcId ||
    applied.resolved_grams === undefined ||
    Math.abs(applied.resolved_grams - base.sourceGrams) > 1e-6 ||
    applied.cooking_adjustment === undefined ||
    Math.abs(applied.cooking_adjustment.source_grams - base.sourceGrams) > 1e-6 ||
    Math.abs(applied.cooking_adjustment.consumed_grams - consumed) > 1e-6 ||
    applied.cooking_adjustment.retention_percent !== input.retentionPercent ||
    applied.cooking_adjustment.basis !== basis
  ) {
    return { ok: false, reason: 'The calculator did not reproduce the cooking adjustment, so it was not applied.' };
  }
  const snapshotBinding = `sha256:${sha256Hex(canonicalStringify({
    line: base.entry.ingredient.original ?? base.entry.ingredient.name ?? '',
    fdc_id: base.fdcId,
    record_digest: base.recordDigest,
    source_grams: base.sourceGrams,
    retention_percent: input.retentionPercent,
    rationale_digest: rationaleDigest,
    ...(limitationsDigest !== undefined ? { limitations_digest: limitationsDigest } : {}),
    ingredient_identity_digest: base.identityDigest,
  }))}`;
  return {
    ok: true,
    choice: Object.freeze({
      fdc_id: base.fdcId,
      record_digest: base.recordDigest,
      review_digest: base.reviewDigest,
      source_grams: base.sourceGrams,
      retention_percent: input.retentionPercent,
      consumed_grams: consumed,
      basis,
      rationale,
      ...(limitations !== undefined ? { limitations } : {}),
      snapshot_binding: snapshotBinding,
      selection,
    }),
  };
}

/**
 * Builds one explicit unresolved cooking-retention limitation. The line remains
 * known by identity/source but contributes nothing until resolved, preserving
 * partial coverage rather than inventing a number.
 */
export function buildCookingAdjustmentIssueChoice(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
  input: CookingAdjustmentIssueBuildInput,
): CookingAdjustmentIssueBuildResult {
  const reason = boundedText(input.reason);
  if (reason === undefined) {
    return { ok: false, reason: 'A concise unresolved-retention limitation (240 characters or fewer) is required.' };
  }
  const base = buildBaseline(session, adapted, state, input.lineRef);
  if (base.ok !== true) return { ok: false, reason: base.reason };
  const rationaleDigest = cookingAdjustmentRationaleDigest(reason);
  const selectionBase = {
    calculation_version: CALCULATION_VERSION,
    line_ref: input.lineRef,
    ingredient_identity_digest: base.identityDigest,
    bundle_release: base.bundleRelease,
    fdc_id: base.fdcId,
    record_digest: base.recordDigest,
    source_grams: base.sourceGrams,
    reason,
    rationale_digest: rationaleDigest,
  };
  const selection = Object.freeze({
    issue_version: COOKING_ADJUSTMENT_ISSUE_VERSION,
    ...selectionBase,
    selection_digest: computeCookingAdjustmentIssueDigest(selectionBase),
  });
  const dryInput = lineCalculationInput(base.entry, base.baselineState, base.row);
  const verified = session.calculate({
    servings: 1,
    nutrient_scope: ['calories'],
    ingredients: [{ ...(dryInput as Record<string, unknown>), cooking_adjustment_issue: selection }],
  });
  if (!verified.ok) {
    return { ok: false, reason: 'The calculator rejected that unresolved-retention decision.' };
  }
  const applied = verified.preview.ingredients[0];
  if (
    !applied ||
    applied.outcome !== 'no_mass' ||
    applied.fdc_id !== base.fdcId ||
    applied.resolved_grams !== undefined ||
    applied.cooking_adjustment_issue !== reason
  ) {
    return { ok: false, reason: 'The calculator did not reproduce the unresolved-retention limitation.' };
  }
  const snapshotBinding = `sha256:${sha256Hex(canonicalStringify({
    line: base.entry.ingredient.original ?? base.entry.ingredient.name ?? '',
    fdc_id: base.fdcId,
    record_digest: base.recordDigest,
    source_grams: base.sourceGrams,
    reason_digest: rationaleDigest,
    ingredient_identity_digest: base.identityDigest,
  }))}`;
  return {
    ok: true,
    choice: Object.freeze({
      fdc_id: base.fdcId,
      record_digest: base.recordDigest,
      source_grams: base.sourceGrams,
      reason,
      snapshot_binding: snapshotBinding,
      selection,
    }),
  };
}

/** Full-preview helper used by tests/diagnostics; not required by the builder. */
export function previewWithCookingDecision(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
): ReturnType<AdvancedNutritionSession['calculate']> {
  return session.calculate(buildCalculationRequest(adapted, state));
}

export interface CookingAdjustmentProposalInput {
  readonly line_ref: string;
  readonly decision: 'no_adjustment' | 'retained_percent' | 'discarded' | 'unresolved';
  readonly retention_percent?: number | null;
  readonly rationale?: string;
  readonly limitations?: string;
}

export interface AppliedCookingAdjustmentSummary {
  readonly line_ref: string;
  readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
  readonly source_grams: number;
  readonly retention_percent: number | null;
  readonly consumed_grams: number | null;
  /** Present only for numeric retained/discarded estimates; unresolved has no estimate basis. */
  readonly basis?: CookingAdjustmentBasis;
  readonly rationale: string;
  readonly limitations?: string;
}

export interface CookingAdjustmentApplyResult {
  readonly ok: boolean;
  readonly state: Phase4State;
  readonly applied: ReadonlyArray<AppliedCookingAdjustmentSummary>;
  readonly rejected: ReadonlyArray<{ readonly line_ref: string; readonly reason: string }>;
  readonly message: string;
}

/**
 * Converts bounded proposals from SHISO/model/owner input into the ONE
 * digest-bound calculator representation. Every accepted decision is rebuilt
 * through the genuine dry run; a rejected proposal leaves existing state
 * unchanged for that line. All proposals are combined into ONE recalculation.
 */
export function applyCookingAdjustmentProposals(
  session: AdvancedNutritionSession,
  adapted: ReadonlyArray<AdaptedIngredient>,
  state: Phase4State,
  proposals: ReadonlyArray<CookingAdjustmentProposalInput>,
  options?: { readonly basis?: CookingAdjustmentBasis; readonly atomic?: boolean },
): CookingAdjustmentApplyResult {
  const basis: CookingAdjustmentBasis = options?.basis ?? 'shiso_estimate';
  const atomic = options?.atomic === true;
  const nextAdjustments: Record<string, CookingAdjustmentChoice> = {
    ...(state.cookingAdjustments ?? {}),
  };
  const nextIssues: Record<string, CookingAdjustmentIssueChoice> = {
    ...(state.cookingAdjustmentIssues ?? {}),
  };
  const applied: AppliedCookingAdjustmentSummary[] = [];
  const rejected: Array<{ line_ref: string; reason: string }> = [];
  const rowRefs = new Set(state.rows.map((row) => row.line_ref));
  const seenLineRefs = new Set<string>();

  for (const proposal of proposals) {
    const lineRef = typeof proposal.line_ref === 'string' ? proposal.line_ref : '';
    if (atomic && lineRef.length > 0) {
      if (seenLineRefs.has(lineRef)) {
        rejected.push({ line_ref: lineRef, reason: 'The same ingredient line was proposed more than once.' });
        continue;
      }
      seenLineRefs.add(lineRef);
    }
    if (!rowRefs.has(lineRef)) {
      rejected.push({ line_ref: lineRef, reason: 'That ingredient line is no longer part of the current review.' });
      continue;
    }
    if (proposal.decision === 'no_adjustment') continue;
    const rationale = typeof proposal.rationale === 'string' ? proposal.rationale.trim() : '';
    if (rationale.length === 0) {
      rejected.push({ line_ref: lineRef, reason: 'A concise rationale is required for a cooking adjustment.' });
      continue;
    }
    const limitations = typeof proposal.limitations === 'string' && proposal.limitations.trim().length > 0
      ? proposal.limitations.trim()
      : undefined;
    if (proposal.decision === 'unresolved') {
      const built = buildCookingAdjustmentIssueChoice(session, adapted, state, {
        lineRef,
        reason: rationale,
      });
      if (built.ok !== true) {
        rejected.push({ line_ref: lineRef, reason: built.reason });
        continue;
      }
      delete nextAdjustments[lineRef];
      nextIssues[lineRef] = built.choice;
      applied.push({
        line_ref: lineRef,
        decision: 'unresolved',
        source_grams: built.choice.source_grams,
        retention_percent: null,
        consumed_grams: null,
        rationale: built.choice.reason,
        ...(limitations !== undefined ? { limitations } : {}),
      });
      continue;
    }
    if (proposal.decision !== 'retained_percent' && proposal.decision !== 'discarded') {
      rejected.push({ line_ref: lineRef, reason: 'That cooking-adjustment decision is not supported.' });
      continue;
    }
    const retentionPercent = proposal.decision === 'discarded'
      ? 0
      : proposal.retention_percent;
    if (typeof retentionPercent !== 'number' || !Number.isFinite(retentionPercent)) {
      rejected.push({ line_ref: lineRef, reason: 'A retained percentage is required for this decision.' });
      continue;
    }
    const built = buildCookingAdjustmentChoice(session, adapted, state, {
      lineRef,
      retentionPercent,
      rationale,
      ...(limitations !== undefined ? { limitations } : {}),
      basis,
    });
    if (built.ok !== true) {
      rejected.push({ line_ref: lineRef, reason: built.reason });
      continue;
    }
    delete nextIssues[lineRef];
    nextAdjustments[lineRef] = built.choice;
    applied.push({
      line_ref: lineRef,
      decision: proposal.decision,
      source_grams: built.choice.source_grams,
      retention_percent: built.choice.retention_percent,
      consumed_grams: built.choice.consumed_grams,
      ...(built.choice.basis !== undefined ? { basis: built.choice.basis } : {}),
      rationale: built.choice.rationale,
      ...(built.choice.limitations !== undefined ? { limitations: built.choice.limitations } : {}),
    });
  }

  if (atomic && rejected.length > 0) {
    return Object.freeze({
      ok: false,
      state,
      applied: Object.freeze([]),
      rejected: Object.freeze(rejected),
      message: `No cooking adjustment was applied: ${rejected.slice(0, 3).map((entry) => entry.reason).join(' ')} The working review is unchanged.`,
    });
  }

  if (applied.length === 0) {
    return Object.freeze({
      ok: rejected.length === 0,
      state,
      applied: Object.freeze([]),
      rejected: Object.freeze(rejected),
      message: rejected.length === 0
        ? 'No cooking adjustment was needed; the authored quantities remain unchanged.'
        : `No cooking adjustment could be applied: ${rejected.slice(0, 3).map((entry) => entry.reason).join(' ')}`,
    });
  }

  const adjustedState = phase4Reducer(state, {
    type: 'set_cooking_adjustments',
    cookingAdjustments: nextAdjustments,
    cookingAdjustmentIssues: nextIssues,
  });
  const calculated = session.calculate(buildCalculationRequest(adapted, adjustedState));
  if (!calculated.ok) {
    return Object.freeze({
      ok: false,
      state,
      applied: Object.freeze([]),
      rejected: Object.freeze([{ line_ref: '', reason: 'The working review rejected the combined cooking adjustments.' }]),
      message: 'The working review rejected the cooking adjustment; nothing changed.',
    });
  }
  const finalState = phase4Reducer(adjustedState, {
    type: 'preview_succeeded',
    seq: adjustedState.operationSeq,
    recipeKey: adaptedStateRecipeKey(state),
    preview: calculated.preview,
  });
  const counts = new Map<string, number>();
  for (const entry of applied) counts.set(entry.decision, (counts.get(entry.decision) ?? 0) + 1);
  const parts = [
    counts.get('retained_percent') ? `${counts.get('retained_percent')} retained-fraction adjustment${counts.get('retained_percent') === 1 ? '' : 's'}` : '',
    counts.get('discarded') ? `${counts.get('discarded')} discarded (0 g) adjustment${counts.get('discarded') === 1 ? '' : 's'}` : '',
    counts.get('unresolved') ? `${counts.get('unresolved')} unresolved-retention limitation${counts.get('unresolved') === 1 ? '' : 's'}` : '',
  ].filter(Boolean);
  const message = `Recorded ${parts.join(', ')} in the working review. The authored quantities and source/edible masses are unchanged; only the nutrient-contributing quantity is adjusted. Nothing was applied to the recipe or saved.`;
  const rejectedNote = rejected.length > 0
    ? ` ${rejected.length} proposal${rejected.length === 1 ? '' : 's'} could not be applied: ${rejected.slice(0, 3).map((entry) => entry.reason).join(' ')}`
    : '';
  return Object.freeze({
    ok: true,
    state: finalState,
    applied: Object.freeze(applied),
    rejected: Object.freeze(rejected),
    message: `${message}${rejectedNote}`,
  });
}

function adaptedStateRecipeKey(state: Phase4State): string {
  if (state.recipeKey === null) throw new Error('cooking adjustment requires initialized state');
  return state.recipeKey;
}
