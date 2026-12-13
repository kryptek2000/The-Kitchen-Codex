/**
 * The Kitchen Codex — NUT-AUTH-02 nutrition write authority.
 *
 * PURE, offline application-core module. It owns the semantic comparison
 * between a saved recipe and a desired working recipe, and the operation-scoped
 * authority that permits a standing nutrition save.
 *
 * It is NOT a writer. It never calls a Vault, provider, filesystem or React.
 * The App remains the only owner of the canonical write path.
 */

import { adaptRecipe } from '../nutritionV2/phase4/adapt';
import { serializeRecipeToObsidianMarkdown } from '../../utils/markdownParser';
import { nutritionAuthorityCanonicalStringify, nutritionAuthorityTextDigest } from './nutritionAuthority';
import type { ObsidianRecipe } from '../../types';
import { recipeIdentityOf } from './saveAuthorization';

export const NUTRITION_WRITE_AUTHORITY_VERSION = 1 as const;
export const NUTRITION_FRONTMATTER_KEY = 'codex_nutrition';
const NUTRITION_OBJECT_KEY = 'codexNutrition';
const NON_PERSISTED_KEYS = new Set(['rawMarkdown', 'fileHandle']);

export type NutritionWorkingCopyKind = 'no_changes' | 'nutrition_only' | 'mixed';

export interface NutritionWorkingCopyDifference {
  readonly kind: NutritionWorkingCopyKind;
  /** Top-level persisted fields (and `frontmatter.<key>` entries) that changed. */
  readonly changedFields: readonly string[];
  /** Line refs for changed ingredient entries, when adaptation succeeds. */
  readonly changedIngredientLineRefs: readonly string[];
  /** True when an ingredient difference exists but adaptation could not prove it. */
  readonly unverifiableIngredients: boolean;
  readonly nutritionChanged: boolean;
}

export interface NutritionWriteAuthority {
  readonly version: typeof NUTRITION_WRITE_AUTHORITY_VERSION;
  /** App-generated operation identity. Never provided by a model or provider. */
  readonly operation_id: string;
  readonly recipe_identity: string;
  readonly vault_scope: string;
  /** Semantic digest of the saved recipe, including its prior nutrition block. */
  readonly saved_recipe_digest: string;
  /** Semantic digest of the reviewed recipe without any nutrition block. */
  readonly reviewed_recipe_digest: string;
  /** Semantic fingerprint of the applied nutrition representations. */
  readonly nutrition_fingerprint: string;
  /**
   * Ingredient line refs explicitly authorized by a trusted nutrition
   * operation. Empty in the current product: no trusted nutrition-specific
   * recipe-ingredient correction path exists yet.
   */
  readonly authorized_ingredient_line_refs: readonly string[];
  readonly created_at: string;
}

export type NutritionWriteAuthorityCreation =
  | { readonly ok: true; readonly authority: NutritionWriteAuthority }
  | { readonly ok: false; readonly reason: 'invalid_input' | 'reviewed_snapshot_changed' | 'missing_nutrition' };

export type NutritionWriteAuthorityFailure =
  | 'missing_authority'
  | 'stale_recipe'
  | 'stale_vault'
  | 'stale_snapshot'
  | 'nutrition_mismatch'
  | 'mixed_working_copy'
  | 'nothing_unsaved';

/**
 * Lifecycle-only failures. They are not validation results: the queued request
 * no longer belongs to the live operation even if its semantic inputs match.
 */
export type NutritionWriteOperationFailure = 'stale_operation';

/** Thrown by the App's queued-write hook to abort before canonical persistence. */
export class NutritionWriteAuthorityBlockedError extends Error {
  readonly reason: NutritionWriteAuthorityFailure | NutritionWriteOperationFailure;

  constructor(reason: NutritionWriteAuthorityFailure | NutritionWriteOperationFailure) {
    super(`nutrition_write_blocked:${reason}`);
    this.name = 'NutritionWriteAuthorityBlockedError';
    this.reason = reason;
  }
}

export type NutritionWriteAuthorityValidation =
  | {
      readonly ok: true;
      readonly kind: 'nutrition_only' | 'authorized_mixed';
      readonly changedFields: readonly string[];
    }
  | { readonly ok: false; readonly reason: NutritionWriteAuthorityFailure; readonly changedFields: readonly string[] };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Removes undefined values and normalizes plain object key order for comparison. */
