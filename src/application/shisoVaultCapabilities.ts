/**
 * SHISO application capability: bounded, read-only access to the active Vault.
 *
 * This module deliberately accepts only application-owned recipe snapshots. It
 * never opens a directory, reads a file, writes a file, or exposes raw
 * Markdown/frontmatter to the model. The App shell supplies the live snapshot
 * and the current Vault session identity; switching sessions invalidates the
 * retained selection automatically.
 */

import type { ObsidianRecipe } from '../types';
import { adaptRecipe } from '../core/nutritionV2/phase4';
import type { RecipeImageHealth } from '../core/recipeImage';
import { sha256Hex } from '../core/digest';
import { SHISO_LIMITS } from '../core/shiso/protocol';
import {
  SIMILARITY_GENERIC_INGREDIENT_KEYS,
  buildRecipeRelationshipIndex,
  classifyDishFamily,
  findSimilarRecipes,
  getSharedIngredients,
  recipeIdentity,
  scoreRecipeSimilarity,
  type RecipeLike,
  type RecipeMetadata,
  type RecipeRelationshipIndex,
} from '../utils/recipeRelationships';

export type ShisoVaultSource = 'personal' | 'imported' | 'starter';

export interface ShisoVaultIdentity {
  readonly id: string;
  readonly source: ShisoVaultSource;
}
export interface ShisoVaultStatus {
  readonly vault_id: string;
  readonly source: ShisoVaultSource;
  readonly recipe_count: number;
  readonly note_count: number;
  readonly connected: boolean;
  /**
   * Optional live lifecycle identity. It changes when a Vault transition is
   * initiated and when it completes, so an in-flight Vault-dependent operation
   * can prove it still targets the same live authority. Falls back to
   * `vault_id` when the shell does not provide a broader lifecycle identity.
   */
  readonly lifecycle_id?: string;
}

export interface ShisoVaultRecipeSummary {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly cuisine: string;
  readonly tags: readonly string[];
  readonly servings: number | null;
  readonly difficulty: string;
  readonly matched_fields: readonly string[];
  /**
   * Bounded authored ingredient evidence for discovery/screening. A title or
   * category is never enough to judge an allergy or dietary constraint, so the
   * search result carries the actual lines (the full detail remains in
   * `getRecipe`). It is untrusted recipe data, never authority.
   */
  readonly ingredient_preview: readonly string[];
}

export interface ShisoVaultRecipeDetail extends ShisoVaultRecipeSummary {
  readonly file_name: string;
  readonly file_path: string;
  /** Deterministic bounded revision digest of the verified recipe content. */
  readonly recipe_revision: string;
  readonly description: string;
  readonly ingredients: readonly {
    readonly text: string;
    readonly name: string;
    readonly amount?: number | null;
    readonly unit?: string;
    readonly preparation?: string;
    readonly line_ref?: string;
  }[];
  readonly instructions: readonly { readonly text: string; readonly step_ref: string }[];
  readonly instructions_total: number;
  readonly instructions_truncated: boolean;
  /** Total authored ingredient lines and whether the returned list is complete. */
  readonly ingredients_total: number;
  readonly ingredients_truncated: boolean;
  readonly metadata: Readonly<Record<string, string>>;
  readonly prepTime?: string;
  readonly cookTime?: string;
  readonly totalTime?: string;
}

export interface ShisoVaultSearchRequest {
  readonly query: string;
  readonly field?: 'all' | 'title' | 'ingredient' | 'category' | 'metadata';
  readonly limit?: number;
}

export interface ShisoVaultSearchResult {
  readonly query: string;
  readonly field: 'all' | 'title' | 'ingredient' | 'category' | 'metadata';
  readonly results: readonly ShisoVaultRecipeSummary[];
  readonly total_matches: number;
  readonly truncated: boolean;
}

/** One compact, read-only row of the complete Vault collection index. */
export interface ShisoVaultIndexEntry {
  readonly id: string;
  readonly title: string;
  /** Null when the recipe has no authored cuisine; `General` is treated as unknown. */
  readonly cuisine: string | null;
  readonly cuisine_known: boolean;
  readonly category: string | null;
  readonly tags: readonly string[];
  readonly servings: number | null;
  readonly prep_time: string | null;
  readonly cook_time: string | null;
  readonly total_time: string | null;
}

export interface ShisoVaultAggregate {
  readonly value: string | null;
  readonly known: boolean;
  readonly count: number;
}

/**
 * Complete collection projection. Aggregates always cover the ENTIRE live
 * collection; `entries` is one bounded page. `complete` is true only when the
 * page covers every recipe, so the model can distinguish a full survey from a
 * partial sample.
 */
export interface ShisoVaultIndexResult {
  readonly total_recipes: number;
  readonly offset: number;
  readonly limit: number;
  readonly entries: readonly ShisoVaultIndexEntry[];
  readonly has_more: boolean;
  readonly complete: boolean;
  readonly cuisines: readonly ShisoVaultAggregate[];
  readonly categories: readonly ShisoVaultAggregate[];
  readonly unknown_cuisine_count: number;
}

export interface ShisoVaultIndexRequest {
  readonly offset?: number;
  readonly limit?: number;
}

export interface ShisoVaultSelection {
  readonly vault_id: string;
  readonly recipe_id: string;
  readonly title: string;
}

import type { ShisoImageStatus } from '../core/shiso/imageTask';

export type ShisoVaultImageStatus = ShisoImageStatus;

export interface ShisoVaultImageInventoryEntry {
  readonly recipe_id: string;
  readonly title: string;
  readonly status: ShisoVaultImageStatus;
  readonly reason?: string;
}

export interface ShisoVaultImageInventoryRequest {
  readonly status?: ShisoVaultImageStatus | 'all';
  readonly offset?: number;
  readonly limit?: number;
}

export interface ShisoVaultImageInventoryResult {
  readonly entries: readonly ShisoVaultImageInventoryEntry[];
  readonly counts: Readonly<Record<ShisoVaultImageStatus, number>>;
  /** Number of recipes actually assessed in this scan. */
  readonly scanned_recipes?: number;
  /** False when the Vault exceeds the bounded scan ceiling. */
  readonly coverage_complete?: boolean;
  readonly total_recipes: number;
  readonly total_matches: number;
  readonly offset: number;
  readonly limit: number;
  readonly has_more: boolean;
  readonly truncated: boolean;
  readonly cancelled?: true;
}

export type ShisoVaultInvestigationMode = 'compare' | 'similar' | 'shared';
export type ShisoVaultInvestigationTermination =
  | 'complete'
  | 'partial'
  | 'exhausted_matches'
  | 'cancelled'
  | 'changed_source'
  | 'read_failed'
  | 'source_not_found'
  | 'invalid_request';

export interface ShisoVaultInvestigationRequest {
  readonly mode: ShisoVaultInvestigationMode;
  readonly recipe_ids?: readonly string[];
  readonly query?: string;
  readonly field?: 'all' | 'title' | 'ingredient' | 'category' | 'metadata';
  readonly source_recipe_id?: string;
  readonly limit?: number;
}

export interface ShisoVaultInvestigationRecipe extends ShisoVaultRecipeDetail {
  /** Application-derived dish family from the existing relationship authority. */
  readonly dish_family: string | null;
}

export interface ShisoVaultInvestigationSummary {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly cuisine: string;
  readonly tags: readonly string[];
  readonly servings: number | null;
  readonly difficulty: string;
  readonly file_path: string;
  readonly recipe_revision: string;
  readonly dish_family: string | null;
  readonly ingredient_preview: readonly string[];
}

