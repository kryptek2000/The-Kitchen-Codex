import type { ObsidianRecipe } from '../types';
import type { NutritionPresentation } from '../core/nutritionV2/phase5c';
import {
  advancedPartialNutrients,
  deriveAdvancedCompactNutrition,
  resolveNutritionDisplayCalories,
} from '../core/nutritionV2/phase5c';
import { isPartialMachineNutrition, nutritionForRequestedServings } from './nutrition';

/**
 * Presentation-only helpers shared by the featured spread and the recipe shelf.
 * They never add content that is not already stored on the recipe.
 */

const SYSTEM_TAG = 'food/recipes';

export interface VisibleRecipeTags {
  tags: string[];
  remaining: number;
}

export function visibleRecipeTags(tags: string[] | undefined, limit = 4): VisibleRecipeTags {
  const all = (tags || []).filter(Boolean);
  // `food/recipes` is a storage namespace, not a culinary descriptor. Keep it
  // only when it is the sole tag so the recipe still reports its real tags.
  const meaningful = all.filter((tag) => tag !== SYSTEM_TAG);
  const source = meaningful.length > 0 ? meaningful : all;
  return {
    tags: source.slice(0, limit),
    remaining: Math.max(0, source.length - limit),
  };
}

/**
 * The saved description, if the note actually has one. Notes, chef callouts and
 * other prose are deliberately NOT promoted into a description: that would
 * fabricate editorial copy the owner never wrote for this field.
 */
export function storedRecipeDescription(recipe: ObsidianRecipe): string {
  const canonical = typeof recipe.description === 'string' ? recipe.description.trim() : '';
  if (canonical) return canonical;
  const dataview = recipe.dataviewFields?.description || recipe.dataviewFields?.summary || '';
  return typeof dataview === 'string' ? dataview.trim() : '';
}


export interface PresentedRecipeTag {
  /** Machine tag for keys/identity (never rendered as a hashtag). */
  key: string;
  /** Readable display label, e.g. "Gluten Free", "Salads". */
  label: string;
  /** Original stored tag value, preserved for filtering/identity. */
  raw: string;
}

export interface PresentedRecipeTags {
  tags: PresentedRecipeTag[];
  remaining: number;
}

function tagLeaf(tag: string): string {
  const cleaned = String(tag || '').trim().replace(/^#+/, '');
  const parts = cleaned.split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1]! : '';
}

function normalizedTagKey(tag: string): string {
  const base = tagLeaf(tag)
    .replace(/&/g, ' and ')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .toLowerCase()
    .trim();
  if (!base) return '';
  const words = base.split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  const last = words[words.length - 1]!;
  let singular = last;
  if (last.length > 3) {
    if (last.endsWith('ies')) singular = last.slice(0, -3) + 'y';
    else if (last.endsWith('sses')) singular = last.slice(0, -2);
    else if (last.endsWith('s') && !last.endsWith('ss')) singular = last.slice(0, -1);
  }
  words[words.length - 1] = singular;
  return words.join(' ');
}