function normalizeForComparison(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((entry) => normalizeForComparison(entry));
  if (!isPlainRecord(value)) return value;
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const normalized = normalizeForComparison(value[key]);
    if (normalized !== undefined) output[key] = normalized;
  }
  return output;
}

function stableKey(value: unknown): string {
  const normalized = normalizeForComparison(value);
  try {
    return nutritionAuthorityCanonicalStringify(normalized);
  } catch {
    try {
      return JSON.stringify(normalized);
    } catch {
      return String(normalized);
    }
  }
}

function sameValue(a: unknown, b: unknown): boolean {
  return stableKey(a) === stableKey(b);
}

/** Order-insensitive equality for a typed nutrition block (or `null`). */
export function sameNutritionValue(a: unknown, b: unknown): boolean {
  return sameValue(a, b);
}

/** Returns a copy with both nutrition representations removed. */
export function recipeWithoutNutrition(recipe: ObsidianRecipe): ObsidianRecipe {
  const copy: ObsidianRecipe = { ...recipe };
  delete (copy as { codexNutrition?: unknown }).codexNutrition;
  if (isPlainRecord(recipe.frontmatter)) {
    const frontmatter: Record<string, unknown> = { ...recipe.frontmatter };
    delete frontmatter[NUTRITION_FRONTMATTER_KEY];
    copy.frontmatter = frontmatter;
  }
  return copy;
}

export function nutritionFingerprint(recipe: ObsidianRecipe): string {
  const raw = isPlainRecord(recipe.frontmatter)
    ? recipe.frontmatter[NUTRITION_FRONTMATTER_KEY] ?? null
    : null;
  return stableKey({
    typed: recipe.codexNutrition ?? null,
    raw,
  });
}

/**
 * Semantic digest of the persisted recipe. The nutrition block is excluded for
 * the reviewed snapshot comparison; it is included for the saved revision so a
 * concurrent saved-nutrition change also invalidates the operation.
 */
export function semanticRecipeDigest(
  recipe: ObsidianRecipe,
  options: { readonly includeNutrition: boolean },
): string {
  const candidate = options.includeNutrition ? recipe : recipeWithoutNutrition(recipe);
  const normalized = normalizeForComparison(candidate) as ObsidianRecipe;
  try {
    return `sha256:${nutritionAuthorityTextDigest(serializeRecipeToObsidianMarkdown(normalized))}`;
  } catch {
    return `sha256:${nutritionAuthorityTextDigest(stableKey(normalized))}`;
  }
}

function changedIngredientRefs(
  base: ObsidianRecipe,
  working: ObsidianRecipe,
): { refs: string[]; unverifiable: boolean } {
  const baseIngredients = Array.isArray(base.ingredients) ? base.ingredients : null;
  const workingIngredients = Array.isArray(working.ingredients) ? working.ingredients : null;
  if (baseIngredients === null || workingIngredients === null) {
    return { refs: [], unverifiable: true };
  }
  const baseAdapted = adaptRecipe(base);
  const workingAdapted = adaptRecipe(working);
  if (!baseAdapted.ok || !workingAdapted.ok) {
    return { refs: [], unverifiable: true };
  }
  const max = Math.max(baseIngredients.length, workingIngredients.length);
  const refs: string[] = [];
  for (let index = 0; index < max; index += 1) {
    if (sameValue(baseIngredients[index], workingIngredients[index])) continue;
    const ref = workingAdapted.recipe.adapted[index]?.line_ref
      ?? baseAdapted.recipe.adapted[index]?.line_ref;
    if (ref !== undefined) refs.push(ref);
    else return { refs: [], unverifiable: true };
  }
  return { refs, unverifiable: false };
}

/**
 * Deterministic semantic classification of the desired working recipe against
 * the saved recipe. Nutrition keys are the only fields allowed in the
 * nutrition-only class. All other persisted fields are mixed changes.
 */
