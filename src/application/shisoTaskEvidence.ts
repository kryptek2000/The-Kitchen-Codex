/**
 * SHISO — bounded, application-produced recipe evidence for multi-step tasks.
 *
 * The model sees only the observation returned by the immediately preceding
 * tool call. A multi-recipe research task therefore loses the first recipe's
 * facts as soon as the second recipe is retrieved. This module keeps a small,
 * bounded, verified transcript of exactly the Vault recipe facts needed for a
 * culinary deliverable: identity, servings, timing, authored ingredients and
 * instructions. It never invents a missing value and never carries the Vault
 * filesystem or an unbounded recipe payload.
 */

import { SHISO_LIMITS, type ShisoObservation } from '../core/shiso/protocol';
import { classifyTurnRestrictions, type ShisoTurnRestrictions } from '../core/shiso/turnRestrictions';
import {
  encodeShisoEvidenceLedger,
  fitShisoEvidenceLedgerForWire,
  renderShisoEvidenceLedger,
  type ShisoEvidenceLedger,
  type ShisoLedgerKitchen,
  type ShisoLedgerNutrition,
  type ShisoLedgerRecipe,
  type ShisoLedgerSearch,
  type ShisoLedgerVault,
  type ShisoLedgerVaultRow,
} from '../core/shiso/evidenceLedger';

const MAX_RECIPES = 6;
const MAX_INGREDIENTS = 40;
const MAX_INSTRUCTIONS = 24;
const MAX_STEP_CHARS = 360;
const MAX_INVESTIGATION_EVIDENCE_CHARS = 4000;

interface RecipeEvidence {
  readonly title: string;
  readonly provenance: string;
  readonly canonicalId: string;
  readonly vaultScope: string;
  readonly revision: string;
  servings: string;
  timing: string;
  ingredients: string[];
  ingredientTotal: number;
  ingredientsTruncated: boolean;
  instructions: Map<number, string>;
  instructionTotal: number;
  instructionsTruncated: boolean;
  /** Detail source itself reported truncated instructions (not merely local capture/page coverage). */
  instructionsSourceTruncated: boolean;
}

interface KitchenSlotEvidence {
  readonly day: string;
  readonly meal: string;
  readonly title: string;
  readonly servings?: number;
  readonly resolved: boolean;
}

interface KitchenShoppingEntry {
  readonly category: string;
  readonly text: string;
  readonly checked: boolean;
}

interface KitchenEvidence {
  planRevision: string;
  shoppingRevision: string;
  slots: KitchenSlotEvidence[];
  actions: string[];
  shopping?: {
    added: number;
    combined: number;
    preserved: number;
    skipped: number;
    ambiguous: number;
    sample: string[];
  };
  shoppingEntries?: KitchenShoppingEntry[];
  shoppingTotal?: number;
  shoppingRetrieved?: number;
  cooking?: { title: string; servings: number };
  timers: Array<{ id?: string; label: string; remainingSeconds: number; running: boolean }>;
}

interface VaultIndexEntryEvidence {
  readonly id: string;
  readonly title: string;
  readonly cuisine: string | null;
  readonly category: string | null;
  readonly servings: number | null;
  readonly totalTime: string | null;
}

interface VaultIndexEvidence {
  readonly entries: Map<string, VaultIndexEntryEvidence>;
  totalRecipes: number;
  cuisines: string;
  categories: string;
  unknownCuisineCount: number;
  readonly pageOffsets: Set<number>;
  pageRequests: number;
  complete: boolean;
  lastOffset: number | null;
  lastLimit: number | null;
  nextOffset: number | null;
}

interface VaultSearchEvidence {
  readonly query: string;
  readonly field: string;
  readonly totalMatches: number;
  readonly results: readonly VaultIndexEntryEvidence[];
}

interface InvestigationEvidence {
  readonly mode: string;
  readonly termination: string;
  readonly coverageLine: string;
  readonly sharedGroups: ReadonlyArray<{
    readonly ingredient: string;
    readonly recipeCount: number;
    readonly recipeIds: readonly string[];
    readonly omittedRecipeCount: number;
  }>;
  readonly pairs: ReadonlyArray<{
    readonly recipeIds: readonly [string, string];
    readonly sharedIngredients: readonly string[];
    readonly sharedCount: number;
    readonly jaccard: number;
  }>;
  readonly similar: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly reason: string;
    readonly sharedIngredients: readonly string[];
    readonly dishFamily: string | null;
    readonly score: number;
  }>;
  readonly source: { readonly id: string; readonly title: string; readonly dishFamily: string | null } | null;
  readonly recipeRefs: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly recipeSummaries: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly cuisine: string;
    readonly category: string;
    readonly tags: readonly string[];
    readonly ingredientPreview: readonly string[];
  }>;
  readonly missingRecipeIds: readonly string[];
  readonly query: string | null;
  readonly field: string;
  readonly truncated: boolean;
}

interface NutritionEvidence {
  state: string;
  summary: string;
  coverage: string;
  reviewOpen: boolean;
  reviewCurrent: boolean;
  unsavedWorkingReview: boolean;
  resolved: number | null;
  unresolved: number | null;
  sourceBacked: number | null;
  aiEstimated: number | null;
  partialKnown: number | null;
  savedState: string;
  workingState: string;
  provenanceSource: string;
  savedCoverage: readonly [number | null, number | null, number | null, number | null, number | null] | null;
  workingCoverage: readonly [number | null, number | null, number | null, number | null, number | null] | null;
  totals: string;
  unresolvedLines: string[];
}

export interface ShisoTaskEvidenceStore {
  readonly recipes: Map<string, RecipeEvidence>;
  kitchen: KitchenEvidence | null;
  vaultIndex: VaultIndexEvidence | null;
  searches: VaultSearchEvidence[];
  nutrition: NutritionEvidence | null;
  investigation: InvestigationEvidence | null;
}

export function createShisoTaskEvidenceStore(): ShisoTaskEvidenceStore {
  return { recipes: new Map(), kitchen: null, vaultIndex: null, searches: [], nutrition: null, investigation: null };
}

function kitchenSlots(data: Record<string, unknown>): KitchenSlotEvidence[] {
  if (!Array.isArray(data['meal_plan'])) return [];
  return data['meal_plan'].slice(0, 21).flatMap((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    const day = text(row['day'], 20);
    const meal = text(row['meal'], 20);
    const title = text(row['recipe_title'], 200);
    if (!day || !meal || !title) return [];
    return [{
      day,
      meal,
      title,
      ...(typeof row['servings'] === 'number' && Number.isFinite(row['servings']) ? { servings: row['servings'] } : {}),
      resolved: row['resolved'] === true,
    }];
  });
}

function timerEvidenceRows(entries: readonly unknown[]): KitchenEvidence['timers'] {
  return entries.slice(0, 8).flatMap((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const row = entry as Record<string, unknown>;
    const label = text(row['label'], 120);
    if (!label) return [];
    return [{
      ...(typeof row['id'] === 'string' && row['id'] ? { id: text(row['id'], 120) } : {}),
      label,
      remainingSeconds: typeof row['remaining_seconds'] === 'number' && Number.isFinite(row['remaining_seconds']) ? Math.max(0, Math.floor(row['remaining_seconds'])) : 0,
      running: row['running'] === true,
    }];
  });
}

function ensureKitchen(store: ShisoTaskEvidenceStore): KitchenEvidence {
  if (store.kitchen === null) {
    store.kitchen = { planRevision: '', shoppingRevision: '', slots: [], actions: [], timers: [] };
  }
  return store.kitchen;
}

function kitchenAction(store: ShisoTaskEvidenceStore, action: string): void {
  const kitchen = ensureKitchen(store);
  kitchen.actions.push(text(action, 320));
  if (kitchen.actions.length > 8) kitchen.actions.splice(0, kitchen.actions.length - 8);
}

function text(value: unknown, limit = 400): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function ingredientText(entry: unknown): string {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return '';
  const item = entry as Record<string, unknown>;
  const authored = text(item['text'], 300);
  if (authored.length > 0) return authored;
  const amount = typeof item['amount'] === 'number' && Number.isFinite(item['amount']) ? String(item['amount']) : '';
  const unit = text(item['unit'], 40);
  const name = text(item['name'], 200);
  return `${amount} ${unit} ${name}`.trim();
}

function instructionText(entry: unknown): string {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return '';
  return text((entry as Record<string, unknown>)['text'], MAX_STEP_CHARS);
}

function instructionIndex(entry: unknown, fallback: number): number {
  if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
    const index = numberValue((entry as Record<string, unknown>)['index']);
    if (index !== null) return Math.floor(index);
  }
  return fallback;
}

function timingText(data: Record<string, unknown>): string {
  const parts = [
    ['prep', text(data['prepTime'] ?? data['prep_time'], 80)],
    ['cook', text(data['cookTime'] ?? data['cook_time'], 80)],
    ['total', text(data['totalTime'] ?? data['total_time'], 80)],
  ].filter(([, value]) => value.length > 0);
  return parts.length > 0 ? parts.map(([label, value]) => `${label}: ${value}`).join('; ') : 'not provided';
}

