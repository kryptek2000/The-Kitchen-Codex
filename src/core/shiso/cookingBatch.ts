/**
 * ASA-06-L2 — coherent owner-side cooking-adjustment batch execution.
 *
 * Shared by the mounted Advanced Nutrition card and the application-owned
 * SHISO nutrition review controller. One batch validates its exact authorized
 * target set and current evidence, stages every decision through the existing
 * calculator dry run, and publishes at most ONE new Phase 4 state. Any rejected,
 * unauthorized, obsolete or invalid decision leaves the previous working review
 * untouched.
 */

import {
  captureCookingEvidenceFromPhase4,
  cookingEvidenceBindingMatchesForTargets,
  type ShisoCookingEvidenceBinding,
} from './cookingEvidenceBinding';
import {
  applyCookingAdjustmentProposals,
  type AdaptedIngredient,
  type AdvancedNutritionSession,
  type Phase4State,
} from '../nutritionV2/phase4';
import type {
  ShisoCookingBatchApplied,
  ShisoCookingBatchOutcome,
  ShisoCookingBatchProposal,
} from './protocol';

export const COOKING_EVIDENCE_CHANGED_MESSAGE =
  'The nutrition evidence changed while the culinary estimate was running; the obsolete cooking-retention decision was discarded and nothing was applied or saved.';

export const COOKING_UNAUTHORIZED_TARGET_MESSAGE =
  'One or more cooking-retention decisions targeted an ingredient that was not authorized for this analysis. The working review is unchanged.';

export interface AuthorizedCookingBatchArgs {
  readonly session: AdvancedNutritionSession;
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly recipe: unknown;
  readonly state: Phase4State;
  readonly proposals: ReadonlyArray<ShisoCookingBatchProposal>;
  readonly expectedTargetRefs: ReadonlyArray<string>;
  readonly expectedEvidenceBinding?: ShisoCookingEvidenceBinding;
}

export interface AuthorizedCookingBatchResult {
  readonly outcome: ShisoCookingBatchOutcome;
  readonly nextState?: Phase4State;
}

function failed(
  code: string,
  summary: string,
  state: Phase4State,
): AuthorizedCookingBatchResult {
  return {
    outcome: Object.freeze({
      ok: false,
      applied: Object.freeze([]),
      rejected: Object.freeze([]),
      summary,
      recalculation: 'absent',
      working_unsaved: state.status === 'preview_stale' || state.status === 'preview_current',
      code,
    }),
  };
}

export function applyAuthorizedCookingBatch(
  args: AuthorizedCookingBatchArgs,
): AuthorizedCookingBatchResult {
  const { state } = args;
  const targetRefs = args.expectedTargetRefs;
  if (
    state.recipeKey === null ||
    state.sessionIdentity === null ||
    !Array.isArray(args.proposals) ||
    !Array.isArray(targetRefs) ||
    targetRefs.length === 0 ||
    targetRefs.some((ref) => typeof ref !== 'string' || ref.length === 0) ||
    new Set(targetRefs).size !== targetRefs.length
  ) {
    return failed('invalid_request', 'The cooking-retention target set is invalid; the working review is unchanged.', state);
  }
  const authorized = new Set(targetRefs);
  const seenProposals = new Set<string>();
  for (const proposal of args.proposals) {
    const lineRef = typeof proposal?.line_ref === 'string' ? proposal.line_ref : '';
    if (!authorized.has(lineRef)) {
      return failed('invalid_target', COOKING_UNAUTHORIZED_TARGET_MESSAGE, state);
    }
    if (seenProposals.has(lineRef)) {
      return failed('invalid_request', 'The same ingredient line was proposed more than once; the working review is unchanged.', state);
    }
    seenProposals.add(lineRef);
  }
  const reviewIdentity = `${state.sessionIdentity}|${state.recipeKey}|${state.baseServings}`;
  const currentBinding = captureCookingEvidenceFromPhase4({
    state,
    recipe: args.recipe,
    reviewIdentity,
    lineRefs: targetRefs,
  });
  if (currentBinding === null) {
    return failed('stale_recipe', COOKING_EVIDENCE_CHANGED_MESSAGE, state);
  }
  if (
    args.expectedEvidenceBinding !== undefined &&
    !cookingEvidenceBindingMatchesForTargets(
      args.expectedEvidenceBinding,
      currentBinding,
      targetRefs,
      { requireOwnerRevision: true },
    )
  ) {
    return failed('stale_recipe', COOKING_EVIDENCE_CHANGED_MESSAGE, state);
  }
  const result = applyCookingAdjustmentProposals(
    args.session,
    args.adapted,
    state,
    args.proposals.map((proposal) => ({
      line_ref: proposal.line_ref,
      decision: proposal.decision,
      retention_percent: proposal.retention_percent ?? null,
      rationale: proposal.rationale,
      ...(proposal.limitations !== undefined ? { limitations: proposal.limitations } : {}),
    })),
    { basis: 'shiso_estimate', atomic: true },
  );
  if (!result.ok || result.rejected.length > 0) {
    const reason = result.rejected[0]?.reason ?? result.message;
    return failed('selection_rejected', `${reason} The working review is unchanged.`, state);
  }
  const nextState = result.state;
  const labels = new Map(state.rows.map((row) => [row.line_ref, row.original_text] as const));
  const applied: ShisoCookingBatchApplied[] = result.applied.map((entry) => ({
    line_ref: entry.line_ref,
    ...(labels.get(entry.line_ref) ? { label: labels.get(entry.line_ref)! } : {}),
    decision: entry.decision,
    source_grams: entry.source_grams,
    retention_percent: entry.retention_percent,
    consumed_grams: entry.consumed_grams,
    ...(entry.basis !== undefined ? { basis: entry.basis } : {}),
    rationale: entry.rationale,
    ...(entry.limitations !== undefined ? { limitations: entry.limitations } : {}),
  }));
  const workingUnsaved = nextState.status === 'preview_stale' || nextState.status === 'preview_current';
  if (applied.length === 0) {
    return {
      outcome: Object.freeze({
        ok: true,
        applied: Object.freeze([]),
        rejected: Object.freeze([]),
        summary: 'No cooking adjustment was needed; the authored quantities remain unchanged.',
        recalculation: 'complete',
        working_unsaved: workingUnsaved,
      }),
      nextState: state,
    };
  }
  return {
    outcome: Object.freeze({
      ok: true,
      applied: Object.freeze(applied),
      rejected: Object.freeze([]),
      summary: `Recorded ${applied.length} cooking-retention decision${applied.length === 1 ? '' : 's'} in the working review. The authored quantities and source/edible masses are unchanged; only the nutrient-contributing quantity is adjusted. Nothing was applied to the recipe or saved.`,
      recalculation: nextState.preview?.status === 'complete' ? 'complete' : 'partial',
      working_unsaved: workingUnsaved,
    }),
    nextState,
  };
}
