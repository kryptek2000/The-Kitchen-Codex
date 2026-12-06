/**
 * The Kitchen Codex — authorized nutritional ingredient-line corrections.
 *
 * NUT-AUTH-02 deliberately authorized a standing nutrition save only when the
 * reviewed working recipe differed from the saved base in nutrition alone, with
 * one narrow exception already recognized by `validateNutritionWriteAuthority`:
 * ingredient changes explicitly listed in
 * `authorized_ingredient_line_refs`. Production supplied zero refs because no
 * trusted nutrition-specific correction operation existed.
 *
 * This module is that missing OPERATION-SCOPE VALIDATOR. It proves that a
 * proposed set of corrections:
 *
 *   - refers to exact, existing ingredient line identities;
 *   - matches the exact authored before/after text;
 *   - has no duplicate line refs or unrelated working-copy changes;
 *   - changes ingredients only (never title, instructions, tags, images,
 *     nutrition, notes or recipe identity);
 *   - covers every ingredient line that actually changed.
 *
 * It is PURE. It never rewrites a recipe, writes a Vault, or authenticates a
 * model response. A caller must still pass the returned refs into
 * `createNutritionWriteAuthority` / `validateNutritionWriteAuthority`, which
 * independently bind the recipe identity, saved snapshot, nutrition fingerprint
 * and Vault scope.
 */

import { adaptRecipe } from '../nutritionV2/phase4/adapt';
import { recipeIdentityOf } from './saveAuthorization';
import {
  classifyNutritionWorkingCopy,
  semanticRecipeDigest,
  type NutritionWorkingCopyDifference,
} from './nutritionWriteAuthority';
import { nutritionAuthorityTextDigest } from './nutritionAuthority';
import type { ObsidianRecipe } from '../../types';

export const NUTRITION_INGREDIENT_CORRECTION_VERSION = 1 as const;
export const MAX_NUTRITION_INGREDIENT_CORRECTIONS = 60;

export interface NutritionIngredientCorrection {
  readonly line_ref: string;
  /** Exact authored text the correction starts from. */
  readonly before_text: string;
  /** Exact replacement text the reviewed working recipe contains. */
  readonly after_text: string;
}

export type NutritionIngredientCorrectionFailure =
  | 'invalid_request'
  | 'stale_recipe'
  | 'duplicate_line'
  | 'unknown_line'
  | 'stale_before_text'
  | 'mismatched_after_text'
  | 'unrelated_change'
  | 'no_corrections';

export interface NutritionIngredientCorrectionValidation {
  readonly ok: true;
  readonly lineRefs: readonly string[];
  readonly difference: NutritionWorkingCopyDifference;
}

export interface NutritionIngredientCorrectionRejection {
  readonly ok: false;
  readonly reason: NutritionIngredientCorrectionFailure;
}

export type NutritionIngredientCorrectionResult =
  | NutritionIngredientCorrectionValidation
  | NutritionIngredientCorrectionRejection;

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) return null;
  return trimmed;
}

/**
 * Validates exact ingredient-line corrections against the saved base and the
 * reviewed working recipe.
 *
 * `corrections` is application-owned operation context, never raw model output.
 * An absent/empty list is a valid no-op request that authorizes nothing.
 */
