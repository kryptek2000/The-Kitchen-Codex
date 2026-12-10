import { describe, expect, it, vi } from 'vitest';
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
const weekendPasta = recipe('Recipes/Weekend/Pasta.md', 'Pasta', '3 lb weekend pasta chicken');
const context: ShisoKitchenContextOutcome = {
  plan_revision: 'plan-1', shopping_revision: 'shop-1', meal_plan: [],
  recipes: [
    { id: pasta.id, title: pasta.title, servings: 2, tags: [] },
    { id: weekendPasta.id, title: weekendPasta.title, servings: 2, tags: [] },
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
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: pasta.id, servings: 2 }],
      shopping: { extra_items: [{ text: 'milk' }] },
      cooking: { recipe_id: pasta.id, servings: 2 },
      timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }],
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.task.plan_edits[0]).toMatchObject({ recipe_id: pasta.id, recipe_title: 'Pasta', servings: 2 });
    expect(built.task.cooking).toMatchObject({ recipe_id: pasta.id });
    expect(summarizeKitchenTask(built.task)).toContain('Monday dinner: Pasta [Pasta.md] (2 servings)');
    expect(summarizeKitchenTask(built.task)).toContain('Start a 5-minute timer: Sear for Pasta');
  });

  it('refuses stale revisions, unresolved targets and empty tasks', () => {
    expect(buildKitchenTask(context, args({ expected_plan_revision: 'old', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }))).toMatchObject({ ok: false, code: 'stale_meal_plan' });
    expect(buildKitchenTask(context, args({ plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Lasagna' }] }))).toMatchObject({ ok: false, code: 'invalid_request' });
    expect(buildKitchenTask(context, args({}))).toMatchObject({ ok: false, code: 'invalid_request' });
  });

  it('distinguishes same-title recipes and same-label timers in the approval summary', () => {
    const built = buildKitchenTask(context, args({
      plan_edits: [
        { day: 'Monday', meal: 'dinner', recipe_id: pasta.id },
        { day: 'Tuesday', meal: 'dinner', recipe_id: weekendPasta.id },
      ],
      cooking: { recipe_id: weekendPasta.id, servings: 2 },
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const summary = summarizeKitchenTask(built.task);
    expect(summary).toContain('[Pasta.md]');
    expect(summary).toContain('Weekend/Pasta.md');
    expect(summary).toContain('Open Cooking Mode: Pasta [Weekend/Pasta.md]');

    const timers = [
      { id: 'timer-one', label: 'Roast', recipe_title: 'Pasta', total_seconds: 600, remaining_seconds: 300, running: true },
      { id: 'timer-two', label: 'Roast', recipe_title: 'Roast', total_seconds: 600, remaining_seconds: 300, running: true },
    ];
    const timerContext = { ...context, timers };
    const timerTask = buildKitchenTask(timerContext, args({
      expected_plan_revision: timerContext.plan_revision,
      expected_shopping_revision: timerContext.shopping_revision,
      timers: [{ action: 'cancel', timer_id: 'timer-one' }, { action: 'cancel', timer_id: 'timer-two' }],
    }));
    expect(timerTask.ok).toBe(true);
    if (!timerTask.ok) return;
    const timerSummary = summarizeKitchenTask(timerTask.task);
    expect(timerSummary).toContain('timer-one');
    expect(timerSummary).toContain('timer-two');
    expect(timerSummary).toContain('for Pasta');
    expect(timerSummary).toContain('for Roast');
  });

  it('freezes the normalized task at every level and executes the exact approved target', async () => {
    const built = buildKitchenTask(context, args({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: weekendPasta.id, servings: 2 }],
      cooking: { recipe_id: weekendPasta.id, servings: 2 },
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(Object.isFrozen(built.task)).toBe(true);
    expect(Object.isFrozen(built.task.plan_edits)).toBe(true);
    expect(Object.isFrozen(built.task.plan_edits[0])).toBe(true);
    expect(Object.isFrozen(built.task.cooking)).toBe(true);
    expect(() => { (built.task.plan_edits[0] as { servings?: number }).servings = 9; }).toThrow();

    let plan: MealPlanDay[] = [];
    const shopping: ShoppingCategoryGroup[] = [];
    const timers: ActiveTimer[] = [];
    let cooking: { recipe: ObsidianRecipe; servings: number } | null = null;
    const host: ShisoKitchenHost = {
      getRecipes: () => [pasta, weekendPasta, roast],
      getMealPlan: () => plan,
      getShopping: () => shopping,
      getCookingRecipe: () => cooking,
      getTimers: () => timers,
      now: () => 1,
      getVaultState: () => ({ connected: true, writable: true }),
      setMealPlan: (next) => { plan = next; },
      setShopping: () => {},
      setCookingRecipe: (next) => { cooking = next; },
      setTimers: () => {},
      persistMealPlan: async () => ({ persisted: true }),
      persistShopping: async () => ({ persisted: true }),
    };
    const kitchen = createShisoKitchenCapability(host);
    const live = kitchen.getContext();
    const exact = buildKitchenTask(live, args({
      expected_plan_revision: live.plan_revision,
      expected_shopping_revision: live.shopping_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: weekendPasta.id, servings: 2 }],
      cooking: { recipe_id: weekendPasta.id, servings: 2 },
    }));
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    const result = await executeKitchenTask(kitchen, exact.task);
    expect(result.ok).toBe(true);
    expect(plan[0]?.dinner?.recipeId).toBe(weekendPasta.id);
    expect(cooking?.recipe.id).toBe(weekendPasta.id);
  });

  it('binds shopping to the plan receipt and never adopts an intervening context revision', async () => {
    const source = context;
    const built = buildKitchenTask(source, args({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: pasta.id, servings: 2 }],
      shopping: {},
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const prepareShoppingList = vi.fn(async () => ({
      ok: true as const,
      summary: 'Prepared the shopping list.',
      added: [], combined: [], preserved_categories: 0, skipped: [], ambiguous: [], shopping: [],
      shopping_revision: 's2', plan_revision: 'p2', partial: false,
      shopping_needs_refresh: false, superseded: false, persisted: true, persistence: 'vault' as const,
    }));
    const getContext = vi.fn(() => ({ ...source, plan_revision: 'p3', shopping_revision: 's3' }));
    const capability = {
      getContext,
      updateMealPlan: vi.fn(async () => ({
        ok: true as const,
        summary: 'Applied the plan.',
        applied: [], failed: [], meal_plan: [], plan_revision: 'p2', shopping_revision: 's2',
        partial: false, shopping_needs_refresh: false, superseded: false, persisted: true, persistence: 'vault' as const,
      })),
      prepareShoppingList,
      startCooking: vi.fn(),
      manageTimer: vi.fn(),
    } as unknown as import('../../src/application/shisoKitchen').ShisoKitchenCapability;
    const result = await executeKitchenTask(capability, built.task);
    expect(result.ok).toBe(true);
    expect(prepareShoppingList).toHaveBeenCalledWith(expect.objectContaining({
      expectedPlanRevision: 'p2',
      expectedShoppingRevision: 's2',
    }), undefined);
    expect(getContext).not.toHaveBeenCalled();
  });

  it('fails the shopping step honestly when the live plan no longer matches the plan receipt', async () => {
    const built = buildKitchenTask(context, args({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: pasta.id }],
      shopping: {},
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const prepareShoppingList = vi.fn(async () => ({
      ok: false as const,
      code: 'stale_meal_plan' as const,
      message: 'The meal plan changed after it was read.',
      plan_revision: 'p3', shopping_revision: 's3',
    }));
    const capability = {
      getContext: vi.fn(),
      updateMealPlan: vi.fn(async () => ({
        ok: true as const,
        summary: 'Applied the plan.',
        applied: [], failed: [], meal_plan: [], plan_revision: 'p2', shopping_revision: 's2',
        partial: false, shopping_needs_refresh: false, superseded: true, persisted: true, persistence: 'vault' as const,
      })),
      prepareShoppingList,
      startCooking: vi.fn(),
      manageTimer: vi.fn(),
    } as unknown as import('../../src/application/shisoKitchen').ShisoKitchenCapability;
    const result = await executeKitchenTask(capability, built.task);
    expect(result.ok).toBe(false);
    expect(prepareShoppingList).toHaveBeenCalledWith(expect.objectContaining({ expectedPlanRevision: 'p2', expectedShoppingRevision: 's2' }), undefined);
    expect(result.receipts).toHaveLength(1);
    expect(result.summary).toContain('Earlier receipts remain applied');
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
      setMealPlan: (next) => { plan = next; },
      setShopping: (next) => { shopping = next; },
      setCookingRecipe: () => {},
      setTimers: (next) => { timers = next; },
      persistMealPlan: async () => ({ persisted: true }),
      persistShopping: async () => ({ persisted: true }),
    };
    const kitchen = createShisoKitchenCapability(host);
    const live = kitchen.getContext();
    const built = buildKitchenTask(live, args({
      expected_plan_revision: live.plan_revision,
      expected_shopping_revision: live.shopping_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: pasta.id, servings: 2 }],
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

  it('stops before shopping when a standing grant is revoked between compound operations', async () => {
    const built = buildKitchenTask(context, args({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: pasta.id, servings: 2 }],
      shopping: {},
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const updateMealPlan = vi.fn(async () => ({
      ok: true as const,
      summary: 'Applied the plan.',
      applied: [], failed: [], meal_plan: [], plan_revision: 'p2', shopping_revision: 's2',
      partial: false, shopping_needs_refresh: false, superseded: false, persisted: true, persistence: 'vault' as const,
    }));
    const prepareShoppingList = vi.fn(async () => ({
      ok: true as const,
      summary: 'Prepared the shopping list.',
      added: [], combined: [], preserved_categories: 0, skipped: [], ambiguous: [], shopping: [],
      shopping_revision: 's3', plan_revision: 'p2', partial: false,
      shopping_needs_refresh: false, superseded: false, persisted: true, persistence: 'vault' as const,
    }));
    const capability = {
      getContext: vi.fn(),
      updateMealPlan,
      prepareShoppingList,
      startCooking: vi.fn(),
      manageTimer: vi.fn(),
    } as unknown as import('../../src/application/shisoKitchen').ShisoKitchenCapability;
    let checks = 0;
    const result = await executeKitchenTask(capability, built.task, undefined, () => ++checks === 1);
    expect(result.ok).toBe(false);
    expect(updateMealPlan).toHaveBeenCalledTimes(1);
    expect(prepareShoppingList).not.toHaveBeenCalled();
    expect(result.receipts).toHaveLength(1);
    expect(result.summary).toContain('Earlier receipts remain applied');
    expect(result.summary).toContain('shopping step');
  });

  it('stops before the next timer when the grant is reduced during a timer batch', async () => {
    const built = buildKitchenTask(context, args({
      timers: [
        { action: 'start', label: 'First', minutes: 5 },
        { action: 'start', label: 'Second', minutes: 6 },
      ],
    }));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const manageTimer = vi.fn(async (request: { action: string; label?: string }) => ({
      ok: true as const,
      summary: `Started ${request.label ?? 'timer'}.`,
      action: 'start' as const,
      timer: { id: 't1', label: request.label ?? 'timer', recipe_title: 'Pasta', total_seconds: 300, remaining_seconds: 300, running: true },
    }));
    const capability = {
      getContext: vi.fn(),
      updateMealPlan: vi.fn(),
      prepareShoppingList: vi.fn(),
      startCooking: vi.fn(),
      manageTimer,
    } as unknown as import('../../src/application/shisoKitchen').ShisoKitchenCapability;
    let checks = 0;
    const result = await executeKitchenTask(capability, built.task, undefined, () => ++checks === 1);
    expect(result.ok).toBe(false);
    expect(manageTimer).toHaveBeenCalledTimes(1);
    expect(result.receipts).toHaveLength(1);
    expect(result.summary).toContain('timer step');
  });

});