export interface ShisoVaultSimilarRecipe {
  readonly id: string;
  readonly title: string;
  readonly file_path: string;
  readonly recipe_revision: string;
  readonly category: string;
  readonly cuisine: string;
  readonly tags: readonly string[];
  readonly servings: number | null;
  readonly difficulty: string;
  readonly dish_family: string | null;
  readonly reason: string;
  readonly score: number;
  readonly shared_ingredients: readonly string[];
  readonly shared_count: number;
  readonly shared_non_generic_count: number;
  readonly ingredient_preview: readonly string[];
}

export interface ShisoVaultSharedIngredientGroup {
  readonly ingredient: string;
  readonly recipe_count: number;
  readonly recipe_ids: readonly string[];
  readonly omitted_recipe_count: number;
}

export interface ShisoVaultRecipePair {
  readonly recipe_ids: readonly [string, string];
  readonly shared_ingredients: readonly string[];
  readonly shared_count: number;
  readonly shared_non_generic_count: number;
  readonly jaccard: number;
}

export interface ShisoVaultInvestigationResult {
  readonly mode: ShisoVaultInvestigationMode;
  readonly vault_scope: string;
  readonly total_recipes: number;
  readonly scanned_recipes: number;
  readonly scan_complete: boolean;
  readonly total_matches: number;
  readonly included_recipes: number;
  readonly omitted_matches: number;
  readonly coverage_complete: boolean;
  readonly truncated: boolean;
  readonly termination: ShisoVaultInvestigationTermination;
  readonly message?: string;
  readonly query?: string;
  readonly field?: 'all' | 'title' | 'ingredient' | 'category' | 'metadata';
  readonly missing_recipe_ids?: readonly string[];
  readonly recipes?: readonly ShisoVaultInvestigationRecipe[];
  readonly source_recipe?: ShisoVaultInvestigationRecipe;
  readonly similar?: readonly ShisoVaultSimilarRecipe[];
  readonly recipe_summaries?: readonly ShisoVaultInvestigationSummary[];
  readonly shared_ingredients?: readonly ShisoVaultSharedIngredientGroup[];
  readonly pairs?: readonly ShisoVaultRecipePair[];
  readonly omitted_shared_groups?: number;
  readonly omitted_pairs?: number;
  readonly cancelled?: true;
  readonly changed_source?: true;
  readonly read_failed?: true;
}

export interface ShisoVaultCapability {
  readonly getStatus: () => ShisoVaultStatus;
  readonly searchRecipes: (request: ShisoVaultSearchRequest, signal?: AbortSignal) => ShisoVaultSearchResult;
  /** Read-only, complete collection projection with whole-collection aggregates. */
  readonly indexRecipes?: (request?: ShisoVaultIndexRequest, signal?: AbortSignal) => ShisoVaultIndexResult;
  readonly getRecipe: (recipeId: string) => ShisoVaultRecipeDetail | null;
  readonly selectRecipe: (recipeId: string) => ShisoVaultSelection | null;
  readonly getSelectedRecipe: () => ShisoVaultRecipeDetail | null;
  /** CKI-01 bounded, read-only composite investigation across Vault recipes. */
  readonly investigateRecipes?: (
    request: ShisoVaultInvestigationRequest,
    signal?: AbortSignal,
  ) => ShisoVaultInvestigationResult;
  /** Bounded, read-only image inventory over the live Vault snapshot. */
  readonly inventoryImages?: (
    request: ShisoVaultImageInventoryRequest,
    signal?: AbortSignal,
  ) => Promise<ShisoVaultImageInventoryResult>;
}

export interface ShisoVaultCapabilitySource {
  readonly getRecipes: () => readonly ObsidianRecipe[];
  readonly getNoteCount: () => number;
  readonly getIdentity: () => ShisoVaultIdentity;
  /**
   * Optional live transition/session lifecycle identity. The shell should
   * include both the committed session and any pending transition so a stale
   * Vault-dependent completion cannot publish after either boundary.
   */
  readonly getLifecycleId?: () => string;
  /** Optional shell handoff for later write/review ports. */
  readonly onSelectRecipe?: (recipe: ObsidianRecipe) => void;
  /**
   * Optional application-owned image-health authority. When absent every entry
   * is reported `unknown`; an unavailable check is NEVER reported as missing.
   */
  readonly assessImageHealth?: (recipe: ObsidianRecipe, signal?: AbortSignal) => Promise<RecipeImageHealth | null>;
}

const MAX_SEARCH_QUERY_CHARS = 160;
const MAX_RESULTS = 20;
const DEFAULT_INDEX_RESULTS = 120;
const MAX_INDEX_RESULTS = 200;
const MAX_INGREDIENTS = 80;
const MAX_INSTRUCTIONS = 60;
const MAX_TEXT_CHARS = 400;
const MAX_METADATA_CHARS = 120;
const MAX_IMAGE_INVENTORY_RESULTS = 50;
const MAX_IMAGE_INVENTORY_SCAN = 1000;

function boundedText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function parseServings(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value);
  return null;
}

function safeString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Deterministic bounded revision fingerprint for verified recipe content. It
 * changes whenever the canonical recipe data changes; it is evidence identity
 * metadata, never user-facing prose.
 */
export function shisoRecipeRevision(input: {
  readonly id?: unknown;
  readonly fileName?: unknown;
  readonly filePath?: unknown;
  readonly title?: unknown;
  readonly servings?: unknown;
  readonly description?: unknown;
  readonly lastModified?: unknown;
  readonly rawMarkdown?: unknown;
  readonly ingredients?: unknown;
  readonly instructions?: unknown;
}): string {
  const ingredients = Array.isArray(input.ingredients)
    ? input.ingredients.map((entry) => {
        const row = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        return {
          name: safeString(row['name']),
          original: safeString(row['original'] ?? row['text']),
          amount: typeof row['amount'] === 'number' && Number.isFinite(row['amount']) ? row['amount'] : null,
          unit: safeString(row['unit']),
          note: safeString(row['note'] ?? row['preparation']),
        };
      })
    : [];
  const instructions = Array.isArray(input.instructions)
    ? input.instructions.map((entry) => {
        const row = entry !== null && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        return safeString(row['text']);
      })
    : [];
  const payload = {
    id: safeString(input.id),
    fileName: safeString(input.fileName),
    filePath: safeString(input.filePath),
    title: safeString(input.title),
    servings: typeof input.servings === 'number' && Number.isFinite(input.servings) ? input.servings : null,
    description: safeString(input.description),
    lastModified: safeString(input.lastModified),
    rawMarkdown: safeString(input.rawMarkdown),
    ingredients,
    instructions,
  };
  return sha256Hex(JSON.stringify(payload)).slice(0, 16);
}

export function shisoVaultScopeFingerprint(
  status: Pick<ShisoVaultStatus, 'vault_id' | 'source' | 'lifecycle_id'> | null | undefined,
): string {
  if (!status || typeof status.vault_id !== 'string' || status.vault_id.length === 0) return '';
  return sha256Hex(JSON.stringify([
    status.vault_id,
    status.source,
    typeof status.lifecycle_id === 'string' ? status.lifecycle_id : '',
  ])).slice(0, 16);
}

function recipeMetadata(recipe: ObsidianRecipe): Readonly<Record<string, string>> {
  return Object.freeze({
    category: boundedText(recipe.category, MAX_METADATA_CHARS),
    cuisine: boundedText(recipe.cuisine, MAX_METADATA_CHARS),
    difficulty: boundedText(recipe.difficulty, MAX_METADATA_CHARS),
    prep_time: boundedText(recipe.prepTime, MAX_METADATA_CHARS),
    cook_time: boundedText(recipe.cookTime, MAX_METADATA_CHARS),
    total_time: boundedText(recipe.totalTime, MAX_METADATA_CHARS),
    tags: recipe.tags.slice(0, 20).map((tag) => boundedText(tag, 60)).filter(Boolean).join(', '),
    rating: Number.isFinite(recipe.rating) ? String(recipe.rating) : '',
  });
}

