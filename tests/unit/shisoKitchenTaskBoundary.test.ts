import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../../src/types';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { ShisoKitchenTask, ShisoTurnResponse } from '../../src/core/shiso/protocol';
import { kitchenScopesCoverTask, type ShisoKitchenAuthorityScopes } from '../../src/core/shiso/kitchenAuthority';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';

beforeAll(async () => {
  const settings: Pick<SettingsAdapter, 'get'> = { get: async () => null };
  await hydrateAiSelections(settings);
});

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
const timer = (id: string, label: string, recipeTitle: string): ActiveTimer => ({
  id, recipeTitle, label, totalSeconds: 600, remainingSeconds: 300, isRunning: true, createdAt: 1, endsAt: 2,
});

function makeKitchen(options: { timers?: ActiveTimer[] } = {}) {
  let plan: MealPlanDay[] = [
    { dayName: 'Monday', dinner: { recipeTitle: 'Old Dinner' } },
    { dayName: 'Tuesday', dinner: { recipeId: roast.id, recipeTitle: 'Roast', servings: 2 } },
  ];
  let shopping: ShoppingCategoryGroup[] = [
    { category: 'Custom', items: [{ id: 'coffee', text: 'coffee', recipeSources: ['Custom'], isChecked: true }] },
  ];
  let timers: ActiveTimer[] = options.timers ?? [timer('t-pasta', 'Pasta sauce', 'Pasta'), timer('t-roast', 'Roast', 'Roast')];
  let cooking: { recipe: ObsidianRecipe; servings: number } | null = null;
  const host: ShisoKitchenHost = {
    getRecipes: () => [pasta, roast],
    getMealPlan: () => plan,
    getShopping: () => shopping,
    getCookingRecipe: () => cooking,
    getTimers: () => timers,
    now: () => 1_000,
    getVaultState: () => ({ connected: true, writable: true }),
    setMealPlan: (next) => { plan = next; },
    setShopping: (next) => { shopping = next; },
    setCookingRecipe: (next) => { cooking = next; },
    setTimers: (next) => { timers = next; },
    persistMealPlan: async () => ({ persisted: true }),
    persistShopping: async () => ({ persisted: true }),
  };
  const capability = createShisoKitchenCapability(host);
  return {
    capability,
    get plan() { return plan; },
    get shopping() { return shopping; },
    get timers() { return timers; },
    get cooking() { return cooking; },
  };
}

const reply = (): ShisoTurnResponse => ({
  ok: true, kind: 'reply', text: 'Done.', proposals: [], model_invocations_used: 1, tool_calls_used: 0,
});
const tool = (name: 'get_kitchen_context' | 'propose_kitchen_task' | 'update_meal_plan', args: Record<string, unknown>): ShisoTurnResponse => ({
  ok: true, kind: 'tool_request', tool: name, args: { tool: name, ...args } as never, model_invocations_used: 1, tool_calls_used: 0,
});
const proposal = (kitchen: ReturnType<typeof makeKitchen>, args: Record<string, unknown>): ShisoTurnResponse => {
  const context = kitchen.capability.getContext();
  return tool('propose_kitchen_task', {
    expected_plan_revision: context.plan_revision,
    expected_shopping_revision: context.shopping_revision,
    ...args,
  });
};

