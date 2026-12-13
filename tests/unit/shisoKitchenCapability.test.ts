import { describe, expect, it, vi } from 'vitest';
import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import { mealPlanRevision, shoppingListRevision } from '../../src/core/shiso/kitchen';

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

const chicken = recipe({
  id: 'chicken',
  title: 'Chicken Dinner',
  servings: 4,
  ingredients: [
    { original: '2 cups chicken broth', name: 'chicken broth', amount: 2, unit: 'cups' },
    { original: '1 lb chicken', name: 'chicken', amount: 1, unit: 'lb' },
  ],
});
const pasta = recipe({
  id: 'pasta',
  title: 'Pasta Dinner',
  servings: 2,
  ingredients: [
    { original: '1 cup chicken broth', name: 'chicken broth', amount: 1, unit: 'cup' },
    { original: '1 can tomatoes', name: 'tomatoes', amount: 1, unit: 'can' },
  ],
});

function makeHost(options: { vault?: { connected: boolean; writable: boolean }; persist?: boolean } = {}) {
  let mealPlan: MealPlanDay[] = [];
  let shopping: ShoppingCategoryGroup[] = [
    { category: 'Custom', items: [{ id: 'custom', text: 'coffee', recipeSources: ['Custom'], isChecked: false }] },
  ];
  let cooking: { recipe: ObsidianRecipe; servings: number } | null = null;
  let timers: ActiveTimer[] = [];
  let now = 1_700_000_000_000;
  const persistMealPlan = vi.fn(async (): Promise<{ persisted: boolean; reason?: string }> => ({ persisted: options.persist !== false }));
  const persistShopping = vi.fn(async (): Promise<{ persisted: boolean; reason?: string }> => ({ persisted: options.persist !== false }));
  const host: ShisoKitchenHost = {
    getRecipes: () => [chicken, pasta],
    getMealPlan: () => mealPlan,
    getShopping: () => shopping,
    getCookingRecipe: () => cooking,
    getTimers: () => timers,
    now: () => now,
    getVaultState: () => options.vault ?? { connected: true, writable: true },
    setMealPlan: (next) => { mealPlan = next; },
    setShopping: (next) => { shopping = next; },
    setCookingRecipe: (next) => { cooking = next; },
    setTimers: (next) => { timers = next; },
    persistMealPlan,
    persistShopping,
  };
  return {
    host,
    persistMealPlan,
    persistShopping,
    get mealPlan() { return mealPlan; },
    get shopping() { return shopping; },
    get cooking() { return cooking; },
    get timers() { return timers; },
    advance: (ms: number) => { now += ms; },
  };
}