function identityFor(data: Record<string, unknown>): {
  title: string;
  provenance: string;
  canonicalId: string;
  vaultScope: string;
  revision: string;
  key: string;
} {
  const title = text(data['title'], 200) || 'Untitled recipe';
  const path = text(data['file_path'] ?? data['filePath'], 240);
  const canonicalId = text(data['id'] ?? data['recipe_id'] ?? data['canonical_id'], 240);
  const provenance = path.length > 0
    ? path
    : canonicalId.length > 0
      ? `Vault recipe ${canonicalId}`
      : 'Vault recipe';
  const vaultScope = text(data['vault_scope'], 80);
  const revision = text(data['recipe_revision'], 80);
  // Canonical identity binds the Vault scope and recipe identity; display
  // titles are never an identity key. A legacy surface without any canonical
  // identifier can only merge paged reads under an explicitly namespaced
  // fallback key, and server compaction still refuses to match it.
  const identityToken = canonicalId || path;
  const key = identityToken.length > 0
    ? `${vaultScope}|recipe:${canonicalId || path}`
    : `${vaultScope}|legacy-title:${title}`;
  return { title, provenance, canonicalId, vaultScope, revision, key };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function aggregateText(value: unknown, limit = 900): string {
  if (!Array.isArray(value)) return '';
  return value.slice(0, 24).flatMap((entry) => {
    const row = asRecord(entry);
    if (!row) return [];
    const label = row['value'] === null ? 'unknown' : text(row['value'], 80);
    const count = numberValue(row['count']);
    return label && count !== null ? [`${label}:${count}`] : [];
  }).join(', ').slice(0, limit);
}

function captureVaultIndex(store: ShisoTaskEvidenceStore, data: Record<string, unknown>): void {
  if (store.vaultIndex === null) {
    store.vaultIndex = {
      entries: new Map(),
      totalRecipes: 0,
      cuisines: '',
      categories: '',
      unknownCuisineCount: 0,
      pageOffsets: new Set(),
      pageRequests: 0,
      complete: false,
      lastOffset: null,
      lastLimit: null,
      nextOffset: null,
    };
  }
  const vault = store.vaultIndex;
  vault.pageRequests += 1;
  const offset = numberValue(data['offset']);
  const limit = numberValue(data['limit']);
  if (offset !== null) {
    vault.lastOffset = offset;
    vault.pageOffsets.add(offset);
  }
  if (limit !== null) vault.lastLimit = limit;
  const total = numberValue(data['total_recipes']);
  if (total !== null) vault.totalRecipes = total;
  const unknown = numberValue(data['unknown_cuisine_count']);
  if (unknown !== null) vault.unknownCuisineCount = unknown;
  const cuisines = aggregateText(data['cuisines']);
  if (cuisines) vault.cuisines = cuisines;
  const categories = aggregateText(data['categories']);
  if (categories) vault.categories = categories;
  const nextOffset = numberValue(data['next_offset']);
  vault.nextOffset = nextOffset;
  const entries = Array.isArray(data['entries']) ? data['entries'] : [];
  for (const entry of entries) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = text(row['id'], 240);
    const title = text(row['title'], 200);
    if (!id || !title) continue;
    vault.entries.set(id, {
      id,
      title,
      cuisine: typeof row['cuisine'] === 'string' && row['cuisine'].trim() ? row['cuisine'].trim().slice(0, 80) : null,
      category: typeof row['category'] === 'string' && row['category'].trim() ? row['category'].trim().slice(0, 80) : null,
      servings: numberValue(row['servings']),
      totalTime: text(row['total_time'], 60) || null,
    });
  }
  vault.complete = data['complete'] === true || (vault.totalRecipes > 0 && vault.entries.size >= vault.totalRecipes);
}

function captureVaultSearch(store: ShisoTaskEvidenceStore, data: Record<string, unknown>): void {
  const results = Array.isArray(data['results']) ? data['results'] : [];
  const mapped: VaultIndexEntryEvidence[] = [];
  for (const entry of results.slice(0, 20)) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = text(row['id'], 240);
    const title = text(row['title'], 200);
    if (!id || !title) continue;
    mapped.push({
      id,
      title,
      cuisine: typeof row['cuisine'] === 'string' && row['cuisine'].trim() ? row['cuisine'].trim().slice(0, 80) : null,
      category: typeof row['category'] === 'string' && row['category'].trim() ? row['category'].trim().slice(0, 80) : null,
      servings: numberValue(row['servings']),
      totalTime: null,
    });
  }
  const query = text(data['query'], 120);
  if (!query) return;
  const search: VaultSearchEvidence = {
    query,
    field: text(data['field'], 40) || 'all',
    totalMatches: numberValue(data['total_matches']) ?? mapped.length,
    results: mapped,
  };
  store.searches = [...store.searches.filter((entry) => !(entry.query === search.query && entry.field === search.field)), search].slice(-4);
}

function coverageNumbers(value: unknown): readonly [number | null, number | null, number | null, number | null, number | null] | null {
  const row = asRecord(value);
  if (!row) return null;
  return Object.freeze([
    numberValue(row['resolved']),
    numberValue(row['source_backed']),
    numberValue(row['ai_estimated']),
    numberValue(row['unresolved']),
    numberValue(row['partial_known']),
  ]);
}

function pickCoverageNumber(
  primary: number | null,
  nested: readonly [number | null, number | null, number | null, number | null, number | null] | null,
  index: 0 | 1 | 2 | 3 | 4,
): number | null {
  return primary ?? nested?.[index] ?? null;
}

function captureNutritionEvidence(store: ShisoTaskEvidenceStore, data: Record<string, unknown>): void {
  const saved = asRecord(data['saved_nutrition']);
  const working = asRecord(data['working_review']);
  const savedCoverage = coverageNumbers(saved?.['coverage']);
  const workingCoverage = coverageNumbers(working?.['coverage']);
  const state = text(data['nutrition_state'], 40) || 'unknown';
  const provenanceSource = text(data['provenance_source'], 40)
    || (state === 'saved' || state === 'saved_stale' ? 'saved'
      : state.startsWith('working') ? 'working'
        : state === 'legacy' ? 'legacy'
          : state === 'none' ? 'none' : 'live_review');
  const activeCoverage = provenanceSource === 'working'
    ? workingCoverage ?? savedCoverage
    : provenanceSource === 'live_review'
      ? workingCoverage ?? savedCoverage
      : provenanceSource === 'saved'
        ? savedCoverage ?? workingCoverage
        : savedCoverage ?? workingCoverage;
  const totals = data['display_totals'] ?? data['canonical_totals'] ?? null;
  const encodedTotals = totals === null ? '' : JSON.stringify(totals);
  const boundedTotals = encodedTotals.length <= 1600
    ? encodedTotals
    : '[totals detail omitted: exceeded evidence bound]';
  store.nutrition = {
    state,
    summary: text(data['summary'], 800),
    coverage: text(data['coverage_summary'], 800),
    reviewOpen: data['review_open'] === true,
    reviewCurrent: data['review_current'] === true,
    unsavedWorkingReview: data['unsaved_working_review'] === true,
    resolved: pickCoverageNumber(numberValue(data['resolved']), activeCoverage, 0),
    unresolved: pickCoverageNumber(numberValue(data['unresolved_count']), activeCoverage, 3),
    sourceBacked: pickCoverageNumber(numberValue(data['source_backed']), activeCoverage, 1),
    aiEstimated: pickCoverageNumber(numberValue(data['ai_estimated']), activeCoverage, 2),
    partialKnown: pickCoverageNumber(numberValue(data['partial_known']), activeCoverage, 4),
    savedState: saved ? text(saved['state'], 40) || 'saved' : 'none',
    workingState: working ? text(working['state'], 40) || 'working' : 'none',
    provenanceSource,
    savedCoverage,
    workingCoverage,
    totals: boundedTotals,
    unresolvedLines: Array.isArray(data['unresolved_lines'])
      ? data['unresolved_lines'].slice(0, 20).flatMap((entry) => {
          const row = asRecord(entry);
          if (!row) return [];
          const label = text(row['label'], 160) || 'authored ingredient line';
          const reason = text(row['reason'], 80) || 'unresolved';
          return [`- ${label} (${reason})`];
        })
      : [],
  };
}

function kitchenShoppingEntries(data: Record<string, unknown>): KitchenShoppingEntry[] | undefined {
  if (!Array.isArray(data['shopping'])) return undefined;
  return data['shopping'].slice(0, SHISO_LIMITS.maxKitchenShoppingItems).flatMap((entry) => {
    const row = asRecord(entry);
    if (!row) return [];
    const item = text(row['text'], 300);
    if (!item) return [];
    return [{
      category: text(row['category'], 120) || 'Shopping',
      text: item,
      checked: row['checked'] === true,
    }];
  });
}

function stringList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).flatMap((entry) => {
    const item = text(entry, maxChars);
    return item ? [item] : [];
  });
}

