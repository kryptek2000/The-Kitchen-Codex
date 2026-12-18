/**
 * CKI-01-F3 — legacy nutrition read parity.
 *
 * OFFLINE. Synthetic owner-equivalent fixture: the legacy/simple shape stores
 * per-serving values without a nutrition-level serving denominator, while the
 * recipe itself yields four servings. RecipeNutritionCard scales that block to
 * the current recipe yield, so SHISO's saved observation must report the same
 * entire-recipe and per-serving totals without regenerating or mutating it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import { buildSavedNutritionObservation } from '../../src/application/shisoNutritionObservation';
import { resolveRecipeNutritionPresentation } from '../../src/core/nutritionV2/phase5c/presentation';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { recipeIdentityOf } from '../../src/core/shiso/saveAuthorization';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';

const LEGACY_BODY = `---
title: Creamy Pineapple Smoothie
tags:
  - food/recipes
category: Beverage
servings: 4
nutrition:
  calories: 213
  protein: 4.3
  carbohydrates: 52.4
  fat: 1.2
  fiber: 2.2
  sodium: 42
  confidenceNote: Synthetic legacy values recorded per serving for four servings.
---
# Creamy Pineapple Smoothie
## Ingredients
- 1 cup pineapple
- 1 banana
- 1/2 cup yogurt
## Instructions
1. Blend until smooth.
`;

beforeAll(async () => { await hydrateAiSelections({ get: async () => null }); });

function parsedSmoothie(markdown = LEGACY_BODY): ObsidianRecipe {
  return parseObsidianRecipeMarkdown(markdown, 'Creamy Pineapple Smoothie.md', 'Recipes/Creamy Pineapple Smoothie.md');
}

function contextFor(recipe: ObsidianRecipe): ShisoToolContext {
  const adapted = adaptRecipe(recipe);
  if (!adapted.ok) throw new Error('fixture did not adapt');
  return {
    session: null,
    recipe: {
      identity: recipeIdentityOf(recipe),
      title: recipe.title!,
      servings: recipe.servings ?? null,
      ingredients: adapted.recipe.adapted.map((entry) => ({
        text: entry.ingredient.original,
        name: entry.ingredient.name ?? entry.ingredient.original,
        line_ref: entry.line_ref,
      })),
      instructions: recipe.instructions.map((entry) => ({ text: entry.text })),
    },
    nutrition: null,
    getSavedNutritionRecipe: () => recipe,
    getSavedNutritionRecipeIdentity: () => recipeIdentityOf(recipe),
  } as unknown as ShisoToolContext;
}

describe('CKI-01-F3 legacy nutrition read parity', () => {
  it('materializes a parsed legacy block with own undefined optional slots', () => {
    const recipe = parsedSmoothie();
    const raw = recipe.nutrition as unknown as Record<string, unknown>;
    expect(Object.getOwnPropertyNames(raw)).toEqual(expect.arrayContaining([
      'calories', 'protein', 'carbohydrates', 'fat', 'fiber', 'sodium',
      'servings', 'confidenceNote', 'source', 'confidence',
    ]));
    expect(Object.getOwnPropertyDescriptor(raw, 'servings')?.value).toBeUndefined();

    const presentation = resolveRecipeNutritionPresentation(recipe);
    expect(presentation.kind).toBe('legacy');
    const legacy = presentation.legacy_nutrition as Record<string, unknown>;
    expect(legacy).toMatchObject({
      calories: 213,
      protein: 4.3,
      carbohydrates: 52.4,
      fat: 1.2,
      fiber: 2.2,
      sodium: 42,
    });
    expect(Object.hasOwn(legacy, 'servings')).toBe(false);
    expect(Object.hasOwn(legacy, 'source')).toBe(false);
    expect(Object.hasOwn(legacy, 'confidence')).toBe(false);
  });

  it('scales a denominator-less legacy block to the recipe yield without regenerating it', async () => {
    const recipe = parsedSmoothie();
    const before = JSON.stringify(recipe);
    const observation = await executeShisoTool({ tool: 'get_nutrition_review' }, contextFor(recipe));
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    const saved = observation.data['saved_nutrition'] as Record<string, unknown>;
    expect(saved['state']).toBe('legacy');
    expect(saved['servings']).toEqual({ base: 4, current_recipe: 4 });
    expect(saved['totals']).toEqual({
      entire_recipe: {
        calories: 852,
        protein: 17.2,
        carbohydrates: 209.6,
        fat: 4.8,
        fiber: 8.8,
        sodium: 168,
      },
      per_serving: {
        calories: 213,
        protein: 4.3,
        carbohydrates: 52.4,
        fat: 1.2,
        fiber: 2.2,
        sodium: 42,
      },
    });
    expect(saved['provenance']).toMatchObject({ kind: 'legacy', status: 'legacy' });
    expect(saved['coverage']).toMatchObject({
      total: null,
      resolved: null,
      source_backed: null,
      partial_known: 6,
      complete: false,
    });
    expect(saved['notes']).toContain(
      'Legacy values were recorded per serving without a denominator; entire-recipe totals are scaled to the current recipe yield of 4 servings.',
    );
    expect(saved['notes']).toContain('Missing values are unknown, not zero.');
    expect(observation.data['canonical_totals']).toEqual(saved['totals']);
    expect(JSON.stringify(recipe)).toBe(before);
  });

  it('keeps missing and partial distinctions when only some legacy values exist', () => {
    const recipe = parsedSmoothie(`---
title: Legacy Partial Fixture
servings: 2
nutrition:
  calories: 213
  protein: 4.3
---
# Legacy Partial Fixture
## Ingredients
- 1 cup pineapple
## Instructions
1. Blend.
`);
    const observation = buildSavedNutritionObservation(recipe, recipe.servings ?? null);
    expect(observation).not.toBeNull();
    expect(observation?.totals.entire_recipe).toEqual({
      calories: 426,
      protein: 8.6,
      carbohydrates: null,
      fat: null,
      fiber: null,
      sodium: null,
    });
    expect(observation?.totals.per_serving).toEqual({
      calories: 213,
      protein: 4.3,
      carbohydrates: null,
      fat: null,
      fiber: null,
      sodium: null,
    });
    expect(observation?.nutrients.entire_recipe.find((entry) => entry.id === 'protein')).toMatchObject({
      amount: 8.6,
      coverage: 'partial',
      explicit_zero: false,
    });
    expect(observation?.nutrients.entire_recipe.find((entry) => entry.id === 'carbohydrates')).toMatchObject({
      amount: null,
      coverage: 'missing',
      explicit_zero: false,
    });
    expect(observation?.provenance.kind).toBe('legacy');
  });

  it('preserves the stored denominator when the legacy block explicitly carries one', async () => {
    const recipe = parsedSmoothie(`---
title: Legacy Denominated Fixture
servings: 4
nutrition:
  servings: 4
  calories: 852
  protein: 17.2
  carbohydrates: 209.6
  fat: 4.8
  fiber: 8.8
  sodium: 168
---
# Legacy Denominated Fixture
## Ingredients
- 1 cup pineapple
## Instructions
1. Blend.
`);
    expect(recipe.nutrition?.servings).toBe(4);
    const observation = await executeShisoTool({ tool: 'get_nutrition_review' }, contextFor(recipe));
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    const saved = observation.data['saved_nutrition'] as Record<string, unknown>;
    expect(saved['servings']).toEqual({ base: 4, current_recipe: 4 });
    expect(saved['totals']).toEqual({
      entire_recipe: {
        calories: 852,
        protein: 17.2,
        carbohydrates: 209.6,
        fat: 4.8,
        fiber: 8.8,
        sodium: 168,
      },
      per_serving: {
        calories: 213,
        protein: 4.3,
        carbohydrates: 52.4,
        fat: 1.2,
        fiber: 2.2,
        sodium: 42,
      },
    });
    expect(saved['notes']).toContain('Entire-recipe legacy totals use the stored 4-serving denominator.');
  });

  it('continues to fail closed on hostile or non-data legacy blocks', () => {
    let invoked = 0;
    const accessorBlock: Record<string, unknown> = {};
    Object.defineProperty(accessorBlock, 'calories', {
      enumerable: true,
      configurable: true,
      get() {
        invoked += 1;
        return 213;
      },
    });
    const accessorRecipe = { title: 'Hostile', nutrition: accessorBlock };
    expect(resolveRecipeNutritionPresentation(accessorRecipe).legacy_nutrition).toBeUndefined();
    expect(invoked).toBe(0);

    const symbolBlock: Record<PropertyKey, unknown> = { calories: 213 };
    symbolBlock[Symbol('marker')] = true;
    expect(resolveRecipeNutritionPresentation({ title: 'Hostile', nutrition: symbolBlock }).legacy_nutrition).toBeUndefined();

    const dangerousBlock = JSON.parse('{"calories":213,"__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(resolveRecipeNutritionPresentation({ title: 'Hostile', nutrition: dangerousBlock }).legacy_nutrition).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const hiddenBlock = {};
    Object.defineProperty(hiddenBlock, 'calories', { value: 213, enumerable: false });
    expect(resolveRecipeNutritionPresentation({ title: 'Hostile', nutrition: hiddenBlock }).legacy_nutrition).toBeUndefined();

    const undefinedOnlyBlock = { calories: undefined, protein: undefined };
    expect(resolveRecipeNutritionPresentation({ title: 'Empty', nutrition: undefinedOnlyBlock }).legacy_nutrition).toBeUndefined();
  });
});