describe('ACI-05 — kitchen capability over existing owners', () => {
  it('reads a bounded, live context with plan and shopping revisions', () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    expect(context.plan_revision).toBe(mealPlanRevision([]));
    expect(context.shopping_revision).toBe(shoppingListRevision(h.shopping));
    expect(context.recipes.map((entry) => entry.id)).toEqual(['chicken', 'pasta']);
    expect(context.vault).toEqual({ connected: true, writable: true });
    expect(context.shopping).toContainEqual({ category: 'Custom', text: 'coffee', checked: false });
  });

  it('applies a scoped plan batch, persists it and returns exact revisions', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const expected = capability.getContext().plan_revision;
    const result = await capability.updateMealPlan({
      expectedRevision: expected,
      edits: [
        { day: 'Monday', meal: 'dinner', recipe_id: 'chicken', servings: 2 },
        { day: 'Tuesday', meal: 'dinner', recipe_id: 'pasta' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(2);
    expect(result.meal_plan).toHaveLength(2);
    expect(result.persisted).toBe(true);
    expect(result.persistence).toBe('vault');
    expect(result.plan_revision).toBe(mealPlanRevision(h.mealPlan));
    expect(h.persistMealPlan).toHaveBeenCalledTimes(1);
  });

  it('flags an existing generated shopping list as stale after a plan revision', async () => {
    const h = makeHost();
    h.host.setShopping([
      { category: 'Planned Meals · Produce', items: [{ id: 'old', text: '1 onion', recipeSources: ['SHISO meal plan'], isChecked: false }] },
      { category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: false }] },
    ]);
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken', servings: 2 }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.shopping_needs_refresh).toBe(true);
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/shopping list still reflects the previous plan/i);
  });

  it('reports a read-only Vault save as local-only, not a failed write', async () => {
    const h = makeHost({ vault: { connected: true, writable: false } });
    h.persistMealPlan.mockResolvedValueOnce({ persisted: false, reason: 'no_writable_vault' });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.persisted).toBe(false);
    expect(result.persistence).toBe('local_only');
    expect(result.summary).toMatch(/no writable Vault is connected/i);
  });

  it('marks a failed Vault save as partial and never as saved', async () => {
    const h = makeHost({ vault: { connected: true, writable: true }, persist: false });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.persisted).toBe(false);
    expect(result.persistence).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/did not complete/i);
  });

  it('rejects a concurrent kitchen mutation instead of allowing a write race', async () => {
    const h = makeHost();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.persistMealPlan.mockImplementationOnce(async () => {
      await gate;
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const revision = capability.getContext().plan_revision;
    const first = capability.updateMealPlan({
      expectedRevision: revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    const second = await capability.updateMealPlan({
      expectedRevision: revision,
      edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'pasta' }],
    });
    expect(second).toMatchObject({ ok: false, code: 'meal_plan_rejected' });
    release();
    await expect(first).resolves.toMatchObject({ ok: true });
  });

  it('marks a receipt superseded when another mutation lands before the save returns', async () => {
    const h = makeHost();
    h.persistMealPlan.mockImplementationOnce(async () => {
      // Simulate an App-level UI edit landing while the lease write is in flight.
      h.host.setMealPlan([{ dayName: 'Sunday', dinner: { recipeTitle: 'Late UI Dinner' } }]);
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.superseded).toBe(true);
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/changed again before this save returned/i);
  });

  it('rejects Cooking Mode and timer mutations while a plan write is pending', async () => {
    const h = makeHost();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.persistMealPlan.mockImplementationOnce(async () => {
      await gate;
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const pending = capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });

    const cooking = await capability.startCooking({ recipeId: 'chicken' });
    expect(cooking).toMatchObject({ ok: false, code: 'cooking_unavailable' });
    const timer = await capability.manageTimer({ action: 'start', label: 'Roast', minutes: 25 });
    expect(timer).toMatchObject({ ok: false, code: 'timer_unavailable' });
    expect(h.cooking).toBeNull();
    expect(h.timers).toHaveLength(0);

    release();
    await expect(pending).resolves.toMatchObject({ ok: true });
    const list = await capability.manageTimer({ action: 'list' });
    expect(list.ok).toBe(true);
  });

  it('refuses to erase a generated shopping list when no planned recipe resolves', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Ghost Stew' } }]);
    h.host.setShopping([
      { category: 'Planned Meals · Produce', items: [{ id: 'old', text: '1 onion', recipeSources: ['SHISO meal plan'], isChecked: false }] },
      { category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: false }] },
    ]);
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const result = await capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    });
    expect(result).toMatchObject({ ok: false, code: 'no_planned_meals' });
    expect(h.persistShopping).not.toHaveBeenCalled();
    expect(h.shopping.some((group) => group.category === 'Planned Meals · Produce')).toBe(true);
  });

  it('discloses a Vault change during the save instead of claiming a current persistence', async () => {
    const h = makeHost();
    h.persistMealPlan.mockResolvedValueOnce({ persisted: false, reason: 'vault_session_changed' });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.persisted).toBe(false);
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/Vault changed during the save/i);
  });

  it('turns a thrown persistence callback into a failed partial receipt', async () => {
    const h = makeHost();
    h.persistMealPlan.mockRejectedValueOnce(new Error('disk exploded'));
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.persisted).toBe(false);
    expect(result.persistence).toBe('failed');
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/Vault save did not complete/i);
  });

  it('marks a shopping receipt superseded when a UI edit lands during persistence', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Chicken Dinner', servings: 2 } }]);
    h.persistShopping.mockImplementationOnce(async () => {
      h.host.setShopping([{ category: 'Custom', items: [{ id: 'late', text: 'late UI item', recipeSources: ['Custom'], isChecked: false }] }]);
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const result = await capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.superseded).toBe(true);
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/changed again before this save returned/i);
  });

  it('rejects timer mutations while a shopping write is pending', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Chicken Dinner', servings: 2 } }]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.persistShopping.mockImplementationOnce(async () => {
      await gate;
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const pending = capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    });
    const timer = await capability.manageTimer({ action: 'start', label: 'Sauce', minutes: 5 });
    expect(timer).toMatchObject({ ok: false, code: 'timer_unavailable' });
    release();
    await expect(pending).resolves.toMatchObject({ ok: true });
  });

  it('refuses to persist a shopping list with an unsafe servings scale', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Chicken Dinner', recipeId: 'chicken', servings: 100 } }]);
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const before = h.shopping;
    const result = await capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    });
    expect(result).toMatchObject({ ok: false, code: 'shopping_rejected' });
    expect(h.persistShopping).not.toHaveBeenCalled();
    expect(h.shopping).toBe(before);
  });

  it('refuses every timer mutation action while a plan write is pending', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const started = await capability.manageTimer({ action: 'start', label: 'Existing', minutes: 5 });
    expect(started.ok).toBe(true);
    if (!started.ok || !started.timer) return;
    const timerId = started.timer.id;

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.persistMealPlan.mockImplementationOnce(async () => {
      await gate;
      return { persisted: true };
    });
    const pending = capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    for (const action of ['start', 'pause', 'resume', 'cancel'] as const) {
      const result = await capability.manageTimer(
        action === 'start'
          ? { action, label: 'Blocked', minutes: 5 }
          : { action, timerId },
      );
      expect(result).toMatchObject({ ok: false, code: 'timer_unavailable' });
    }
    release();
    await expect(pending).resolves.toMatchObject({ ok: true });
    const list = await capability.manageTimer({ action: 'list' });
    expect(list.ok).toBe(true);
    if (list.ok) expect(list.timers?.[0]?.running).toBe(true);
  });

  it('refuses every kitchen mutation when the signal is already aborted', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Chicken Dinner', servings: 2 } }]);
    const capability = createShisoKitchenCapability(h.host);
    const controller = new AbortController();
    controller.abort();
    const signal = controller.signal;
    const context = capability.getContext();
    const initialPlan = h.mealPlan;
    expect(await capability.updateMealPlan({
      expectedRevision: context.plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, signal)).toMatchObject({ ok: false, code: 'meal_plan_rejected' });
    expect(await capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    }, signal)).toMatchObject({ ok: false, code: 'shopping_rejected' });
    expect(await capability.startCooking({ recipeId: 'chicken' }, signal)).toMatchObject({ ok: false, code: 'cooking_unavailable' });
    expect(await capability.manageTimer({ action: 'start', label: 'Roast', minutes: 25 }, signal)).toMatchObject({ ok: false, code: 'timer_unavailable' });
    expect(h.mealPlan).toBe(initialPlan);
    expect(h.cooking).toBeNull();
    expect(h.timers).toHaveLength(0);
  });

  it('marks a receipt superseded when a timer changes during the save', async () => {
    const h = makeHost();
    h.persistMealPlan.mockImplementationOnce(async () => {
      h.host.setTimers([{ id: 'late', recipeTitle: 'Kitchen', label: 'Late timer', totalSeconds: 60, remainingSeconds: 60, isRunning: true, createdAt: 1, endsAt: 2 }]);
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.superseded).toBe(true);
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/changed again before this save returned/i);
  });

  it('discloses a cancellation that arrives during the save', async () => {
    const h = makeHost();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.persistMealPlan.mockImplementationOnce(async () => {
      await gate;
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const controller = new AbortController();
    const pending = capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, controller.signal);
    controller.abort();
    release();
    const result = await pending;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/cancelled while the save was in flight/i);
  });

  it('classifies an attempted write with a non-writable Vault as failed, not local-only', async () => {
    const h = makeHost({ vault: { connected: false, writable: false } });
    h.persistMealPlan.mockResolvedValueOnce({ persisted: false, reason: 'vault_not_writable' });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.persistence).toBe('failed');
    expect(result.partial).toBe(true);
  });

  it('marks a plan receipt superseded when shopping or Cooking Mode changes during the save', async () => {
    const h = makeHost();
    h.persistMealPlan.mockImplementationOnce(async () => {
      h.host.setShopping([{ category: 'Custom', items: [{ id: 'late-shop', text: 'late item', recipeSources: ['Custom'], isChecked: false }] }]);
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const first = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(first.ok && first.superseded).toBe(true);

    const h2 = makeHost();
    h2.persistMealPlan.mockImplementationOnce(async () => {
      h2.host.setCookingRecipe({ recipe: chicken, servings: 2 });
      return { persisted: true };
    });
    const capability2 = createShisoKitchenCapability(h2.host);
    const second = await capability2.updateMealPlan({
      expectedRevision: capability2.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(second.ok && second.superseded).toBe(true);
  });

  it('marks a shopping receipt superseded when Cooking Mode changes during the save', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Chicken Dinner', servings: 2 } }]);
    h.persistShopping.mockImplementationOnce(async () => {
      h.host.setCookingRecipe({ recipe: chicken, servings: 2 });
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const result = await capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    });
    expect(result.ok && result.superseded).toBe(true);
  });

  it('discloses a cancellation that arrives during a shopping save', async () => {
    const h = makeHost();
    h.host.setMealPlan([{ dayName: 'Monday', dinner: { recipeTitle: 'Chicken Dinner', servings: 2 } }]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.persistShopping.mockImplementationOnce(async () => {
      await gate;
      return { persisted: true };
    });
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const controller = new AbortController();
    const pending = capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    }, controller.signal);
    controller.abort();
    release();
    const result = await pending;
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.partial).toBe(true);
    expect(result.summary).toMatch(/cancelled while the save was in flight/i);
  });

  it('changes only the named timer and leaves unrelated timers running', async () => {
    const h = makeHost();
    h.host.setTimers([
      { id: 'keep', recipeTitle: 'Kitchen', label: 'Keep', totalSeconds: 600, remainingSeconds: 600, isRunning: true, createdAt: 1, endsAt: 2 },
      { id: 'drop', recipeTitle: 'Kitchen', label: 'Drop', totalSeconds: 600, remainingSeconds: 600, isRunning: true, createdAt: 1, endsAt: 2 },
    ]);
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.manageTimer({ action: 'cancel', timerId: 'drop' });
    expect(result).toMatchObject({ ok: true, action: 'cancel', cancelled_timer_id: 'drop' });
    expect(h.timers.map((timer) => timer.id)).toEqual(['keep']);
    expect(h.timers[0]?.isRunning).toBe(true);
  });

  it('updates only the named meal slot and leaves unrelated meals and timers untouched', async () => {
    const h = makeHost();
    h.host.setMealPlan([
      { dayName: 'Monday', lunch: { recipeTitle: 'Old Lunch' }, dinner: { recipeTitle: 'Old Dinner' } },
      { dayName: 'Tuesday', dinner: { recipeTitle: 'Tuesday Dinner' } },
    ]);
    h.host.setTimers([{ id: 'keep', recipeTitle: 'Kitchen', label: 'Keep', totalSeconds: 600, remainingSeconds: 600, isRunning: true, createdAt: 1, endsAt: 2 }]);
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    expect(h.mealPlan[0]?.lunch?.recipeTitle).toBe('Old Lunch');
    expect(h.mealPlan[1]?.dinner?.recipeTitle).toBe('Tuesday Dinner');
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0]?.id).toBe('keep');
  });

  it('rejects a stale plan revision without changing anything', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: 'stale',
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result).toMatchObject({ ok: false, code: 'stale_meal_plan' });
    expect(h.mealPlan).toEqual([]);
    expect(h.persistMealPlan).not.toHaveBeenCalled();
  });

  it('reports partial planner failure while preserving applied slots', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [
        { day: 'Monday', meal: 'dinner', recipe_id: 'chicken' },
        { day: 'Tuesday', meal: 'dinner', recipe_title: 'Missing' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.partial).toBe(true);
    expect(result.applied).toHaveLength(1);
    expect(result.failed).toMatchObject([{ day: 'Tuesday', meal: 'dinner', reason: 'recipe_not_found' }]);
  });

  it('derives, persists and preserves unrelated shopping items', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const planResult = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [
        { day: 'Monday', meal: 'dinner', recipe_id: 'chicken', servings: 2 },
        { day: 'Tuesday', meal: 'dinner', recipe_id: 'pasta' },
      ],
    });
    expect(planResult.ok).toBe(true);
    if (!planResult.ok) return;
    const result = await capability.prepareShoppingList({
      expectedPlanRevision: planResult.plan_revision,
      expectedShoppingRevision: planResult.shopping_revision,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.preserved_categories).toBe(1);
    expect(result.added.length + result.combined.length).toBeGreaterThan(0);
    expect(result.shopping.some((item) => item.category === 'Custom' && item.text === 'coffee')).toBe(true);
    expect(result.persisted).toBe(true);
    expect(result.persistence).toBe('vault');
    expect(h.persistShopping).toHaveBeenCalledTimes(1);
  });

  it('replaces obsolete generated items on refresh while preserving manual completion state', async () => {
    const h = makeHost();
    h.host.setShopping([
      { category: 'Planned Meals · Protein', items: [{ id: 'old-chicken', text: '1 lb chicken', recipeSources: ['SHISO meal plan'], isChecked: true }] },
      { category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: true }] },
    ]);
    const capability = createShisoKitchenCapability(h.host);
    const plan = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Friday', meal: 'dinner', recipe_id: 'pasta' }],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.shopping_needs_refresh).toBe(true);
    const refreshed = await capability.prepareShoppingList({
      expectedPlanRevision: plan.plan_revision,
      expectedShoppingRevision: plan.shopping_revision,
    });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    const texts = refreshed.shopping.map((item) => item.text);
    // Obsolete generated lines from the previous plan are gone.
    expect(texts).not.toContain('1 lb chicken');
    // Newly generated lines come from the NEW plan.
    expect(texts.some((text) => /tomato/i.test(text))).toBe(true);
    // Manual items survive with their completion state.
    expect(refreshed.shopping.find((item) => item.text === 'coffee')).toMatchObject({ checked: true });
  });

  it('preserves completion state of a regenerated generated item', async () => {
    const h = makeHost();
    h.host.setShopping([
      { category: 'Planned Meals · Protein', items: [{ id: 'old-chicken', text: '1 lb chicken', recipeSources: ['SHISO meal plan'], isChecked: true }] },
    ]);
    const capability = createShisoKitchenCapability(h.host);
    const plan = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken', servings: 4 }],
    });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const refreshed = await capability.prepareShoppingList({
      expectedPlanRevision: plan.plan_revision,
      expectedShoppingRevision: plan.shopping_revision,
    });
    expect(refreshed.ok).toBe(true);
    if (!refreshed.ok) return;
    // The measure is normalized (1 lb -> 453.59 g) but the identity is the same,
    // so the owner's completion state follows the regenerated item.
    expect(refreshed.shopping.find((item) => /chicken$/.test(item.text) && !/broth/.test(item.text))).toMatchObject({ checked: true });
  });

  it('rejects stale shopping derivation and empty plans', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const context = capability.getContext();
    const stale = await capability.prepareShoppingList({
      expectedPlanRevision: 'stale',
      expectedShoppingRevision: context.shopping_revision,
    });
    expect(stale).toMatchObject({ ok: false, code: 'stale_meal_plan' });
    const empty = await capability.prepareShoppingList({
      expectedPlanRevision: context.plan_revision,
      expectedShoppingRevision: context.shopping_revision,
    });
    expect(empty).toMatchObject({ ok: false, code: 'no_planned_meals' });
  });

  it('reports local-only persistence honestly when no writable Vault exists', async () => {
    const h = makeHost({ vault: { connected: false, writable: false }, persist: false });
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.updateMealPlan({
      expectedRevision: capability.getContext().plan_revision,
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.persisted).toBe(false);
    expect(result.persistence).toBe('local_only');
  });

  it('opens the existing Cooking Mode for an exact recipe and servings', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const result = await capability.startCooking({ recipeId: 'chicken', servings: 2 });
    expect(result).toMatchObject({
      ok: true,
      opened: true,
      recipe_id: 'chicken',
      recipe_title: 'Chicken Dinner',
      servings: 2,
    });
    expect(h.cooking).toMatchObject({ recipe: { id: 'chicken' }, servings: 2 });
    const missing = await capability.startCooking({ recipeTitle: 'Missing' });
    expect(missing).toMatchObject({ ok: false, code: 'recipe_not_found' });
  });

  it('returns real timer receipts for start, list, pause, resume and cancel', async () => {
    const h = makeHost();
    const capability = createShisoKitchenCapability(h.host);
    const started = await capability.manageTimer({
      action: 'start',
      label: 'Roast chicken',
      minutes: 25,
      recipeTitle: 'Chicken Dinner',
      semanticKey: 'chicken::step:2',
    });
    expect(started.ok).toBe(true);
    if (!started.ok || !started.timer) return;
    expect(started.timer.remaining_seconds).toBe(1500);
    expect(started.timer.running).toBe(true);
    const timerId = started.timer.id;

    h.advance(60_000);
    const listed = await capability.manageTimer({ action: 'list' });
    expect(listed.ok).toBe(true);
    if (listed.ok) expect(listed.timers?.[0]?.remaining_seconds).toBe(1440);

    const paused = await capability.manageTimer({ action: 'pause', timerId });
    expect(paused.ok).toBe(true);
    if (paused.ok) expect(paused.timer?.running).toBe(false);
    h.advance(120_000);
    const stillPaused = capability.getContext().timers[0];
    expect(stillPaused.remaining_seconds).toBe(1440);

    const resumed = await capability.manageTimer({ action: 'resume', timerId });
    expect(resumed.ok).toBe(true);
    if (resumed.ok) expect(resumed.timer?.running).toBe(true);

    const cancelled = await capability.manageTimer({ action: 'cancel', timerId });
    expect(cancelled).toMatchObject({ ok: true, action: 'cancel', cancelled_timer_id: timerId });
    expect(capability.getContext().timers).toHaveLength(0);
    const missing = await capability.manageTimer({ action: 'pause', timerId: 'missing' });
    expect(missing).toMatchObject({ ok: false, code: 'timer_not_found' });
  });
});