function captureVaultInvestigation(store: ShisoTaskEvidenceStore, data: Record<string, unknown>): void {
  const mode = text(data['mode'], 40);
  if (mode !== 'compare' && mode !== 'similar' && mode !== 'shared') return;
  const termination = text(data['termination'], 40) || 'unknown';
  const totalRecipes = numberValue(data['total_recipes']) ?? 0;
  const scannedRecipes = numberValue(data['scanned_recipes']) ?? 0;
  const scanComplete = data['scan_complete'] === true;
  const totalMatches = numberValue(data['total_matches']) ?? 0;
  const includedRecipes = numberValue(data['included_recipes']) ?? 0;
  const omittedMatches = numberValue(data['omitted_matches']) ?? 0;
  const coverageComplete = data['coverage_complete'] === true;
  const truncated = data['truncated'] === true;
  const coverageLine = [
    `mode: ${mode}`,
    `termination: ${termination}`,
    `total_recipes: ${totalRecipes}`,
    `scanned_recipes: ${scannedRecipes}`,
    `scan_complete: ${scanComplete ? 'yes' : 'no'}`,
    `total_matches: ${totalMatches}`,
    `included_recipes: ${includedRecipes}`,
    `omitted_matches: ${omittedMatches}`,
    `coverage_complete: ${coverageComplete ? 'yes' : 'no'}`,
    `truncated: ${truncated ? 'yes' : 'no'}`,
  ].join('; ');
  const query = text(data['query'], 160) || null;
  const field = text(data['field'], 40) || 'all';
  const sourceRaw = asRecord(data['source_recipe']);
  const source = sourceRaw && text(sourceRaw['id'], 240)
    ? {
        id: text(sourceRaw['id'], 240),
        title: text(sourceRaw['title'], 200) || 'Untitled recipe',
        dishFamily: text(sourceRaw['dish_family'], 40) || null,
      }
    : null;
  const similar = (Array.isArray(data['similar']) ? data['similar'] : []).slice(0, 8).flatMap((entry) => {
    const row = asRecord(entry);
    if (!row) return [];
    const id = text(row['id'], 240);
    const title = text(row['title'], 200) || 'Untitled recipe';
    if (!id) return [];
    return [{
      id,
      title,
      reason: text(row['reason'], 360),
      sharedIngredients: stringList(row['shared_ingredients'], 16, 120),
      dishFamily: text(row['dish_family'], 40) || null,
      score: numberValue(row['score']) ?? 0,
    }];
  });
  const recipeRefs = (Array.isArray(data['recipes']) ? data['recipes'] : [])
    .slice(0, MAX_RECIPES)
    .flatMap((entry) => {
      const row = asRecord(entry);
      if (!row) return [];
      const id = text(row['id'], 240);
      if (!id) return [];
      return [{ id, title: text(row['title'], 200) || 'Untitled recipe' }];
    });
  const recipeSummaries = (Array.isArray(data['recipe_summaries']) ? data['recipe_summaries'] : [])
    .slice(0, SHISO_LIMITS.maxVaultInvestigationRecipeSummaries)
    .flatMap((entry) => {
      const row = asRecord(entry);
      if (!row) return [];
      const id = text(row['id'], 240);
      if (!id) return [];
      return [{
        id,
        title: text(row['title'], 200) || 'Untitled recipe',
        cuisine: text(row['cuisine'], 80),
        category: text(row['category'], 80),
        tags: stringList(row['tags'], 12, 60),
        ingredientPreview: stringList(row['ingredient_preview'], 6, 120),
      }];
    });
  const sharedGroups = (Array.isArray(data['shared_ingredients']) ? data['shared_ingredients'] : [])
    .slice(0, SHISO_LIMITS.maxVaultInvestigationSharedGroups)
    .flatMap((entry) => {
      const row = asRecord(entry);
      if (!row) return [];
      const ingredient = text(row['ingredient'], 120);
      if (!ingredient) return [];
      const recipeIds = stringList(row['recipe_ids'], SHISO_LIMITS.maxVaultInvestigationSharedRecipesPerGroup, 240);
      return [{
        ingredient,
        recipeCount: numberValue(row['recipe_count']) ?? recipeIds.length,
        recipeIds,
        omittedRecipeCount: numberValue(row['omitted_recipe_count']) ?? 0,
      }];
    });
  const pairs = (Array.isArray(data['pairs']) ? data['pairs'] : [])
    .slice(0, SHISO_LIMITS.maxVaultInvestigationPairs)
    .flatMap((entry) => {
      const row = asRecord(entry);
      if (!row) return [];
      const ids = stringList(row['recipe_ids'], 2, 240);
      if (ids.length !== 2) return [];
      return [{
        recipeIds: [ids[0]!, ids[1]!] as const,
        sharedIngredients: stringList(row['shared_ingredients'], 16, 120),
        sharedCount: numberValue(row['shared_count']) ?? 0,
        jaccard: numberValue(row['jaccard']) ?? 0,
      }];
    });
  const missingRecipeIds = stringList(data['missing_recipe_ids'], SHISO_LIMITS.maxVaultInvestigationRecipes, 240);
  store.investigation = {
    mode,
    termination,
    coverageLine,
    sharedGroups,
    pairs,
    similar,
    source,
    recipeRefs,
    recipeSummaries,
    missingRecipeIds,
    query,
    field,
    truncated,
  };
}

function instructionCoverageComplete(
  instructions: ReadonlyMap<number, string>,
  total: number,
): boolean {
  if (!Number.isFinite(total) || total < 0 || !Number.isInteger(total)) return false;
  if (instructions.size < total) return false;
  for (let index = 0; index < total; index += 1) {
    if (!instructions.has(index)) return false;
  }
  return true;
}

function captureRecipeDetails(
  store: ShisoTaskEvidenceStore,
  data: Record<string, unknown>,
  sourceTool: ShisoObservation['tool'],
): void {
  const {
    title,
    provenance,
    canonicalId,
    vaultScope,
    revision,
    key,
  } = identityFor(data);
  const existing = store.recipes.get(key);
  const sameRevision = existing !== undefined
    && (revision.length === 0 || existing.revision.length === 0 || existing.revision === revision);
  const ingredientEntries = Array.isArray(data['ingredients']) ? data['ingredients'] : [];
  const ingredients = ingredientEntries
    .slice(0, MAX_INGREDIENTS)
    .map(ingredientText)
    .filter((entry) => entry.length > 0);
  // Paged instruction reads of the same canonical revision merge; a changed
  // revision starts a fresh detail set so stale steps cannot survive.
  const instructions = sameRevision ? existing.instructions : new Map<number, string>();
  const instructionEntries = Array.isArray(data['instructions']) ? data['instructions'] : [];
  instructionEntries.slice(0, MAX_INSTRUCTIONS).forEach((entry, index) => {
    const step = instructionText(entry);
    if (step.length > 0) instructions.set(instructionIndex(entry, index), step);
  });
  const rawInstructionTotal = numberValue(data['instructions_total']);
  const instructionTotal = Math.max(
    rawInstructionTotal ?? Math.max(instructions.size, sameRevision ? existing.instructionTotal : 0),
    instructions.size,
    sameRevision ? existing.instructionTotal : 0,
  );
  const ingredientTotal = Math.max(
    numberValue(data['ingredients_total']) ?? ingredients.length,
    ingredients.length,
  );
  const ingredientsTruncated = data['ingredients_truncated'] === true
    || ingredientEntries.length > MAX_INGREDIENTS
    || ingredients.length < ingredientTotal;
  const rawInstructionsTruncated = data['instructions_truncated'] === true;
  const instructionsSourceTruncated = (sourceTool === 'get_vault_recipe' || sourceTool === 'get_current_recipe')
    && rawInstructionsTruncated;
  const instructionsTruncated = rawInstructionsTruncated
    || instructionEntries.length > MAX_INSTRUCTIONS
    || !instructionCoverageComplete(instructions, instructionTotal);
  const declaredEvidence =
    (numberValue(data['ingredients_total']) ?? 0) > 0
    || (numberValue(data['instructions_total']) ?? 0) > 0
    || data['ingredients_truncated'] === true
    || data['instructions_truncated'] === true
    || data['instructions_complete'] === false;
  if (ingredients.length === 0 && instructions.size === 0 && !declaredEvidence) return;
  store.recipes.delete(key);
  store.recipes.set(key, {
    title,
    provenance,
    canonicalId,
    vaultScope,
    revision,
    servings: data['servings'] === undefined || data['servings'] === null ? 'not provided' : text(String(data['servings']), 40),
    timing: timingText(data),
    ingredients,
    ingredientTotal,
    ingredientsTruncated,
    instructions,
    instructionTotal,
    instructionsTruncated,
    instructionsSourceTruncated,
  });
}

/**
 * Captures only a successful Vault recipe read or composite investigation.
 * Other observations are ignored, so the evidence store cannot become an
 * arbitrary tool-output sink.
 */