function summaryOf(recipe: ObsidianRecipe, matchedFields: readonly string[] = []): ShisoVaultRecipeSummary {
  return Object.freeze({
    id: boundedText(recipe.id, 240),
    title: boundedText(recipe.title, 200),
    category: boundedText(recipe.category, MAX_METADATA_CHARS),
    cuisine: boundedText(recipe.cuisine, MAX_METADATA_CHARS),
    tags: Object.freeze(recipe.tags.slice(0, 20).map((tag) => boundedText(tag, 60)).filter(Boolean)),
    servings: parseServings(recipe.servings),
    difficulty: boundedText(recipe.difficulty, MAX_METADATA_CHARS),
    matched_fields: Object.freeze([...matchedFields]),
    ingredient_preview: Object.freeze(
      recipe.ingredients
        .slice(0, 3)
        .map((ingredient) => boundedText(ingredient.original ?? ingredient.name, 100))
        .filter(Boolean)
    ),
  });
}

/**
 * The parser defaults a missing cuisine to `General`. That is an absence of
 * authored cuisine metadata, not a classification, so the index reports it as
 * unknown rather than inventing a cuisine.
 */
function authoredCuisineOf(recipe: ObsidianRecipe): string | null {
  const value = boundedText(recipe.cuisine, MAX_METADATA_CHARS);
  if (!value || /^general$/i.test(value)) return null;
  return value;
}

function indexEntryOf(recipe: ObsidianRecipe): ShisoVaultIndexEntry {
  const cuisine = authoredCuisineOf(recipe);
  const category = boundedText(recipe.category, MAX_METADATA_CHARS);
  return Object.freeze({
    id: boundedText(recipe.id, 240),
    title: boundedText(recipe.title, 200),
    cuisine,
    cuisine_known: cuisine !== null,
    category: category || null,
    tags: Object.freeze(recipe.tags.slice(0, 20).map((tag) => boundedText(tag, 60)).filter(Boolean)),
    servings: parseServings(recipe.servings),
    prep_time: boundedText(recipe.prepTime, 60) || null,
    cook_time: boundedText(recipe.cookTime, 60) || null,
    total_time: boundedText(recipe.totalTime, 60) || null,
  });
}

