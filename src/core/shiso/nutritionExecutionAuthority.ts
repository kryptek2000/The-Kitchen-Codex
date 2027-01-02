/**
 * TKC-NSR-01-F3 — positive application-owned nutrition execution authority.
 *
 * A provider's tool request, prose, task classification, arguments, pending
 * history or standing save permission can never establish authority. Every
 * SHISO turn must be handed an authority record created by the application
 * from one of:
 *
 *   - a trusted current user-requested nutrition operation;
 *   - an explicit application-owned nutrition action (Resume / task action);
 *   - a validated pending-task resumption bound to the live context.
 *
 * The record is bound to the conversation, Vault, recipe, review revision and
 * a bounded operation scope set. Nutrition execution tools default-deny unless
 * the live boundary context presents a matching record that covers the tool.
 */
import type { ShisoNutritionTaskLiveContext } from './nutritionTaskContinuity';

export type ShisoNutritionOperationScope =
  | 'read'
  | 'analyze'
  | 'investigate'
  | 'source'
  | 'correct'
  | 'cooking'
  | 'complete'
  | 'apply'
  | 'save';

export type ShisoNutritionExecutionSource =
  | 'user_nutrition_request'
  | 'application_nutrition_action'
  | 'resume_nutrition_task';

export const SHISO_NUTRITION_READ_SCOPES: readonly ShisoNutritionOperationScope[] = Object.freeze([
  'read',
]);

export const SHISO_NUTRITION_APPLY_SCOPES: readonly ShisoNutritionOperationScope[] = Object.freeze([
  'read',
  'apply',
  'save',
]);

export const SHISO_NUTRITION_CORRECT_SCOPES: readonly ShisoNutritionOperationScope[] = Object.freeze([
  'read',
  'correct',
]);

export const SHISO_NUTRITION_FULL_TASK_SCOPES: readonly ShisoNutritionOperationScope[] = Object.freeze([
  'read',
  'analyze',
  'investigate',
  'source',
  'correct',
  'cooking',
  'complete',
  'apply',
  'save',
]);

export interface ShisoNutritionExecutionAuthority extends ShisoNutritionTaskLiveContext {
  readonly authorityId: string;
  readonly source: ShisoNutritionExecutionSource;
  readonly turnId: string;
  readonly scopes: readonly ShisoNutritionOperationScope[];
}

export interface ShisoNutritionExecutionAuthorityInput {
  readonly authorityId: string;
  readonly source: ShisoNutritionExecutionSource;
  readonly turnId: string;
  readonly live: ShisoNutritionTaskLiveContext;
  readonly scopes: readonly ShisoNutritionOperationScope[];
}

export function createNutritionExecutionAuthority(
  input: ShisoNutritionExecutionAuthorityInput,
): ShisoNutritionExecutionAuthority {
  const scopes = Object.freeze([...new Set(input.scopes)]);
  return Object.freeze({
    ...input.live,
    authorityId: input.authorityId,
    source: input.source,
    turnId: input.turnId,
    scopes,
  });
}

export function authorityCoversNutritionScopes(
  authority: ShisoNutritionExecutionAuthority | null | undefined,
  requiredAnyOf: readonly ShisoNutritionOperationScope[],
): boolean {
  if (authority === null || authority === undefined) return false;
  return requiredAnyOf.some((scope) => authority.scopes.includes(scope));
}

/**
 * Immutable task identity that must still match live state while the turn is
 * active. Recipe edits/review calculations inside the authorized turn may
 * advance revision-bound fields, which remain protected by the existing tool
 * revision/conflict checks.
 */
export function sameNutritionExecutionIdentity(
  authority: ShisoNutritionExecutionAuthority,
  live: ShisoNutritionTaskLiveContext,
): boolean {
  return authority.conversationKey === live.conversationKey
    && authority.conversationGeneration === live.conversationGeneration
    && authority.vaultId === live.vaultId
    && authority.vaultScope === live.vaultScope
    && authority.vaultLifecycle === live.vaultLifecycle
    && authority.recipeIdentity === live.recipeIdentity;
}

export function sameNutritionExecutionRevision(
  authority: ShisoNutritionExecutionAuthority,
  live: ShisoNutritionTaskLiveContext,
): boolean {
  return sameNutritionExecutionIdentity(authority, live)
    && authority.reviewIdentity === live.reviewIdentity
    && authority.reviewRevision === live.reviewRevision
    && authority.cardReviewRevision === live.cardReviewRevision
    && authority.recipeDigest === live.recipeDigest
    && authority.savedNutritionFingerprint === live.savedNutritionFingerprint
    && authority.workingRecipeRevision === live.workingRecipeRevision;
}

/**
 * Returns the bounded scope alternatives that can authorize a tool, or null
 * when the tool is not a nutrition execution entry point. Pure read-only
 * nutrition review questions remain available without mutation authority;
 * every state-changing, investigation-for-completion, source selection,
 * correction, cooking, completion, Apply and nutrition-bearing Save path must
 * be positively authorized.
 */
export function requiredNutritionExecutionScopes(
  tool: string,
  _context?: {
    readonly nutrition?: { readonly workingCopyApplied?: boolean } | null;
    readonly applicationOrdinarySaveAuthorized?: boolean;
  },
): readonly ShisoNutritionOperationScope[] | null {
  switch (tool) {
    case 'get_nutrition_review':
      return null;
    case 'run_nutrition_analysis':
      return ['analyze', 'complete'];
    case 'investigate_unresolved_ingredients':
    case 'investigate_ingredient_amount':
    case 'get_branded_evidence':
    case 'search_usda_foods':
    case 'inspect_usda_food':
    case 'load_usda_catalog':
      return ['investigate', 'complete'];
    case 'select_usda_nutrition_source':
      return ['source', 'complete'];
    case 'correct_nutrition_ingredient':
    case 'apply_nutrition_corrections':
      return ['correct', 'complete', 'apply'];
    case 'set_cooking_adjustment':
      return ['cooking', 'complete'];
    case 'complete_nutrition':
      return ['complete'];
    case 'apply_nutrition_review':
      return ['apply', 'complete'];
    case 'save_working_recipe':
      // Independently authorized ordinary recipe saves remain on the existing
      // application save-authorization boundary. When no nutrition review/working
      // state is present this is an ordinary recipe Save and the established
      // save-authorization port owns the refusal. Every nutrition-bearing Save
      // request must present nutrition save authority, so a general Save tool
      // can never become an alternate route for an unauthorized nutrition
      // mutation.
      if (_context?.applicationOrdinarySaveAuthorized === true) return null;
      if (_context?.nutrition === null || _context?.nutrition === undefined) return null;
      return ['save', 'complete', 'apply'];
    default:
      return null;
  }
}

/**
 * True for tools that can advance the working recipe/review revision. Used to
 * relax pre-operation revision comparison only after the application's own
 * authorized tool has actually advanced the task state.
 */
export function isNutritionExecutionStateChangingTool(tool: string): boolean {
  return tool === 'run_nutrition_analysis'
    || tool === 'select_usda_nutrition_source'
    || tool === 'set_cooking_adjustment'
    || tool === 'correct_nutrition_ingredient'
    || tool === 'apply_nutrition_corrections'
    || tool === 'complete_nutrition'
    || tool === 'apply_nutrition_review'
    || tool === 'save_working_recipe';
}