export function captureShisoTaskEvidence(
  store: ShisoTaskEvidenceStore,
  observation: ShisoObservation,
): void {
  if (!observation.ok) return;
  if (observation.tool === 'get_kitchen_context' || observation.tool === 'propose_kitchen_task' || observation.tool === 'update_meal_plan' || observation.tool === 'prepare_shopping_list' || observation.tool === 'start_cooking_mode' || observation.tool === 'manage_timer') {
    const data = observation.data;
    // A success receipt without the authoritative plan snapshot cannot be paired
    // with previously captured slots; ignore it rather than advance revisions.
    if ((observation.tool === 'get_kitchen_context' || observation.tool === 'update_meal_plan') && !Array.isArray(data['meal_plan'])) return;
    const kitchen = ensureKitchen(store);
    if (observation.tool === 'propose_kitchen_task') {
      const receipts = Array.isArray(data['receipts']) ? data['receipts'] : [];
      for (const entry of receipts.slice(0, 8)) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const receipt = entry as Record<string, unknown>;
        const summary = text(receipt['summary'], 300);
        if (summary) kitchenAction(store, `kitchen task: ${summary}`);
      }
      return;
    }
    if (observation.tool === 'get_kitchen_context' || observation.tool === 'update_meal_plan') {
      if (observation.tool === 'get_kitchen_context') {
        if (Array.isArray(data['timers'])) kitchen.timers = timerEvidenceRows(data['timers']);
        const cookingRow = data['cooking'] !== null && typeof data['cooking'] === 'object' && !Array.isArray(data['cooking'])
          ? data['cooking'] as Record<string, unknown>
          : null;
        const cookingTitle = cookingRow ? text(cookingRow['recipe_title'], 200) : '';
        if (cookingTitle) {
          kitchen.cooking = { title: cookingTitle, servings: typeof cookingRow?.['servings'] === 'number' ? cookingRow['servings'] : 0 };
        } else {
          delete kitchen.cooking;
        }
      }
      kitchen.planRevision = text(data['plan_revision'], 80);
      kitchen.shoppingRevision = text(data['shopping_revision'], 80);
      const slots = kitchenSlots(data);
      if (Array.isArray(data['meal_plan'])) kitchen.slots = slots;
      if (observation.tool === 'get_kitchen_context') {
        const entries = kitchenShoppingEntries(data);
        if (entries !== undefined) {
          kitchen.shoppingEntries = entries;
          const rawShopping = Array.isArray(data['shopping']) ? data['shopping'] : [];
          kitchen.shoppingTotal = numberValue(data['shopping_total']) ?? rawShopping.length;
          kitchen.shoppingRetrieved = numberValue(data['shopping_returned']) ?? entries.length;
        }
      }
      if (observation.tool === 'update_meal_plan') {
        const applied = Array.isArray(data['applied']) ? data['applied'].length : 0;
        const failed = Array.isArray(data['failed']) ? data['failed'].length : 0;
        const persistence = text(data['persistence'], 40);
        kitchenAction(store, `Meal plan: ${applied} applied, ${failed} failed, persistence=${persistence}${data['shopping_needs_refresh'] === true ? ', shopping_needs_refresh=true' : ''}${data['superseded'] === true ? ', superseded=true' : ''}`);
      }
    }
    if (observation.tool === 'prepare_shopping_list') {
      kitchen.shoppingRevision = text(data['shopping_revision'], 80);
      const added = Array.isArray(data['added']) ? data['added'] : [];
      const combined = Array.isArray(data['combined']) ? data['combined'] : [];
      const skipped = Array.isArray(data['skipped']) ? data['skipped'] : [];
      const ambiguous = Array.isArray(data['ambiguous']) ? data['ambiguous'] : [];
      kitchen.shopping = {
        added: added.length,
        combined: combined.length,
        preserved: typeof data['preserved_categories'] === 'number' ? data['preserved_categories'] : 0,
        skipped: skipped.length,
        ambiguous: ambiguous.length,
        sample: added.slice(0, 8).map((entry) => {
          if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return '';
          return text((entry as Record<string, unknown>)['text'], 120);
        }).filter(Boolean),
      };
      const entries = kitchenShoppingEntries(data);
      if (entries !== undefined) {
        kitchen.shoppingEntries = entries;
        const rawShopping = Array.isArray(data['shopping']) ? data['shopping'] : [];
        kitchen.shoppingTotal = numberValue(data['shopping_total']) ?? rawShopping.length;
        kitchen.shoppingRetrieved = numberValue(data['shopping_returned']) ?? entries.length;
      }
      kitchenAction(store, `Shopping list: ${added.length} added, ${combined.length} combined, ${skipped.length} skipped, ${ambiguous.length} ambiguous, persistence=${text(data['persistence'], 40)}${data['superseded'] === true ? ', superseded=true' : ''}`);
    }
    if (observation.tool === 'start_cooking_mode') {
      const title = text(data['recipe_title'], 200);
      const servings = typeof data['servings'] === 'number' ? data['servings'] : 0;
      if (title) kitchen.cooking = { title, servings };
      kitchenAction(store, `Cooking mode: ${title} at ${servings} servings`);
    }
    if (observation.tool === 'manage_timer') {
      const action = text(data['action'], 20);
      if (Array.isArray(data['timers'])) kitchen.timers = timerEvidenceRows(data['timers']);
      const timer = data['timer'];
      if (timer !== null && typeof timer === 'object' && !Array.isArray(timer)) {
        const row = timer as Record<string, unknown>;
        const label = text(row['label'], 120);
        if (label) {
          const view = {
            ...(typeof row['id'] === 'string' && row['id'] ? { id: text(row['id'], 120) } : {}),
            label,
            remainingSeconds: typeof row['remaining_seconds'] === 'number' && Number.isFinite(row['remaining_seconds']) ? Math.max(0, Math.floor(row['remaining_seconds'])) : 0,
            running: row['running'] === true,
          };
          kitchenAction(store, `Timer ${action}: ${label}, remaining=${view.remainingSeconds}s, running=${view.running}`);
          const index = view.id ? kitchen.timers.findIndex((entry) => entry.id === view.id) : -1;
          if (index >= 0) {
            kitchen.timers[index] = view;
          } else if (action === 'start' || action === 'resume' || action === 'pause') {
            kitchen.timers = [...kitchen.timers, view].slice(-8);
          }
        }
      } else if (action === 'cancel') {
        const cancelledId = text(data['cancelled_timer_id'], 120);
        kitchen.timers = cancelledId ? kitchen.timers.filter((entry) => entry.id !== cancelledId) : kitchen.timers;
        kitchenAction(store, `Timer cancel: ${cancelledId}`);
      }
      if (action === 'cancel') {
        const cancelledId = text(data['cancelled_timer_id'], 120)
          || (timer !== null && typeof timer === 'object' && !Array.isArray(timer) ? text((timer as Record<string, unknown>)['id'], 120) : '');
        if (cancelledId) kitchen.timers = kitchen.timers.filter((entry) => entry.id !== cancelledId);
      }
    }
    return;
  }
  if (observation.tool === 'search_vault_recipes') {
    captureVaultSearch(store, observation.data);
    return;
  }
  if (observation.tool === 'get_vault_index') {
    captureVaultIndex(store, observation.data);
    return;
  }
  if (observation.tool === 'get_nutrition_review') {
    captureNutritionEvidence(store, observation.data);
    return;
  }
  if (observation.tool === 'investigate_vault_recipes') {
    const data = observation.data;
    captureVaultInvestigation(store, data);
    const vaultScope = text(data['vault_scope'], 80);
    const recipes = Array.isArray(data['recipes']) ? data['recipes'] : [];
    for (const entry of recipes.slice(0, MAX_RECIPES)) {
      const row = asRecord(entry);
      if (!row) continue;
      captureRecipeDetails(store, {
        ...row,
        ...(vaultScope ? { vault_scope: vaultScope } : {}),
      }, 'investigate_vault_recipes');
    }
    const source = asRecord(data['source_recipe']);
    if (source) {
      captureRecipeDetails(store, {
        ...source,
        ...(vaultScope ? { vault_scope: vaultScope } : {}),
      }, 'investigate_vault_recipes');
    }
    return;
  }
  if (observation.tool !== 'get_vault_recipe' && observation.tool !== 'get_current_recipe') return;
  captureRecipeDetails(store, observation.data, observation.tool);
}

function buildLedgerKitchen(kitchen: KitchenEvidence): ShisoLedgerKitchen {
  const entries = kitchen.shoppingEntries ?? [];
  const total = kitchen.shoppingTotal ?? entries.length;
  const retrieved = kitchen.shoppingRetrieved ?? entries.length;
  const heading = total === retrieved && total === entries.length
    ? `Current shopping list (${total} item${total === 1 ? '' : 's'}):`
    : `Current shopping list: ${total} total entries; ${retrieved} retrieved; ${entries.length} accumulated.`;
  return {
    p: kitchen.planRevision,
    s: kitchen.shoppingRevision,
    ...(kitchen.slots.length > 0
      ? {
          mp: kitchen.slots.slice(0, 21).map((slot) => [
            slot.day,
            slot.meal,
            slot.title,
            slot.servings ?? null,
            slot.resolved ? 1 : 0,
          ] as const),
        }
      : {}),
    ...(kitchen.actions.length > 0 ? { a: [...kitchen.actions] } : {}),
    ...(kitchen.shopping
      ? {
          sh: [
            kitchen.shopping.added,
            kitchen.shopping.combined,
            kitchen.shopping.preserved,
            kitchen.shopping.skipped,
            kitchen.shopping.ambiguous,
            [...kitchen.shopping.sample],
          ] as const,
        }
      : {}),
    ...(kitchen.shoppingEntries !== undefined
      ? {
          st: {
            total,
            retrieved,
            accumulated: entries.length,
            entries: entries.map((entry) => [entry.category, entry.text, entry.checked ? 1 : 0] as const),
          },
          h: heading,
        }
      : {}),
    ...(kitchen.cooking ? { ck: [kitchen.cooking.title, kitchen.cooking.servings] as const } : {}),
    ...(kitchen.timers.length > 0
      ? {
          tm: kitchen.timers.slice(0, 8).map((timer) => [
            timer.id ?? '',
            timer.label,
            timer.remainingSeconds,
            timer.running ? 1 : 0,
          ] as const),
        }
      : {}),
  };
}