function run(
  message: string,
  responses: readonly ShisoTurnResponse[],
  kitchen: ReturnType<typeof makeKitchen>,
  options: {
    confirm?: (task: ShisoKitchenTask) => boolean;
    authorize?: (task: ShisoKitchenTask) => boolean;
    signal?: AbortSignal;
  } = {},
) {
  let index = 0;
  const network = {
    post: async (_path: string, body?: unknown) => {
      const request = (body ?? {}) as Record<string, unknown>;
      void request;
      const data = index < responses.length ? responses[index++]! : reply();
      return { status: 200, ok: true, data };
    },
    get: async () => ({ status: 200, ok: true }),
    request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
  } as unknown as NetworkAdapter;
  const toolContext: ShisoToolContext = {
    session: null,
    recipe: { title: 'Pasta', servings: 2, ingredients: [], instructions: [] },
    nutrition: null,
    kitchen: kitchen.capability,
  };
  return runShisoConversationTurn({
    network,
    context: {
      recipe: null,
      nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
      recipeKey: null,
      sessionIdentity: null,
    },
    toolContext,
    ...(options.confirm ? { confirmKitchenTask: options.confirm } : {}),
    ...(options.authorize ? { authorizeKitchenTask: options.authorize } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  }, initialShisoConversation(), message);
}

describe('ACI-05-F2-R2 — task approval boundary', () => {
  it('does not mutate a proposed task without owner approval', async () => {
    const kitchen = makeKitchen();
    const before = JSON.stringify(kitchen.plan);
    await run('Plan Monday dinner.', [proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }), reply()], kitchen);
    expect(JSON.stringify(kitchen.plan)).toBe(before);
  });

  it('refuses direct material mutations before any approval or owner call', async () => {
    const kitchen = makeKitchen();
    const before = JSON.stringify(kitchen.plan);
    await run('Plan Monday dinner.', [tool('update_meal_plan', {
      expected_revision: kitchen.capability.getContext().plan_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }],
    }), reply()], kitchen, { confirm: () => true });
    expect(JSON.stringify(kitchen.plan)).toBe(before);
  });

  it('closes the six R2 probes when the owner refuses the exact proposal', async () => {
    const kitchen = makeKitchen();
    const cases: Array<{ message: string; args: Record<string, unknown>; assert: () => void }> = [
      {
        message: 'Pause the pasta timer but do not cancel the roast timer.',
        args: { timers: [{ action: 'cancel', timer_id: 't-roast' }] },
        assert: () => expect(kitchen.timers.map((entry) => entry.id)).toEqual(['t-pasta', 't-roast']),
      },
      {
        message: 'Plan Monday dinner, not Tuesday dinner.',
        args: { plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_title: 'Pasta' }] },
        assert: () => expect(kitchen.plan.find((day) => day.dayName === 'Tuesday')?.dinner?.recipeTitle).toBe('Roast'),
      },
      {
        message: 'Cook Risotto.',
        args: { cooking: { recipe_title: 'Risotto' } },
        assert: () => expect(kitchen.cooking).toBeNull(),
      },
      {
        message: 'Start a 5 minute pasta timer.',
        args: { timers: [{ action: 'start', label: 'Roast', minutes: 60, recipe_title: 'Roast' }] },
        assert: () => expect(kitchen.timers.map((entry) => entry.id)).toEqual(['t-pasta', 't-roast']),
      },
      {
        message: 'Plan five dinners and prepare my shopping list.',
        args: {
          plan_edits: [
            { day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' },
            { day: 'Tuesday', meal: 'dinner', recipe_title: 'Pasta' },
            { day: 'Wednesday', meal: 'dinner', recipe_title: 'Pasta' },
            { day: 'Thursday', meal: 'dinner', recipe_title: 'Pasta' },
            { day: 'Friday', meal: 'dinner', recipe_title: 'Pasta' },
            { day: 'Saturday', meal: 'dinner', recipe_title: 'Pasta' },
            { day: 'Sunday', meal: 'dinner', recipe_title: 'Pasta' },
          ],
          shopping: {},
        },
        assert: () => expect(kitchen.plan.filter((day) => day.dinner?.recipeTitle === 'Pasta')).toHaveLength(0),
      },
      {
        message: 'Make a suggestion for Monday dinner.',
        args: { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] },
        assert: () => expect(kitchen.plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Old Dinner'),
      },
    ];
    for (const probe of cases) {
      await run(probe.message, [proposal(kitchen, probe.args), reply()], kitchen, { confirm: () => false });
      probe.assert();
    }
  });

  it('closes the nine R1 probes when the owner refuses the exact proposal', async () => {
    const kitchen = makeKitchen();
    const cases: Array<{ message: string; args: Record<string, unknown>; assert?: () => void }> = [
      { message: 'Pause the pasta timer.', args: { timers: [{ action: 'cancel', timer_id: 't-pasta' }] }, assert: () => expect(kitchen.timers).toHaveLength(2) },
      { message: 'Plan Monday dinner but do not cancel the pasta timer.', args: { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }], timers: [{ action: 'cancel', timer_id: 't-pasta' }] }, assert: () => expect(kitchen.timers).toHaveLength(2) },
      { message: 'Plan Monday dinner and Tuesday lunch.', args: { plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_title: 'Pasta' }] }, assert: () => expect(kitchen.plan.find((day) => day.dayName === 'Tuesday')?.dinner?.recipeTitle).toBe('Roast') },
      { message: 'Swap Monday dinner to Pasta.', args: { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Roast' }] }, assert: () => expect(kitchen.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner') },
      { message: 'Remove Monday dinner.', args: { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }, assert: () => expect(kitchen.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner') },
      { message: 'Prepare my shopping list and add milk.', args: { shopping: { extra_items: [{ text: 'dish soap' }] } }, assert: () => expect(kitchen.shopping).toHaveLength(1) },
      { message: 'Help me cook Pasta.', args: { cooking: { recipe_title: 'Pasta' }, timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }] }, assert: () => expect(kitchen.cooking).toBeNull() },
      { message: 'Cook Pasta.', args: { cooking: { recipe_title: 'Roast' } }, assert: () => expect(kitchen.cooking).toBeNull() },
    ];
    for (const probe of cases) {
      await run(probe.message, [proposal(kitchen, probe.args), reply()], kitchen, { confirm: () => false });
      probe.assert?.();
    }

    const oneTimer = makeKitchen({ timers: [timer('t-pasta', 'Pasta sauce', 'Pasta')] });
    await run('Cancel the roast timer.', [proposal(oneTimer, { timers: [{ action: 'cancel', timer_id: 't-pasta' }] }), reply()], oneTimer, { confirm: () => false });
    expect(oneTimer.timers.map((entry) => entry.id)).toEqual(['t-pasta']);
  });

  it('closes the original Luna probes without approval', async () => {
    const kitchen = makeKitchen();
    const before = JSON.stringify(kitchen.plan);
    await run('What should I make with chicken? Just advice.', [tool('update_meal_plan', {
      expected_revision: kitchen.capability.getContext().plan_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }],
    }), reply()], kitchen, { confirm: () => true });
    expect(JSON.stringify(kitchen.plan)).toBe(before);

    await run('Research whether chicken is safe.', [proposal(kitchen, { plan_edits: [{ day: 'Tuesday', meal: 'dinner', remove: true }] }), reply()], kitchen, { confirm: () => false });
    expect(kitchen.plan.find((day) => day.dayName === 'Tuesday')?.dinner?.recipeTitle).toBe('Roast');

    await run('Plan dinner for Monday.', [tool('update_meal_plan', {
      expected_revision: kitchen.capability.getContext().plan_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }],
    }), reply()], kitchen, { confirm: () => true });
    expect(kitchen.plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Old Dinner');
  });

  it('executes an approved Quiet Week task as one compound objective', async () => {
    const kitchen = makeKitchen();
    let confirmations = 0;
    const result = await run(
      'Plan five dinners for two and prepare my shopping list.',
      [proposal(kitchen, {
        plan_edits: [
          { day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 },
          { day: 'Tuesday', meal: 'dinner', recipe_title: 'Roast', servings: 2 },
          { day: 'Wednesday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 },
          { day: 'Thursday', meal: 'dinner', recipe_title: 'Roast', servings: 2 },
          { day: 'Friday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 },
        ],
        shopping: {},
      }), reply()],
      kitchen,
      { confirm: () => { confirmations += 1; return true; } },
    );
    expect(result.ok).toBe(true);
    expect(confirmations).toBe(1);
    expect(kitchen.plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Pasta');
    expect(kitchen.plan.filter((day) => day.dinner?.recipeTitle).length).toBe(5);
    expect(kitchen.shopping.some((group) => group.items.some((item) => item.text.includes('chicken')))).toBe(true);
    expect(kitchen.timers).toHaveLength(2);
  });

  it('applies an approved one-slot revision and preserves unrelated meals', async () => {
    const kitchen = makeKitchen();
    await run('Swap Wednesday dinner to Pasta and keep the rest of the plan unchanged.', [
      proposal(kitchen, { plan_edits: [{ day: 'Wednesday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }] }),
      reply(),
    ], kitchen, { confirm: () => true });
    expect(kitchen.plan.find((day) => day.dayName === 'Wednesday')?.dinner?.recipeTitle).toBe('Pasta');
    expect(kitchen.plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Old Dinner');
    expect(kitchen.plan.find((day) => day.dayName === 'Tuesday')?.dinner?.recipeTitle).toBe('Roast');
  });

  it('supports a scoped task confirmation after a first refusal', async () => {
    const kitchen = makeKitchen();
    await run('Plan Monday dinner.', [
      proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }),
      reply(),
    ], kitchen, { confirm: () => false });
    expect(kitchen.plan[0]?.dinner?.recipeTitle).toBe('Old Dinner');

    await run('Plan Monday dinner.', [
      proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }),
      reply(),
    ], kitchen, { confirm: () => true });
    expect(kitchen.plan[0]?.dinner?.recipeTitle).toBe('Pasta');
  });

  it('executes approved cooking, timer, pause/resume/cancel and shopping extras', async () => {
    const kitchen = makeKitchen();
    await run('Cook Pasta and start the 5 minute sear timer.', [proposal(kitchen, {
      cooking: { recipe_title: 'Pasta', servings: 2 },
      timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }],
    }), reply()], kitchen, { confirm: () => true });
    expect(kitchen.cooking?.recipe.id).toBe(pasta.id);
    expect(kitchen.timers.some((entry) => entry.label === 'Sear')).toBe(true);

    await run('Pause, resume and cancel the pasta timer.', [proposal(kitchen, {
      timers: [
        { action: 'pause', timer_id: 't-pasta' },
        { action: 'resume', timer_id: 't-pasta' },
        { action: 'cancel', timer_id: 't-pasta' },
      ],
    }), reply()], kitchen, { confirm: () => true });
    expect(kitchen.timers.map((entry) => entry.id)).not.toContain('t-pasta');

    await run('Prepare my shopping list and add milk.', [proposal(kitchen, {
      shopping: { extra_items: [{ text: 'milk' }] },
    }), reply()], kitchen, { confirm: () => true });
    expect(kitchen.shopping.some((group) => group.items.some((item) => item.text === 'milk'))).toBe(true);
  });

  it('invalidates a pending task when the turn is cancelled', async () => {
    const kitchen = makeKitchen();
    const controller = new AbortController();
    const before = JSON.stringify(kitchen.plan);
    let confirmCalls = 0;
    const pending = run('Plan Monday dinner.', [proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }] }), reply()], kitchen, {
      confirm: () => { confirmCalls += 1; return true; },
      signal: controller.signal,
    });
    controller.abort();
    await pending;
    expect(confirmCalls).toBe(0);
    expect(JSON.stringify(kitchen.plan)).toBe(before);
  });
});

