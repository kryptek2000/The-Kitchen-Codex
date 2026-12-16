/**
 * The Kitchen Codex — SHISO current-turn operation restrictions.
 *
 * PURE, offline, deterministic. One interpretation of the CURRENT user
 * instruction, derived from the raw user message before any model work. The
 * model never sees or supplies this verdict. Standing grants remain intact for
 * subsequent turns; this only restricts what the CURRENT turn may do.
 *
 * The four distinct operations are:
 *   - read-only analysis / culinary reasoning (no review/recipe/persistence change)
 *   - working-review modification (`set_cooking_adjustment`, source selection,
 *     review analysis/completion)
 *   - recipe mutation / Apply (`apply_nutrition_review`, recipe edits)
 *   - Save (persistence through the existing Save authority)
 */

import { classifySaveIntent } from './saveAuthorization';

export interface ShisoTurnRestrictions {
  readonly version: 'shiso_turn_restrictions_v1';
  /** Current instruction is read-only: no review, recipe or persistence mutation. */
  readonly readOnly: boolean;
  /** Prohibits changing the active nutrition working review. */
  readonly prohibitWorkingReviewMutation: boolean;
  /** Prohibits changing the working/saved recipe (including Apply). */
  readonly prohibitRecipeMutation: boolean;
  /** Explicitly prohibits Apply; consequent Save is also blocked. */
  readonly prohibitApply: boolean;
  /** Explicitly prohibits Save/persistence. */
  readonly prohibitSave: boolean;
  /** True only if at least one restriction is active. */
  readonly restricted: boolean;
}

const READ_ONLY_PATTERNS: ReadonlyArray<RegExp> = [
  /\bread[\s-]?only\b/i,
  /\b(?:no|zero)\s+(?:changes?|modifications?|edits?|updates?|mutations?)\b(?!\s+(?:to|in)\b)/i,
  /\b(?:do not|don't|dont|never|without)\s+(?:make|perform|introduce|commit)\s+any\s+(?:changes?|modifications?|edits?|updates?|mutations?)\b/i,
  /\b(?:do not|don't|dont|never)\s+change\s+(?:anything|any\s+(?:part|aspect))\b/i,
  /\bwithout\s+(?:making\s+)?(?:any\s+)?(?:changes?|modifications?|edits?|updates?|mutations?)\b/i,
  /\bchange\s+nothing\b/i,
  /\bleave\b[^.!?;]{0,60}\bunchanged\b/i,
];

const RECIPE_MUTATION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:no|zero)\s+(?:changes?|modifications?|edits?|updates?)\s+(?:to|in)\s+(?:the\s+|my\s+|this\s+)?recipe\b/i,
  /\b(?:do not|don't|dont|never)\s+(?:change|modify|edit|update|alter|touch)\s+(?:the\s+|my\s+|this\s+)?recipe\b/i,
  /\b(?:without|no)\s+(?:changing|modifying|editing|updating)\s+(?:the\s+)?recipe\b/i,
  /\bno\s+recipe\s+(?:changes?|modifications?|edits?|updates?)\b/i,
];

const REVIEW_MUTATION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:no|zero)\s+(?:changes?|modifications?|edits?|updates?)\s+(?:to|in)\s+(?:the\s+)?(?:nutrition\s+)?review\b/i,
  /\b(?:do not|don't|dont|never)\s+(?:change|modify|edit|update|alter)\s+(?:the\s+)?(?:nutrition\s+)?review\b/i,
  /\b(?:without|no)\s+(?:changing|modifying|editing)\s+(?:the\s+)?(?:nutrition\s+)?review\b/i,
];

const APPLY_PROHIBITION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:do not|don't|dont|never|without|no)\s+(?:apply|applying|application)\b/i,
  /\b(?:do not|don't|dont|never)\s+apply\s+(?:any\s+)?(?:changes?|edits?|updates?|it|this|them)\b/i,
  /\b(?:do not|don't|dont|never)\s+(?:save|saving)\s+(?:or|nor)\s+(?:apply|applying)\b/i,
  /\bno\s+apply\b/i,
];

const SAVE_PROHIBITION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:do not|don't|dont|never|without|no)\s+(?:save|saving)\b/i,
  /\b(?:do not|don't|dont|never)\s+(?:apply\s+or\s+)?save\b/i,
];

export function classifyTurnRestrictions(message: string): ShisoTurnRestrictions {
  const text = typeof message === 'string'
    ? message.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
  const readOnly = text.length > 0 && READ_ONLY_PATTERNS.some((pattern) => pattern.test(text));
  const recipeMutationProhibited = text.length > 0 && RECIPE_MUTATION_PATTERNS.some((pattern) => pattern.test(text));
  const reviewMutationProhibited = text.length > 0 && REVIEW_MUTATION_PATTERNS.some((pattern) => pattern.test(text));
  const applyProhibited = text.length > 0 && APPLY_PROHIBITION_PATTERNS.some((pattern) => pattern.test(text));
  const saveNegated = text.length > 0 && classifySaveIntent(text).reason === 'save_negated';
  const saveProhibited = text.length > 0 && (
    saveNegated ||
    SAVE_PROHIBITION_PATTERNS.some((pattern) => pattern.test(text)) ||
    readOnly ||
    recipeMutationProhibited
  );
  const prohibitWorkingReviewMutation = readOnly || reviewMutationProhibited;
  const prohibitRecipeMutation = readOnly || recipeMutationProhibited;
  const prohibitApply = readOnly || recipeMutationProhibited || applyProhibited;
  const prohibitSave = readOnly || recipeMutationProhibited || applyProhibited || saveProhibited;
  return Object.freeze({
    version: 'shiso_turn_restrictions_v1',
    readOnly,
    prohibitWorkingReviewMutation,
    prohibitRecipeMutation,
    prohibitApply,
    prohibitSave,
    restricted:
      readOnly ||
      prohibitWorkingReviewMutation ||
      prohibitRecipeMutation ||
      prohibitApply ||
      prohibitSave,
  });
}

export type ShisoTurnRestrictionOperation =
  | 'working_review'
  | 'recipe'
  | 'apply'
  | 'save';

const REVIEW_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'select_usda_nutrition_source',
  'set_cooking_adjustment',
  'run_nutrition_analysis',
  'complete_nutrition',
  'correct_nutrition_ingredient',
  'apply_nutrition_corrections',
]);

const RECIPE_MUTATION_TOOLS: ReadonlySet<string> = new Set([
  'apply_ingredient_edits',
  'scale_recipe',
  'correct_nutrition_ingredient',
  'apply_nutrition_corrections',
  'apply_nutrition_review',
]);

/** Returns the prohibited operation class for one tool, or null when allowed. */
export function prohibitedTurnOperation(
  tool: string,
  restrictions: ShisoTurnRestrictions | undefined,
): ShisoTurnRestrictionOperation | null {
  if (restrictions === undefined || !restrictions.restricted) return null;
  if (tool === 'save_working_recipe' && restrictions.prohibitSave) return 'save';
  if (tool === 'apply_nutrition_review' && restrictions.prohibitApply) return 'apply';
  if (RECIPE_MUTATION_TOOLS.has(tool) && restrictions.prohibitRecipeMutation) return 'recipe';
  if (REVIEW_MUTATION_TOOLS.has(tool) && restrictions.prohibitWorkingReviewMutation) return 'working_review';
  if (tool === 'apply_nutrition_review' && restrictions.prohibitRecipeMutation) return 'recipe';
  return null;
}
