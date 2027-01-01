/**
 * TKC-NSR-01-F1 — application-owned nutrition task continuity binding.
 *
 * A pending nutrition review is not authority to resume that task from an
 * unrelated conversation turn. This module stores only the exact live context
 * the application can re-prove before a continuation:
 *
 *   - the active conversation and its generation;
 *   - the active Vault identity, scope and lifecycle;
 *   - the active recipe identity and Phase 4 recipe key;
 *   - the authenticated nutrition session and review identity/revision;
 *   - the recipe/ingredient digest and saved-nutrition fingerprint.
 *
 * The model's semantic `task_intent` is a classification hint, never authority.
 * A continuation executes only when the stored binding still equals the live
 * binding AND the application's current authorization checks pass.
 */

import type { ShisoTaskIntent } from './protocol';

export type { ShisoTaskIntent };

export interface ShisoNutritionTaskLiveContext {
  readonly conversationKey: string;
  readonly conversationGeneration: number;
  readonly vaultId: string;
  readonly vaultScope: string;
  readonly vaultLifecycle: string;
  readonly recipeIdentity: string;
  readonly recipeKey: string;
  readonly sessionIdentity: string;
  readonly reviewIdentity: string;
  readonly reviewRevision: string;
  readonly cardReviewRevision: string;
  readonly recipeDigest: string;
  readonly savedNutritionFingerprint: string;
  readonly workingRecipeRevision: string;
}

export interface ShisoNutritionTaskBinding extends ShisoNutritionTaskLiveContext {
  readonly taskId: string;
  readonly createdTurn: number;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Fail closed unless every authority-bearing identity is live and non-empty.
 * These are identifiers, never model output and never a secret.
 */
export function isUsableNutritionTaskLiveContext(
  live: ShisoNutritionTaskLiveContext | null | undefined,
): live is ShisoNutritionTaskLiveContext {
  if (live === null || live === undefined) return false;
  return nonEmpty(live.conversationKey)
    && Number.isSafeInteger(live.conversationGeneration)
    && live.conversationGeneration >= 0
    && nonEmpty(live.vaultId)
    && nonEmpty(live.vaultScope)
    && nonEmpty(live.vaultLifecycle)
    && nonEmpty(live.recipeIdentity)
    && nonEmpty(live.recipeKey)
    && nonEmpty(live.sessionIdentity)
    && nonEmpty(live.reviewIdentity)
    && nonEmpty(live.reviewRevision)
    && typeof live.cardReviewRevision === 'string'
    && nonEmpty(live.recipeDigest)
    && nonEmpty(live.savedNutritionFingerprint)
    && nonEmpty(live.workingRecipeRevision);
}

export function createNutritionTaskBinding(
  live: ShisoNutritionTaskLiveContext | null | undefined,
  taskId: string,
  createdTurn: number,
): ShisoNutritionTaskBinding | null {
  if (!isUsableNutritionTaskLiveContext(live) || !nonEmpty(taskId) || !Number.isSafeInteger(createdTurn) || createdTurn < 0) {
    return null;
  }
  return Object.freeze({
    ...live,
    taskId: taskId.trim().slice(0, 160),
    createdTurn,
  });
}

export function sameNutritionTaskBinding(
  active: ShisoNutritionTaskBinding | null | undefined,
  live: ShisoNutritionTaskLiveContext | null | undefined,
): boolean {
  if (!isUsableNutritionTaskLiveContext(active) || !isUsableNutritionTaskLiveContext(live)) return false;
  return active.conversationKey === live.conversationKey
    && active.conversationGeneration === live.conversationGeneration
    && active.vaultId === live.vaultId
    && active.vaultScope === live.vaultScope
    && active.vaultLifecycle === live.vaultLifecycle
    && active.recipeIdentity === live.recipeIdentity
    && active.recipeKey === live.recipeKey
    && active.sessionIdentity === live.sessionIdentity
    && active.reviewIdentity === live.reviewIdentity
    && active.reviewRevision === live.reviewRevision
    && active.cardReviewRevision === live.cardReviewRevision
    && active.recipeDigest === live.recipeDigest
    && active.savedNutritionFingerprint === live.savedNutritionFingerprint
    && active.workingRecipeRevision === live.workingRecipeRevision;
}

export function nutritionTaskPendingSummary(nutrition: {
  readonly available: boolean;
  readonly summary: string | null;
  readonly unresolvedCount: number;
  readonly needsAmountCount: number;
  readonly needsMatchCount: number;
  readonly unsavedWorkingReview: boolean;
}): string {
  if (!nutrition.available) return 'The active recipe has no initialized nutrition review yet.';
  const parts = [
    `${nutrition.unresolvedCount} unresolved`,
    `${nutrition.needsAmountCount} need amount`,
    `${nutrition.needsMatchCount} need match`,
    nutrition.unsavedWorkingReview ? 'unsaved working review' : 'no unsaved review',
  ];
  return `${parts.join(', ')}${nutrition.summary ? `; ${nutrition.summary}` : ''}`.slice(0, 400);
}

export const SHISO_NUTRITION_TASK_TOOLS: ReadonlyArray<string> = Object.freeze([
  'run_nutrition_analysis',
  'investigate_unresolved_ingredients',
  'complete_nutrition',
  'apply_nutrition_review',
  'save_working_recipe',
  'correct_nutrition_ingredient',
  'apply_nutrition_corrections',
  'select_usda_nutrition_source',
  'set_cooking_adjustment',
]);

export function isNutritionTaskTool(tool: string): boolean {
  return SHISO_NUTRITION_TASK_TOOLS.includes(tool);
}

/**
 * TKC-NSR-01-F2: nutrition reads, investigations and mutations that may only
 * run on a turn with application-owned current-task authority when an earlier
 * pending nutrition task is still bound. This prevents a provider
 * misclassification from migrating from the removed post-model fallback into
 * an executable tool request.
 */
export const SHISO_NUTRITION_ACCESS_TOOLS: ReadonlyArray<string> = Object.freeze([
  ...SHISO_NUTRITION_TASK_TOOLS,
  'get_nutrition_review',
  'get_branded_evidence',
  'search_usda_foods',
  'inspect_usda_food',
  'investigate_ingredient_amount',
  'load_usda_catalog',
]);

export function isNutritionAccessTool(tool: string): boolean {
  return SHISO_NUTRITION_ACCESS_TOOLS.includes(tool);
}
