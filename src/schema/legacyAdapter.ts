/**
 * The Kitchen Codex — Legacy Compatibility Adapter
 *
 * Provides bidirectional lossless conversion between the legacy ObsidianRecipe
 * application model and the Schema v1 CanonicalRecipe standard.
 */

import { ObsidianRecipe, ParsedIngredient, RecipeStep, ObsidianCallout } from '../types';
import { CanonicalRecipe, StructuredIngredient, StructuredStep, RecipeCallout } from './recipeSchema';
import { normalizeCanonicalRecipe } from './recipeValidator';

/**
 * Converts a CanonicalRecipe into the legacy ObsidianRecipe format used by UI components.
 */
export function canonicalToObsidianRecipe(
  canonical: CanonicalRecipe,
  fileHandle?: any
): ObsidianRecipe {
  // Optional ingredient fields are emitted ONLY when present. A present own
  // property whose value is `undefined` is a distinct (and, for the Phase 4
  // adaptation boundary, hostile) shape; absent optional fields must be absent.
  const ingredients: ParsedIngredient[] = canonical.ingredients.map((ing) => ({
    original: ing.raw,
    ...(ing.amount !== undefined ? { amount: ing.amount } : {}),
    ...(ing.unit !== undefined ? { unit: ing.unit } : {}),
    name: ing.name,
    ...(ing.wikilink !== undefined ? { wikilink: ing.wikilink } : {}),
    ...(ing.wikilinkTarget !== undefined ? { wikilinkTarget: ing.wikilinkTarget } : {}),
    ...(ing.wikilinkAlias !== undefined ? { wikilinkAlias: ing.wikilinkAlias } : {}),
    ...(ing.preparation !== undefined ? { note: ing.preparation } : {}),
    ...(ing.isChecked !== undefined ? { isChecked: ing.isChecked } : {}),
  }));

  const instructions: RecipeStep[] = canonical.instructions.map((step) => ({
    stepNumber: step.stepNumber,
    text: step.text,
    timerMinutes: step.timerMinutes,
    isCompleted: step.isCompleted,
  }));

  const callouts: ObsidianCallout[] = canonical.callouts.map((c) => ({
    type: c.type,
    title: c.title,
    content: c.content,
  }));

  // Difficulty conversion: if Unspecified, fallback to Medium for legacy type compat
  const difficulty: 'Easy' | 'Medium' | 'Hard' =
    canonical.metadata.difficulty === 'Unspecified' ? 'Medium' : canonical.metadata.difficulty;

  // Top-level legacy `calories` is a PER-SERVING value (the Visual Recipe Editor
  // reads/writes it as per-serving, as does source-metadata recovery). The
  // canonical nutrition block stores WHOLE-RECIPE TOTALS whenever it carries a
  // numeric serving denominator, so convert here. Without a denominator the
  // block is already a legacy per-serving value and is passed through unchanged.
  const nutrition = canonical.nutrition;
  const legacyCalories = (() => {
    if (!nutrition || nutrition.calories === undefined || nutrition.calories === null) return undefined;
    const calories = nutrition.calories;
    const base = nutrition.servings;
    if (typeof base === 'number' && Number.isFinite(base) && base > 0) {
      const perServing = Math.round(calories / base);
      return Number.isFinite(perServing) ? perServing : calories;
    }
    return calories;
  })();

  return {
    id: canonical.identity.id,
    fileName: canonical.identity.fileName,
    filePath: canonical.identity.filePath,
    rawMarkdown: canonical.rawMarkdown,
    title: canonical.identity.title,
    tags: canonical.metadata.tags,
    category: canonical.metadata.category,
    cuisine: canonical.metadata.cuisine,
    prepTime: canonical.timings.prepTimeDisplay,
    cookTime: canonical.timings.cookTimeDisplay,
    totalTime: canonical.timings.totalTimeDisplay,
    ...(typeof canonical.metadata.servings === 'number'
      ? { servings: canonical.metadata.servings }
      : {}),
    ...(canonical.metadata.yieldLabel ? { yieldLabel: canonical.metadata.yieldLabel } : {}),
    difficulty,
    rating: canonical.metadata.rating,
    calories: legacyCalories,
    nutrition: canonical.nutrition
      ? {
          calories: canonical.nutrition.calories ?? undefined,
          protein: canonical.nutrition.proteinGrams ?? undefined,
          carbohydrates: canonical.nutrition.carbsGrams ?? undefined,
          fat: canonical.nutrition.fatGrams ?? undefined,
          fiber: canonical.nutrition.fiberGrams ?? undefined,
          sodium: canonical.nutrition.sodiumMg ?? undefined,
          servings: canonical.nutrition.servings ?? undefined,
          confidenceNote: canonical.nutrition.confidenceNote,
          source: canonical.nutrition.source,
          confidence: canonical.nutrition.confidence,
        }
      : undefined,
    source: canonical.identity.sourceUrl,
    image: canonical.metadata.image,
    ingredients,
    instructions,
    description: canonical.description || canonical.identity.description,
    notes: canonical.notes,
    callouts,
    dataviewFields: canonical.dataviewFields,
    wikilinks: canonical.wikilinks,
    frontmatter: canonical.frontmatter,
    lastModified: canonical.identity.updatedAt,
    fileHandle,
    isFavorite: canonical.metadata.isFavorite,
  };
}

