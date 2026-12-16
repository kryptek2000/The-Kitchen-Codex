/**
 * The Kitchen Codex — Advanced Nutrition Phase 4: explicit UI state machine.
 *
 * PURE, offline. A closed reducer over the review workflow:
 *   unavailable → ready → (preview_current | preview_stale) | invalid.
 *
 * Invariants enforced here (not in React):
 *   - changing a match invalidates its portion choice AND the preview;
 *   - changing a portion invalidates the preview;
 *   - changing the display basis or requested servings NEVER reruns matching and
 *     NEVER mutates the total baseline;
 *   - a stale calculation result (older operation sequence or a different
 *     recipe) can never overwrite newer state;
 *   - opening/closing the modal never persists or applies anything.
 */

import { isValidStrictServingCount } from '../calculation/servings';
import {
  PHASE4_STATE_VERSION,
  phase4Failure,
  type BasisMode,
  type CountPortionChoice,
  type CookingAdjustmentChoice,
  type CookingAdjustmentIssueChoice,
  type HouseholdPortionChoice,
  type MatchChoice,
  type Phase4Action,
  type Phase4Row,
  type EdibleYieldChoice,
  type Phase4State,
  type PortionChoice,
} from './types';

export const INITIAL_PHASE4_STATE: Phase4State = Object.freeze({
  version: PHASE4_STATE_VERSION,
  status: 'unavailable',
  recipeKey: null,
  sessionIdentity: null,
  baseServings: 1,
  rows: Object.freeze([]),
  matches: Object.freeze({}),
  portions: Object.freeze({}),
  countPortions: Object.freeze({}),
  userMasses: Object.freeze({}),
  householdPortions: Object.freeze({}),
  // Bounded AI mass estimates: accepted working choices, never
  // hydrated, and always the LOWEST mass authority for a line.
  aiEstimates: Object.freeze({}),
  aiNutrition: undefined,
  basis: 'entire_recipe',
  selectedServings: 1,
  preview: null,
  previewKey: null,
  failure: null,
  operationSeq: 0,
});

function withPreviewStale(state: Phase4State): Phase4State {
  if (state.preview === null) return state;
  return { ...state, status: 'preview_stale' };
}

/** Returns a copy of a per-line record without one key. */
function withoutKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  if (record[key] === undefined) return record as Record<string, T>;
  const next = { ...record };
  delete next[key];
  return next;
}

/** Drops a line's edible-yield assumption when another mass choice replaces it. */
function withoutEdibleYield(
  state: Phase4State,
  lineRef: string,
): Readonly<Record<string, EdibleYieldChoice>> | undefined {
  if (state.edibleYields?.[lineRef] === undefined) return state.edibleYields;
  const next = { ...state.edibleYields };
  delete next[lineRef];
  return next;
}

/**
 * Cooking adjustments bind the resolved source mass. Any mass-source or
 * identity change for a line invalidates both its numeric adjustment and its
 * unresolved-retention limitation, so both are removed together.
 */
function clearedCookingAdjustments(
  state: Phase4State,
  lineRef: string,
): {
  readonly cookingAdjustments?: Readonly<Record<string, CookingAdjustmentChoice>>;
  readonly cookingAdjustmentIssues?: Readonly<Record<string, CookingAdjustmentIssueChoice>>;
} {
  const out: {
    cookingAdjustments?: Readonly<Record<string, CookingAdjustmentChoice>>;
    cookingAdjustmentIssues?: Readonly<Record<string, CookingAdjustmentIssueChoice>>;
  } = {};
  if (state.cookingAdjustments?.[lineRef] !== undefined) {
    const next = { ...state.cookingAdjustments };
    delete next[lineRef];
    out.cookingAdjustments = next;
  }
  if (state.cookingAdjustmentIssues?.[lineRef] !== undefined) {
    const next = { ...state.cookingAdjustmentIssues };
    delete next[lineRef];
    out.cookingAdjustmentIssues = next;
  }
  return out;
}

function filterLineChoices<T>(
  state: Phase4State,
  record: Readonly<Record<string, T>> | undefined,
): Readonly<Record<string, T>> {
  if (record === undefined) return Object.freeze({});
  const allowed = new Set(state.rows.map((row) => row.line_ref));
  const next: Record<string, T> = {};
  for (const [lineRef, value] of Object.entries(record)) {
    if (allowed.has(lineRef)) next[lineRef] = value;
  }
  return Object.freeze(next);
}

