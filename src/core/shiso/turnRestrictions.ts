/**
 * The Kitchen Codex — SHISO current-turn operation restrictions.
 *
 * PURE, offline, deterministic. One interpretation of the CURRENT user
 * instruction, derived from the raw user message before any model work. The
 * model never sees or supplies this verdict. Standing grants remain intact for
 * subsequent turns; this only restricts what the CURRENT turn may do.
 *
 * The distinct operations are:
 *   - read-only analysis / culinary reasoning (no review/recipe/persistence change)
 *   - working-review modification (`set_cooking_adjustment`, source selection,
 *     review analysis/completion)
 *   - recipe mutation / Apply (`apply_nutrition_review`, recipe edits)
 *   - Save (persistence through the existing Save authority)
 *   - Vault reads (explicit user prohibition on accessing/searching the Vault)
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
  /** Explicitly prohibits reading/searching/inspecting the active Vault. */
  readonly prohibitVaultAccess: boolean;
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

/**
 * Explicit current-turn prohibitions on touching the recipe Vault. These are
 * intentionally tied to an access verb + Vault object so ordinary culinary
 * conversation (including "without sugar" or general comparison) is never
 * misclassified as a Vault restriction.
 */
const VAULT_PROHIBITION_PATTERNS: ReadonlyArray<RegExp> = [
  /\b(?:do not|don't|dont|never|without|no|avoid)\b[^.!?;]{0,60}\b(?:access|accessing|read|reading|use|using|open|opening|search|searching|look(?:ing)?\s+(?:at|in|into|through)|look(?:ing)?|inspect|inspecting|query|querying|browse|browsing|touch|touching|check|checking|consult|consulting|reference|referencing|retrieve|retrieving|scan|scanning|pull|pulling|load|loading|go(?:ing)?\s+into|dig(?:ging)?\s+(?:into|through))\b[^.!?;]{0,40}\b(?:my|the|your|our|any|saved)?\s*(?:vault|recipe\s+vault|vault\s+recipes?|vault\s+data|vault\s+contents?|saved\s+recipes?)\b/i,
  /\b(?:no|zero|without)\s+(?:any\s+)?(?:vault|recipe\s+vault)\s+(?:access|reads?|reading|lookups?|searches?|searching|queries?|querying|use)\b/i,
  /\b(?:no|zero)\s+(?:access|reads?|reading|lookups?|searches?|searching|queries?|querying)\s+(?:to|of|into)\s+(?:my|the|any)?\s*(?:vault|recipe\s+vault)\b/i,
  /\b(?:not|rather than|instead of)\s+(?:my|the)\s+(?:vault|recipe\s+vault)\b/i,
  /\b(?:leave|keep)\s+(?:my|the)\s+(?:vault|recipe\s+vault)\s+(?:alone|out of this|closed|untouched)\b/i,
  /\b(?:do not|don't|dont|never|without|no|avoid)\b[^.!?;]{0,60}\b(?:my|the|any)?\s*(?:vault|recipe\s+vault)\b[^.!?;]{0,30}\b(?:access|accessed|read|use|used|open|opened|search|searched|look|looked|inspect|inspected|query|queried|touch|touched|check|checked)\b/i,
  /\b(?:my|the|any)\s+(?:vault|recipe\s+vault)\b[^.!?;]{0,40}\b(?:should|must|may|can|will)?\s*(?:not|never)\s+(?:be\s+)?(?:accessed|read|used|opened|searched|inspected|queried|touched|checked)\b/i,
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
  const prohibitVaultAccess = text.length > 0 && VAULT_PROHIBITION_PATTERNS.some((pattern) => pattern.test(text));
  return Object.freeze({
    version: 'shiso_turn_restrictions_v1',
    readOnly,
    prohibitWorkingReviewMutation,
    prohibitRecipeMutation,
    prohibitApply,
    prohibitSave,
    prohibitVaultAccess,
    restricted:
      readOnly ||
      prohibitWorkingReviewMutation ||
      prohibitRecipeMutation ||
      prohibitApply ||
      prohibitSave ||
      prohibitVaultAccess,
  });
}

export type ShisoTurnRestrictionOperation =
  | 'working_review'
  | 'recipe'
  | 'apply'
  | 'save'
  | 'vault';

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
  'create_recipe_draft',
  'import_recipe',
]);

const VAULT_READ_TOOLS: ReadonlySet<string> = new Set([
  'get_vault_status',
  'get_vault_index',
  'search_vault_recipes',
  'get_vault_recipe',
  'select_vault_recipe',
  'investigate_vault_recipes',
  'inventory_vault_images',
]);

/**
 * Combines restrictions from the current user message with restrictions bound
 * to an active pending objective (for example an earlier "don't save it yet"
 * review request confirmed by a later "do it"). Every prohibition is
 * conservative and monotonic: a continuation cannot widen authority.
 */
export function mergeTurnRestrictions(
  ...items: ReadonlyArray<ShisoTurnRestrictions | null | undefined>
): ShisoTurnRestrictions {
  const present = items.filter((item): item is ShisoTurnRestrictions => item !== null && item !== undefined);
  const readOnly = present.some((item) => item.readOnly);
  const prohibitWorkingReviewMutation = present.some((item) => item.prohibitWorkingReviewMutation);
  const prohibitRecipeMutation = present.some((item) => item.prohibitRecipeMutation);
  const prohibitApply = present.some((item) => item.prohibitApply);
  const prohibitSave = present.some((item) => item.prohibitSave);
  const prohibitVaultAccess = present.some((item) => item.prohibitVaultAccess);
  return Object.freeze({
    version: 'shiso_turn_restrictions_v1',
    readOnly,
    prohibitWorkingReviewMutation,
    prohibitRecipeMutation,
    prohibitApply,
    prohibitSave,
    prohibitVaultAccess,
    restricted:
      readOnly ||
      prohibitWorkingReviewMutation ||
      prohibitRecipeMutation ||
      prohibitApply ||
      prohibitSave ||
      prohibitVaultAccess,
  });
}

/** Returns the prohibited operation class for one tool, or null when allowed. */
export function prohibitedTurnOperation(
  tool: string,
  restrictions: ShisoTurnRestrictions | undefined,
): ShisoTurnRestrictionOperation | null {
  if (restrictions === undefined) return null;
  if (restrictions.prohibitVaultAccess && VAULT_READ_TOOLS.has(tool)) return 'vault';
  if (!restrictions.restricted) return null;
  if (tool === 'save_working_recipe' && restrictions.prohibitSave) return 'save';
  if (tool === 'apply_nutrition_review' && restrictions.prohibitApply) return 'apply';
  if (RECIPE_MUTATION_TOOLS.has(tool) && restrictions.prohibitRecipeMutation) return 'recipe';
  if (REVIEW_MUTATION_TOOLS.has(tool) && restrictions.prohibitWorkingReviewMutation) return 'working_review';
  if (tool === 'apply_nutrition_review' && restrictions.prohibitRecipeMutation) return 'recipe';
  return null;
}