function buildLedgerVault(vault: VaultIndexEvidence): ShisoLedgerVault {
  const rows: ShisoLedgerVaultRow[] = [...vault.entries.values()].map((entry) => [
    entry.id,
    entry.title,
    entry.cuisine,
    entry.category,
  ]);
  return {
    t: vault.totalRecipes,
    c: vault.complete ? 1 : 0,
    u: vault.unknownCuisineCount,
    cu: vault.cuisines,
    ca: vault.categories,
    p: vault.pageRequests,
    up: vault.pageOffsets.size,
    lo: vault.lastOffset,
    ll: vault.lastLimit,
    no: vault.nextOffset,
    a: rows.length,
    m: 'd',
    r: rows,
    h: `total_recipes: ${vault.totalRecipes}; unique_rows_accumulated: ${rows.length}; complete: ${vault.complete ? 'yes' : 'no'}`,
  };
}

function buildLedgerSearch(search: VaultSearchEvidence): ShisoLedgerSearch {
  return {
    q: search.query,
    f: search.field,
    tm: search.totalMatches,
    r: search.results.map((entry) => [entry.id, entry.title, entry.cuisine, entry.category] as const),
  };
}

function buildLedgerNutrition(nutrition: NutritionEvidence): ShisoLedgerNutrition {
  return {
    state: nutrition.state,
    summary: nutrition.summary,
    coverage: nutrition.coverage,
    reviewOpen: nutrition.reviewOpen ? 1 : 0,
    reviewCurrent: nutrition.reviewCurrent ? 1 : 0,
    unsavedWorkingReview: nutrition.unsavedWorkingReview ? 1 : 0,
    resolved: nutrition.resolved,
    unresolved: nutrition.unresolved,
    sourceBacked: nutrition.sourceBacked,
    aiEstimated: nutrition.aiEstimated,
    partialKnown: nutrition.partialKnown,
    savedState: nutrition.savedState,
    workingState: nutrition.workingState,
    provenanceSource: nutrition.provenanceSource,
    ...(nutrition.savedCoverage ? { savedCoverage: nutrition.savedCoverage } : {}),
    ...(nutrition.workingCoverage ? { workingCoverage: nutrition.workingCoverage } : {}),
    totals: nutrition.totals,
    unresolvedLines: nutrition.unresolvedLines,
  };
}

function buildLedgerRecipe(recipe: RecipeEvidence): ShisoLedgerRecipe {
  const steps = [...recipe.instructions.entries()].sort(([a], [b]) => a - b);
  const noteParts: string[] = [];
  if (recipe.ingredientsTruncated) noteParts.push(`ingredients truncated to ${recipe.ingredients.length} captured of ${recipe.ingredientTotal}`);
  if (recipe.instructionsTruncated) noteParts.push(`instructions truncated to ${steps.length} captured of ${recipe.instructionTotal}`);
  return {
    t: recipe.title,
    ...(recipe.canonicalId ? { id: recipe.canonicalId } : {}),
    ...(recipe.vaultScope ? { v: recipe.vaultScope } : {}),
    ...(recipe.revision ? { rv: recipe.revision } : {}),
    ...(recipe.provenance ? { p: recipe.provenance } : {}),
    s: recipe.servings,
    ti: recipe.timing,
    gi: [...recipe.ingredients],
    it: steps.map(([index, step]) => [index, step] as const),
    gt: recipe.ingredientTotal,
    nt: recipe.instructionTotal,
    ...(recipe.ingredientsTruncated ? { gtr: 1 as const } : {}),
    ...(recipe.instructionsTruncated ? { itr: 1 as const } : {}),
    ...(noteParts.length > 0 ? { note: noteParts.join('; ') } : {}),
  };
}

function buildInvestigationLedgerText(investigation: InvestigationEvidence): string {
  const lines: string[] = [
    'VAULT INVESTIGATION EVIDENCE (application-derived; read-only)',
    investigation.coverageLine,
  ];
  if (investigation.query !== null) {
    lines.push(`query: "${investigation.query}" (${investigation.field})`);
  }
  if (investigation.missingRecipeIds.length > 0) {
    lines.push(`missing_recipe_ids: ${investigation.missingRecipeIds.join(', ')}`);
  }
  if (investigation.source !== null) {
    lines.push(`source recipe: ${investigation.source.id} | ${investigation.source.title}${investigation.source.dishFamily ? ` | family: ${investigation.source.dishFamily}` : ''}`);
  }
  if (investigation.similar.length > 0) {
    lines.push('similar recipes (application relationship authority):');
    for (const entry of investigation.similar) {
      lines.push(
        `- ${entry.id} | ${entry.title}` +
        `${entry.dishFamily ? ` | family: ${entry.dishFamily}` : ''}` +
        ` | ${entry.reason}` +
        `${entry.sharedIngredients.length > 0 ? ` | shared ingredients: ${entry.sharedIngredients.join(', ')}` : ''}` +
        ` | score: ${entry.score}`,
      );
    }
  }
  if (investigation.recipeRefs.length > 0) {
    lines.push('recipe identities:');
    for (const recipe of investigation.recipeRefs) {
      lines.push(`- ${recipe.id} | ${recipe.title}`);
    }
  }
  if (investigation.recipeSummaries.length > 0) {
    lines.push('referenced recipes:');
    for (const recipe of investigation.recipeSummaries) {
      lines.push(
        `- ${recipe.id} | ${recipe.title} | ${recipe.cuisine || 'unknown cuisine'} | ${recipe.category || 'uncategorized'}` +
        `${recipe.tags.length > 0 ? ` | tags: ${recipe.tags.join(', ')}` : ''}` +
        `${recipe.ingredientPreview.length > 0 ? ` | ingredient preview: ${recipe.ingredientPreview.join('; ')}` : ''}`,
      );
    }
  }
  if (investigation.sharedGroups.length > 0) {
    lines.push('shared meaningful ingredients:');
    for (const group of investigation.sharedGroups) {
      lines.push(
        `- ${group.ingredient} (${group.recipeCount} recipe(s)` +
        `${group.omittedRecipeCount > 0 ? `, ${group.omittedRecipeCount} omitted` : ''}): ${group.recipeIds.join(', ')}`,
      );
    }
  }
  if (investigation.pairs.length > 0) {
    lines.push('recipe pairs (shared meaningful ingredients):');
    for (const pair of investigation.pairs) {
      lines.push(
        `- ${pair.recipeIds[0]} + ${pair.recipeIds[1]} | shared: ${pair.sharedIngredients.join(', ')} | shared_count: ${pair.sharedCount} | jaccard: ${pair.jaccard}`,
      );
    }
  }
  let output = '';
  for (const line of lines) {
    const next = output.length > 0 ? `${output}\n${line}` : line;
    if (next.length > MAX_INVESTIGATION_EVIDENCE_CHARS) {
      return `${output}\n... additional relationship evidence omitted from the bounded ledger.`;
    }
    output = next;
  }
  return output;
}

export function buildShisoEvidenceLedger(store: ShisoTaskEvidenceStore): ShisoEvidenceLedger {
  const hasIndex = store.vaultIndex !== null;
  const recipes = [...store.recipes.values()].slice(-MAX_RECIPES).map(buildLedgerRecipe);
  const investigationText = store.investigation !== null
    ? buildInvestigationLedgerText(store.investigation)
    : '';
  return {
    v: 2,
    ...(store.kitchen !== null ? { k: buildLedgerKitchen(store.kitchen) } : {}),
    ...(store.vaultIndex !== null ? { i: buildLedgerVault(store.vaultIndex) } : {}),
    ...(!hasIndex && store.searches.length > 0
      ? { s: store.searches.slice(-4).map(buildLedgerSearch) }
      : {}),
    ...(store.nutrition !== null ? { n: buildLedgerNutrition(store.nutrition) } : {}),
    ...(recipes.length > 0 ? { r: recipes } : {}),
    ...(investigationText.length > 0 ? { x: investigationText } : {}),
  };
}

export type ShisoVaultRelationshipMode = 'compare' | 'similar' | 'shared';

/**
 * A bounded, application-derived evidence gap for the current user objective.
 * This is internal orchestration metadata used to decide whether a model reply
 * may end the turn; it is never presented as the user's answer.
 */
export interface ShisoTaskEvidenceDetailIssue {
  readonly id: string;
  readonly title: string;
  readonly recorded: boolean;
  readonly ingredientsCaptured: number;
  readonly ingredientsTotal: number;
  readonly ingredientsIncomplete: boolean;
  readonly ingredientsTruncated: boolean;
  readonly ingredientsRetrievable: boolean;
  readonly instructionsCaptured: number;
  readonly instructionsTotal: number;
  readonly instructionsIncomplete: boolean;
  readonly instructionsTruncated: boolean;
  readonly instructionsRetrievable: boolean;
  readonly instructionsPaginationAvailable: boolean;
}

export interface ShisoTaskEvidenceGap {
  readonly kind: 'vault_investigation' | 'recipe_details';
  readonly mode: ShisoVaultRelationshipMode;
  readonly missing: readonly { readonly id: string; readonly title: string }[];
  /** Detailed incompleteness for recipe_details gaps; never model-supplied. */
  readonly detailIssues?: readonly ShisoTaskEvidenceDetailIssue[];
}

