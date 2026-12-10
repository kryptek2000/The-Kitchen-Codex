import { describe, expect, it } from 'vitest';
import type { MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';
import {
  aggregateShoppingFromMealPlan,
  resolveMealPlanSlotRecipe,
  applyMealPlanEdits,
  mealPlanRevision,
  readMealPlanView,
  resolveKitchenRecipe,
  shoppingListRevision,
} from '../../src/core/shiso/kitchen';
import {
  parseMealPlanFromMarkdown,
  parseShoppingListFromMarkdown,
  serializeMealPlanToMarkdown,
  serializeShoppingListToMarkdown,
} from '../../src/utils/markdownParser';

function recipe(overrides: Partial<ObsidianRecipe> & Pick<ObsidianRecipe, 'id' | 'title' | 'servings'>): ObsidianRecipe {
  return {
    fileName: `${overrides.title}.md`,
    filePath: `Recipes/${overrides.title}.md`,
    rawMarkdown: '',
    tags: [],
    category: 'Dinner',
    cuisine: '',
    difficulty: 'Easy',
    rating: 0,
    ingredients: [],
    instructions: [],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    ...overrides,
  };
}

const chickenSoup = recipe({
  id: 'chicken-soup',
  title: 'Chicken Soup',
  servings: 4,
  ingredients: [
    { original: '2 cups chicken broth', name: 'chicken broth', amount: 2, unit: 'cups' },
    { original: '1 lb chicken thighs', name: 'chicken thighs', amount: 1, unit: 'lb' },
    { original: '2 cloves garlic', name: 'garlic', amount: 2, unit: 'cloves' },
    { original: 'Salt to taste', name: 'salt', amount: null, unit: '' },
  ],
});

const tomatoPasta = recipe({
  id: 'tomato-pasta',
  title: 'Tomato Pasta',
  servings: 2,
  ingredients: [
    { original: '1 cup chicken broth', name: 'chicken broth', amount: 1, unit: 'cup' },
    { original: '1 can tomatoes', name: 'tomatoes', amount: 1, unit: 'can' },
    { original: '1 tbsp olive oil', name: 'olive oil', amount: 1, unit: 'tbsp' },
  ],
});

const plan: MealPlanDay[] = [
  {
    dayName: 'Monday',
    dinner: { recipeId: 'chicken-soup', recipeTitle: 'Chicken Soup', servings: 2 },
  },
  {
    dayName: 'Tuesday',
    dinner: { recipeId: 'tomato-pasta', recipeTitle: 'Tomato Pasta', servings: 2 },
  },
];

describe('ACI-05 — deterministic kitchen plan and shopping core', () => {
  it('resolves exact recipe IDs and unique titles, and rejects ambiguity', () => {
    expect(resolveKitchenRecipe([chickenSoup], 'chicken-soup')).toMatchObject({ ok: true, recipe: { id: 'chicken-soup' } });
    expect(resolveKitchenRecipe([chickenSoup], undefined, 'chicken soup')).toMatchObject({ ok: true, recipe: { id: 'chicken-soup' } });
    expect(resolveKitchenRecipe([chickenSoup], 'chicken-soup', 'Different Title')).toMatchObject({ ok: false, reason: 'recipe_target_mismatch' });
    expect(resolveKitchenRecipe([
      chickenSoup,
      recipe({ id: 'copy', title: 'Chicken Soup', servings: 4 }),
    ], undefined, 'Chicken Soup')).toMatchObject({ ok: false, reason: 'recipe_ambiguous' });
  });

  it('applies exact slot edits, preserves unmentioned meals and reports failed targets', () => {
    const current: MealPlanDay[] = [
      { dayName: 'Monday', breakfast: { recipeTitle: 'Oats' }, dinner: { recipeTitle: 'Old Dinner' } },
    ];
    const result = applyMealPlanEdits(current, [
      { day: 'Monday', meal: 'dinner', recipe_id: 'chicken-soup', servings: 2 },
      { day: 'Tuesday', meal: 'dinner', recipe_id: 'tomato-pasta' },
      { day: 'Wednesday', meal: 'dinner', recipe_title: 'Missing Recipe' },
    ], [chickenSoup, tomatoPasta]);
    expect(result.applied).toHaveLength(2);
    expect(result.failed).toMatchObject([{ day: 'Wednesday', meal: 'dinner', reason: 'recipe_not_found' }]);
    expect(result.plan[0]?.breakfast?.recipeTitle).toBe('Oats');
    expect(result.plan[0]?.dinner).toMatchObject({ recipeId: 'chicken-soup', servings: 2 });
    expect(result.plan[1]?.dinner).toMatchObject({ recipeId: 'tomato-pasta', servings: 2 });
  });

  it('refuses duplicate targets, invalid servings and all-failed batches without changing the plan', () => {
    const current: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeTitle: 'Old Dinner' } }];
    const duplicate = applyMealPlanEdits(current, [
      { day: 'Monday', meal: 'dinner', recipe_id: 'chicken-soup' },
      { day: 'Monday', meal: 'dinner', recipe_id: 'tomato-pasta' },
    ], [chickenSoup, tomatoPasta]);
    expect(duplicate.applied).toHaveLength(0);
    expect(duplicate.failed.every((failure) => failure.reason === 'duplicate_planner_target')).toBe(true);
    expect(duplicate.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner');

    const invalidServings = applyMealPlanEdits(current, [
      { day: 'Monday', meal: 'dinner', recipe_id: 'chicken-soup', servings: 0 },
    ], [chickenSoup]);
    expect(invalidServings.applied).toHaveLength(0);
    expect(invalidServings.failed).toMatchObject([{ reason: 'servings_must_be_integer_1_to_100' }]);
    expect(invalidServings.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner');

    const allFailed = applyMealPlanEdits(current, [
      { day: 'Monday', meal: 'dinner', recipe_title: 'Missing' },
      { day: 'Tuesday', meal: 'dinner', recipe_title: 'Also Missing' },
    ], [chickenSoup, tomatoPasta]);
    expect(allFailed.applied).toHaveLength(0);
    expect(allFailed.failed).toHaveLength(2);
    expect(allFailed.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner');
    expect(allFailed.plan[1]?.dinner).toBeUndefined();
  });

  it('omits invalid recipe default yields and invalid persisted slot servings', () => {
    const zero = { ...chickenSoup, id: 'zero-default', title: 'Zero Default', servings: 0 };
    const edit = applyMealPlanEdits([], [{ day: 'Monday', meal: 'dinner', recipe_id: 'zero-default' }], [zero]);
    expect(edit.plan[0]?.dinner?.servings).toBeUndefined();
    expect(edit.applied[0]?.servings).toBeUndefined();

    const persisted: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeId: 'chicken-soup', recipeTitle: 'Chicken Soup', servings: 150 } }];
    const result = aggregateShoppingFromMealPlan(persisted, [chickenSoup]);
    expect(result.ambiguous.some((entry) => entry.reason.startsWith('invalid_planned_servings'))).toBe(true);
    expect(result.categories.flatMap((group) => group.items)).toHaveLength(0);
  });

  it('changes the plan revision when only a custom-text slot changes', () => {
    const first: MealPlanDay[] = [{ dayName: 'Monday', breakfast: { customText: 'Yogurt bowl' } }];
    const second: MealPlanDay[] = [{ dayName: 'Monday', breakfast: { customText: 'Eggs on toast' } }];
    expect(mealPlanRevision(first)).not.toBe(mealPlanRevision(second));
  });

  it('rejects a stale plan revision at the pure edit boundary without changing anything', () => {
    const current: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeTitle: 'Old Dinner' } }];
    const result = applyMealPlanEdits(
      current,
      [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken-soup' }],
      [chickenSoup],
      'stale-revision',
    );
    expect(result.applied).toHaveLength(0);
    expect(result.failed).toMatchObject([{ reason: 'stale_meal_plan' }]);
    expect(result.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner');
  });

  it('preserves a user category that shares the generated prefix and refreshes only generated items', () => {
    const previous: ShoppingCategoryGroup[] = [
      {
        category: 'Planned Meals · Snacks',
        items: [{ id: 'user-snack', text: '1 cup yogurt', recipeSources: ['Custom'], isChecked: false }],
      },
      {
        category: 'Planned Meals · Produce',
        items: [{ id: 'old-generated', text: '1 onion', recipeSources: ['SHISO meal plan'], isChecked: false }],
      },
    ];
    const result = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous });
    const snacks = result.categories.find((group) => group.category === 'Planned Meals · Snacks');
    expect(snacks?.items.map((item) => item.text)).toEqual(['1 cup yogurt']);
    expect(result.categories.some((group) => group.items.some((item) => item.id === 'old-generated'))).toBe(false);
  });

  it('aggregates compatible mass and count units from different recipes', () => {
    const scaleRecipe = { ...tomatoPasta, id: 'scale', title: 'Scale', servings: 2, ingredients: [{ original: '500 g chicken thighs', name: 'chicken thighs', amount: 500, unit: 'g' }] };
    const massPlan: MealPlanDay[] = [
      { dayName: 'Monday', dinner: { recipeId: 'chicken-soup', recipeTitle: 'Chicken Soup', servings: 2 } },
      { dayName: 'Tuesday', dinner: { recipeId: 'scale', recipeTitle: 'Scale', servings: 2 } },
    ];
    const massResult = aggregateShoppingFromMealPlan(massPlan, [chickenSoup, scaleRecipe]);
    const thighLines = massResult.categories.flatMap((group) => group.items).filter((item) => item.text.includes('chicken thighs'));
    expect(thighLines).toHaveLength(1);
    expect(thighLines[0]?.text).toContain('726.8 g');

    const secondCan = { ...tomatoPasta, id: 'can-two', title: 'Can Two', servings: 2 };
    const countPlan: MealPlanDay[] = [
      { dayName: 'Monday', dinner: { recipeId: 'tomato-pasta', recipeTitle: 'Tomato Pasta', servings: 2 } },
      { dayName: 'Tuesday', dinner: { recipeId: 'can-two', recipeTitle: 'Can Two', servings: 2 } },
    ];
    const fullPlan: MealPlanDay[] = [
      { dayName: 'Monday', dinner: { recipeId: 'chicken-soup', recipeTitle: 'Chicken Soup', servings: 4 } },
      { dayName: 'Tuesday', dinner: { recipeId: 'tomato-pasta', recipeTitle: 'Tomato Pasta', servings: 2 } },
    ];
    const volumeResult = aggregateShoppingFromMealPlan(fullPlan, [chickenSoup, tomatoPasta]);
    const brothLines = volumeResult.categories.flatMap((group) => group.items).filter((item) => item.text.includes('chicken broth'));
    expect(brothLines).toHaveLength(1);
    expect(brothLines[0]?.text).toBe('3 cups chicken broth');

    const countResult = aggregateShoppingFromMealPlan(countPlan, [tomatoPasta, secondCan]);
    const tomatoLines = countResult.categories.flatMap((group) => group.items).filter((item) => item.text.includes('tomatoes'));
    expect(tomatoLines).toHaveLength(1);
    expect(tomatoLines[0]?.text).toBe('2 cans tomatoes');
  });

  it('suppresses an unmeasured planned line that already exists verbatim on the list', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Custom', items: [{ id: 'salt', text: 'Salt to taste', recipeSources: ['Custom'], isChecked: false }] },
    ];
    const result = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous });
    const saltLines = result.categories.flatMap((group) => group.items).filter((item) => item.text.toLowerCase().includes('salt'));
    expect(saltLines).toHaveLength(1);
    expect(saltLines[0]?.text).toBe('Salt to taste');
    expect(result.skipped.some((entry) => entry.reason === 'already_present_in_shopping_list' && entry.text === 'Salt to taste')).toBe(true);
  });

  it('removes stale generated items on refresh while preserving a user item', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: false }] },
    ];
    const first = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous });
    expect(first.categories.flatMap((group) => group.items).some((item) => item.text.includes('chicken broth'))).toBe(true);
    const refreshed = aggregateShoppingFromMealPlan([], [], { previous: first.categories });
    const texts = refreshed.categories.flatMap((group) => group.items).map((item) => item.text);
    expect(texts).toEqual(['coffee']);
  });

  it('round-trips exact recipe identity and refuses to guess ambiguous legacy titles', () => {
    const weeknight = recipe({
      id: 'Recipes/Dinner/Weeknight/Chicken.md',
      title: 'Chicken',
      servings: 2,
      ingredients: [{ original: '1 lb chicken', name: 'chicken', amount: 1, unit: 'lb' }],
    });
    const weekend = recipe({
      id: 'Recipes/Dinner/Weekend/Chicken.md',
      title: 'Chicken',
      servings: 2,
      ingredients: [{ original: '2 lb chicken', name: 'chicken', amount: 2, unit: 'lb' }],
    });
    const plan: MealPlanDay[] = [
      { dayName: 'Monday', dinner: { recipeId: weekend.id, recipeTitle: 'Chicken', servings: 2 } },
    ];
    const md = serializeMealPlanToMarkdown(plan);
    expect(md).toContain('<!-- shiso-recipe:');
    const parsed = parseMealPlanFromMarkdown(md);
    expect(parsed[0]?.dinner?.recipeId).toBe(weekend.id);
    expect(readMealPlanView(parsed, [weeknight, weekend])[0]).toMatchObject({
      recipe_id: weekend.id,
      recipe_title: 'Chicken',
      resolved: true,
    });
    const shopping = aggregateShoppingFromMealPlan(parsed, [weeknight, weekend]);
    const chicken = shopping.categories.flatMap((group) => group.items).filter((item) => item.text.includes('chicken'));
    expect(chicken).toHaveLength(1);
    expect(chicken[0]?.text).toContain('907.18 g');

    const legacy = '---\ntype: meal-plan\n---\n\n## Monday\n- **Dinner**: [[Chicken]] (serves 2)\n';
    const legacyPlan = parseMealPlanFromMarkdown(legacy);
    expect(legacyPlan[0]?.dinner?.recipeId).toBeUndefined();
    expect(readMealPlanView(legacyPlan, [weeknight, weekend])[0]?.resolved).toBe(false);
    const legacyShopping = aggregateShoppingFromMealPlan(legacyPlan, [weeknight, weekend]);
    expect(legacyShopping.ambiguous.some((entry) => entry.reason === 'planned_recipe_not_found_in_current_vault')).toBe(true);
    expect(legacyShopping.categories.flatMap((group) => group.items)).toHaveLength(0);
  });

  it('reports every edit in a duplicate batch whose day values differ only by whitespace', () => {
    const result = applyMealPlanEdits([], [
      { day: 'Monday', meal: 'dinner', recipe_id: 'chicken-soup' },
      { day: ' Monday ' as unknown as 'Monday', meal: 'dinner', recipe_id: 'tomato-pasta' },
    ], [chickenSoup, tomatoPasta]);
    expect(result.applied).toHaveLength(0);
    expect(result.failed).toHaveLength(2);
    expect(result.failed.every((failure) => failure.reason === 'duplicate_planner_target')).toBe(true);
  });

  it('treats a persisted recipeId as authoritative when the recipe title changed', () => {
    const renamed = { ...chickenSoup, title: 'Renamed Chicken Soup' };
    const plan: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeId: chickenSoup.id, recipeTitle: 'Chicken Soup', servings: 2 } }];
    expect(readMealPlanView(plan, [renamed])[0]).toMatchObject({ recipe_id: chickenSoup.id, resolved: true });
    const shopping = aggregateShoppingFromMealPlan(plan, [renamed]);
    expect(shopping.categories.flatMap((group) => group.items).some((item) => item.text.includes('chicken broth'))).toBe(true);
  });

  it('persists an ID-only slot and resolves it through the shared ordinary-planner contract', () => {
    const plan: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeId: chickenSoup.id, servings: 2 } }];
    const markdown = serializeMealPlanToMarkdown(plan);
    expect(markdown).toContain('<!-- shiso-recipe:');
    expect(markdown).toContain('[[chicken soup]]');
    const parsed = parseMealPlanFromMarkdown(markdown);
    expect(parsed[0]?.dinner).toMatchObject({ recipeId: chickenSoup.id, servings: 2 });
    expect(resolveMealPlanSlotRecipe([chickenSoup], parsed[0]?.dinner)?.id).toBe(chickenSoup.id);
    const idOnlyLine = parseMealPlanFromMarkdown('---\n---\n\n## Tuesday\n- **Dinner**: <!-- shiso-recipe:Recipes%2FDinner%2FChicken.md --> (serves 2)\n');
    expect(idOnlyLine[1]?.dinner).toMatchObject({ recipeId: 'Recipes/Dinner/Chicken.md', servings: 2 });
  });

  it('resolves an explicit ID before title and never falls back to a same-title recipe', () => {
    const weeknight = { ...chickenSoup, id: 'Recipes/Dinner/Weeknight/Chicken.md', title: 'Chicken' };
    const weekend = { ...chickenSoup, id: 'Recipes/Dinner/Weekend/Chicken.md', title: 'Chicken' };
    const ordered = [weeknight, weekend];
    expect(resolveMealPlanSlotRecipe(ordered, { recipeId: weekend.id, recipeTitle: 'Chicken' })?.id).toBe(weekend.id);
    expect(resolveMealPlanSlotRecipe(ordered, { recipeId: 'Recipes/Missing/Chicken.md', recipeTitle: 'Chicken' })).toBeNull();
    expect(resolveMealPlanSlotRecipe(ordered, { recipeTitle: 'Chicken' })).toBeNull();
    expect(resolveMealPlanSlotRecipe([weeknight], { recipeTitle: 'Chicken' })?.id).toBe(weeknight.id);
  });

  it('resolves a persisted recipeId-only slot by its canonical identity', () => {
    const plan: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeId: chickenSoup.id } }];
    expect(readMealPlanView(plan, [chickenSoup])[0]).toMatchObject({
      recipe_id: chickenSoup.id,
      recipe_title: 'Chicken Soup',
      resolved: true,
    });
    const shopping = aggregateShoppingFromMealPlan(plan, [chickenSoup]);
    expect(shopping.categories.flatMap((group) => group.items).some((item) => item.text.includes('chicken broth'))).toBe(true);
  });

  it('round-trips shopping provenance, manual items and checked state through Markdown', () => {
    const generated = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta]);
    const manual: ShoppingCategoryGroup = {
      category: 'Custom',
      items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: true }],
    };
    const md = serializeShoppingListToMarkdown([...generated.categories, manual]);
    expect(md).toContain('<!-- shiso-sources:');
    const parsed = parseShoppingListFromMarkdown(md);
    const parsedGenerated = parsed.flatMap((group) => group.items).find((item) => item.text.includes('chicken broth'));
    expect(parsedGenerated?.recipeSources).toContain('SHISO meal plan');
    const parsedManual = parsed.find((group) => group.category === 'Custom')?.items[0];
    expect(parsedManual).toMatchObject({ text: 'coffee', isChecked: true, recipeSources: ['Custom'] });

    const refreshed = aggregateShoppingFromMealPlan([], [], { previous: parsed });
    const texts = refreshed.categories.flatMap((group) => group.items);
    expect(texts.some((item) => item.text.includes('chicken broth'))).toBe(false);
    expect(texts.find((item) => item.text === 'coffee')).toMatchObject({ isChecked: true });
  });

  it('removes obsolete generated items after a plan revision while preserving manual state', () => {
    const initial = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta]);
    const manual: ShoppingCategoryGroup = {
      category: 'Custom',
      items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: true }],
    };
    const parsed = parseShoppingListFromMarkdown(serializeShoppingListToMarkdown([...initial.categories, manual]));
    const revision: MealPlanDay[] = [
      { dayName: 'Monday', dinner: { recipeId: tomatoPasta.id, recipeTitle: tomatoPasta.title, servings: 2 } },
    ];
    const refreshed = aggregateShoppingFromMealPlan(revision, [chickenSoup, tomatoPasta], { previous: parsed });
    const texts = refreshed.categories.flatMap((group) => group.items);
    expect(texts.some((item) => item.text.includes('chicken thighs'))).toBe(false);
    expect(texts.some((item) => item.text.includes('tomatoes'))).toBe(true);
    expect(texts.find((item) => item.text === 'coffee')).toMatchObject({ isChecked: true });

    const first = serializeShoppingListToMarkdown(refreshed.categories);
    const secondParsed = parseShoppingListFromMarkdown(first);
    const second = aggregateShoppingFromMealPlan(revision, [chickenSoup, tomatoPasta], { previous: secondParsed });
    expect(second.categories.flatMap((group) => group.items).map((item) => item.text)).toEqual(
      refreshed.categories.flatMap((group) => group.items).map((item) => item.text),
    );
    expect(serializeShoppingListToMarkdown(second.categories)).toBe(first);
  });

  it('keeps legacy and malformed kitchen notes readable without inventing provenance', () => {
    const legacyPlan = parseMealPlanFromMarkdown('---\n---\n\n## Monday\n- **Dinner**: [[Lasagna]] (serves 4)\n');
    expect(legacyPlan[0]?.dinner).toEqual({ recipeTitle: 'Lasagna', servings: 4 });
    const malformedPlan = parseMealPlanFromMarkdown('---\n---\n\n## Monday\n- **Dinner**: [[Lasagna]] <!-- shiso-recipe:%%%bad%%% -->\n');
    expect(malformedPlan[0]?.dinner?.recipeId).toBeUndefined();
    expect(malformedPlan[0]?.dinner?.recipeTitle).toBe('Lasagna');

    const legacyShopping = parseShoppingListFromMarkdown('## Produce\n- [ ] tomatoes\n');
    expect(legacyShopping[0]?.items[0]).toMatchObject({ text: 'tomatoes', recipeSources: [], isChecked: false });
    const malformedShopping = parseShoppingListFromMarkdown('## Produce\n- [ ] tomatoes <!-- shiso-sources:%%%bad%%% -->\n');
    expect(malformedShopping[0]?.items[0]).toMatchObject({ text: 'tomatoes', recipeSources: [] });
  });

  it('preserves servings across the canonical Meal Plan markdown codec', () => {
    const markdown = serializeMealPlanToMarkdown(plan);
    expect(markdown).toContain('[[Chicken Soup]] (serves 2)');
    const parsed = parseMealPlanFromMarkdown(markdown);
    expect(parsed[0]?.dinner).toMatchObject({ recipeTitle: 'Chicken Soup', servings: 2 });
  });

  it('derives scaled, aggregated shopping requirements and preserves unrelated categories', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Recipe: Old Cake', items: [{ id: 'old', text: '2 eggs', recipeSources: ['Old Cake'], isChecked: false }] },
      { category: 'Planned Meals · Produce', items: [{ id: 'stale', text: 'old planned item', recipeSources: ['SHISO meal plan'], isChecked: false }] },
      { category: 'Custom', items: [{ id: 'custom', text: 'coffee', recipeSources: ['Custom'], isChecked: true }] },
    ];
    const result = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous });
    expect(result.preservedCategories).toBe(2);
    expect(result.categories.some((group) => group.category === 'Recipe: Old Cake')).toBe(true);
    expect(result.categories.some((group) => group.category === 'Custom')).toBe(true);
    expect(result.categories.some((group) => group.category === 'Planned Meals · Produce')).toBe(false);
    const all = result.categories.flatMap((group) => group.items.map((item) => item.text));
    expect(all.some((text) => text.includes('2 cups') && text.includes('chicken broth'))).toBe(true);
    expect(all.some((text) => text.includes('0.5 lb') || text.includes('226.8 g'))).toBe(true);
    expect(all.some((text) => text.includes('1 cloves garlic') || text.includes('1 clove garlic'))).toBe(true);
    expect(all.some((text) => text.includes('1 can tomatoes'))).toBe(true);
  });

  it('is idempotent and preserves checked state for regenerated items', () => {
    const first = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta]);
    const checked = first.categories.map((group) => ({
      ...group,
      items: group.items.map((item, index) => ({ ...item, isChecked: index === 0 })),
    }));
    const second = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous: checked });
    expect(second.categories.flatMap((group) => group.items).length).toBe(
      checked.flatMap((group) => group.items).length,
    );
    const checkedTexts = checked.flatMap((group) => group.items.filter((item) => item.isChecked).map((item) => item.text));
    for (const text of checkedTexts) {
      expect(second.categories.some((group) => group.items.some((item) => item.text === text && item.isChecked))).toBe(true);
    }
  });

  it('does not duplicate a planned ingredient already present in an unrelated category', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Custom', items: [{ id: 'broth', text: '2 cups chicken broth', recipeSources: ['Custom'], isChecked: false }] },
    ];
    const result = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous });
    expect(result.skipped.some((entry) => entry.reason === 'already_present_in_shopping_list')).toBe(true);
    expect(result.categories.find((group) => group.category === 'Custom')?.items[0]?.text).toBe('2 cups chicken broth');
    expect(result.categories.flatMap((group) => group.items).some((item) => item.text.includes('chicken broth') && item.text !== '2 cups chicken broth')).toBe(false);
  });

  it('adds only the outstanding quantity when a preserved line covers part of a requirement', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Custom', items: [{ id: 'broth-part', text: '1 cup chicken broth', recipeSources: ['Custom'], isChecked: false }] },
    ];
    const result = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], { previous });
    const generatedBroth = result.categories
      .filter((group) => group.category.startsWith('Planned Meals'))
      .flatMap((group) => group.items)
      .filter((item) => item.text.toLowerCase().includes('chicken broth'));
    expect(generatedBroth).toHaveLength(1);
    expect(generatedBroth[0]?.text).toBe('1 cup chicken broth');
    expect(result.ambiguous.some((entry) => entry.reason.startsWith('partially_on_shopping_list'))).toBe(true);
  });

  it('keeps an explicit extra when a preserved item has the same name but an incompatible measure', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Custom', items: [{ id: 'milk-volume', text: '1 cup milk', recipeSources: ['Custom'], isChecked: false }] },
    ];
    const result = aggregateShoppingFromMealPlan([], [], { previous, extraItems: [{ text: '100 g milk' }] });
    const milkLines = result.categories.flatMap((group) => group.items).filter((item) => item.text.toLowerCase().includes('milk'));
    expect(milkLines).toHaveLength(2);
    expect(result.ambiguous.some((entry) => entry.reason.startsWith('already_present_with_incompatible_measurement'))).toBe(true);
  });

  it('keeps a planned ingredient when a preserved item has the same name but an incompatible measure', () => {
    const previous: ShoppingCategoryGroup[] = [
      { category: 'Custom', items: [{ id: 'milk-volume', text: '1 cup milk', recipeSources: ['Custom'], isChecked: false }] },
    ];
    const milkRecipe = { ...chickenSoup, id: 'milk-recipe', title: 'Milk Recipe', servings: 2, ingredients: [{ original: '100 g milk', name: 'milk', amount: 100, unit: 'g' }] };
    const plan: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeTitle: 'Milk Recipe', servings: 2 } }];
    const result = aggregateShoppingFromMealPlan(plan, [milkRecipe], { previous });
    const milkLines = result.categories.flatMap((group) => group.items).filter((item) => item.text.toLowerCase().includes('milk'));
    expect(milkLines).toHaveLength(2);
    expect(result.ambiguous.some((entry) => entry.reason.startsWith('already_present_with_incompatible_measurement'))).toBe(true);
    expect(result.skipped.some((entry) => entry.reason === 'already_present_in_shopping_list' && entry.text.includes('milk'))).toBe(false);
  });

  it('bounds explicit shopping input and reports excess', () => {
    const extras = Array.from({ length: 20 }, (_, index) => ({ text: `extra ${index}` }));
    const result = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], {
      extraItems: extras,
      alreadyHave: Array.from({ length: 30 }, (_, index) => `term ${index}`),
    });
    expect(result.skipped.some((entry) => entry.reason === 'excess_extra_items')).toBe(true);
    expect(result.skipped.some((entry) => entry.reason === 'excess_already_have_terms')).toBe(true);
    const longTerm = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], {
      alreadyHave: ['x'.repeat(500)],
    });
    expect(longTerm.skipped.some((entry) => entry.reason === 'already_have_term_truncated')).toBe(true);
    const longExtra = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta], {
      extraItems: [{ text: 'y'.repeat(300), category: 'z'.repeat(100) }],
    });
    expect(longExtra.skipped.some((entry) => entry.reason === 'extra_item_text_truncated')).toBe(true);
    expect(longExtra.skipped.some((entry) => entry.reason === 'extra_item_category_truncated')).toBe(true);
    expect(result.categories.flatMap((group) => group.items).filter((item) => item.text.startsWith('extra ')).length).toBe(12);
  });

  it('omits ingredients when a planned-servings recipe has no usable yield', () => {
    const zero = { ...chickenSoup, id: 'zero-yield', title: 'Zero Yield', servings: 0 };
    const edited = applyMealPlanEdits([], [{ day: 'Monday', meal: 'dinner', recipe_id: 'zero-yield', servings: 2 }], [zero]);
    const result = aggregateShoppingFromMealPlan(edited.plan, [zero]);
    expect(result.ambiguous.some((entry) => entry.reason.startsWith('recipe_servings_unavailable'))).toBe(true);
    expect(result.categories.flatMap((group) => group.items)).toHaveLength(0);
  });

  it('omits ingredients when the servings scale is outside the safe range', () => {
    const big = applyMealPlanEdits([], [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken-soup', servings: 100 }], [chickenSoup]);
    const result = aggregateShoppingFromMealPlan(big.plan, [chickenSoup, tomatoPasta]);
    expect(result.ambiguous.some((entry) => entry.reason.includes('servings_scale_outside_safe_range'))).toBe(true);
    expect(result.categories.flatMap((group) => group.items)).toHaveLength(0);

    const large = { ...chickenSoup, id: 'large-yield', title: 'Large Yield', servings: 100 };
    const smallPlan: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeId: 'large-yield', recipeTitle: 'Large Yield', servings: 1 } }];
    const small = aggregateShoppingFromMealPlan(smallPlan, [large]);
    expect(small.ambiguous.some((entry) => entry.reason.includes('servings_scale_outside_safe_range'))).toBe(true);
    expect(small.categories.flatMap((group) => group.items)).toHaveLength(0);
  });

  it('reports incompatible count units for the same ingredient', () => {
    const garlicA = { ...chickenSoup, id: 'garlic-a', title: 'Garlic A', servings: 2, ingredients: [{ original: '2 cloves garlic', name: 'garlic', amount: 2, unit: 'cloves' }] };
    const garlicB = { ...tomatoPasta, id: 'garlic-b', title: 'Garlic B', servings: 2, ingredients: [{ original: '1 head garlic', name: 'garlic', amount: 1, unit: 'head' }] };
    const plan: MealPlanDay[] = [
      { dayName: 'Monday', dinner: { recipeTitle: 'Garlic A', servings: 2 } },
      { dayName: 'Tuesday', dinner: { recipeTitle: 'Garlic B', servings: 2 } },
    ];
    const result = aggregateShoppingFromMealPlan(plan, [garlicA, garlicB]);
    expect(result.ambiguous.some((entry) => entry.reason === 'incompatible_count_units; kept as separate lines')).toBe(true);
    expect(result.categories.flatMap((group) => group.items).filter((item) => item.text.includes('garlic'))).toHaveLength(2);
  });

  it('skips explicitly available ingredients and keeps incompatible measurements separate', () => {
    const odd = recipe({
      id: 'odd',
      title: 'Odd',
      servings: 2,
      ingredients: [
        { original: '1 cup milk', name: 'milk', amount: 1, unit: 'cup' },
        { original: '100 g milk', name: 'milk', amount: 100, unit: 'g' },
        { original: '1 tbsp olive oil', name: 'olive oil', amount: 1, unit: 'tbsp' },
      ],
    });
    const oddPlan: MealPlanDay[] = [{ dayName: 'Monday', dinner: { recipeTitle: 'Odd', recipeId: 'odd', servings: 2 } }];
    const result = aggregateShoppingFromMealPlan(oddPlan, [odd], { alreadyHave: ['olive oil'] });
    expect(result.ambiguous.some((entry) => entry.reason.includes('incompatible'))).toBe(true);
    expect(result.skipped.some((entry) => entry.text.includes('olive oil') && entry.reason === 'already_have')).toBe(true);
    expect(result.categories.flatMap((group) => group.items).filter((item) => item.text.includes('milk'))).toHaveLength(2);
  });

  it('changes revisions only when the underlying plan or shopping content changes', () => {
    const first = mealPlanRevision(plan);
    const second = mealPlanRevision(plan.map((day) => ({ ...day })));
    expect(first).toBe(second);
    const changed = plan.map((day) => day.dayName === 'Monday'
      ? { ...day, dinner: { ...day.dinner!, servings: 3 } }
      : day);
    expect(mealPlanRevision(changed)).not.toBe(first);
    const shopping = aggregateShoppingFromMealPlan(plan, [chickenSoup, tomatoPasta]).categories;
    expect(shoppingListRevision(shopping)).toBe(shoppingListRevision(shopping.map((group) => ({ ...group }))));
    expect(shoppingListRevision(shopping)).not.toBe(shoppingListRevision([]));
  });

  it('exposes unresolved planned recipes instead of inventing them', () => {
    const view = readMealPlanView([
      { dayName: 'Monday', dinner: { recipeTitle: 'Missing Recipe' } },
    ], [chickenSoup]);
    expect(view).toMatchObject([{ day: 'Monday', meal: 'dinner', recipe_title: 'Missing Recipe', resolved: false }]);
  });
});