export function validateNutritionIngredientCorrections(input: {
  readonly base: ObsidianRecipe;
  readonly working: ObsidianRecipe;
  readonly corrections: ReadonlyArray<NutritionIngredientCorrection>;
}): NutritionIngredientCorrectionResult {
  if (!Array.isArray(input.corrections)) return { ok: false, reason: 'invalid_request' };
  if (input.corrections.length === 0) return { ok: false, reason: 'no_corrections' };
  if (input.corrections.length > MAX_NUTRITION_INGREDIENT_CORRECTIONS) {
    return { ok: false, reason: 'invalid_request' };
  }
  const baseIdentity = recipeIdentityOf(input.base);
  if (baseIdentity.length === 0 || recipeIdentityOf(input.working) !== baseIdentity) {
    return { ok: false, reason: 'stale_recipe' };
  }

  const baseAdapted = adaptRecipe(input.base);
  const workingAdapted = adaptRecipe(input.working);
  if (!baseAdapted.ok || !workingAdapted.ok) return { ok: false, reason: 'invalid_request' };
  const workingByRef = new Map(workingAdapted.recipe.adapted.map((entry) => [entry.line_ref, entry]));

  const seen = new Set<string>();
  const refs: string[] = [];
  for (const correction of input.corrections) {
    if (correction === null || typeof correction !== 'object' || Array.isArray(correction)) {
      return { ok: false, reason: 'invalid_request' };
    }
    const lineRef = boundedText(correction.line_ref, 200);
    const before = boundedText(correction.before_text, 1000);
    const after = boundedText(correction.after_text, 1000);
    if (lineRef === null || before === null || after === null) {
      return { ok: false, reason: 'invalid_request' };
    }
    if (seen.has(lineRef)) return { ok: false, reason: 'duplicate_line' };
    seen.add(lineRef);
    // Ingredient line refs are content-derived, so a corrected line has a
    // different ref in the base recipe. The correction refers to the REVIEWED
    // (working) ref; the matching base identity is the same ingredient index.
    const workingEntry = workingByRef.get(lineRef);
    if (workingEntry === undefined) return { ok: false, reason: 'unknown_line' };
    const workingIndex = workingAdapted.recipe.adapted.findIndex((entry) => entry.line_ref === lineRef);
    const baseEntry = workingIndex >= 0 ? baseAdapted.recipe.adapted[workingIndex] : undefined;
    if (baseEntry === undefined) return { ok: false, reason: 'unknown_line' };
    if (baseEntry.ingredient.original.trim() !== before) {
      return { ok: false, reason: 'stale_before_text' };
    }
    if (workingEntry.ingredient.original.trim() !== after) {
      return { ok: false, reason: 'mismatched_after_text' };
    }
    refs.push(lineRef);
  }

  const difference = classifyNutritionWorkingCopy(input.base, input.working);
  if (difference.kind !== 'mixed'
    || difference.unverifiableIngredients
    || difference.changedFields.length !== 1
    || difference.changedFields[0] !== 'ingredients') {
    return { ok: false, reason: 'unrelated_change' };
  }
  if (difference.changedIngredientLineRefs.length !== refs.length
    || !difference.changedIngredientLineRefs.every((ref) => seen.has(ref))) {
    return { ok: false, reason: 'unrelated_change' };
  }

  return {
    ok: true,
    lineRefs: Object.freeze([...refs]),
    difference,
  };
}

/**
 * Returns the exact authorized refs when a correction set is valid, or an empty
 * list. This is the ONLY shape the App should pass to
 * `createNutritionWriteAuthority`; a failed correction never authorizes a
 * mixed working-copy save.
 */
export function authorizedNutritionIngredientLineRefs(input: {
  readonly base: ObsidianRecipe;
  readonly working: ObsidianRecipe;
  readonly corrections: ReadonlyArray<NutritionIngredientCorrection> | undefined;
}): readonly string[] {
  if (input.corrections === undefined || input.corrections.length === 0) return [];
  const result = validateNutritionIngredientCorrections({
    base: input.base,
    working: input.working,
    corrections: input.corrections,
  });
  return result.ok ? result.lineRefs : [];
}

// ---------------------------------------------------------------------------
// NUT-INTEL-01-F1 — the immutable pre-Apply correction operation.
// ---------------------------------------------------------------------------


export const NUTRITION_INGREDIENT_CORRECTION_OPERATION_VERSION = 1 as const;

export interface NutritionIngredientCorrectionLine {
  readonly line_ref: string;
  /** Position in the SAVED base ingredient array. */
  readonly index: number;
  readonly before_text: string;
  readonly after_text: string;
}

/**
 * Application-owned, immutable snapshot of one nutrition-specific ingredient
 * correction. It is created by the trusted operation BEFORE Apply, so the Apply
 * boundary compares the applied recipe against a digest that already existed
 * instead of deriving the reviewed snapshot from the applied result.
 */