export interface ShisoTaskEvidenceGapOptions {
  /** Current-turn authority: an explicit no-Vault instruction disables the gate. */
  readonly turnRestrictions?: ShisoTurnRestrictions;
  readonly vaultInvestigationAvailable?: boolean;
  readonly recipeReadAvailable?: boolean;
  /** Read-only pagination for the CURRENT active recipe (never a candidate switch). */
  readonly recipePaginationAvailable?: boolean;
  readonly activeRecipeAvailable?: boolean;
  /** Canonical id of the owner's active recipe; only it may use active pagination. */
  readonly activeRecipeId?: string | null;
  readonly investigationFailed?: boolean;
  readonly attemptedRecipeReadIds?: ReadonlySet<string>;
}

const NUMBER_WORD_VALUES: Readonly<Record<string, number>> = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
});

function normalizedObjective(message: string): string {
  return String(message ?? '')
    .normalize('NFKC')
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function requestedVaultRelationshipMode(message: string): ShisoVaultRelationshipMode | null {
  const text = normalizedObjective(message);
  if (text.length === 0) return null;
  const similarPattern =
    /\b(?:similar|comparable)\b[^.!?]{0,100}\b(?:recipes?|dishes?|meals?|dinners?|salads?|soups?|active\s+recipe|current\s+recipe|vault)\b/i;
  const similarAfterNoun =
    /\b(?:recipes?|dishes?|meals?|dinners?|salads?|soups?)\b[^.!?]{0,100}\b(?:similar|comparable)\b/i;
  if (similarPattern.test(text) || similarAfterNoun.test(text)) return 'similar';
  const sharedPattern =
    /\b(?:share|shares|sharing|shared|common|overlap|overlapping|same)\b[^.!?]{0,100}\b(?:ingredients?|components?|foods?)\b/i;
  const sharedAfterNoun =
    /\b(?:ingredients?|components?|foods?)\b[^.!?]{0,80}\b(?:in\s+common|shared|overlap|overlapping)\b/i;
  if (sharedPattern.test(text) || sharedAfterNoun.test(text)) return 'shared';
  const comparePattern =
    /\b(?:compare|comparison|contrast|versus|vs\.?|rank)\b[^.!?]{0,100}\b(?:recipes?|dishes?|meals?|dinners?|salads?|soups?|options?|candidates?)\b/i;
  const compareAfterNoun =
    /\b(?:recipes?|dishes?|meals?|dinners?|salads?|soups?)\b[^.!?]{0,80}\b(?:compare|comparison|contrast|versus|vs\.?|rank)\b/i;
  if (comparePattern.test(text) || compareAfterNoun.test(text)) return 'compare';
  return null;
}

function requestedVaultItemCount(message: string): number | null {
  const text = normalizedObjective(message);
  const match = /\b(one|two|three|four|five|six|seven|eight|[1-8])\b\s+(?:(?:[a-z][a-z-]*)\s+){0,4}(?:recipes?|dishes?|dinners?|meals?|salads?|soups?|options?|candidates?)\b/i.exec(text);
  if (!match?.[1]) return null;
  const raw = match[1].toLowerCase();
  return NUMBER_WORD_VALUES[raw] ?? Number(raw);
}

function findRecipeEvidence(
  store: ShisoTaskEvidenceStore,
  id: string,
): RecipeEvidence | undefined {
  if (!id) return undefined;
  for (const recipe of store.recipes.values()) {
    if (recipe.canonicalId === id) return recipe;
  }
  return undefined;
}

function recipeIngredientsComplete(recipe: RecipeEvidence): boolean {
  return !recipe.ingredientsTruncated && recipe.ingredients.length >= recipe.ingredientTotal;
}

function recipeInstructionsComplete(recipe: RecipeEvidence): boolean {
  return !recipe.instructionsTruncated && instructionCoverageComplete(recipe.instructions, recipe.instructionTotal);
}

/**
 * Full recipe evidence requires BOTH complete ingredient lines and complete
 * instructions. Existing totals and truncation/pagination state determine this;
 * a partial record is never promoted to full evidence.
 */
function recipeEvidenceComplete(recipe: RecipeEvidence): boolean {
  return recipeIngredientsComplete(recipe) && recipeInstructionsComplete(recipe);
}

function completeRecipeCount(store: ShisoTaskEvidenceStore): number {
  let count = 0;
  for (const recipe of store.recipes.values()) {
    if (recipeEvidenceComplete(recipe)) count += 1;
  }
  return count;
}

function hasFullRecipeEvidence(store: ShisoTaskEvidenceStore, id: string): boolean {
  const recipe = findRecipeEvidence(store, id);
  return recipe !== undefined && recipeEvidenceComplete(recipe);
}

function capturedInstructionCount(recipe: RecipeEvidence): number {
  let count = 0;
  for (const index of recipe.instructions.keys()) {
    if (index >= 0 && index < recipe.instructionTotal) count += 1;
  }
  return count;
}

function detailIssueFor(
  entry: { readonly id: string; readonly title: string },
  recipe: RecipeEvidence | undefined,
  options: ShisoTaskEvidenceGapOptions,
): ShisoTaskEvidenceDetailIssue {
  if (recipe === undefined) {
    return Object.freeze({
      id: entry.id,
      title: entry.title || 'Untitled recipe',
      recorded: false,
      ingredientsCaptured: 0,
      ingredientsTotal: 0,
      ingredientsIncomplete: false,
      ingredientsTruncated: false,
      ingredientsRetrievable: false,
      instructionsCaptured: 0,
      instructionsTotal: 0,
      instructionsIncomplete: false,
      instructionsTruncated: false,
      instructionsRetrievable: false,
      instructionsPaginationAvailable: false,
    });
  }
  const ingredientsIncomplete = !recipeIngredientsComplete(recipe);
  const instructionsIncomplete = !recipeInstructionsComplete(recipe);
  const activePaginationAvailable = instructionsIncomplete
    && options.recipePaginationAvailable === true
    && typeof options.activeRecipeId === 'string'
    && options.activeRecipeId.length > 0
    && options.activeRecipeId === entry.id;
  const vaultReadPaginationAvailable = instructionsIncomplete
    && options.recipeReadAvailable !== false
    && !recipe.instructionsSourceTruncated;
  return Object.freeze({
    id: entry.id,
    title: entry.title || recipe.title || 'Untitled recipe',
    recorded: true,
    ingredientsCaptured: recipe.ingredients.length,
    ingredientsTotal: recipe.ingredientTotal,
    ingredientsIncomplete,
    ingredientsTruncated: recipe.ingredientsTruncated,
    // There is no ingredient pagination capability; a partial/capped ingredient
    // list cannot be expanded with the existing tools.
    ingredientsRetrievable: false,
    instructionsCaptured: capturedInstructionCount(recipe),
    instructionsTotal: recipe.instructionTotal,
    instructionsIncomplete,
    instructionsTruncated: recipe.instructionsTruncated,
    // Read-only retrieval only: paged get_vault_recipe by canonical id, or
    // get_current_recipe pagination when the candidate IS the active recipe.
    // No automatic candidate selection is ever part of evidence recovery.
    instructionsRetrievable: activePaginationAvailable || vaultReadPaginationAvailable,
    instructionsPaginationAvailable: activePaginationAvailable,
  });
}

function inspectRecipeEvidence(
  store: ShisoTaskEvidenceStore,
  entries: ReadonlyArray<{ readonly id: string; readonly title: string }>,
  options: ShisoTaskEvidenceGapOptions,
): {
  readonly missing: readonly { readonly id: string; readonly title: string }[];
  readonly detailIssues: readonly ShisoTaskEvidenceDetailIssue[];
} {
  const missing: Array<{ readonly id: string; readonly title: string }> = [];
  const detailIssues: ShisoTaskEvidenceDetailIssue[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.id || seen.has(entry.id)) continue;
    const existing = findRecipeEvidence(store, entry.id);
    if (existing !== undefined) {
      if (recipeEvidenceComplete(existing)) continue;
      seen.add(entry.id);
      missing.push(Object.freeze({ id: entry.id, title: entry.title || 'Untitled recipe' }));
      detailIssues.push(detailIssueFor(entry, existing, options));
      continue;
    }
    // A failed/empty read that was already attempted must not trap the bounded
    // loop asking for it repeatedly. A recorded partial recipe is handled above
    // and remains incomplete until the evidence itself is expanded.
    if (options.attemptedRecipeReadIds?.has(entry.id) === true) continue;
    seen.add(entry.id);
    missing.push(Object.freeze({ id: entry.id, title: entry.title || 'Untitled recipe' }));
    detailIssues.push(detailIssueFor(entry, undefined, options));
  }
  return {
    missing: Object.freeze(missing),
    detailIssues: Object.freeze(detailIssues),
  };
}

/**
 * CKI-01-F3 — detects when a Vault relationship/research reply is premature
 * because the existing evidence ledger still lacks the investigation result or
 * the full candidate recipes needed for synthesis. This is purely structural
 * over verified application evidence and the user's requested outcome; it never
 * executes anything and never produces user-facing answer text.
 */