function isValidBaseServings(value: unknown): value is number {
  return isValidStrictServingCount(value);
}

export function phase4Reducer(state: Phase4State, action: Phase4Action): Phase4State {
  switch (action.type) {
    case 'initialize': {
      // Re-initialization is a no-op ONLY when both the recipe identity AND the
      // authoritative session identity are unchanged. If the session authority
      // changes while the recipe key stays identical, every selection and the
      // preview are invalidated.
      if (
        state.recipeKey === action.recipeKey &&
        state.sessionIdentity === action.sessionIdentity
      ) {
        return state;
      }
      const baseServings = isValidBaseServings(action.baseServings) ? action.baseServings : 1;
      return {
        ...INITIAL_PHASE4_STATE,
        status: 'ready',
        recipeKey: action.recipeKey,
        sessionIdentity: action.sessionIdentity,
        baseServings,
        selectedServings: baseServings,
        rows: action.rows,
        operationSeq: state.operationSeq + 1,
      };
    }

    case 'reset': {
      return {
        ...INITIAL_PHASE4_STATE,
        operationSeq: state.operationSeq + 1,
      };
    }

    case 'hydrate': {
      // Reconstruct the working review from a saved Advanced result for an
      // unchanged recipe. This is NOT a user edit: the working state is not
      // marked dirty, and no preview is invalidated (none exists yet).
      if (state.recipeKey === null) return state;
      return {
        ...state,
        matches: action.matches,
        portions: action.portions,
        countPortions: action.countPortions,
        userMasses: action.userMasses,
        householdPortions: action.householdPortions,
        // Hydration restores only estimates re-bound to the current authored
        // line and authenticated USDA identity. Older schemas carry none.
        aiEstimates: action.aiEstimates ?? {},
        edibleYields: action.edibleYields ?? {},
        cookingAdjustments: filterLineChoices(state, action.cookingAdjustments),
        cookingAdjustmentIssues: filterLineChoices(state, action.cookingAdjustmentIssues),
        aiNutrition: action.aiNutrition,
        failure: null,
      };
    }

    case 'select_match': {
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      const matches = { ...state.matches, [action.lineRef]: action.choice };
      const portions = { ...state.portions };
      delete portions[action.lineRef];
      const countPortions = { ...state.countPortions };
      delete countPortions[action.lineRef];
      const userMasses = { ...state.userMasses };
      delete userMasses[action.lineRef];
      const householdPortions = { ...state.householdPortions };
      delete householdPortions[action.lineRef];
      const next: Phase4State = {
        ...state,
        matches,
        portions,
        countPortions,
        userMasses,
        householdPortions,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'select_portion': {
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      const portions = { ...state.portions, [action.lineRef]: action.choice };
      // Mass sources are mutually exclusive.
      const countPortions = { ...state.countPortions };
      delete countPortions[action.lineRef];
      const userMasses = { ...state.userMasses };
      delete userMasses[action.lineRef];
      const householdPortions = { ...state.householdPortions };
      delete householdPortions[action.lineRef];
      // A user-explicit mass source ALWAYS removes any AI estimate (AI-3): the
      // estimate is the lowest mass authority and never coexists with one.
      const aiEstimates = { ...state.aiEstimates };
      delete aiEstimates[action.lineRef];
      const next: Phase4State = {
        ...state,
        portions,
        countPortions,
        userMasses,
        householdPortions,
        aiEstimates,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'clear_portion': {
      if (!(action.lineRef in state.portions)) return state;
      const portions = { ...state.portions };
      delete portions[action.lineRef];
      const next: Phase4State = {
        ...state,
        portions,
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'select_count_portion': {
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      const countPortions = { ...state.countPortions, [action.lineRef]: action.choice };
      // Mass sources are mutually exclusive.
      const portions = { ...state.portions };
      delete portions[action.lineRef];
      const userMasses = { ...state.userMasses };
      delete userMasses[action.lineRef];
      const householdPortions = { ...state.householdPortions };
      delete householdPortions[action.lineRef];
      // A user-explicit mass source ALWAYS removes any AI estimate (AI-3): the
      // estimate is the lowest mass authority and never coexists with one.
      const aiEstimates = { ...state.aiEstimates };
      delete aiEstimates[action.lineRef];
      const next: Phase4State = {
        ...state,
        countPortions,
        portions,
        userMasses,
        householdPortions,
        aiEstimates,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'clear_count_portion': {
      if (!(action.lineRef in state.countPortions)) return state;
      const countPortions = { ...state.countPortions };
      delete countPortions[action.lineRef];
      const next: Phase4State = {
        ...state,
        countPortions,
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'select_user_mass': {
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      const userMasses = { ...state.userMasses, [action.lineRef]: action.choice };
      // Mutually exclusive with the other mass sources.
      const portions = { ...state.portions };
      delete portions[action.lineRef];
      const countPortions = { ...state.countPortions };
      delete countPortions[action.lineRef];
      const householdPortions = { ...state.householdPortions };
      delete householdPortions[action.lineRef];
      // A user-explicit mass source ALWAYS removes any AI estimate (AI-3): the
      // estimate is the lowest mass authority and never coexists with one.
      const aiEstimates = { ...state.aiEstimates };
      delete aiEstimates[action.lineRef];
      const next: Phase4State = {
        ...state,
        userMasses,
        portions,
        countPortions,
        householdPortions,
        aiEstimates,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'select_household_portion': {
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      const householdPortions = { ...state.householdPortions, [action.lineRef]: action.choice };
      // Mass sources are mutually exclusive: a verified household portion only
      // applies when no higher-authority stored source is active.
      const portions = { ...state.portions };
      delete portions[action.lineRef];
      const countPortions = { ...state.countPortions };
      delete countPortions[action.lineRef];
      const userMasses = { ...state.userMasses };
      delete userMasses[action.lineRef];
      // A user-explicit mass source ALWAYS removes any AI estimate (AI-3): the
      // estimate is the lowest mass authority and never coexists with one.
      const aiEstimates = { ...state.aiEstimates };
      delete aiEstimates[action.lineRef];
      const next: Phase4State = {
        ...state,
        householdPortions,
        portions,
        countPortions,
        userMasses,
        aiEstimates,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'select_ai_estimate': {
      // AI-3: a BOUNDED AI MASS ESTIMATE is the LOWEST mass authority. It is
      // written ONLY when the user explicitly accepts an offer, and it clears
      // every other stored mass source for the line (mutual exclusivity).
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      // AI-3 REFUSES to overwrite a stronger mass source. A bounded estimate
      // is the LOWEST authority, so silently deleting a user's explicit mass
      // (or an authenticated USDA portion) would be a user-authority
      // violation. The estimate is simply not written and the state is
      // returned untouched -- `operationSeq` does not even move, so an
      // accepted estimate is never able to invalidate an in-flight result.
      if (
        state.userMasses[action.lineRef] !== undefined ||
        state.portions[action.lineRef] !== undefined ||
        state.countPortions[action.lineRef] !== undefined ||
        state.householdPortions[action.lineRef] !== undefined ||
        state.edibleYields?.[action.lineRef] !== undefined
      ) {
        return state;
      }
      const aiEstimates = { ...state.aiEstimates, [action.lineRef]: action.choice };
      const next: Phase4State = {
        ...state,
        aiEstimates,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'clear_ai_estimate': {
      if (state.aiEstimates?.[action.lineRef] === undefined) return state;
      const aiEstimates = { ...state.aiEstimates };
      delete aiEstimates[action.lineRef];
      const next: Phase4State = {
        ...state,
        aiEstimates,
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'set_cooking_adjustments': {
      if (state.recipeKey === null) return state;
      const nextIssues = filterLineChoices(
        state,
        action.cookingAdjustmentIssues ?? state.cookingAdjustmentIssues,
      );
      const adjustmentDraft: Record<string, CookingAdjustmentChoice> = {
        ...filterLineChoices(state, action.cookingAdjustments),
      };
      // A line cannot carry both a numeric adjustment and an unresolved issue.
      for (const lineRef of Object.keys(nextIssues)) delete adjustmentDraft[lineRef];
      const next: Phase4State = {
        ...state,
        cookingAdjustments: Object.freeze(adjustmentDraft),
        cookingAdjustmentIssues: nextIssues,
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'clear_cooking_adjustment': {
      if (
        state.cookingAdjustments?.[action.lineRef] === undefined &&
        state.cookingAdjustmentIssues?.[action.lineRef] === undefined
      ) {
        return state;
      }
      const next: Phase4State = {
        ...state,
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'set_edible_yield': {
      if (state.recipeKey === null) return state;
      if (!state.rows.some((row) => row.line_ref === action.lineRef)) return state;
      const existing = state.edibleYields?.[action.lineRef];
      // Replacing the SAME assumption is idempotent; a different one replaces it
      // rather than stacking (one yield per line, never applied twice).
      const choice = action.choice;
      if (!Number.isFinite(choice.yield_percent) || choice.yield_percent <= 0 || choice.yield_percent >= 100) return state;
      if (!Number.isFinite(choice.purchased_grams) || choice.purchased_grams <= 0) return state;
      if (!Number.isFinite(choice.edible_grams) || choice.edible_grams <= 0) return state;
      if (Math.abs(choice.purchased_grams * (choice.yield_percent / 100) - choice.edible_grams) > 1e-6) return state;
      if (existing?.selection.selection_digest === choice.selection.selection_digest) return state;
      const next: Phase4State = {
        ...state,
        edibleYields: { ...state.edibleYields, [action.lineRef]: choice },
        ...clearedCookingAdjustments(state, action.lineRef),
        // The yield transforms direct mass; every other mass source for the
        // line is mutually exclusive with it.
        portions: withoutKey(state.portions, action.lineRef),
        countPortions: withoutKey(state.countPortions, action.lineRef),
        userMasses: withoutKey(state.userMasses, action.lineRef),
        householdPortions: withoutKey(state.householdPortions, action.lineRef),
        aiEstimates: withoutKey(state.aiEstimates ?? {}, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'clear_edible_yield': {
      if (state.edibleYields?.[action.lineRef] === undefined) return state;
      const next: Phase4State = {
        ...state,
        edibleYields: withoutEdibleYield(state, action.lineRef),
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'accept_ai_nutrition': {
      if (state.recipeKey !== action.recipeKey || action.servings !== state.baseServings) return state;
      const allowed = new Set(state.rows.map((row) => row.line_ref));
      if (action.contributions.some((entry) => !allowed.has(entry.line_ref))) return state;
      if (action.supplements?.some((entry) => !allowed.has(entry.line_ref))) return state;
      const sameReview = state.aiNutrition?.recipe_key === action.recipeKey &&
        state.aiNutrition?.servings === action.servings;
      // An EMPTY supplement list is the same fact as no supplements. Keeping it
      // as a present field made Apply reject a valid review as stale.
      const requestedSupplements = action.supplements !== undefined
        ? action.supplements
        : sameReview
          ? state.aiNutrition?.supplements
          : undefined;
      const supplements = requestedSupplements !== undefined && requestedSupplements.length > 0
        ? requestedSupplements
        : undefined;
      return withPreviewStale({
        ...state,
        aiNutrition: {
          recipe_key: action.recipeKey,
          servings: action.servings,
          contributions: action.contributions,
          ...(supplements !== undefined ? { supplements } : {}),
        },
      });
    }

    case 'clear_ai_nutrition':
      return state.aiNutrition ? withPreviewStale({ ...state, aiNutrition: undefined }) : state;

    case 'clear_household_portion': {
      if (!(action.lineRef in state.householdPortions)) return state;
      const householdPortions = { ...state.householdPortions };
      delete householdPortions[action.lineRef];
      const next: Phase4State = {
        ...state,
        householdPortions,
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'clear_user_mass': {
      if (!(action.lineRef in state.userMasses)) return state;
      const userMasses = { ...state.userMasses };
      delete userMasses[action.lineRef];
      const next: Phase4State = {
        ...state,
        userMasses,
        ...clearedCookingAdjustments(state, action.lineRef),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      return withPreviewStale(next);
    }

    case 'set_basis': {
      if (state.basis === action.basis) return state;
      // Display-only: never reruns matching and never mutates the total baseline.
      return { ...state, basis: action.basis };
    }

    case 'set_servings': {
      if (!isValidStrictServingCount(action.value)) {
        // Keep the last valid view; surface bounded feedback only.
        return { ...state, failure: phase4Failure('invalid_servings') };
      }
      if (state.selectedServings === action.value) return state;
      // Display-only: derived from the immutable total baseline.
      return { ...state, selectedServings: action.value, failure: null };
    }

    case 'apply_analysis': {
      if (state.recipeKey === null) return state;
      const nextUserMasses = action.userMasses ?? Object.freeze({});
      const nextAiEstimates = action.aiEstimates ?? state.aiEstimates;
      const nextEdibleYields = action.edibleYields ?? {};
      // Any mass-affecting choice change invalidates a line's prior cooking
      // adjustment/issue because it is bound to the resolved source mass.
      const changedLines = new Set<string>();
      const noteChanges = <T,>(
        previous: Readonly<Record<string, T>> | undefined,
        nextMap: Readonly<Record<string, T>> | undefined,
      ): void => {
        const keys = new Set([...Object.keys(previous ?? {}), ...Object.keys(nextMap ?? {})]);
        for (const lineRef of keys) {
          if (JSON.stringify(previous?.[lineRef] ?? null) !== JSON.stringify(nextMap?.[lineRef] ?? null)) {
            changedLines.add(lineRef);
          }
        }
      };
      noteChanges(state.matches, action.matches);
      noteChanges(state.portions, action.portions);
      noteChanges(state.countPortions, action.countPortions);
      noteChanges(state.householdPortions, action.householdPortions);
      noteChanges(state.userMasses, nextUserMasses);
      noteChanges(state.aiEstimates, nextAiEstimates);
      noteChanges(state.edibleYields, nextEdibleYields);
      const draftAdjustments: Record<string, CookingAdjustmentChoice> = {
        ...filterLineChoices(
          state,
          action.cookingAdjustments ?? state.cookingAdjustments,
        ),
      };
      const draftIssues: Record<string, CookingAdjustmentIssueChoice> = {
        ...filterLineChoices(
          state,
          action.cookingAdjustmentIssues ?? state.cookingAdjustmentIssues,
        ),
      };
      for (const lineRef of changedLines) {
        delete draftAdjustments[lineRef];
        delete draftIssues[lineRef];
      }
      const next: Phase4State = {
        ...state,
        matches: action.matches,
        portions: action.portions,
        countPortions: action.countPortions,
        householdPortions: action.householdPortions,
        // A plain analyzer run clears user masses; a Re-analyze that preserves
        // reviewed user-entered weights carries them through explicitly.
        userMasses: nextUserMasses,
        aiEstimates: nextAiEstimates,
        edibleYields: nextEdibleYields,
        cookingAdjustments: Object.freeze(draftAdjustments),
        cookingAdjustmentIssues: Object.freeze(draftIssues),
        failure: null,
        operationSeq: state.operationSeq + 1,
      };
      if (action.preview) {
        return {
          ...next,
          status: 'preview_current',
          preview: action.preview,
          previewKey: state.recipeKey,
        };
      }
      return { ...next, status: 'ready' };
    }

    case 'preview_succeeded': {
      if (action.seq !== state.operationSeq) return state;
      if (action.recipeKey !== state.recipeKey) return state;
      return {
        ...state,
        status: 'preview_current',
        preview: action.preview,
        previewKey: action.recipeKey,
        failure: null,
      };
    }

    case 'preview_failed': {
      if (action.seq !== state.operationSeq) return state;
      return { ...state, status: 'ready', failure: action.failure };
    }

    case 'dismiss_failure': {
      if (state.failure === null) return state;
      return { ...state, failure: null };
    }

    default:
      return state;
  }
}

/** True when the current preview is bound to the current recipe/inputs. */
export function isPreviewCurrent(state: Phase4State): boolean {
  return (
    state.status === 'preview_current' &&
    state.preview !== null &&
    state.previewKey !== null &&
    state.previewKey === state.recipeKey
  );
}

export type {
  Phase4Action,
  Phase4State,
  Phase4Row,
  MatchChoice,
  PortionChoice,
  CountPortionChoice,
  BasisMode,
};