export interface NutritionIngredientCorrectionOperation {
  readonly version: typeof NUTRITION_INGREDIENT_CORRECTION_OPERATION_VERSION;
  readonly operation_id: string;
  readonly recipe_identity: string;
  readonly vault_scope: string;
  /** Saved revision the operation starts from, including its prior nutrition. */
  readonly base_recipe_digest: string;
  /** Exact reviewed (corrected, nutrition-free) snapshot digest. */
  readonly reviewed_recipe_digest: string;
  /** Frozen reviewed snapshot. It is never recomputed at Apply time. */
  readonly reviewed_recipe: ObsidianRecipe;
  readonly corrections: readonly NutritionIngredientCorrectionLine[];
  readonly created_at: string;
}

export type NutritionIngredientCorrectionOperationFailure =
  | 'invalid_input'
  | 'stale_recipe'
  | 'stale_vault'
  | 'stale_snapshot'
  | 'correction_mismatch';

export type NutritionIngredientCorrectionOperationResult =
  | { readonly ok: true; readonly operation: NutritionIngredientCorrectionOperation }
  | { readonly ok: false; readonly reason: NutritionIngredientCorrectionOperationFailure };

function deepFreezeRecipe(recipe: ObsidianRecipe): ObsidianRecipe {
  const copy: ObsidianRecipe = { ...recipe };
  if (Array.isArray(copy.ingredients)) {
    copy.ingredients = Object.freeze(copy.ingredients.map((ingredient) =>
      Object.freeze({ ...(ingredient as unknown as Record<string, unknown>) })
    )) as unknown as ObsidianRecipe['ingredients'];
  }
  if (Array.isArray(copy.instructions)) {
    copy.instructions = Object.freeze(copy.instructions.map((instruction) =>
      Object.freeze({ ...(instruction as unknown as Record<string, unknown>) })
    )) as unknown as ObsidianRecipe['instructions'];
  }
  if (copy.frontmatter !== null && typeof copy.frontmatter === 'object' && !Array.isArray(copy.frontmatter)) {
    copy.frontmatter = Object.freeze({ ...copy.frontmatter });
  }
  return Object.freeze(copy);
}

function reviewedSnapshot(recipe: ObsidianRecipe): ObsidianRecipe {
  const copy: ObsidianRecipe = { ...recipe, rawMarkdown: '' };
  delete (copy as { codexNutrition?: unknown }).codexNutrition;
  if (copy.frontmatter !== null && typeof copy.frontmatter === 'object' && !Array.isArray(copy.frontmatter)) {
    const frontmatter = { ...copy.frontmatter };
    delete frontmatter['codex_nutrition'];
    copy.frontmatter = frontmatter;
  }
  return deepFreezeRecipe(copy);
}

function validDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value);
}

/**
 * Creates the operation from an exact corrected working recipe. The pure
 * `validateNutritionIngredientCorrections` owner must first prove that the
 * working copy differs only by the listed ingredient corrections.
 */