function readableTagLabel(tag: string): string {
  const cleaned = tagLeaf(tag)
    .replace(/[\/_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((word) => {
      if (/^\d+[a-z]+$/i.test(word)) return word.charAt(0).toUpperCase() + word.slice(1);
      return word.length > 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
    })
    .join(' ');
}

/**
 * Presentation-only tag labels for Featured Recipe and Recipe Detail.
 * Strips raw Obsidian hashtags/system namespace, removes tags redundant with
 * displayed cuisine/category metadata, and deduplicates singular/plural
 * equivalents. Never mutates recipe.tags or stored data.
 */
export function presentRecipeTags(
  recipe: Pick<ObsidianRecipe, 'tags' | 'cuisine' | 'category'>,
  limit = 5,
): PresentedRecipeTags {
  const metadataKeys = new Set(
    [recipe.cuisine, recipe.category]
      .map((value) => normalizedTagKey(String(value || '')))
      .filter((key) => key.length > 0 && key !== 'general'),
  );
  const seen = new Set<string>();
  const presented: PresentedRecipeTag[] = [];
  for (const raw of recipe.tags || []) {
    const tag = String(raw || '').trim();
    if (!tag || tag === SYSTEM_TAG) continue;
    const key = normalizedTagKey(tag);
    if (!key) continue;
    if (metadataKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    const label = readableTagLabel(tag);
    if (!label) continue;
    presented.push({ key, label, raw: tag });
  }
  const boundedLimit = Math.max(0, Math.floor(limit));
  return {
    tags: presented.slice(0, boundedLimit),
    remaining: Math.max(0, presented.length - boundedLimit),
  };
}

export interface RecipeCaloriePresentation {
  readonly state: 'complete' | 'partial' | 'missing';
  /** Whole-number calories with thousands separators, or null when missing. */
  readonly formatted: string | null;
  /** Whether the authoritative value is exactly zero (distinct from missing). */
  readonly zero: boolean;
  /** Clear label for the calorie metric. */
  readonly label: 'Calories' | 'Calories · subtotal';
  /** Accurate serving-basis line, or null when no value is available. */
  readonly basisLabel: string | null;
}

/** Presentation-only calorie formatting: whole number + thousands separators. */
export function formatCaloriesDisplay(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  let numeric: number | null = null;
  if (typeof value === 'number' && Number.isFinite(value)) numeric = value;
  else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const match = trimmed.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
    if (match) {
      const parsed = Number(match[0]);
      if (Number.isFinite(parsed)) numeric = parsed;
    }
    if (numeric === null) return trimmed;
  }
  if (numeric === null) return null;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(Math.round(numeric));
}

function servingWord(count: number): string {
  return count === 1 ? 'serving' : 'servings';
}

/**
 * Single presentation contract for Recipe Detail calories and the Nutrition &
 * Macros panel, using resolveNutritionDisplayCalories as authority and adding
 * explicit partial-subtotal and serving-basis labels without altering values.
 */
export function resolveRecipeCaloriePresentation(
  presentation: NutritionPresentation,
  requestedServings: number,
): RecipeCaloriePresentation {
  const requested = Number.isFinite(requestedServings) && requestedServings > 0 ? Math.round(requestedServings) : 0;
  const completeRaw = resolveNutritionDisplayCalories(presentation, requestedServings);
  if (completeRaw !== undefined && completeRaw !== null) {
    const formatted = formatCaloriesDisplay(completeRaw);
    if (formatted !== null) {
      const numeric = Number(String(completeRaw).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)?.[0] ?? NaN);
      return {
        state: 'complete',
        formatted,
        zero: Number.isFinite(numeric) && numeric === 0,
        label: 'Calories',
        basisLabel: requested > 0 ? `Total for ${requested} ${servingWord(requested)}` : null,
      };
    }
  }

  if (presentation.advanced_preferred) {
    // Mirror the Nutrition & Macros panel's compact derivation exactly. It
    // withholds values for verification-required or ingredient-stale blocks,
    // and labels a nutrient subtotal only when its saved status is partial.
    const derived = deriveAdvancedCompactNutrition(presentation);
    if (derived && typeof derived.calories === 'number' && Number.isFinite(derived.calories)) {
      const scaled = nutritionForRequestedServings(derived, requestedServings);
      const value = scaled.calories;
      const formatted = formatCaloriesDisplay(value);
      if (formatted !== null) {
        const partial = advancedPartialNutrients(presentation).includes('calories');
        return {
          state: partial ? 'partial' : 'complete',
          formatted,
          zero: value === 0,
          label: partial ? 'Calories · subtotal' : 'Calories',
          basisLabel: requested > 0
            ? `${partial ? 'Subtotal' : 'Total'} for ${requested} ${servingWord(requested)}`
            : null,
        };
      }
    }
    return { state: 'missing', formatted: null, zero: false, label: 'Calories', basisLabel: null };
  }

  const legacy = presentation.legacy_nutrition as Parameters<typeof nutritionForRequestedServings>[0];
  if (legacy && isPartialMachineNutrition(legacy)) {
    const scaled = nutritionForRequestedServings(legacy, requestedServings);
    const formatted = formatCaloriesDisplay(scaled.calories);
    if (formatted !== null) {
      return {
        state: 'partial',
        formatted,
        zero: scaled.calories === 0,
        label: 'Calories · subtotal',
        basisLabel: requested > 0 ? `Subtotal for ${requested} ${servingWord(requested)}` : null,
      };
    }
  }
  return { state: 'missing', formatted: null, zero: false, label: 'Calories', basisLabel: null };
}
