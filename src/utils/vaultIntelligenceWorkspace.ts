/**
 * The Kitchen Codex — CKI-02 Premium Vault Intelligence Workspace derived data.
 *
 * Pure, read-only presentation helpers shared by the full-page Vault
 * Intelligence workspace. Everything here is derived from the already-loaded
 * ObsidianRecipe collection and existing deterministic authorities:
 *   - metadata health + missing-field inventory (`vaultIntelligence`)
 *   - ingredient index size (`recipeRelationships`)
 *   - collection-wide image-health categories (`recipeImage`)
 *
 * No helper reads storage, calls a provider, mutates a recipe or changes the
 * owner's active selection.
 */

import type {
  MetadataHealthReport,
  MetadataHealthStatus,
  ObsidianRecipe,
} from '../types';
import type { RecipeImageHealthKind } from '../core/recipeImage';
import { buildRecipeRelationshipIndex } from './recipeRelationships';
import { summarizeVaultHealth } from './vaultIntelligence';

export type VaultIntelligenceSection =
  | 'overview'
  | 'relationships'
  | 'recovery'
  | 'images';

export const VAULT_INTELLIGENCE_SECTIONS: readonly VaultIntelligenceSection[] = [
  'overview',
  'relationships',
  'recovery',
  'images',
];

/** Human-readable labels for the metadata fields assessed by `assessRecipeHealth`. */
export const METADATA_FIELD_LABELS: Readonly<Record<string, string>> = Object.freeze({
  prepTime: 'Prep time',
  cookTime: 'Cook time',
  totalTime: 'Total time',
  servings: 'Servings',
  calories: 'Calories',
  nutrition: 'Nutrition',
  category: 'Category',
  cuisine: 'Cuisine',
  difficulty: 'Difficulty',
  tags: 'Tags',
});

const METADATA_FIELD_ORDER = Object.keys(METADATA_FIELD_LABELS);

export function metadataFieldLabel(field: string): string {
  return METADATA_FIELD_LABELS[field] ?? field;
}

/**
 * The parser maps absent cuisine/category to `General`, which is an absence of
 * authored metadata rather than a real classification. Blank and `General` are
 * both reported as unknown/unclassified, never invented as a category.
 */
function authoredMetadataValue(value: string | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;
  if (/^general$/i.test(trimmed)) return null;
  return trimmed;
}

export interface VaultDistributionRow {
  readonly label: string;
  /** Null only for the explicit unknown/unclassified bucket. */
  readonly value: string | null;
  readonly count: number;
  readonly percent: number;
  readonly missing: boolean;
}

export function buildMetadataDistribution(
  recipes: readonly ObsidianRecipe[],
  field: 'category' | 'cuisine',
): VaultDistributionRow[] {
  const total = recipes.length;
  const counts = new Map<string, number>();
  let missingCount = 0;

  for (const recipe of recipes) {
    const raw = field === 'category' ? recipe.category : recipe.cuisine;
    const value = authoredMetadataValue(raw);
    if (value === null) {
      missingCount += 1;
      continue;
    }
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }

  const rows: VaultDistributionRow[] = [...counts.entries()]
    .map(([value, count]) => ({
      label: value,
      value,
      count,
      percent: total > 0 ? Math.round((count / total) * 100) : 0,
      missing: false,
    }))
    .sort(
      (left, right) =>
        right.count - left.count
        || left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }),
    );

  if (missingCount > 0) {
    rows.push({
      label: field === 'cuisine' ? 'Unknown cuisine' : 'Unclassified category',
      value: null,
      count: missingCount,
      percent: total > 0 ? Math.round((missingCount / total) * 100) : 0,
      missing: true,
    });
  }

  return rows;
}

export interface MetadataGapSummary {
  readonly field: string;
  readonly label: string;
  readonly count: number;
}