export function createNutritionIngredientCorrectionOperation(input: {
  readonly base: ObsidianRecipe;
  readonly reviewed: ObsidianRecipe;
  readonly corrections: ReadonlyArray<NutritionIngredientCorrection>;
  readonly vaultScope: string;
  readonly operationId: string;
  readonly createdAt?: string;
}): NutritionIngredientCorrectionOperationResult {
  if (
    typeof input.vaultScope !== 'string'
    || !/^vault:[0-9a-f]{64}$/.test(input.vaultScope)
    || typeof input.operationId !== 'string'
    || input.operationId.length === 0
    || input.operationId.length > 200
  ) {
    return { ok: false, reason: 'invalid_input' };
  }
  const validated = validateNutritionIngredientCorrections({
    base: input.base,
    working: input.reviewed,
    corrections: input.corrections,
  });
  if (!validated.ok) return { ok: false, reason: 'invalid_input' };
  const identity = recipeIdentityOf(input.base);
  if (identity.length === 0 || recipeIdentityOf(input.reviewed) !== identity) {
    return { ok: false, reason: 'stale_recipe' };
  }
  const workingAdapted = adaptRecipe(input.reviewed);
  const baseAdapted = adaptRecipe(input.base);
  if (!workingAdapted.ok || !baseAdapted.ok) return { ok: false, reason: 'invalid_input' };
  const lines: NutritionIngredientCorrectionLine[] = [];
  for (const correction of input.corrections) {
    const index = workingAdapted.recipe.adapted.findIndex((entry) => entry.line_ref === correction.line_ref);
    const baseEntry = index >= 0 ? baseAdapted.recipe.adapted[index] : undefined;
    const workingEntry = index >= 0 ? workingAdapted.recipe.adapted[index] : undefined;
    if (baseEntry === undefined || workingEntry === undefined) return { ok: false, reason: 'correction_mismatch' };
    if (baseEntry.ingredient.original.trim() !== correction.before_text.trim()
      || workingEntry.ingredient.original.trim() !== correction.after_text.trim()) {
      return { ok: false, reason: 'correction_mismatch' };
    }
    lines.push(Object.freeze({
      line_ref: correction.line_ref,
      index,
      before_text: correction.before_text.trim(),
      after_text: correction.after_text.trim(),
    }));
  }
  const reviewed = reviewedSnapshot(input.reviewed);
  return {
    ok: true,
    operation: Object.freeze({
      version: NUTRITION_INGREDIENT_CORRECTION_OPERATION_VERSION,
      operation_id: input.operationId,
      recipe_identity: identity,
      vault_scope: input.vaultScope,
      base_recipe_digest: semanticRecipeDigest(input.base, { includeNutrition: true }),
      reviewed_recipe_digest: semanticRecipeDigest(reviewed, { includeNutrition: false }),
      reviewed_recipe: reviewed,
      corrections: Object.freeze(lines),
      created_at: input.createdAt ?? new Date().toISOString(),
    }),
  };
}

/**
 * Revalidates the pre-Apply operation at the Apply boundary against the live
 * saved base and working recipe. The reviewed digest MUST have been captured
 * before Apply; this function never derives it from the applied result.
 */
export function validateNutritionIngredientCorrectionOperation(input: {
  readonly operation: unknown;
  readonly base: ObsidianRecipe;
  readonly working: ObsidianRecipe;
  readonly vaultScope: string;
}): NutritionIngredientCorrectionOperationResult {
  const value = input.operation as NutritionIngredientCorrectionOperation | null;
  if (
    value === null || typeof value !== 'object'
    || value.version !== NUTRITION_INGREDIENT_CORRECTION_OPERATION_VERSION
    || typeof value.operation_id !== 'string'
    || value.operation_id.length === 0 || value.operation_id.length > 200
    || !validDigest(value.base_recipe_digest)
    || !validDigest(value.reviewed_recipe_digest)
    || !Array.isArray(value.corrections)
  ) {
    return { ok: false, reason: 'invalid_input' };
  }
  const identity = recipeIdentityOf(input.base);
  if (identity.length === 0 || value.recipe_identity !== identity || recipeIdentityOf(input.working) !== identity) {
    return { ok: false, reason: 'stale_recipe' };
  }
  if (value.vault_scope !== input.vaultScope) return { ok: false, reason: 'stale_vault' };
  if (semanticRecipeDigest(input.base, { includeNutrition: true }) !== value.base_recipe_digest) {
    return { ok: false, reason: 'stale_recipe' };
  }
  if (semanticRecipeDigest(input.working, { includeNutrition: false }) !== value.reviewed_recipe_digest) {
    return { ok: false, reason: 'stale_snapshot' };
  }
  return { ok: true, operation: value };
}

/** A stable, non-reversible evidence token for the operation's reviewed snapshot. */
export function nutritionIngredientCorrectionEvidence(operation: NutritionIngredientCorrectionOperation): string {
  return `sha256:${nutritionAuthorityTextDigest(JSON.stringify({
    operation_id: operation.operation_id,
    recipe_identity: operation.recipe_identity,
    vault_scope: operation.vault_scope,
    base_recipe_digest: operation.base_recipe_digest,
    reviewed_recipe_digest: operation.reviewed_recipe_digest,
    corrections: operation.corrections,
  }))}`;
}