/**
 * Converts a legacy ObsidianRecipe into the strict Schema v1 CanonicalRecipe format.
 */
export function obsidianToCanonicalRecipe(legacy: ObsidianRecipe): CanonicalRecipe {
  const caloriesVal =
    typeof legacy.calories === 'number'
      ? legacy.calories
      : typeof legacy.calories === 'string'
      ? parseFloat(legacy.calories) || undefined
      : undefined;

  const nutrition = legacy.nutrition
    ? {
        calories: legacy.nutrition.calories ?? caloriesVal,
        proteinGrams: legacy.nutrition.protein,
        carbsGrams: legacy.nutrition.carbohydrates,
        fatGrams: legacy.nutrition.fat,
        fiberGrams: legacy.nutrition.fiber,
        sodiumMg: legacy.nutrition.sodium,
        servings: legacy.nutrition.servings,
        confidenceNote: legacy.nutrition.confidenceNote,
        source: legacy.nutrition.source,
        confidence: legacy.nutrition.confidence,
      }
    : caloriesVal !== undefined
    ? {
        calories: caloriesVal,
      }
    : undefined;

  const legacyYieldLabel =
    typeof legacy.yieldLabel === 'string' && legacy.yieldLabel.trim()
      ? legacy.yieldLabel.trim()
      : undefined;

  return normalizeCanonicalRecipe({
    identity: {
      id: legacy.id,
      title: legacy.title,
      fileName: legacy.fileName,
      filePath: legacy.filePath,
      sourceUrl: legacy.source,
      author: legacy.frontmatter?.author,
      description: legacy.description,
      createdAt: legacy.frontmatter?.created || legacy.frontmatter?.date,
      updatedAt: legacy.lastModified,
    },
    metadata: {
      tags: legacy.tags,
      category: legacy.category,
      cuisine: legacy.cuisine,
      difficulty: legacy.difficulty,
      rating: legacy.rating,
      isFavorite: Boolean(legacy.isFavorite),
      servings: legacyYieldLabel ? null : legacy.servings ?? null,
      ...(legacyYieldLabel ? { yieldLabel: legacyYieldLabel } : {}),
      image: legacy.image,
    },
    prepTime: legacy.prepTime,
    cookTime: legacy.cookTime,
    totalTime: legacy.totalTime,
    ingredients: legacy.ingredients.map((ing) => ({
      raw: ing.original,
      amount: ing.amount ?? null,
      unit: ing.unit,
      name: ing.name,
      preparation: ing.note,
      wikilink: ing.wikilink,
      wikilinkTarget: ing.wikilinkTarget,
      wikilinkAlias: ing.wikilinkAlias,
      isChecked: ing.isChecked,
    })),
    instructions: legacy.instructions.map((step) => ({
      stepNumber: step.stepNumber,
      text: step.text,
      timerMinutes: step.timerMinutes ?? null,
      isCompleted: step.isCompleted,
    })),
    description: legacy.description,
    notes: legacy.notes,
    callouts: legacy.callouts,
    dataviewFields: legacy.dataviewFields,
    frontmatter: legacy.frontmatter,
    wikilinks: legacy.wikilinks,
    rawMarkdown: legacy.rawMarkdown,
    nutrition,
  });
}
