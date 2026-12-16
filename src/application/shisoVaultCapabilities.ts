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

export interface ShisoVaultCapability {
  readonly getStatus: () => ShisoVaultStatus;
  readonly searchRecipes: (request: ShisoVaultSearchRequest, signal?: AbortSignal) => ShisoVaultSearchResult;
  /** Read-only, complete collection projection with whole-collection aggregates. */
  readonly indexRecipes?: (request?: ShisoVaultIndexRequest, signal?: AbortSignal) => ShisoVaultIndexResult;
  readonly getRecipe: (recipeId: string) => ShisoVaultRecipeDetail | null;
  readonly selectRecipe: (recipeId: string) => ShisoVaultSelection | null;
  readonly getSelectedRecipe: () => ShisoVaultRecipeDetail | null;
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
