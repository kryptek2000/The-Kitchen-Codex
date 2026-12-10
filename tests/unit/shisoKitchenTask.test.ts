import { describe, expect, it } from 'vitest';
import type { ShisoKitchenContextOutcome } from '../../src/core/shiso/protocol';
import {
  buildKitchenTask,
  executeKitchenTask,
  summarizeKitchenTask,
} from '../../src/application/shisoKitchenTask';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';

function recipe(id: string, title: string, amount: string): ObsidianRecipe {
  return {
    id, title, fileName: title, filePath: id, rawMarkdown: '', tags: [], category: 'Dinner', servings: 2,
    cuisine: '', difficulty: 'Easy', rating: 0,
    ingredients: [{ original: amount, name: 'chicken', amount: 1, unit: 'lb' }],
    instructions: [], callouts: [], dataviewFields: {}, wikilinks: [],
  };
}
const pasta = recipe('Recipes/Pasta.md', 'Pasta', '1 lb pasta chicken');
const roast = recipe('Recipes/Roast.md', 'Roast', '2 lb roast chicken');
const context: ShisoKitchenContextOutcome = {
  plan_revision: 'plan-1', shopping_revision: 'shop-1', meal_plan: [],
  recipes: [
    { id: pasta.id, title: pasta.title, servings: 2, tags: [] },
    { id: roast.id, title: roast.title, servings: 2, tags: [] },
  ],
  recipe_count: 2, shopping: [], cooking: null,
  timers: [{ id: 't-pasta', label: 'Pasta sauce', recipe_title: 'Pasta', total_seconds: 600, remaining_seconds: 300, running: true }],
  vault: { connected: true, writable: true },
};

function args(overrides: Record<string, unknown> = {}) {
  return {
    tool: 'propose_kitchen_task' as const,
    expected_plan_revision: 'plan-1',
    expected_shopping_revision: 'shop-1',
    ...overrides,
  } as never;
}

describe('ACI-05-F2-R2 — normalized kitchen task', () => {
  it('normalizes exact canonical targets and a human-readable scope', () => {
    const built = buildKitchenTask(context, args({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
      shopping: { extra_items: [{ text: 'milk' }] },
      cooking: { recipe_title: 'Pasta', servings: 2 },
      timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }],
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.task.plan_edits[0]).toMatchObject({ recipe_id: pasta.id, recipe_title: 'Pasta', servings: 2 });
    expect(built.task.cooking).toMatchObject({ recipe_id: pasta.id });
    expect(summarizeKitchenTask(built.task)).toContain('Monday dinner: Pasta (2 servings)');
    expect(summarizeKitchenTask(built.task)).toContain('Start a 5-minute timer: Sear for Pasta');
  });

  it('refuses stale revisions, unresolved targets and empty tasks', () => {
    expect(buildKitchenTask(context, args({ expected_plan_revision: 'old', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }))).toMatchObject({ ok: false, code: 'stale_meal_plan' });
    expect(buildKitchenTask(context, args({ plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Lasagna' }] }))).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(buildKitchenTask(context, args({}))).toMatchObject({ ok: false, code: 'invalid_request' });
  });

  it('executes the exact normalized task through the existing capability', async () => {
    let plan: MealPlanDay[] = [];
    let shopping: ShoppingCategoryGroup[] = [];
    let timers: ActiveTimer[] = [];
    const host: ShisoKitchenHost = {
      getRecipes: () => [pasta, roast],
      getMealPlan: () => plan,
      getShopping: () => shopping,
      getCookingRecipe: () => null,
      getTimers: () => timers,
      now: () => 1,
      getVaultState: () => ({ connected: true, writable: true }),
      setMealPlan: (next) => { plan = [...next]; },
      setShopping: (next) => { shopping = [...next]; },
      setCookingRecipe: () => {},
      setTimers: (next) => { timers = [...next]; },
      persistMealPlan: async () => ({ persisted: true }),
      persistShopping: async () => ({ persisted: true }),
    };
    const kitchen = createShisoKitchenCapability(host);
    const live = kitchen.getContext();
    const built = buildKitchenTask(live, args({
      expected_plan_revision: live.plan_revision,
      expected_shopping_revision: live.shopping_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
      shopping: { extra_items: [{ text: 'milk' }] },
      timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }],
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const result = await executeKitchenTask(kitchen, built.task);
    expect(result.ok).toBe(true);
    expect(plan[0]?.dinner?.recipeTitle).toBe('Pasta');
    expect(shopping.flatMap((group) => group.items).some((item) => item.text === 'milk')).toBe(true);
    expect(timers[0]?.label).toBe('Sear');
    expect(result.receipts.length).toBe(3);
  });
});