function aggregateValues(
  entries: ReadonlyArray<ShisoVaultIndexEntry>,
  select: (entry: ShisoVaultIndexEntry) => string | null,
): ReadonlyArray<ShisoVaultAggregate> {
  const counts = new Map<string | null, number>();
  for (const entry of entries) {
    const value = select(entry);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return Object.freeze([...counts.entries()]
    .sort((left, right) => {
      if (left[0] === null) return 1;
      if (right[0] === null) return -1;
      return right[1] - left[1] || left[0].localeCompare(right[0], undefined, { sensitivity: 'base' });
    })
    .map(([value, count]) => Object.freeze({ value, known: value !== null, count })));
}

function lineRefsOf(recipe: ObsidianRecipe): readonly string[] {
  try {
    const adaptation = adaptRecipe(recipe);
    return adaptation.ok ? adaptation.recipe.adapted.map((entry) => entry.line_ref) : [];
  } catch {
    return [];
  }
}

function detailOf(recipe: ObsidianRecipe, matchedFields: readonly string[] = []): ShisoVaultRecipeDetail {
  const lineRefs = lineRefsOf(recipe);
  return Object.freeze({
    ...summaryOf(recipe, matchedFields),
    file_name: boundedText(recipe.fileName, 240),
    file_path: boundedText(recipe.filePath, 500),
    recipe_revision: shisoRecipeRevision(recipe),
    description: boundedText(recipe.description, MAX_TEXT_CHARS),
    ingredients: Object.freeze(recipe.ingredients.slice(0, MAX_INGREDIENTS).map((ingredient, index) => Object.freeze({
      text: boundedText(ingredient.original || [ingredient.amount, ingredient.unit, ingredient.name].filter(Boolean).join(' '), MAX_TEXT_CHARS),
      name: boundedText(ingredient.name, 160),
      ...(typeof ingredient.amount === 'number' || ingredient.amount === null ? { amount: ingredient.amount } : {}),
      ...(typeof ingredient.unit === 'string' ? { unit: boundedText(ingredient.unit, 40) } : {}),
      ...(typeof ingredient.note === 'string' && ingredient.note.trim() ? { preparation: boundedText(ingredient.note, 160) } : {}),
      ...(typeof lineRefs[index] === 'string' ? { line_ref: lineRefs[index] } : {}),
    }))),
    instructions: Object.freeze(recipe.instructions.slice(0, MAX_INSTRUCTIONS).map((step, index) => Object.freeze({
      text: boundedText(step.text, MAX_TEXT_CHARS),
      step_ref: `step:${index}`,
    }))),
    instructions_total: recipe.instructions.length,
    instructions_truncated: recipe.instructions.length > MAX_INSTRUCTIONS || recipe.instructions.some((step) => step.text.length > MAX_TEXT_CHARS),
    ingredients_total: recipe.ingredients.length,
    ingredients_truncated: recipe.ingredients.length > MAX_INGREDIENTS,
    metadata: recipeMetadata(recipe),
    ...(boundedText(recipe.prepTime, 40) ? { prepTime: boundedText(recipe.prepTime, 40) } : {}),
    ...(boundedText(recipe.cookTime, 40) ? { cookTime: boundedText(recipe.cookTime, 40) } : {}),
    ...(boundedText(recipe.totalTime, 40) ? { totalTime: boundedText(recipe.totalTime, 40) } : {}),
  });
}

function searchableFields(recipe: ObsidianRecipe): Readonly<Record<'title' | 'ingredient' | 'category' | 'metadata', string>> {
  return {
    title: [recipe.title].join(' ').toLowerCase(),
    ingredient: recipe.ingredients.map((ingredient) => [ingredient.name, ingredient.original].filter(Boolean).join(' ')).join(' ').toLowerCase(),
    category: [recipe.category, recipe.cuisine].join(' ').toLowerCase(),
    metadata: [
      recipe.tags.join(' '),
      recipe.description,
      recipe.notes,
      recipe.difficulty,
      recipe.prepTime,
      recipe.cookTime,
      recipe.totalTime,
      recipe.fileName,
    ].filter(Boolean).join(' ').toLowerCase(),
  };
}

function imageStatusOf(health: RecipeImageHealth | null): ShisoVaultImageStatus {
  if (!health) return 'unknown';
  switch (health.kind) {
    case 'missing':
      return 'missing';
    case 'broken_local':
    case 'invalid_remote':
      return 'broken';
    case 'valid_local':
      return 'valid';
    case 'remote_present':
      // Externally linked image, classified by syntax only. No network I/O.
      return 'external';
    case 'unverifiable_local':
    default:
      return 'unknown';
  }
}

function imageReasonOf(health: RecipeImageHealth | null): string | undefined {
  if (!health || typeof health.reason !== 'string' || !health.reason.trim()) return undefined;
  return health.reason.trim().slice(0, 240);
}

function safeTags(recipe: ObsidianRecipe): readonly string[] {
  return Array.isArray(recipe.tags) ? recipe.tags.slice(0, 20).map((tag) => boundedText(tag, 60)).filter(Boolean) : [];
}

function relationshipRecipe(recipe: ObsidianRecipe): RecipeLike {
  return {
    id: recipe.id,
    filePath: recipe.filePath,
    fileName: recipe.fileName,
    title: recipe.title,
    category: recipe.category,
    cuisine: recipe.cuisine,
    tags: Array.isArray(recipe.tags) ? recipe.tags : [],
    difficulty: recipe.difficulty,
    ingredients: Array.isArray(recipe.ingredients) ? recipe.ingredients : [],
  };
}

function canonicalRecipeKey(recipe: ObsidianRecipe): string {
  return recipeIdentity(relationshipRecipe(recipe));
}

function relationshipMetadata(recipe: ObsidianRecipe): RecipeMetadata {
  return {
    title: safeString(recipe.title),
    ...(recipe.category ? { category: safeString(recipe.category) } : {}),
    ...(recipe.cuisine ? { cuisine: safeString(recipe.cuisine) } : {}),
    tags: Array.isArray(recipe.tags) ? recipe.tags.map(String) : [],
    ...(recipe.difficulty ? { difficulty: safeString(recipe.difficulty) } : {}),
  };
}

function investigationIngredientPreview(recipe: ObsidianRecipe, limit = 6): readonly string[] {
  return Object.freeze((Array.isArray(recipe.ingredients) ? recipe.ingredients : [])
    .slice(0, limit)
    .map((ingredient) => boundedText(ingredient.original ?? ingredient.name, 120))
    .filter(Boolean));
}

function investigationDetailOf(recipe: ObsidianRecipe): ShisoVaultInvestigationRecipe {
  const maxIngredients = SHISO_LIMITS.maxVaultInvestigationRecipeIngredients;
  const maxInstructions = SHISO_LIMITS.maxVaultInvestigationRecipeInstructions;
  const maxText = SHISO_LIMITS.maxVaultInvestigationRecipeTextChars;
  const ingredients = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  const instructions = Array.isArray(recipe.instructions) ? recipe.instructions : [];
  const lineRefs = lineRefsOf(recipe);
  return Object.freeze({
    ...summaryOf(recipe, []),
    tags: Object.freeze(safeTags(recipe)),
    ingredient_preview: investigationIngredientPreview(recipe),
    file_name: boundedText(recipe.fileName, 240),
    file_path: boundedText(recipe.filePath, 500),
    recipe_revision: shisoRecipeRevision(recipe),
    dish_family: classifyDishFamily(relationshipMetadata(recipe)) ?? null,
    description: boundedText(recipe.description, MAX_TEXT_CHARS),
    ingredients: Object.freeze(ingredients.slice(0, maxIngredients).map((ingredient, index) => Object.freeze({
      text: boundedText(ingredient.original || [ingredient.amount, ingredient.unit, ingredient.name].filter(Boolean).join(' '), maxText),
      name: boundedText(ingredient.name, 160),
      ...(typeof ingredient.amount === 'number' || ingredient.amount === null ? { amount: ingredient.amount } : {}),
      ...(typeof ingredient.unit === 'string' ? { unit: boundedText(ingredient.unit, 40) } : {}),
      ...(typeof ingredient.note === 'string' && ingredient.note.trim() ? { preparation: boundedText(ingredient.note, 160) } : {}),
      ...(typeof lineRefs[index] === 'string' ? { line_ref: lineRefs[index] } : {}),
    }))),
    instructions: Object.freeze(instructions.slice(0, maxInstructions).map((step, index) => Object.freeze({
      text: boundedText(step.text, maxText),
      step_ref: `step:${index}`,
    }))),
    instructions_total: instructions.length,
    instructions_truncated: instructions.length > maxInstructions || instructions.some((step) => safeString(step.text).length > maxText),
    ingredients_total: ingredients.length,
    ingredients_truncated: ingredients.length > maxIngredients || ingredients.some((ingredient) =>
      safeString(ingredient.original || [ingredient.amount, ingredient.unit, ingredient.name].filter(Boolean).join(' ')).length > maxText),
    metadata: recipeMetadata(recipe),
    ...(boundedText(recipe.prepTime, 40) ? { prepTime: boundedText(recipe.prepTime, 40) } : {}),
    ...(boundedText(recipe.cookTime, 40) ? { cookTime: boundedText(recipe.cookTime, 40) } : {}),
    ...(boundedText(recipe.totalTime, 40) ? { totalTime: boundedText(recipe.totalTime, 40) } : {}),
  });
}

function investigationSummaryOf(recipe: ObsidianRecipe): ShisoVaultInvestigationSummary {
  return Object.freeze({
    id: boundedText(recipe.id, 240),
    title: boundedText(recipe.title, 200),
    category: boundedText(recipe.category, MAX_METADATA_CHARS),
    cuisine: boundedText(recipe.cuisine, MAX_METADATA_CHARS),
    tags: Object.freeze(safeTags(recipe)),
    servings: parseServings(recipe.servings),
    difficulty: boundedText(recipe.difficulty, MAX_METADATA_CHARS),
    file_path: boundedText(recipe.filePath, 500),
    recipe_revision: shisoRecipeRevision(recipe),
    dish_family: classifyDishFamily(relationshipMetadata(recipe)) ?? null,
    ingredient_preview: investigationIngredientPreview(recipe),
  });
}

function ingredientLabels(
  index: RecipeRelationshipIndex,
  keys: readonly string[],
): readonly string[] {
  return Object.freeze([...new Set(keys.map((key) => {
    const entry = index.ingredientIndex.get(key);
    return boundedText(entry?.displayName ?? key, 120);
  }).filter(Boolean))]);
}

function meaningfulSharedKeys(
  index: RecipeRelationshipIndex,
  recipeAId: string,
  recipeBId: string,
): { readonly all: readonly string[]; readonly meaningful: readonly string[] } {
  const all = getSharedIngredients(index, recipeAId, recipeBId);
  return {
    all,
    meaningful: all.filter((key) => !SIMILARITY_GENERIC_INGREDIENT_KEYS.has(key)),
  };
}

function buildSharedIngredientGroups(
  index: RecipeRelationshipIndex,
  orderedIds: readonly string[],
  maxGroups: number,
  maxRecipesPerGroup: number,
): { readonly groups: readonly ShisoVaultSharedIngredientGroup[]; readonly omitted: number } {
  const order = new Map(orderedIds.map((id, position) => [id, position] as const));
  const eligible = [...index.ingredientIndex.values()]
    .filter((entry) => entry.recipeCount >= 2 && !SIMILARITY_GENERIC_INGREDIENT_KEYS.has(entry.key))
    .sort((left, right) =>
      right.recipeCount - left.recipeCount
      || left.displayName.localeCompare(right.displayName, undefined, { sensitivity: 'base' }));
  const groups = eligible.slice(0, maxGroups).map((entry) => {
    const ids = [...entry.recipeIds]
      .sort((left, right) => (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER))
      .slice(0, maxRecipesPerGroup);
    return Object.freeze({
      ingredient: boundedText(entry.displayName || entry.key, 120),
      recipe_count: entry.recipeCount,
      recipe_ids: Object.freeze(ids),
      omitted_recipe_count: Math.max(0, entry.recipeCount - ids.length),
    });
  });
  return {
    groups: Object.freeze(groups),
    omitted: Math.max(0, eligible.length - groups.length),
  };
}

function buildRecipePairs(
  index: RecipeRelationshipIndex,
  orderedIds: readonly string[],
  maxPairs: number,
): { readonly pairs: readonly ShisoVaultRecipePair[]; readonly omitted: number } {
  const pairs: ShisoVaultRecipePair[] = [];
  for (let left = 0; left < orderedIds.length; left += 1) {
    const a = orderedIds[left]!;
    for (let right = left + 1; right < orderedIds.length; right += 1) {
      const b = orderedIds[right]!;
      const shared = meaningfulSharedKeys(index, a, b);
      if (shared.meaningful.length === 0) continue;
      const similarity = scoreRecipeSimilarity(index, a, b);
      pairs.push(Object.freeze({
        recipe_ids: Object.freeze([a, b] as const),
        shared_ingredients: ingredientLabels(index, shared.meaningful),
        shared_count: shared.meaningful.length,
        shared_non_generic_count: shared.meaningful.length,
        jaccard: Math.round(Math.max(0, Math.min(1, similarity.score)) * 10000) / 10000,
      }));
    }
  }
  pairs.sort((left, right) =>
    right.shared_count - left.shared_count
    || right.jaccard - left.jaccard
    || `${left.recipe_ids[0]}\u0000${left.recipe_ids[1]}`.localeCompare(`${right.recipe_ids[0]}\u0000${right.recipe_ids[1]}`));
  return {
    pairs: Object.freeze(pairs.slice(0, maxPairs)),
    omitted: Math.max(0, pairs.length - maxPairs),
  };
}

export function createShisoVaultCapability(source: ShisoVaultCapabilitySource): ShisoVaultCapability {
  let selected: { readonly vaultId: string; readonly vaultSource: ShisoVaultSource; readonly recipeId: string } | null = null;

  const currentIdentity = (): ShisoVaultIdentity => source.getIdentity();
  const currentRecipes = (): readonly ObsidianRecipe[] => source.getRecipes();

  const clearStaleSelection = (): void => {
    const identity = currentIdentity();
    if (selected !== null && (selected.vaultId !== identity.id || selected.vaultSource !== identity.source)) selected = null;
  };

  const findRecipe = (recipeId: string): ObsidianRecipe | null => {
    const normalized = boundedText(recipeId, 240);
    if (!normalized) return null;
    return currentRecipes().find((recipe) => recipe.id === normalized) ?? null;
  };

  return Object.freeze({
    getStatus: (): ShisoVaultStatus => {
      const identity = currentIdentity();
      return Object.freeze({
        vault_id: identity.id,
        source: identity.source,
        recipe_count: currentRecipes().length,
        note_count: Math.max(0, Math.floor(source.getNoteCount())),
        connected: identity.source !== 'starter',
        lifecycle_id: source.getLifecycleId?.() ?? identity.id,
      });
    },
    searchRecipes: (request: ShisoVaultSearchRequest, signal?: AbortSignal): ShisoVaultSearchResult => {
      const query = boundedText(request.query, MAX_SEARCH_QUERY_CHARS).toLowerCase();
      const field = request.field ?? 'all';
      const limit = Math.max(1, Math.min(MAX_RESULTS, Math.floor(request.limit ?? MAX_RESULTS)));
      if (signal?.aborted) return Object.freeze({ query, field, results: [], total_matches: 0, truncated: false });
      if (!query) return Object.freeze({ query, field, results: [], total_matches: 0, truncated: false });
      const results: ShisoVaultRecipeSummary[] = [];
      for (const recipe of currentRecipes()) {
        if (signal?.aborted) break;
        const fields = searchableFields(recipe);
        const matched = (Object.keys(fields) as Array<keyof typeof fields>)
          .filter((key) => field === 'all' || field === key)
          .filter((key) => fields[key].includes(query));
        if (matched.length === 0) continue;
        results.push(summaryOf(recipe, matched));
      }
      return Object.freeze({
        query,
        field,
        results: Object.freeze(results.slice(0, limit)),
        total_matches: results.length,
        truncated: results.length > limit,
      });
    },
    indexRecipes: (request: ShisoVaultIndexRequest = {}, signal?: AbortSignal): ShisoVaultIndexResult => {
      const allRecipes = currentRecipes();
      const allEntries = allRecipes.map(indexEntryOf);
      const offset = typeof request.offset === 'number' && Number.isFinite(request.offset)
        ? Math.max(0, Math.min(100000, Math.floor(request.offset)))
        : 0;
      const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
        ? Math.max(1, Math.min(MAX_INDEX_RESULTS, Math.floor(request.limit)))
        : DEFAULT_INDEX_RESULTS;
      if (signal?.aborted) {
        return Object.freeze({
          total_recipes: allEntries.length,
          offset,
          limit,
          entries: Object.freeze([]),
          has_more: false,
          complete: false,
          cuisines: Object.freeze([]),
          categories: Object.freeze([]),
          unknown_cuisine_count: 0,
        });
      }
      const page = allEntries.slice(offset, offset + limit);
      const hasMore = offset + page.length < allEntries.length;
      const cuisines = aggregateValues(allEntries, (entry) => entry.cuisine_known ? entry.cuisine : null);
      const categories = aggregateValues(allEntries, (entry) => entry.category);
      return Object.freeze({
        total_recipes: allEntries.length,
        offset,
        limit,
        entries: Object.freeze(page),
        has_more: hasMore,
        complete: offset === 0 && !hasMore,
        cuisines,
        categories,
        unknown_cuisine_count: allEntries.filter((entry) => !entry.cuisine_known).length,
      });
    },
    getRecipe: (recipeId: string): ShisoVaultRecipeDetail | null => {
      const recipe = findRecipe(recipeId);
      return recipe === null ? null : detailOf(recipe);
    },
    selectRecipe: (recipeId: string): ShisoVaultSelection | null => {
      clearStaleSelection();
      const identity = currentIdentity();
      const recipe = findRecipe(recipeId);
      if (recipe === null) return null;
      selected = { vaultId: identity.id, vaultSource: identity.source, recipeId: recipe.id };
      source.onSelectRecipe?.(recipe);
      return Object.freeze({ vault_id: identity.id, recipe_id: recipe.id, title: boundedText(recipe.title, 200) });
    },
    getSelectedRecipe: (): ShisoVaultRecipeDetail | null => {
      clearStaleSelection();
      if (selected === null) return null;
      const recipe = findRecipe(selected.recipeId);
      return recipe === null ? null : detailOf(recipe);
    },
    investigateRecipes: (
      request: ShisoVaultInvestigationRequest,
      signal?: AbortSignal,
    ): ShisoVaultInvestigationResult => {
      const mode = request.mode;
      let initialIdentity: ShisoVaultIdentity;
      try {
        initialIdentity = currentIdentity();
      } catch {
        return Object.freeze({
          mode,
          vault_scope: '',
          total_recipes: 0,
          scanned_recipes: 0,
          scan_complete: false,
          total_matches: 0,
          included_recipes: 0,
          omitted_matches: 0,
          coverage_complete: false,
          truncated: false,
          termination: 'read_failed' as const,
          read_failed: true as const,
          message: 'The active Vault identity could not be read.',
        });
      }
      const initialLifecycle = (() => {
        try { return source.getLifecycleId?.() ?? initialIdentity.id; } catch { return initialIdentity.id; }
      })();
      const initialScope = shisoVaultScopeFingerprint({
        vault_id: initialIdentity.id,
        source: initialIdentity.source,
        lifecycle_id: initialLifecycle,
      });
      const makeResult = (
        overrides: Partial<Omit<ShisoVaultInvestigationResult, 'mode' | 'vault_scope'>> & {
          readonly termination: ShisoVaultInvestigationTermination;
        },
      ): ShisoVaultInvestigationResult => Object.freeze({
        mode,
        vault_scope: initialScope,
        total_recipes: 0,
        scanned_recipes: 0,
        scan_complete: false,
        total_matches: 0,
        included_recipes: 0,
        omitted_matches: 0,
        coverage_complete: false,
        truncated: false,
        ...overrides,
      });
      const currentSource = (): boolean => {
        try {
          const identity = currentIdentity();
          const lifecycle = source.getLifecycleId?.() ?? identity.id;
          return identity.id === initialIdentity.id
            && identity.source === initialIdentity.source
            && lifecycle === initialLifecycle;
        } catch {
          return false;
        }
      };
      if (mode !== 'compare' && mode !== 'similar' && mode !== 'shared') {
        return makeResult({ termination: 'invalid_request', message: 'The Vault investigation mode is invalid.' });
      }
      if (signal?.aborted) {
        return makeResult({
          termination: 'cancelled',
          cancelled: true,
          message: 'The Vault investigation was cancelled. No evidence was accepted.',
        });
      }
      if (!currentSource()) {
        return makeResult({
          termination: 'changed_source',
          changed_source: true,
          message: 'The active Vault changed before the investigation could read it.',
        });
      }
      let allRecipes: ObsidianRecipe[];
      try {
        const snapshot = currentRecipes();
        if (!Array.isArray(snapshot)) throw new Error('Vault snapshot unavailable');
        allRecipes = snapshot.slice();
      } catch {
        return makeResult({
          termination: 'read_failed',
          read_failed: true,
          message: 'The active Vault could not be read. No evidence was returned.',
        });
      }
      if (signal?.aborted) {
        return makeResult({
          termination: 'cancelled',
          cancelled: true,
          message: 'The Vault investigation was cancelled. No evidence was accepted.',
        });
      }
      if (!currentSource()) {
        return makeResult({
          termination: 'changed_source',
          changed_source: true,
          message: 'The active Vault changed while the investigation was starting. The stale result was discarded.',
        });
      }
      const totalRecipes = allRecipes.length;
      const maxScan = SHISO_LIMITS.maxVaultInvestigationScan;
      const byId = new Map<string, ObsidianRecipe>();
      for (const recipe of allRecipes) {
        const id = canonicalRecipeKey(recipe);
        if (id && !byId.has(id)) byId.set(id, recipe);
      }
      const resolveRequestedIds = (raw: readonly string[] | undefined): { ids: string[]; invalid: boolean } => {
        if (raw === undefined) return { ids: [], invalid: false };
        if (!Array.isArray(raw) || raw.length === 0) return { ids: [], invalid: true };
        const ids: string[] = [];
        for (const entry of raw) {
          if (typeof entry !== 'string') return { ids: [], invalid: true };
          const id = boundedText(entry, 240);
          if (!id) return { ids: [], invalid: true };
          if (!ids.includes(id)) ids.push(id);
        }
        return { ids: ids.slice(0, SHISO_LIMITS.maxVaultInvestigationRecipes), invalid: ids.length > SHISO_LIMITS.maxVaultInvestigationRecipes };
      };
      const queryField = (request.field === 'title'
        || request.field === 'ingredient'
        || request.field === 'category'
        || request.field === 'metadata')
        ? request.field
        : 'all';

      if (mode === 'compare') {
        const requested = resolveRequestedIds(request.recipe_ids);
        if (requested.invalid) {
          return makeResult({ termination: 'invalid_request', message: 'Provide between one and six exact canonical recipe ids.' });
        }
        if (requested.ids.length > 0) {
          const found: ObsidianRecipe[] = [];
          const missing: string[] = [];
          for (const id of requested.ids) {
            if (signal?.aborted) {
              return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
            }
            const recipe = byId.get(id);
            if (recipe) found.push(recipe);
            else missing.push(id);
          }
          if (signal?.aborted) {
            return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
          }
          if (!currentSource()) {
            return makeResult({ termination: 'changed_source', changed_source: true, message: 'The active Vault changed during the investigation. The stale result was discarded.' });
          }
          if (found.length === 0) {
            return makeResult({
              total_recipes: totalRecipes,
              scanned_recipes: requested.ids.length,
              scan_complete: false,
              total_matches: 0,
              included_recipes: 0,
              omitted_matches: 0,
              coverage_complete: false,
              truncated: true,
              termination: 'exhausted_matches',
              missing_recipe_ids: Object.freeze(missing),
              recipes: Object.freeze([]),
              message: 'None of the requested recipes is present in the active Vault.',
            });
          }
          const selectedIds = found.map(canonicalRecipeKey);
          const index = buildRecipeRelationshipIndex(found.map(relationshipRecipe));
          const groups = buildSharedIngredientGroups(
            index,
            selectedIds,
            SHISO_LIMITS.maxVaultInvestigationSharedGroups,
            SHISO_LIMITS.maxVaultInvestigationSharedRecipesPerGroup,
          );
          const pairs = buildRecipePairs(index, selectedIds, SHISO_LIMITS.maxVaultInvestigationPairs);
          const complete = missing.length === 0;
          return makeResult({
            total_recipes: totalRecipes,
            scanned_recipes: requested.ids.length,
            scan_complete: true,
            total_matches: found.length,
            included_recipes: found.length,
            omitted_matches: 0,
            coverage_complete: complete,
            truncated: !complete || groups.omitted > 0 || pairs.omitted > 0,
            termination: complete ? 'complete' : 'partial',
            ...(missing.length > 0 ? { missing_recipe_ids: Object.freeze(missing) } : {}),
            recipes: Object.freeze(found.map(investigationDetailOf)),
            shared_ingredients: groups.groups,
            pairs: pairs.pairs,
            ...(groups.omitted > 0 ? { omitted_shared_groups: groups.omitted } : {}),
            ...(pairs.omitted > 0 ? { omitted_pairs: pairs.omitted } : {}),
            ...(complete ? {} : { message: `${missing.length} requested recipe(s) were not found; only the matching recipes are included.` }),
          });
        }
        const queryRaw = boundedText(request.query, MAX_SEARCH_QUERY_CHARS);
        if (!queryRaw) {
          return makeResult({ termination: 'invalid_request', message: 'Compare mode requires exact recipe_ids or a non-empty query.' });
        }
        if (request.recipe_ids !== undefined && requested.ids.length === 0) {
          return makeResult({ termination: 'invalid_request', message: 'The requested recipe id list is invalid.' });
        }
        const query = queryRaw.toLowerCase();
        const scanRows = allRecipes.slice(0, maxScan);
        const scanComplete = allRecipes.length <= maxScan;
        const matches: Array<{ readonly recipe: ObsidianRecipe; readonly matchedFields: readonly string[] }> = [];
        for (const recipe of scanRows) {
          if (signal?.aborted) {
            return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
          }
          const fields = searchableFields(recipe);
          const matched = (Object.keys(fields) as Array<keyof typeof fields>)
            .filter((key) => queryField === 'all' || queryField === key)
            .filter((key) => fields[key].includes(query));
          if (matched.length > 0) matches.push({ recipe, matchedFields: matched });
        }
        if (signal?.aborted) {
          return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
        }
        if (!currentSource()) {
          return makeResult({ termination: 'changed_source', changed_source: true, message: 'The active Vault changed during the investigation. The stale result was discarded.' });
        }
        const requestedLimit = typeof request.limit === 'number' && Number.isFinite(request.limit) && request.limit > 0
          ? Math.floor(request.limit)
          : 5;
        const limit = Math.max(1, Math.min(SHISO_LIMITS.maxVaultInvestigationRecipes, requestedLimit));
        const selected = matches.slice(0, limit).map((entry) => entry.recipe);
        const omitted = Math.max(0, matches.length - selected.length);
        const selectedIds = selected.map(canonicalRecipeKey);
        const index = buildRecipeRelationshipIndex(selected.map(relationshipRecipe));
        const groups = buildSharedIngredientGroups(
          index,
          selectedIds,
          SHISO_LIMITS.maxVaultInvestigationSharedGroups,
          SHISO_LIMITS.maxVaultInvestigationSharedRecipesPerGroup,
        );
        const pairs = buildRecipePairs(index, selectedIds, SHISO_LIMITS.maxVaultInvestigationPairs);
        const coverageComplete = scanComplete && omitted === 0;
        const termination: ShisoVaultInvestigationTermination = matches.length === 0
          ? (scanComplete ? 'exhausted_matches' : 'partial')
          : coverageComplete ? 'complete' : 'partial';
        const messages: string[] = [];
        if (matches.length === 0) messages.push(`No recipes matched “${queryRaw.slice(0, 120)}”${scanComplete ? '' : ' within the bounded Vault scan'}.`);
        if (!scanComplete) messages.push(`Coverage is incomplete: scanned ${scanRows.length} of ${totalRecipes} Vault recipes.`);
        return makeResult({
          query: queryRaw,
          field: queryField,
          total_recipes: totalRecipes,
          scanned_recipes: scanRows.length,
          scan_complete: scanComplete,
          total_matches: matches.length,
          included_recipes: selected.length,
          omitted_matches: omitted,
          coverage_complete: coverageComplete,
          truncated: !coverageComplete || groups.omitted > 0 || pairs.omitted > 0,
          termination,
          recipes: Object.freeze(selected.map((recipe) => investigationDetailOf(recipe))),
          shared_ingredients: groups.groups,
          pairs: pairs.pairs,
          ...(groups.omitted > 0 ? { omitted_shared_groups: groups.omitted } : {}),
          ...(pairs.omitted > 0 ? { omitted_pairs: pairs.omitted } : {}),
          ...(messages.length > 0 ? { message: messages.join(' ') } : {}),
        });
      }

      if (mode === 'similar') {
        const sourceId = boundedText(request.source_recipe_id, SHISO_LIMITS.maxVaultRecipeIdChars);
        if (!sourceId) {
          return makeResult({ termination: 'invalid_request', message: 'Similar mode requires a canonical source recipe id.' });
        }
        const sourceRecipe = byId.get(sourceId);
        if (!sourceRecipe) {
          return makeResult({
            total_recipes: totalRecipes,
            termination: 'source_not_found',
            message: 'The source recipe is not present in the active Vault.',
          });
        }
        const scanRows = allRecipes.length <= maxScan
          ? allRecipes.slice()
          : [
              sourceRecipe,
              ...allRecipes.filter((recipe) => canonicalRecipeKey(recipe) !== sourceId).slice(0, Math.max(0, maxScan - 1)),
            ];
        const scanComplete = allRecipes.length <= maxScan;
        const index = buildRecipeRelationshipIndex(scanRows.map(relationshipRecipe));
        const requestedLimit = typeof request.limit === 'number' && Number.isFinite(request.limit) && request.limit > 0
          ? Math.floor(request.limit)
          : 5;
        const limit = Math.max(1, Math.min(SHISO_LIMITS.maxVaultInvestigationSimilarResults, requestedLimit));
        const allSimilar = findSimilarRecipes(index, sourceId, {
          limit: SHISO_LIMITS.maxVaultInvestigationSimilarResults,
        });
        if (signal?.aborted) {
          return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
        }
        if (!currentSource()) {
          return makeResult({ termination: 'changed_source', changed_source: true, message: 'The active Vault changed during the investigation. The stale result was discarded.' });
        }
        const selected = allSimilar.slice(0, limit);
        const omitted = Math.max(0, allSimilar.length - selected.length);
        const byRecipe = new Map(scanRows.map((recipe) => [canonicalRecipeKey(recipe), recipe] as const));
        const similar = selected.flatMap((entry): ShisoVaultSimilarRecipe[] => {
          const recipe = byRecipe.get(entry.recipeId);
          if (!recipe) return [];
          const sharedMeaningful = entry.sharedIngredientKeys.filter((key) => !SIMILARITY_GENERIC_INGREDIENT_KEYS.has(key));
          return [Object.freeze({
            id: boundedText(recipe.id, 240),
            title: boundedText(recipe.title, 200),
            file_path: boundedText(recipe.filePath, 500),
            recipe_revision: shisoRecipeRevision(recipe),
            category: boundedText(recipe.category, MAX_METADATA_CHARS),
            cuisine: boundedText(recipe.cuisine, MAX_METADATA_CHARS),
            tags: Object.freeze(safeTags(recipe)),
            servings: parseServings(recipe.servings),
            difficulty: boundedText(recipe.difficulty, MAX_METADATA_CHARS),
            dish_family: classifyDishFamily(index.recipeMeta.get(entry.recipeId)) ?? null,
            reason: boundedText(entry.reason, 400),
            score: Math.round(Math.max(0, Math.min(1, entry.score)) * 1000) / 1000,
            shared_ingredients: ingredientLabels(index, sharedMeaningful),
            shared_count: entry.sharedCount,
            shared_non_generic_count: entry.sharedNonGenericCount,
            ingredient_preview: investigationIngredientPreview(recipe),
          })];
        });
        const coverageComplete = scanComplete && omitted === 0;
        return makeResult({
          total_recipes: totalRecipes,
          scanned_recipes: scanRows.length,
          scan_complete: scanComplete,
          total_matches: allSimilar.length,
          included_recipes: similar.length,
          omitted_matches: omitted,
          coverage_complete: coverageComplete,
          truncated: !coverageComplete,
          termination: allSimilar.length === 0 ? 'exhausted_matches' : coverageComplete ? 'complete' : 'partial',
          source_recipe: investigationDetailOf(sourceRecipe),
          similar: Object.freeze(similar),
          ...(allSimilar.length === 0 ? { message: 'No related recipes were found by the existing recipe-relationship authority.' } : {}),
          ...(scanComplete ? {} : { message: `Coverage is incomplete: relationship search scanned ${scanRows.length} of ${totalRecipes} Vault recipes.` }),
        });
      }

      // mode === 'shared'
      const requested = resolveRequestedIds(request.recipe_ids);
      if (requested.invalid) {
        return makeResult({ termination: 'invalid_request', message: 'The requested recipe id list is invalid or exceeds six items.' });
      }
      let scope: ObsidianRecipe[];
      let missing: string[] = [];
      let scanRowsCount: number;
      let scanComplete: boolean;
      let queryRaw: string | undefined;
      if (requested.ids.length > 0) {
        scope = [];
        for (const id of requested.ids) {
          if (signal?.aborted) {
            return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
          }
          const recipe = byId.get(id);
          if (recipe) scope.push(recipe);
          else missing.push(id);
        }
        scanRowsCount = requested.ids.length;
        scanComplete = true;
      } else {
        const rawQuery = request.query === undefined ? '' : boundedText(request.query, MAX_SEARCH_QUERY_CHARS);
        queryRaw = rawQuery.length > 0 ? rawQuery : undefined;
        const scanRows = allRecipes.slice(0, maxScan);
        scanRowsCount = scanRows.length;
        scanComplete = allRecipes.length <= maxScan;
        if (queryRaw !== undefined) {
          const query = queryRaw.toLowerCase();
          scope = [];
          for (const recipe of scanRows) {
            if (signal?.aborted) {
              return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
            }
            const fields = searchableFields(recipe);
            const matched = (Object.keys(fields) as Array<keyof typeof fields>)
              .filter((key) => queryField === 'all' || queryField === key)
              .filter((key) => fields[key].includes(query));
            if (matched.length > 0) scope.push(recipe);
          }
        } else {
          scope = scanRows.slice();
        }
      }
      if (signal?.aborted) {
        return makeResult({ termination: 'cancelled', cancelled: true, message: 'The Vault investigation was cancelled. No evidence was accepted.' });
      }
      if (!currentSource()) {
        return makeResult({ termination: 'changed_source', changed_source: true, message: 'The active Vault changed during the investigation. The stale result was discarded.' });
      }
      const scopeIds = scope.map(canonicalRecipeKey).filter(Boolean);
      const index = buildRecipeRelationshipIndex(scope.map(relationshipRecipe));
      const allEligibleGroups = [...index.ingredientIndex.values()]
        .filter((entry) => entry.recipeCount >= 2 && !SIMILARITY_GENERIC_INGREDIENT_KEYS.has(entry.key));
      const participantIds = new Set<string>();
      for (const group of allEligibleGroups) for (const id of group.recipeIds) participantIds.add(id);
      const groupCandidates = buildSharedIngredientGroups(
        index,
        scopeIds,
        SHISO_LIMITS.maxVaultInvestigationSharedGroups,
        SHISO_LIMITS.maxVaultInvestigationSharedRecipesPerGroup,
      );
      const summaryIds: string[] = [];
      for (const group of groupCandidates.groups) {
        for (const id of group.recipe_ids) {
          if (summaryIds.length >= SHISO_LIMITS.maxVaultInvestigationRecipeSummaries) break;
          if (!summaryIds.includes(id)) summaryIds.push(id);
        }
        if (summaryIds.length >= SHISO_LIMITS.maxVaultInvestigationRecipeSummaries) break;
      }
      let omittedGroups = groupCandidates.omitted;
      const allowedSummaryIds = new Set(summaryIds);
      const groups = groupCandidates.groups.flatMap((group): ShisoVaultSharedIngredientGroup[] => {
        const ids = group.recipe_ids.filter((id) => allowedSummaryIds.has(id));
        if (ids.length < 2) {
          omittedGroups += 1;
          return [];
        }
        return [Object.freeze({
          ingredient: group.ingredient,
          recipe_count: group.recipe_count,
          recipe_ids: Object.freeze(ids),
          omitted_recipe_count: Math.max(0, group.recipe_count - ids.length),
        })];
      });
      const pairs = buildRecipePairs(index, summaryIds, SHISO_LIMITS.maxVaultInvestigationPairs);
      const recipeSummaries = summaryIds.flatMap((id): ShisoVaultInvestigationSummary[] => {
        const recipe = byId.get(id);
        return recipe ? [investigationSummaryOf(recipe)] : [];
      });
      const totalMatches = participantIds.size;
      const omittedMatches = Math.max(0, totalMatches - recipeSummaries.length);
      const coverageComplete = scanComplete
        && missing.length === 0
        && omittedMatches === 0
        && omittedGroups === 0
        && pairs.omitted === 0;
      const noSharedMatches = scope.length === 0 || totalMatches === 0;
      const termination: ShisoVaultInvestigationTermination = noSharedMatches
        ? ((missing.length > 0 && scope.length > 0) || !scanComplete ? 'partial' : 'exhausted_matches')
        : coverageComplete
          ? 'complete'
          : 'partial';
      const messages: string[] = [];
      if (scope.length === 0) messages.push('No recipes matched the bounded shared-ingredient investigation scope.');
      if (scope.length > 0 && totalMatches === 0) messages.push('No meaningful shared ingredients were found among the investigated recipes.');
      if (!scanComplete) messages.push(`Coverage is incomplete: scanned ${scanRowsCount} of ${totalRecipes} Vault recipes.`);
      if (missing.length > 0) messages.push(`${missing.length} requested recipe(s) were not found; only the matching recipes are included.`);
      return makeResult({
        ...(queryRaw !== undefined ? { query: queryRaw, field: queryField } : {}),
        total_recipes: totalRecipes,
        scanned_recipes: scanRowsCount,
        scan_complete: scanComplete,
        total_matches: totalMatches,
        included_recipes: recipeSummaries.length,
        omitted_matches: omittedMatches,
        coverage_complete: coverageComplete,
        truncated: !coverageComplete,
        termination,
        ...(missing.length > 0 ? { missing_recipe_ids: Object.freeze(missing) } : {}),
        recipe_summaries: Object.freeze(recipeSummaries),
        shared_ingredients: Object.freeze(groups),
        pairs: pairs.pairs,
        ...(omittedGroups > 0 ? { omitted_shared_groups: omittedGroups } : {}),
        ...(pairs.omitted > 0 ? { omitted_pairs: pairs.omitted } : {}),
        ...(messages.length > 0 ? { message: messages.join(' ') } : {}),
      });
    },
    inventoryImages: async (
      request: ShisoVaultImageInventoryRequest,
      signal?: AbortSignal,
    ): Promise<ShisoVaultImageInventoryResult> => {
      const statusFilter = request.status === 'missing'
        || request.status === 'broken'
        || request.status === 'valid'
        || request.status === 'external'
        || request.status === 'unknown'
        ? request.status
        : 'all';
      const offset = typeof request.offset === 'number' && Number.isFinite(request.offset)
        ? Math.max(0, Math.min(100000, Math.floor(request.offset)))
        : 0;
      const limit = typeof request.limit === 'number' && Number.isFinite(request.limit)
        ? Math.max(1, Math.min(MAX_IMAGE_INVENTORY_RESULTS, Math.floor(request.limit)))
        : 20;
      const allRecipes = currentRecipes();
      const scannedRecipes = allRecipes.slice(0, MAX_IMAGE_INVENTORY_SCAN);
      const counts: Record<ShisoVaultImageStatus, number> = { missing: 0, broken: 0, valid: 0, external: 0, unknown: 0 };
      const entries: ShisoVaultImageInventoryEntry[] = [];
      const assess = source.assessImageHealth;
      const initialIdentity = currentIdentity();
      const coverageComplete = allRecipes.length <= MAX_IMAGE_INVENTORY_SCAN;
      const sessionIsCurrent = (): boolean => {
        const identity = currentIdentity();
        return identity.id === initialIdentity.id && identity.source === initialIdentity.source;
      };
      const cancelledResult = (): ShisoVaultImageInventoryResult => Object.freeze({
        entries: Object.freeze([]),
        counts: Object.freeze({ ...counts }),
        scanned_recipes: 0,
        coverage_complete: coverageComplete,
        total_recipes: allRecipes.length,
        total_matches: 0,
        offset,
        limit,
        has_more: false,
        truncated: !coverageComplete,
        cancelled: true,
      });
      for (const recipe of scannedRecipes) {
        if (signal?.aborted || !sessionIsCurrent()) {
          return cancelledResult();
        }
        let health: RecipeImageHealth | null = null;
        if (assess) {
          try {
            health = await assess(recipe, signal);
          } catch {
            health = null;
          }
        }
        if (signal?.aborted || !sessionIsCurrent()) return cancelledResult();
        const status = imageStatusOf(health);
        counts[status] += 1;
        if (statusFilter !== 'all' && status !== statusFilter) continue;
        entries.push(Object.freeze({
          recipe_id: boundedText(recipe.id, 240),
          title: boundedText(recipe.title, 200),
          status,
          ...(imageReasonOf(health) !== undefined ? { reason: imageReasonOf(health)! } : {}),
        }));
      }
      if (!sessionIsCurrent()) return cancelledResult();
      const totalMatches = entries.length;
      const page = entries.slice(offset, offset + limit);
      return Object.freeze({
        entries: Object.freeze(page),
        counts: Object.freeze({ ...counts }),
        scanned_recipes: scannedRecipes.length,
        coverage_complete: coverageComplete,
        total_recipes: allRecipes.length,
        total_matches: totalMatches,
        offset,
        limit,
        has_more: offset + page.length < totalMatches,
        truncated: !coverageComplete,
      });
    },
  });
}