export function summarizeMetadataGaps(
  reports: readonly MetadataHealthReport[],
): MetadataGapSummary[] {
  const counts = new Map<string, number>();
  for (const report of reports) {
    for (const field of report.missingFields) {
      counts.set(field, (counts.get(field) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([field, count]) => ({ field, label: metadataFieldLabel(field), count }))
    .sort((left, right) => {
      const delta = right.count - left.count;
      if (delta !== 0) return delta;
      const leftOrder = METADATA_FIELD_ORDER.indexOf(left.field);
      const rightOrder = METADATA_FIELD_ORDER.indexOf(right.field);
      if (leftOrder !== rightOrder) {
        return (leftOrder === -1 ? Number.MAX_SAFE_INTEGER : leftOrder)
          - (rightOrder === -1 ? Number.MAX_SAFE_INTEGER : rightOrder);
      }
      return left.field.localeCompare(right.field);
    });
}

export interface VaultIntelligenceOverview {
  readonly totalRecipes: number;
  readonly totalIngredientLines: number;
  readonly distinctIngredients: number;
  readonly authoredCategoryCount: number;
  readonly authoredCuisineCount: number;
  readonly unknownCuisineCount: number;
  readonly unclassifiedCategoryCount: number;
  readonly averageHealthScore: number;
  readonly needsRecoveryCount: number;
  readonly missingMetadataRecipeCount: number;
  readonly missingMetadataFieldCount: number;
  readonly statusCounts: Readonly<Record<MetadataHealthStatus, number>>;
  readonly metadataGaps: readonly MetadataGapSummary[];
  readonly cuisineDistribution: readonly VaultDistributionRow[];
  readonly categoryDistribution: readonly VaultDistributionRow[];
  readonly recipesNeedingRecovery: readonly MetadataHealthReport[];
}

/**
 * Builds every Overview statistic from the live recipe array. Collection totals,
 * distributions, metadata health and recovery status all come from the actual
 * Vault snapshot; no sample/placeholder counts exist.
 */
export function buildVaultIntelligenceOverview(
  recipes: readonly ObsidianRecipe[],
): VaultIntelligenceOverview {
  const recipeList = recipes.slice();
  const health = summarizeVaultHealth(recipeList);
  const relationshipIndex = buildRecipeRelationshipIndex(recipeList);
  const cuisineDistribution = buildMetadataDistribution(recipeList, 'cuisine');
  const categoryDistribution = buildMetadataDistribution(recipeList, 'category');
  const metadataGaps = summarizeMetadataGaps(health.reports);

  const unknownCuisineCount = cuisineDistribution.find((row) => row.missing)?.count ?? 0;
  const unclassifiedCategoryCount = categoryDistribution.find((row) => row.missing)?.count ?? 0;
  const authoredCuisineCount = cuisineDistribution
    .filter((row) => !row.missing)
    .reduce((sum, row) => sum + row.count, 0);
  const authoredCategoryCount = categoryDistribution
    .filter((row) => !row.missing)
    .reduce((sum, row) => sum + row.count, 0);

  const needsRecoveryCount = health.legacyCount + health.incompleteCount;
  const recipesNeedingRecovery = health.reports
    .filter((report) => report.status !== 'complete')
    .sort(
      (left, right) =>
        left.healthScore - right.healthScore
        || left.recipeTitle.localeCompare(right.recipeTitle, undefined, { sensitivity: 'base' }),
    );

  return {
    totalRecipes: health.totalRecipes,
    totalIngredientLines: recipeList.reduce(
      (sum, recipe) => sum + (Array.isArray(recipe.ingredients) ? recipe.ingredients.length : 0),
      0,
    ),
    distinctIngredients: relationshipIndex.ingredientIndex.size,
    authoredCategoryCount,
    authoredCuisineCount,
    unknownCuisineCount,
    unclassifiedCategoryCount,
    averageHealthScore: health.averageHealthScore,
    needsRecoveryCount,
    missingMetadataRecipeCount: health.reports.filter((report) => report.missingFields.length > 0).length,
    missingMetadataFieldCount: metadataGaps.length,
    statusCounts: {
      complete: health.completeCount,
      mostly_complete: health.mostlyCompleteCount,
      incomplete: health.incompleteCount,
      legacy: health.legacyCount,
    },
    metadataGaps,
    cuisineDistribution,
    categoryDistribution,
    recipesNeedingRecovery,
  };
}

export type ImageHealthCategory = 'missing' | 'healthy' | 'broken' | 'unverifiable';

export const IMAGE_HEALTH_CATEGORIES: readonly ImageHealthCategory[] = [
  'missing',
  'healthy',
  'broken',
  'unverifiable',
];

/**
 * Collapses the six deterministic `RecipeImageHealthKind` values into the four
 * owner-facing inventory groups. Remote references are syntax-only, so a
 * `remote_present` entry is healthy but explicitly disclosed as not probed.
 */
export function imageHealthCategory(kind: RecipeImageHealthKind): ImageHealthCategory {
  switch (kind) {
    case 'missing':
      return 'missing';
    case 'valid_local':
    case 'remote_present':
      return 'healthy';
    case 'broken_local':
    case 'invalid_remote':
      return 'broken';
    case 'unverifiable_local':
    default:
      return 'unverifiable';
  }
}

export function imageHealthCategoryLabel(category: ImageHealthCategory): string {
  switch (category) {
    case 'missing':
      return 'Missing';
    case 'healthy':
      return 'Healthy';
    case 'broken':
      return 'Broken';
    case 'unverifiable':
      return 'Unverifiable';
  }
}

export function imageHealthCategoryDescription(category: ImageHealthCategory): string {
  switch (category) {
    case 'missing':
      return 'No image is assigned to the recipe.';
    case 'healthy':
      return 'Verified local image, approved Starter image, or syntactically valid remote reference (not probed).';
    case 'broken':
      return 'Missing or unsupported local image, or an invalid remote reference.';
    case 'unverifiable':
      return 'A local reference exists in metadata, but this surface cannot verify it.';
  }
}

/** More precise per-recipe status label while preserving the four inventory groups. */
export function imageHealthDetailLabel(kind: RecipeImageHealthKind): string {
  switch (kind) {
    case 'missing':
      return 'Missing image';
    case 'valid_local':
      return 'Healthy local image';
    case 'remote_present':
      return 'Healthy remote reference';
    case 'broken_local':
      return 'Broken local image';
    case 'invalid_remote':
      return 'Invalid remote reference';
    case 'unverifiable_local':
    default:
      return 'Unverifiable local image';
  }
}