describe('ACI-06 — explicit standing kitchen autonomy', () => {
  const allScopes: ShisoKitchenAuthorityScopes = {
    plan: true,
    shopping: true,
    cooking: true,
    timers: true,
  };

  const authorizerFor = (scopes: ShisoKitchenAuthorityScopes) => (task: ShisoKitchenTask) =>
    kitchenScopesCoverTask(true, scopes, task);

  it('requires one consolidated confirmation for a multi-meal compound task and executes the approved task', async () => {
    const kitchen = makeKitchen();
    let confirmations = 0;
    const result = await run(
      'Plan five dinners for two and prepare my shopping list.',
      [proposal(kitchen, {
        plan_edits: [
          { day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 },
          { day: 'Tuesday', meal: 'dinner', recipe_title: 'Roast', servings: 2 },
          { day: 'Wednesday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 },
          { day: 'Thursday', meal: 'dinner', recipe_title: 'Roast', servings: 2 },
          { day: 'Friday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 },
        ],
        shopping: {},
      }), reply()],
      kitchen,
      {
        authorize: authorizerFor(allScopes),
        confirm: () => { confirmations += 1; return true; },
      },
    );
    expect(result.ok).toBe(true);
    expect(confirmations).toBe(1);
    expect(result.toolsUsed).toContain('propose_kitchen_task');
    expect(kitchen.plan.filter((day) => day.dinner?.recipeTitle).length).toBe(5);
    expect(kitchen.shopping.some((group) => group.items.some((item) => item.text.includes('chicken')))).toBe(true);
  });

  it('does not use a partial grant for a compound task', async () => {
    const kitchen = makeKitchen();
    const before = JSON.stringify(kitchen.plan);
    let confirmations = 0;
    await run(
      'Plan Monday dinner and prepare my shopping list.',
      [proposal(kitchen, {
        plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
        shopping: {},
      }), reply()],
      kitchen,
      {
        authorize: authorizerFor({ ...allScopes, shopping: false }),
        confirm: () => { confirmations += 1; return false; },
      },
    );
    expect(confirmations).toBe(1);
    expect(JSON.stringify(kitchen.plan)).toBe(before);
  });

  it('never delegates a meal removal, even with every scope granted', async () => {
    const kitchen = makeKitchen();
    let confirmations = 0;
    await run(
      'Remove Monday dinner.',
      [proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', remove: true }] }), reply()],
      kitchen,
      {
        authorize: () => true,
        confirm: () => { confirmations += 1; return false; },
      },
    );
    expect(confirmations).toBe(1);
    expect(kitchen.plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Old Dinner');
  });

  it('requires fresh consolidated confirmation for each plan proposal even with an active grant', async () => {
    const kitchen = makeKitchen();
    let active = true;
    let confirmations = 0;
    const authorize = (task: ShisoKitchenTask) => active && kitchenScopesCoverTask(true, allScopes, task);
    const confirm = () => { confirmations += 1; return confirmations === 1; };

    await run('Plan Pasta for Monday dinner for two.', [
      proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }] }),
      reply(),
    ], kitchen, { authorize, confirm });
    expect(confirmations).toBe(1);
    expect(kitchen.plan.find((day) => day.dayName === 'Monday')?.dinner?.recipeTitle).toBe('Pasta');

    active = false;
    const snapshot = JSON.stringify(kitchen.plan);
    await run('Plan Roast for Monday dinner for two.', [
      proposal(kitchen, { plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Roast', servings: 2 }] }),
      reply(),
    ], kitchen, { authorize, confirm });
    expect(confirmations).toBe(2);
    expect(JSON.stringify(kitchen.plan)).toBe(snapshot);
  });

  it('keeps canonical revision checks authoritative under a standing grant', async () => {
    const kitchen = makeKitchen();
    const before = JSON.stringify(kitchen.plan);
    const stale = tool('propose_kitchen_task', {
      expected_plan_revision: 'stale-plan',
      expected_shopping_revision: kitchen.capability.getContext().shopping_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
    });
    await run('Plan Monday dinner.', [stale, reply()], kitchen, {
      authorize: authorizerFor(allScopes),
      confirm: () => true,
    });
    expect(JSON.stringify(kitchen.plan)).toBe(before);
  });

  it('keeps direct mutation fail-closed under a standing grant', async () => {
    const kitchen = makeKitchen();
    const before = JSON.stringify(kitchen.plan);
    await run('Plan Monday dinner.', [tool('update_meal_plan', {
      expected_revision: kitchen.capability.getContext().plan_revision,
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }],
    }), reply()], kitchen, {
      authorize: authorizerFor(allScopes),
      confirm: () => true,
    });
    expect(JSON.stringify(kitchen.plan)).toBe(before);
  });

  it('does not authorize a task from a different scope class', async () => {
    const kitchen = makeKitchen();
    let confirmations = 0;
    await run('Cook Pasta.', [
      proposal(kitchen, { cooking: { recipe_title: 'Pasta', servings: 2 } }),
      reply(),
    ], kitchen, {
      authorize: authorizerFor({ plan: true, shopping: true, cooking: false, timers: true }),
      confirm: () => { confirmations += 1; return false; },
    });
    expect(confirmations).toBe(1);
    expect(kitchen.cooking).toBeNull();
  });
});