export function classifyNutritionWorkingCopy(
  base: ObsidianRecipe,
  working: ObsidianRecipe,
): NutritionWorkingCopyDifference {
  const fields: string[] = [];
  const baseRecord = base as unknown as Record<string, unknown>;
  const workingRecord = working as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(baseRecord), ...Object.keys(workingRecord)]);
  for (const key of keys) {
    if (NON_PERSISTED_KEYS.has(key)) continue;
    if (key === NUTRITION_OBJECT_KEY || key === 'frontmatter') continue;
    if (!sameValue(baseRecord[key], workingRecord[key])) fields.push(key);
  }

  const baseFrontmatter = isPlainRecord(base.frontmatter) ? base.frontmatter : {};
  const workingFrontmatter = isPlainRecord(working.frontmatter) ? working.frontmatter : {};
  const frontmatterKeys = new Set([...Object.keys(baseFrontmatter), ...Object.keys(workingFrontmatter)]);
  for (const key of frontmatterKeys) {
    if (key === NUTRITION_FRONTMATTER_KEY) continue;
    if (!sameValue(baseFrontmatter[key], workingFrontmatter[key])) fields.push(`frontmatter.${key}`);
  }

  const ingredientDiff = changedIngredientRefs(base, working);
  const nutritionChanged = !sameValue(base.codexNutrition, working.codexNutrition)
    || !sameValue(baseFrontmatter[NUTRITION_FRONTMATTER_KEY], workingFrontmatter[NUTRITION_FRONTMATTER_KEY]);

  if (fields.length === 0 && !nutritionChanged) {
    return {
      kind: 'no_changes',
      changedFields: [],
      changedIngredientLineRefs: [],
      unverifiableIngredients: false,
      nutritionChanged: false,
    };
  }
  if (fields.length === 0 && nutritionChanged) {
    return {
      kind: 'nutrition_only',
      changedFields: [],
      changedIngredientLineRefs: [],
      unverifiableIngredients: false,
      nutritionChanged: true,
    };
  }
  return {
    kind: 'mixed',
    changedFields: Object.freeze(fields),
    changedIngredientLineRefs: Object.freeze(ingredientDiff.refs),
    unverifiableIngredients: ingredientDiff.unverifiable,
    nutritionChanged,
  };
}

function validOperationId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200;
}

/**
 * Creates the application-owned authority after a successful Apply. The caller
 * must pass the recipe that was reviewed (before the new block), the recipe
 * written by Apply (only nutrition may differ), and the saved base.
 */
export function createNutritionWriteAuthority(input: {
  readonly base: ObsidianRecipe;
  readonly reviewed: ObsidianRecipe;
  readonly applied: ObsidianRecipe;
  readonly vaultScope: string;
  readonly operationId: string;
  readonly authorizedIngredientLineRefs?: readonly string[];
  /**
   * NUT-INTEL-01-F1: an immutable reviewed-snapshot digest captured BEFORE
   * Apply. When supplied it must still equal the applied nutrition-free recipe;
   * it is never silently replaced by a digest derived from the applied result.
   */
  readonly reviewedRecipeDigest?: string;
  readonly createdAt?: string;
}): NutritionWriteAuthorityCreation {
  if (
    typeof input.vaultScope !== 'string' || input.vaultScope.length === 0 ||
    !validOperationId(input.operationId)
  ) {
    return { ok: false, reason: 'invalid_input' };
  }
  const identity = recipeIdentityOf(input.base);
  if (
    identity.length === 0 ||
    recipeIdentityOf(input.reviewed) !== identity ||
    recipeIdentityOf(input.applied) !== identity
  ) {
    return { ok: false, reason: 'invalid_input' };
  }
  const reviewedDigest = input.reviewedRecipeDigest
    ?? semanticRecipeDigest(input.reviewed, { includeNutrition: false });
  if (!/^sha256:[0-9a-f]{64}$/.test(reviewedDigest)) return { ok: false, reason: 'invalid_input' };
  const appliedWithoutNutrition = semanticRecipeDigest(input.applied, { includeNutrition: false });
  if (reviewedDigest !== appliedWithoutNutrition) {
    // Apply must not alter ingredients or other recipe fields.
    return { ok: false, reason: 'reviewed_snapshot_changed' };
  }
  const nutrition = nutritionFingerprint(input.applied);
  const baseNutrition = nutritionFingerprint(input.base);
  if (nutrition === baseNutrition) return { ok: false, reason: 'missing_nutrition' };

  const refs = input.authorizedIngredientLineRefs ?? [];
  if (refs.some((ref) => typeof ref !== 'string' || ref.length === 0)) {
    return { ok: false, reason: 'invalid_input' };
  }

  return {
    ok: true,
    authority: Object.freeze({
      version: NUTRITION_WRITE_AUTHORITY_VERSION,
      operation_id: input.operationId,
      recipe_identity: identity,
      vault_scope: input.vaultScope,
      saved_recipe_digest: semanticRecipeDigest(input.base, { includeNutrition: true }),
      reviewed_recipe_digest: reviewedDigest,
      nutrition_fingerprint: nutrition,
      authorized_ingredient_line_refs: Object.freeze([...new Set(refs)]),
      created_at: input.createdAt ?? new Date().toISOString(),
    }),
  };
}