export function pendingShisoTaskEvidenceGap(
  userMessage: string,
  store: ShisoTaskEvidenceStore,
  options: ShisoTaskEvidenceGapOptions = {},
): ShisoTaskEvidenceGap | null {
  // Explicit current-turn authority: a user instruction prohibiting Vault
  // access disables Vault investigation/recovery orchestration entirely.
  // Capability execution independently blocks Vault tools with the same
  // existing turn-restriction mechanism.
  const restrictions = options.turnRestrictions ?? classifyTurnRestrictions(userMessage);
  if (restrictions.prohibitVaultAccess) return null;
  const requestedMode = requestedVaultRelationshipMode(userMessage);
  const investigation = store.investigation;

  // Once an authoritative similarity result exists, the concrete candidates
  // must have full recipe records before a final recommendation/comparison.
  if (investigation?.mode === 'similar') {
    if (options.recipeReadAvailable === false) return null;
    const inspected = inspectRecipeEvidence(store, investigation.similar, options);
    return inspected.missing.length > 0
      ? Object.freeze({
          kind: 'recipe_details',
          mode: 'similar',
          missing: inspected.missing,
          detailIssues: inspected.detailIssues,
        })
      : null;
  }

  if (requestedMode === 'similar') {
    if (options.vaultInvestigationAvailable === false || options.investigationFailed === true) return null;
    if (options.activeRecipeAvailable === false) return null;
    return Object.freeze({ kind: 'vault_investigation', mode: 'similar', missing: Object.freeze([]) });
  }

  if (requestedMode === 'shared' || requestedMode === 'compare') {
    if (investigation?.mode === requestedMode) {
      if (requestedMode === 'compare' && options.recipeReadAvailable !== false) {
        const inspected = inspectRecipeEvidence(store, investigation.recipeRefs, options);
        if (inspected.missing.length > 0) {
          return Object.freeze({
            kind: 'recipe_details',
            mode: 'compare',
            missing: inspected.missing,
            detailIssues: inspected.detailIssues,
          });
        }
      }
      return null;
    }
    const requestedCount = requestedVaultItemCount(userMessage);
    if (requestedCount !== null && requestedCount >= 2 && completeRecipeCount(store) >= requestedCount) {
      return null;
    }
    if (options.vaultInvestigationAvailable === false || options.investigationFailed === true) return null;
    if (
      store.vaultIndex !== null &&
      store.vaultIndex.totalRecipes > 0 &&
      store.vaultIndex.totalRecipes < 2
    ) {
      return null;
    }
    return Object.freeze({ kind: 'vault_investigation', mode: requestedMode, missing: Object.freeze([]) });
  }

  return null;
}

function issueCounts(issue: ShisoTaskEvidenceDetailIssue): string {
  const parts: string[] = [];
  if (issue.ingredientsIncomplete) {
    parts.push(`ingredients ${issue.ingredientsCaptured}/${issue.ingredientsTotal}${issue.ingredientsTruncated ? ' truncated' : ' incomplete'}`);
  }
  if (issue.instructionsIncomplete) {
    parts.push(`instructions ${issue.instructionsCaptured}/${issue.instructionsTotal}${issue.instructionsTruncated ? ' truncated' : ' incomplete'}`);
  }
  return parts.join(', ');
}

/** Formats a bounded internal continuation requirement for the model prompt. */
export function formatShisoTaskEvidenceGap(gap: ShisoTaskEvidenceGap): string {
  if (gap.kind === 'vault_investigation') {
    return `Verified Vault evidence is incomplete: no completed ${gap.mode} relationship investigation is in the ledger. Use the existing investigate_vault_recipes capability before producing a final answer; do not stop with a plan or promise.`;
  }
  const issues = gap.detailIssues ?? [];
  const recordedIssues = issues.filter((issue) => issue.recorded);
  const unrecorded = issues.filter((issue) => !issue.recorded);
  if (recordedIssues.length === 0) {
    const shown = gap.missing.slice(0, 3).map((entry) => {
      const title = entry.title.slice(0, 40);
      const id = entry.id.slice(0, 40);
      return `${title} [${id}]`;
    }).join('; ');
    const extra = gap.missing.length > 3 ? `; plus ${gap.missing.length - 3} more` : '';
    return `Verified Vault evidence is incomplete: full recipe details are missing for ${gap.missing.length} candidate recipe${gap.missing.length === 1 ? '' : 's'}: ${shown}${extra}. Read the missing full recipes with get_vault_recipe before synthesizing the final answer.`;
  }
  const shown = recordedIssues.slice(0, 2).map((issue) => {
    const counts = issueCounts(issue);
    return `${issue.title.slice(0, 32)} [${issue.id.slice(0, 32)}]${counts ? `: ${counts}` : ''}`;
  }).join('; ');
  const extra = recordedIssues.length > 2 ? `; plus ${recordedIssues.length - 2} more` : '';
  const actions: string[] = [];
  if (unrecorded.length > 0) {
    actions.push(`read ${unrecorded.length} unread recipe(s) with get_vault_recipe`);
  }
  if (recordedIssues.some((issue) => issue.instructionsIncomplete && issue.instructionsRetrievable)) {
    if (recordedIssues.some((issue) => issue.instructionsIncomplete && issue.instructionsPaginationAvailable)) {
      actions.push('use paged get_current_recipe for the active recipe, or state the remaining limitation');
    } else {
      actions.push('use read-only paged get_vault_recipe for incomplete instructions, or state the remaining limitation');
    }
  }
  if (recordedIssues.some((issue) => issue.ingredientsIncomplete || (issue.instructionsIncomplete && !issue.instructionsRetrievable))) {
    actions.push('if details cannot be retrieved without changing the active recipe, state the limitation in the final answer');
  }
  return `Verified Vault evidence is incomplete for ${gap.missing.length} candidate recipe${gap.missing.length === 1 ? '' : 's'}: ${shown}${extra}. ${actions.join('; ')}.`;
}

/**
 * User-facing limitation for a final reply that is allowed to proceed while
 * recipe evidence remains partial. It is application-derived from captured
 * counts, contains no internal instructions or tool names, and is appended
 * only when a recorded recipe is still incomplete at finalization.
 */
export function formatShisoTaskEvidenceLimitation(gap: ShisoTaskEvidenceGap): string {
  const incomplete = (gap.detailIssues ?? []).filter((issue) =>
    issue.recorded && (issue.ingredientsIncomplete || issue.instructionsIncomplete));
  if (incomplete.length === 0) return '';
  const parts = incomplete.slice(0, 3).map((issue) => {
    const bits: string[] = [];
    if (issue.ingredientsIncomplete) {
      bits.push(`${issue.ingredientsCaptured} of ${issue.ingredientsTotal} ingredients captured${issue.ingredientsTruncated ? ' (truncated)' : ''}`);
    }
    if (issue.instructionsIncomplete) {
      bits.push(`${issue.instructionsCaptured} of ${issue.instructionsTotal} instructions captured${issue.instructionsTruncated ? ' (truncated/incomplete)' : ''}`);
    }
    return `${issue.title}: ${bits.join('; ')}`;
  });
  const extra = incomplete.length > 3 ? `; plus ${incomplete.length - 3} more recipe(s)` : '';
  return `Evidence limitation: I could not verify complete recipe details for ${parts.join(' | ')}${extra}. This answer does not treat that recipe as fully reviewed.`;
}

/** Bounded structured evidence sent over the turn wire (<= 10,000 chars). */
export function serializeShisoTaskEvidence(
  store: ShisoTaskEvidenceStore,
  options: { readonly includeKitchen?: boolean } = {},
): string {
  const includeKitchen = options.includeKitchen !== false;
  const ledger = buildShisoEvidenceLedger(store);
  if (Object.keys(ledger).length <= 1) return '';
  const fitted = fitShisoEvidenceLedgerForWire(
    includeKitchen ? ledger : { ...ledger, k: undefined },
    SHISO_LIMITS.maxTaskEvidenceChars,
  );
  const encoded = encodeShisoEvidenceLedger(fitted);
  return encoded.length <= SHISO_LIMITS.maxTaskEvidenceChars ? encoded : '';
}

/**
 * Renders bounded application evidence for model prompts AND tests. This is an
 * INTERNAL serialization: its sentinel headings and provenance fields must
 * never be shown to the user in normal conversation.
 */
export function renderShisoTaskEvidence(
  store: ShisoTaskEvidenceStore,
  options: { readonly includeKitchen?: boolean; readonly maxChars?: number } = {},
): string {
  const ledger = buildShisoEvidenceLedger(store);
  if (Object.keys(ledger).length <= 1) return '';
  return renderShisoEvidenceLedger(ledger, {
    maxChars: options.maxChars ?? SHISO_LIMITS.maxTaskEvidenceChars,
    includeKitchen: options.includeKitchen !== false,
  });
}

const USER_NUTRIENT_LABELS: Readonly<Record<string, readonly [string, string]>> = Object.freeze({
  calories: ['calories', 'kcal'],
  protein: ['protein', 'g'],
  carbohydrates: ['carbohydrates', 'g'],
  fat: ['fat', 'g'],
  fiber: ['fiber', 'g'],
  sodium: ['sodium', 'mg'],
});

function formatUserTotals(raw: string): string[] {
  if (!raw || raw === '[totals detail omitted: exceeded evidence bound]') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  const root = parsed as Record<string, unknown>;
  const lines: string[] = [];
  const formatBucket = (label: string, bucket: unknown): void => {
    if (bucket === null || typeof bucket !== 'object' || Array.isArray(bucket)) return;
    const row = bucket as Record<string, unknown>;
    const parts: string[] = [];
    for (const [key, [name, unit]] of Object.entries(USER_NUTRIENT_LABELS)) {
      const value = row[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        const rounded = Math.round(value * 10) / 10;
        parts.push(`${name}: ${rounded.toLocaleString('en-US')} ${unit}`);
      }
    }
    if (parts.length > 0) lines.push(`${label}: ${parts.join(', ')}.`);
  };
  formatBucket('Known entire-recipe totals', root['entire_recipe']);
  formatBucket('Known per-serving totals', root['per_serving']);
  return lines;
}

