import { parseDurationToMinutes } from '../schema/recipeValidator';
import type { ObsidianRecipe } from '../types';

/**
 * UI-03 — Signature Edition Recipe Index presentation helpers.
 *
 * Pure, read-only ordering and display values over the existing recipe
 * collection. Nothing here creates a parallel recipe store, parses Markdown,
 * performs nutrition analysis or invents missing metadata.
 */

export type RecipeIndexSortField =
  | 'title'
  | 'cuisine'
  | 'category'
  | 'prepTime'
  | 'cookTime'
  | 'yield'
  | 'rating';

export type RecipeIndexSortDirection = 'asc' | 'desc';

type YieldSortValue =
  | { kind: 'numeric'; value: number }
  | { kind: 'descriptive'; text: string };

const textCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

function trimmedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function positiveFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** True only when a stored value is a non-empty display string. */
export function recipeIndexText(value: string | null | undefined): string | null {
  return trimmedText(value);
}

/**
 * Canonical prep duration in minutes. Reuses the schema duration parser and
 * returns null for missing/unrecognized text instead of manufacturing a time.
 */
export function recipePrepSortMinutes(recipe: ObsidianRecipe): number | null {
  return parseDurationToMinutes(recipe.prepTime);
}

/** Canonical cook duration in minutes; null when missing or unrecognized. */
export function recipeCookSortMinutes(recipe: ObsidianRecipe): number | null {
  return parseDurationToMinutes(recipe.cookTime);
}

/**
 * Display yield verbatim: descriptive labels (e.g. "12 cheese balls",
 * "3 to 6 servings") win over numeric servings and are never coerced into a
 * person-serving number. Missing yields stay an honest em dash.
 */
export function recipeYieldDisplay(recipe: ObsidianRecipe): string {
  const label = trimmedText(recipe.yieldLabel);
  if (label) return label;
  const servings = positiveFiniteNumber(recipe.servings);
  return servings === null ? '—' : String(servings);
}

function recipeYieldSortValue(recipe: ObsidianRecipe): YieldSortValue | null {
  const label = trimmedText(recipe.yieldLabel);
  if (label) return { kind: 'descriptive', text: label };
  const servings = positiveFiniteNumber(recipe.servings);
  return servings === null ? null : { kind: 'numeric', value: servings };
}

/** Numeric rating for ordering; 0/non-finite/negative means unrated (missing). */
export function recipeRatingSortValue(recipe: ObsidianRecipe): number | null {
  return positiveFiniteNumber(recipe.rating);
}

/**
 * Rating provenance label for the index. Imported ratings keep their source;
 * explicit personal ratings keep theirs; legacy positive ratings keep the
 * neutral "Your rating" reading used elsewhere in the app. Unrated is null.
 */
export function recipeRatingProvenanceLabel(recipe: ObsidianRecipe): string | null {
  if (recipeRatingSortValue(recipe) === null) return null;
  if (recipe.ratingSource === 'imported') return 'Imported rating';
  if (recipe.ratingSource === 'personal') return 'Personal rating';
  return 'Your rating';
}

function compareOptionalKnown<T>(
  a: T | null,
  b: T | null,
  compareKnown: (left: T, right: T) => number,
  direction: number,
): number {
  if (a === null && b === null) return 0;
  // Missing, unrated or unrecognized values stay last in both directions.
  if (a === null) return 1;
  if (b === null) return -1;
  return compareKnown(a, b) * direction;
}

function compareYield(
  left: YieldSortValue | null,
  right: YieldSortValue | null,
  direction: number,
): number {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  // Numeric servings sort numerically. Descriptive yields remain a separate
  // honest text group and are sorted alphabetically within themselves.
  if (left.kind !== right.kind) return left.kind === 'numeric' ? -1 : 1;
  if (left.kind === 'numeric' && right.kind === 'numeric') {
    return (left.value - right.value) * direction;
  }
  if (left.kind === 'descriptive' && right.kind === 'descriptive') {
    return textCollator.compare(left.text, right.text) * direction;
  }
  return 0;
}

function compareRecipes(
  a: ObsidianRecipe,
  b: ObsidianRecipe,
  field: RecipeIndexSortField,
  direction: number,
): number {
  switch (field) {
    case 'title':
      return compareOptionalKnown(trimmedText(a.title), trimmedText(b.title), textCollator.compare, direction);
    case 'cuisine':
      return compareOptionalKnown(trimmedText(a.cuisine), trimmedText(b.cuisine), textCollator.compare, direction);
    case 'category':
      return compareOptionalKnown(trimmedText(a.category), trimmedText(b.category), textCollator.compare, direction);
    case 'prepTime':
      return compareOptionalKnown(
        recipePrepSortMinutes(a),
        recipePrepSortMinutes(b),
        (left, right) => left - right,
        direction,
      );
    case 'cookTime':
      return compareOptionalKnown(
        recipeCookSortMinutes(a),
        recipeCookSortMinutes(b),
        (left, right) => left - right,
        direction,
      );
    case 'yield':
      return compareYield(recipeYieldSortValue(a), recipeYieldSortValue(b), direction);
    case 'rating':
      return compareOptionalKnown(
        recipeRatingSortValue(a),
        recipeRatingSortValue(b),
        (left, right) => left - right,
        direction,
      );
  }
}

/**
 * Deterministic, stable ordering for the Recipe Index. Equal keys preserve the
 * caller's original order. Missing, unrated and unrecognized values sort last
 * in both ascending and descending directions.
 */
export function sortRecipeIndexRecipes(
  recipes: readonly ObsidianRecipe[],
  field: RecipeIndexSortField,
  direction: RecipeIndexSortDirection,
): ObsidianRecipe[] {
  const multiplier = direction === 'asc' ? 1 : -1;
  return recipes
    .map((recipe, index) => ({ recipe, index }))
    .sort((left, right) => {
      const compared = compareRecipes(left.recipe, right.recipe, field, multiplier);
      if (compared !== 0) return compared;
      return left.index - right.index;
    })
    .map((entry) => entry.recipe);
}