function isAuthority(value: unknown): value is NutritionWriteAuthority {
  if (!isPlainRecord(value)) return false;
  return value['version'] === NUTRITION_WRITE_AUTHORITY_VERSION
    && validOperationId(value['operation_id'])
    && typeof value['recipe_identity'] === 'string'
    && typeof value['vault_scope'] === 'string'
    && typeof value['saved_recipe_digest'] === 'string'
    && typeof value['reviewed_recipe_digest'] === 'string'
    && typeof value['nutrition_fingerprint'] === 'string'
    && Array.isArray(value['authorized_ingredient_line_refs'])
    && (value['authorized_ingredient_line_refs'] as unknown[]).every((ref) => typeof ref === 'string')
    && typeof value['created_at'] === 'string';
}

/**
 * B7 — the current saved revision required by an existing-recipe standing save.
 *
 * A missing latest recipe is NOT evidence that the captured base is still the
 * saved revision. The caller must fail closed instead of rebasing against, or
 * validating with, the old base.
 */
export function currentSavedRecipeForStandingWrite(input: {
  readonly latest: ObsidianRecipe | undefined;
  readonly base: ObsidianRecipe;
}): ObsidianRecipe | null {
  if (input.latest === undefined) return null;
  const identity = recipeIdentityOf(input.base);
  if (identity.length === 0 || recipeIdentityOf(input.latest) !== identity) return null;
  return input.latest;
}

/**
 * Validates the authority at the persistence boundary. The caller has already
 * verified the standing save grant; this checks operation identity, saved and
 * reviewed snapshots, nutrition substitution and the authorized change set.
 */
export function validateNutritionWriteAuthority(input: {
  readonly authority: unknown;
  readonly base: ObsidianRecipe;
  readonly working: ObsidianRecipe;
  readonly vaultScope: string;
}): NutritionWriteAuthorityValidation {
  if (!isAuthority(input.authority)) {
    return { ok: false, reason: 'missing_authority', changedFields: [] };
  }
  const authority = input.authority;
  const identity = recipeIdentityOf(input.base);
  if (identity.length === 0 || authority.recipe_identity !== identity || recipeIdentityOf(input.working) !== identity) {
    return { ok: false, reason: 'stale_recipe', changedFields: [] };
  }
  if (authority.vault_scope !== input.vaultScope) {
    return { ok: false, reason: 'stale_vault', changedFields: [] };
  }
  if (semanticRecipeDigest(input.base, { includeNutrition: true }) !== authority.saved_recipe_digest) {
    return { ok: false, reason: 'stale_recipe', changedFields: [] };
  }
  const difference = classifyNutritionWorkingCopy(input.base, input.working);
  if (semanticRecipeDigest(input.working, { includeNutrition: false }) !== authority.reviewed_recipe_digest) {
    return { ok: false, reason: 'stale_snapshot', changedFields: difference.changedFields };
  }
  if (nutritionFingerprint(input.working) !== authority.nutrition_fingerprint) {
    return { ok: false, reason: 'nutrition_mismatch', changedFields: difference.changedFields };
  }
  if (difference.kind === 'no_changes') {
    return { ok: false, reason: 'nothing_unsaved', changedFields: [] };
  }
  if (difference.kind === 'nutrition_only') {
    return { ok: true, kind: 'nutrition_only', changedFields: [] };
  }

  const onlyIngredients = difference.changedFields.length === 1 && difference.changedFields[0] === 'ingredients';
  const authorizedRefs = new Set(authority.authorized_ingredient_line_refs);
  const allIngredientsAuthorized = onlyIngredients
    && !difference.unverifiableIngredients
    && difference.changedIngredientLineRefs.length > 0
    && difference.changedIngredientLineRefs.every((ref) => authorizedRefs.has(ref));
  if (allIngredientsAuthorized) {
    return {
      ok: true,
      kind: 'authorized_mixed',
      changedFields: difference.changedFields,
    };
  }
  return {
    ok: false,
    reason: 'mixed_working_copy',
    changedFields: difference.changedFields,
  };
}