function formatUserCoverage(label: string, coverage: readonly [number | null, number | null, number | null, number | null, number | null] | null): string | null {
  if (coverage === null) return null;
  const [resolved, sourceBacked, aiEstimated, unresolved, partialKnown] = coverage;
  const parts: string[] = [];
  if (resolved !== null) parts.push(`${resolved} resolved`);
  if (sourceBacked !== null) parts.push(`${sourceBacked} source-backed`);
  if (aiEstimated !== null) parts.push(`${aiEstimated} AI-estimated`);
  if (unresolved !== null) parts.push(`${unresolved} unresolved`);
  if (partialKnown !== null) parts.push(`${partialKnown} with partial known nutrients`);
  return parts.length > 0 ? `${label}: ${parts.join(', ')}.` : null;
}

/**
 * ASA-06-L2: user-facing projection of verified task facts. It uses only
 * human-readable coverage/counts/totals and authored labels; it never emits
 * model-only evidence headings, provenance keys, line refs or orchestration
 * instructions.
 */
export function renderShisoUserTaskEvidence(store: ShisoTaskEvidenceStore): string {
  const lines: string[] = [];
  if (store.nutrition !== null) {
    const nutrition = store.nutrition;
    const saved = formatUserCoverage('Saved nutrition review', nutrition.savedCoverage);
    const working = formatUserCoverage('Working nutrition review', nutrition.workingCoverage);
    if (saved !== null) lines.push(saved);
    if (working !== null) lines.push(working);
    if (saved === null && working === null) {
      const parts: string[] = [];
      if (nutrition.resolved !== null) parts.push(`${nutrition.resolved} resolved`);
      if (nutrition.sourceBacked !== null) parts.push(`${nutrition.sourceBacked} source-backed`);
      if (nutrition.aiEstimated !== null) parts.push(`${nutrition.aiEstimated} AI-estimated`);
      if (nutrition.unresolved !== null) parts.push(`${nutrition.unresolved} unresolved`);
      if (nutrition.partialKnown !== null) parts.push(`${nutrition.partialKnown} with partial known nutrients`);
      if (parts.length > 0) {
        const label = nutrition.provenanceSource === 'saved'
          ? 'Saved nutrition review'
          : nutrition.provenanceSource === 'working' || nutrition.provenanceSource === 'live_review'
            ? 'Working nutrition review'
            : 'Nutrition review';
        lines.push(`${label}: ${parts.join(', ')}.`);
      }
    }
    const unresolvedLabels = nutrition.unresolvedLines.slice(0, 6).map((line) => line.replace(/^-\s*/, '').trim()).filter(Boolean);
    if (unresolvedLabels.length > 0) {
      lines.push(`Still needs attention: ${unresolvedLabels.join('; ')}${nutrition.unresolvedLines.length > unresolvedLabels.length ? '; …' : ''}.`);
    }
    lines.push(...formatUserTotals(nutrition.totals));
  }
  const recipes = [...store.recipes.values()].slice(-6);
  for (const recipe of recipes) {
    const servings = recipe.servings && recipe.servings !== 'not provided' ? `${recipe.servings} servings` : '';
    const ingredients = recipe.ingredientTotal > 0 ? `${recipe.ingredientTotal} ingredient${recipe.ingredientTotal === 1 ? '' : 's'}` : '';
    const detail = [servings, ingredients].filter(Boolean).join(', ');
    lines.push(`Recipe: ${recipe.title}${detail.length > 0 ? ` (${detail})` : ''}.`);
    const allIngredients = recipe.ingredients.slice(0, 40);
    const ingredientText = allIngredients.join('; ').slice(0, 1200);
    if (ingredientText.length > 0) {
      const omitted = recipe.ingredientTotal > allIngredients.length ? '; …' : '';
      lines.push(`Ingredients: ${ingredientText}${omitted}.`);
    }
    const steps = [...recipe.instructions.entries()]
      .sort(([a], [b]) => a - b)
      .slice(0, 10)
      .map(([index, step]) => `${index + 1}. ${step}`)
      .join(' ')
      .slice(0, 1400);
    if (steps.length > 0) {
      lines.push(`Method: ${steps}${recipe.instructionTotal > Math.min(recipe.instructions.size, 10) ? ' …' : ''}.`);
    }
    const limitationParts: string[] = [];
    if (recipe.ingredientsTruncated || recipe.ingredients.length < recipe.ingredientTotal) {
      limitationParts.push(`${recipe.ingredients.length} of ${recipe.ingredientTotal} ingredients captured${recipe.ingredientsTruncated ? ' (truncated)' : ''}`);
    }
    if (recipe.instructionsTruncated || !instructionCoverageComplete(recipe.instructions, recipe.instructionTotal)) {
      limitationParts.push(`${capturedInstructionCount(recipe)} of ${recipe.instructionTotal} instructions captured${recipe.instructionsTruncated ? ' (truncated/incomplete)' : ''}`);
    }
    if (limitationParts.length > 0) {
      lines.push(`Known limitation: recipe details for ${recipe.title} are incomplete (${limitationParts.join('; ')}).`);
    }
  }
  if (store.investigation !== null) {
    const investigation = store.investigation;
    const titleById = new Map([
      ...investigation.recipeSummaries.map((recipe) => [recipe.id, recipe.title] as const),
      ...investigation.recipeRefs.map((recipe) => [recipe.id, recipe.title] as const),
    ]);
    lines.push(
      `Vault investigation (${investigation.mode}): ${investigation.termination}; ` +
      `${investigation.coverageLine.replace(/^mode: [^;]+; termination: [^;]+; /, '')}.`,
    );
    if (investigation.source !== null) {
      lines.push(`Source recipe: ${investigation.source.title}.`);
    }
    if (investigation.similar.length > 0) {
      lines.push(`Similar recipes: ${investigation.similar.slice(0, 4).map((entry) =>
        `${entry.title}${entry.reason ? ` — ${entry.reason}` : ''}${entry.sharedIngredients.length > 0 ? ` (shared: ${entry.sharedIngredients.slice(0, 6).join(', ')})` : ''}`
      ).join('; ')}.`);
    }
    if (investigation.sharedGroups.length > 0) {
      lines.push(`Shared ingredients: ${investigation.sharedGroups.slice(0, 5).map((group) => {
        const titles = group.recipeIds.map((id) => titleById.get(id) ?? id).slice(0, 4);
        const omitted = Math.max(0, group.recipeCount - titles.length);
        return `${group.ingredient} — ${titles.join('; ')}${omitted > 0 ? `; ${omitted} more` : ''}`;
      }).join(' | ')}.`);
    }
    if (investigation.pairs.length > 0) {
      lines.push(`Recipe pairs: ${investigation.pairs.slice(0, 3).map((pair) => {
        const left = titleById.get(pair.recipeIds[0]) ?? pair.recipeIds[0];
        const right = titleById.get(pair.recipeIds[1]) ?? pair.recipeIds[1];
        return `${left} + ${right} (${pair.sharedIngredients.slice(0, 5).join(', ')})`;
      }).join('; ')}.`);
    }
    if (investigation.missingRecipeIds.length > 0) {
      lines.push(`${investigation.missingRecipeIds.length} requested recipe(s) were not found in the active Vault.`);
    }
  }
  if (store.kitchen !== null) {
    const kitchen = store.kitchen;
    if (kitchen.slots.length > 0) {
      lines.push('Meal plan:');
      for (const slot of kitchen.slots.slice(0, 10)) {
        lines.push(`- ${slot.day} ${slot.meal}: ${slot.title}${slot.servings !== undefined ? ` (${slot.servings} servings)` : ''}${slot.resolved ? '' : ' [unresolved recipe]'}`);
      }
    }
    if (kitchen.shoppingEntries !== undefined && kitchen.shoppingEntries.length > 0) {
      const total = kitchen.shoppingTotal ?? kitchen.shoppingEntries.length;
      lines.push(`Shopping list (${total} item${total === 1 ? '' : 's'}):`);
      for (const entry of kitchen.shoppingEntries.slice(0, 30)) {
        lines.push(`- [${entry.checked ? 'x' : ' '}] ${entry.category}: ${entry.text}`);
      }
      if (kitchen.shoppingEntries.length < total) {
        lines.push(`- … ${total - kitchen.shoppingEntries.length} more shopping item${total - kitchen.shoppingEntries.length === 1 ? '' : 's'} omitted.`);
      }
    } else if (kitchen.shopping !== undefined) {
      const total = kitchen.shopping.added + kitchen.shopping.combined;
      lines.push(`Shopping list: ${total} item${total === 1 ? '' : 's'} prepared (${kitchen.shopping.added} added, ${kitchen.shopping.combined} combined, ${kitchen.shopping.skipped} skipped, ${kitchen.shopping.ambiguous} ambiguous).`);
    }
    if (kitchen.cooking !== undefined) {
      lines.push(`Cooking Mode: ${kitchen.cooking.title} (${kitchen.cooking.servings} servings).`);
    }
    if (kitchen.timers.length > 0) {
      lines.push(`Timers: ${kitchen.timers.slice(0, 6).map((timer) => `${timer.label} (${timer.running ? 'running' : 'paused'}, ${timer.remainingSeconds}s remaining)`).join('; ')}.`);
    }
  }
  return lines.join('\n');
}
