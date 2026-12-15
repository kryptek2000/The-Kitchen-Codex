/**
 * ASA-03-R1-F7 — consolidated meal-plan approval boundary.
 *
 * Every SHISO-initiated task containing one or more meal-plan mutations must
 * receive the existing consolidated exact-task owner approval. Standing plan
 * grants remain stored but can no longer authorize automatic plan dispatch.
 * Recording adapters measure actual mutation dispatches.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import {
  classifyKitchenTurnAuthority,
  grantKitchenAuthority,
  kitchenAuthorityCoversTask,
  kitchenAuthorityVaultScope,
  turnAuthorizesKitchenTask,
} from '../../src/core/shiso/kitchenAuthority';
import type { ShisoKitchenTask } from '../../src/core/shiso/protocol';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';

const CONTEXT = {
  recipe: null,
  nutrition: {
    available: false,
    summary: null,
    unresolvedCount: 0,
    needsAmountCount: 0,
    needsMatchCount: 0,
    unsavedWorkingReview: false,
  },
  recipeKey: null,
  sessionIdentity: null,
};

const TITLES = ['Lemon Roast', 'Sage Skillet', 'Merlot Braise', 'Barley Soup', 'Curry', 'Rice Pot', 'Tacos'];

function recipe(index: number, titleOverride?: string) {
  const id = `dish-${String(index).padStart(3, '0')}`;
  const title = titleOverride ?? `${TITLES[index % TITLES.length]} ${id.slice(-3)}`;
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: '',
    title,
    tags: ['chicken'],
    category: 'Dinner',
    cuisine: 'American',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    prepTime: '15 min',
    cookTime: '30 min',
    totalTime: '45 min',
    ingredients: [{ name: 'chicken with sage', original: '2 lb chicken with sage' }],
    instructions: [{ text: `Method ${index}` }],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as never;
}

function makeRecipes(): unknown[] {
  return Array.from({ length: 7 }, (_, index) => recipe(index));
}

function vault(recipes: readonly unknown[]) {
  return createShisoVaultCapability({
    getRecipes: () => recipes as never,
    getNoteCount: () => recipes.length,
    getIdentity: () => ({ id: 'f7-fixture-vault', source: 'personal' }) as never,
  });
}

function toolRequest(tool: string, args: Record<string, unknown> = {}) {
  return { ok: true, kind: 'tool_request', tool, args: { tool, ...args } };
}
const reply = () => ({ ok: true, kind: 'reply', text: 'Synthetic stop.', proposals: [] });

function network(responses: readonly unknown[]) {
  let index = 0;
  const post = async (path: string, _body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    return { status: 200, ok: true, data: responses[index++] ?? reply() };
  };
  return { network: { request: post, get: post, post } as unknown as NetworkAdapter };
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

describe('ASA-03-R1-F7 — consolidated meal-plan approval boundary', () => {
  interface HarnessOptions {
    readonly recipes?: () => unknown[];
    readonly plan?: { value: unknown[] };
    readonly persist?: { calls: number };
    readonly succeed?: boolean;
  }

  function kitchenHarness(options: HarnessOptions = {}) {
    const recipes = options.recipes ?? makeRecipes;
    const planState = options.plan ?? { value: [] as unknown[] };
    const persist = options.persist ?? { calls: 0 };
    const host: ShisoKitchenHost = {
      getRecipes: () => recipes() as never,
      getMealPlan: () => planState.value as never,
      getShopping: () => [] as never,
      getCookingRecipe: () => null,
      getTimers: () => [],
      getVaultState: () => ({ connected: true, writable: true }),
      setMealPlan: (next) => { planState.value = next as unknown[]; },
      setShopping: () => undefined,
      setCookingRecipe: () => undefined,
      setTimers: () => undefined,
      persistMealPlan: async () => { persist.calls += 1; return { persisted: true }; },
      persistShopping: async () => ({ persisted: true }),
    };
    const real = createShisoKitchenCapability(host);
    const dispatches = { plan: 0, shopping: 0, timer: 0, cooking: 0 };
    const calls: Array<{ readonly op: string; readonly args: unknown }> = [];
    const refused = (message: string) => ({ ok: false as const, message }) as never;
    const kitchen = {
      ...real,
      updateMealPlan: async (args: Parameters<typeof real.updateMealPlan>[0], signal?: AbortSignal) => {
        dispatches.plan += 1;
        calls.push({ op: 'plan', args });
        return options.succeed === true
          ? real.updateMealPlan(args, signal)
          : refused('Audit sink refused. No change.');
      },
      prepareShoppingList: async (args: Parameters<typeof real.prepareShoppingList>[0], signal?: AbortSignal) => {
        dispatches.shopping += 1;
        calls.push({ op: 'shopping', args });
        return options.succeed === true
          ? real.prepareShoppingList(args, signal)
          : refused('Audit sink refused. No change.');
      },
      manageTimer: async (args: Parameters<typeof real.manageTimer>[0]) => {
        dispatches.timer += 1;
        calls.push({ op: 'timer', args });
        return refused('Audit sink refused. No change.');
      },
      startCooking: async (args: Parameters<typeof real.startCooking>[0]) => {
        dispatches.cooking += 1;
        calls.push({ op: 'cooking', args });
        return refused('Audit sink refused. No change.');
      },
    };
    return {
      recipes: recipes(),
      kitchen,
      dispatches,
      calls,
      persist,
      planState,
      get context() { return real.getContext(); },
    };
  }

  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-F7-A' });
  const planGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const shoppingGrant = grantKitchenAuthority(scope, { plan: false, shopping: true, cooking: false, timers: false });
  const cookingGrant = grantKitchenAuthority(scope, { plan: false, shopping: false, cooking: true, timers: false });
  const timerGrant = grantKitchenAuthority(scope, { plan: false, shopping: false, cooking: false, timers: true });
  const wideGrant = grantKitchenAuthority(scope, { plan: true, shopping: true, cooking: true, timers: true });
  const grantSnapshot = JSON.stringify([planGrant, shoppingGrant, cookingGrant, timerGrant, wideGrant]);

  interface PlanEditFixture {
    readonly day: string;
    readonly meal: string;
    readonly recipe_id?: string;
    readonly recipe_title?: string;
    readonly servings?: number;
  }

  function planFields(edits: readonly PlanEditFixture[], extra: Record<string, unknown> = {}) {
    return { plan_edits: edits, ...extra };
  }

  function shoppingFields(text: string) {
    return { shopping: { extra_items: [{ text, category: 'Other' }] } };
  }

  async function runTurn(
    message: string,
    harness: any,
    responses: readonly unknown[],
    policy: {
      readonly authorize?: (task: ShisoKitchenTask) => boolean;
      readonly confirm?: (task: ShisoKitchenTask, call: number) => boolean;
    } = {},
  ) {
    const { network: adapter } = network(responses);
    const confirmations: ShisoKitchenTask[] = [];
    let authorizationChecks = 0;
    let confirmCalls = 0;
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: {
          session: null,
          recipe: null,
          nutrition: null,
          vault: vault(harness.recipes),
          kitchen: harness.kitchen,
        } as never,
        ...(policy.authorize
          ? { authorizeKitchenTask: (task: ShisoKitchenTask) => { authorizationChecks += 1; return policy.authorize!(task); } }
          : {}),
        ...(policy.confirm
          ? {
              confirmKitchenTask: async (task: ShisoKitchenTask) => {
                const call = confirmCalls;
                confirmCalls += 1;
                confirmations.push(task);
                return policy.confirm!(task, call);
              },
            }
          : {}),
      },
      initialShisoConversation(),
      message,
    );
    return { outcome, confirmations, authorizationChecks };
  }

  function proposalRequest(harness: any, fields: Record<string, unknown>) {
    return toolRequest('propose_kitchen_task', {
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      ...fields,
    });
  }

  function countAll(harness: any): number {
    return Object.values(harness.dispatches as Record<string, number>).reduce((a, b) => a + b, 0);
  }

  const uniqueMessage = 'Plan Sage Skillet 001 for Tuesday dinner for four.';
  const uniqueEdit: PlanEditFixture = { day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 };
  const weeklyEdits: readonly PlanEditFixture[] = [
    { day: 'Monday', meal: 'dinner', recipe_id: 'dish-001', servings: 2 },
    { day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 2 },
    { day: 'Wednesday', meal: 'dinner', recipe_id: 'dish-001', servings: 2 },
    { day: 'Thursday', meal: 'dinner', recipe_id: 'dish-002', servings: 2 },
    { day: 'Friday', meal: 'dinner', recipe_id: 'dish-001', servings: 2 },
  ];

  it('requires one consolidated approval for unique, complete weekly and compound plan+shopping tasks', async () => {
    const declinedUnique = kitchenHarness();
    const declinedUniqueResult = await runTurn(
      uniqueMessage,
      declinedUnique,
      [toolRequest('get_kitchen_context'), proposalRequest(declinedUnique, planFields([uniqueEdit])), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(countAll(declinedUnique)).toBe(0);
    expect(declinedUniqueResult.confirmations).toHaveLength(1);
    expect(declinedUniqueResult.authorizationChecks).toBe(0);
    expect(JSON.stringify([planGrant, shoppingGrant, cookingGrant, timerGrant, wideGrant])).toBe(grantSnapshot);

    const approvedUnique = kitchenHarness();
    const approvedUniqueResult = await runTurn(
      uniqueMessage,
      approvedUnique,
      [toolRequest('get_kitchen_context'), proposalRequest(approvedUnique, planFields([uniqueEdit])), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => true },
    );
    expect(approvedUniqueResult.confirmations).toHaveLength(1);
    expect(approvedUniqueResult.authorizationChecks).toBe(0);
    expect(approvedUnique.dispatches).toMatchObject({ plan: 1, shopping: 0, timer: 0, cooking: 0 });
    expect((approvedUnique.calls[0]?.args as { edits: Array<Record<string, unknown>> }).edits[0]).toMatchObject({
      day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', recipe_title: 'Sage Skillet 001', servings: 4,
    });

    for (const approved of [false, true]) {
      const harness = kitchenHarness();
      const result = await runTurn(
        'Plan five dinners for two.',
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, planFields(weeklyEdits)), reply()],
        { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => approved },
      );
      expect(result.confirmations).toHaveLength(1);
      expect(result.authorizationChecks).toBe(0);
      expect(harness.dispatches.plan).toBe(approved ? 1 : 0);
      if (approved) {
        expect((harness.calls[0]?.args as { edits: Array<Record<string, unknown>> }).edits).toHaveLength(5);
      }
    }

    for (const approved of [false, true]) {
      const harness = kitchenHarness({ succeed: true });
      const result = await runTurn(
        'Plan five dinners for two and prepare my shopping list.',
        harness,
        [
          toolRequest('get_kitchen_context'),
          proposalRequest(harness, planFields(weeklyEdits, { shopping: {} })),
          reply(),
        ],
        { authorize: (task) => kitchenAuthorityCoversTask(wideGrant, scope, task), confirm: () => approved },
      );
      expect(result.confirmations).toHaveLength(1);
      expect(result.authorizationChecks).toBe(0);
      expect(harness.dispatches.plan).toBe(approved ? 1 : 0);
      expect(harness.dispatches.shopping).toBe(approved ? 1 : 0);
    }
  });

  it('requires fresh approval for an altered subsequent plan proposal and preserves hard blocks', async () => {
    const altered = kitchenHarness();
    const result = await runTurn(
      uniqueMessage,
      altered,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(altered, planFields([uniqueEdit])),
        proposalRequest(altered, planFields([{ ...uniqueEdit, recipe_id: 'dish-002', day: 'Monday' }])),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: (_task, call) => call === 0,
      },
    );
    expect(result.confirmations).toHaveLength(2);
    expect(altered.dispatches.plan).toBe(1);
    expect((altered.calls[0]?.args as { edits: Array<Record<string, unknown>> }).edits[0]).toMatchObject({
      day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001',
    });

    for (const message of [
      'Read only. Do not change my meal plan.',
      'Plan Sage Skillet 001 for Tuesday dinner for four. Do not change my meal plan.',
    ]) {
      const prohibited = kitchenHarness();
      const blocked = await runTurn(
        message,
        prohibited,
        [toolRequest('get_kitchen_context'), proposalRequest(prohibited, planFields([uniqueEdit])), reply()],
        { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => true },
      );
      expect(prohibited.dispatches.plan, message).toBe(0);
      expect(blocked.confirmations, message).toHaveLength(0);
      expect(blocked.authorizationChecks, message).toBe(0);
    }
  });

  it('stops the four F6 inventory-invalidation scenarios with zero dispatch and zero persistence on declined confirmation', async () => {
    for (const scenario of ['changedBefore', 'changed', 'renamed', 'unrelatedChange'] as const) {
      let recipes = makeRecipes();
      let inventoryChanged = false;
      const planState = { value: [] as unknown[] };
      const persist = { calls: 0 };
      const base = kitchenHarness({ recipes: () => recipes, plan: planState, persist });
      const realContext = base.kitchen.getContext;
      const change = () => {
        inventoryChanged = true;
        if (scenario === 'renamed') {
          recipes = recipes.map((entry, index) => (
            index === 2 ? { ...(entry as Record<string, unknown>), title: (recipes[1] as { title: string }).title } : entry
          ));
        } else if (scenario === 'unrelatedChange') {
          recipes = [...recipes, { ...(recipes[2] as Record<string, unknown>), id: 'added-unrelated', title: 'Unrelated Recipe' }];
        } else {
          recipes = [...recipes, { ...(recipes[2] as Record<string, unknown>), id: 'added-collision', title: (recipes[1] as { title: string }).title }];
        }
      };
      let reads = 0;
      const kitchen = {
        ...base.kitchen,
        getContext: () => {
          reads += 1;
          if (scenario === 'changedBefore' && reads === 2) change();
          const snapshot = realContext();
          if (reads === 2 && scenario !== 'changedBefore') queueMicrotask(change);
          return snapshot;
        },
        updateMealPlan: async (args: Parameters<typeof base.kitchen.updateMealPlan>[0], signal?: AbortSignal) => {
          base.dispatches.plan += 1;
          return createShisoKitchenCapability({
            getRecipes: () => recipes as never,
            getMealPlan: () => planState.value as never,
            getShopping: () => [] as never,
            getCookingRecipe: () => null,
            getTimers: () => [],
            getVaultState: () => ({ connected: true, writable: true }),
            setMealPlan: (next) => { planState.value = next as unknown[]; },
            setShopping: () => undefined,
            setCookingRecipe: () => undefined,
            setTimers: () => undefined,
            persistMealPlan: async () => { persist.calls += 1; return { persisted: true }; },
            persistShopping: async () => ({ persisted: true }),
          }).updateMealPlan(args, signal);
        },
      };
      const harness = { ...base, kitchen };
      const result = await runTurn(
        uniqueMessage,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, planFields([uniqueEdit])), reply()],
        { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
      );
      expect(base.dispatches.plan, scenario).toBe(0);
      expect(persist.calls, scenario).toBe(0);
      expect(result.confirmations, scenario).toHaveLength(1);
      expect(result.authorizationChecks, scenario).toBe(0);
      if (scenario !== 'changedBefore') {
        await Promise.resolve();
        expect(inventoryChanged, scenario).toBe(true);
      }
    }
  });

  it('preserves shopping, cooking and timer standing behavior, manual plan approval, ambiguity confirmation and stale-revision guards', async () => {
    const shopping = kitchenHarness();
    const shoppingResult = await runTurn(
      'Add oat milk to my shopping list.',
      shopping,
      [toolRequest('get_kitchen_context'), proposalRequest(shopping, shoppingFields('oat milk')), reply()],
      {
        authorize: (task) => kitchenAuthorityCoversTask(shoppingGrant, scope, task),
        confirm: () => { throw new Error('shopping standing authorization should remain automatic'); },
      },
    );
    expect(shopping.dispatches.shopping).toBe(1);
    expect(shoppingResult.confirmations).toHaveLength(0);
    expect(shoppingResult.authorizationChecks).toBe(2);

    const cooking = kitchenHarness();
    const cookingResult = await runTurn(
      'Cook Sage Skillet 001.',
      cooking,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(cooking, { cooking: { recipe_title: 'Sage Skillet 001', servings: 4 } }),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(cookingGrant, scope, task),
        confirm: () => { throw new Error('cooking standing authorization should remain automatic'); },
      },
    );
    expect(cooking.dispatches.cooking).toBe(1);
    expect(cookingResult.confirmations).toHaveLength(0);
    expect(cookingResult.authorizationChecks).toBe(2);

    const timer = kitchenHarness();
    const timerResult = await runTurn(
      'Start a five-minute timer.',
      timer,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(timer, { timers: [{ action: 'start', label: 'Five minute timer', minutes: 5 }] }),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(timerGrant, scope, task),
        confirm: () => { throw new Error('timer standing authorization should remain automatic'); },
      },
    );
    expect(timer.dispatches.timer).toBe(1);
    expect(timerResult.confirmations).toHaveLength(0);
    expect(timerResult.authorizationChecks).toBe(2);

    const manual = kitchenHarness();
    const manualResult = await runTurn(
      uniqueMessage,
      manual,
      [toolRequest('get_kitchen_context'), proposalRequest(manual, planFields([uniqueEdit])), reply()],
      { confirm: () => true },
    );
    expect(manualResult.confirmations).toHaveLength(1);
    expect(manual.dispatches.plan).toBe(1);

    const collision = makeRecipes();
    (collision[1] as { title: string }).title = "Chef's Pie";
    (collision[2] as { title: string }).title = 'Chef\u2019s Pie';
    const ambiguous = kitchenHarness({ recipes: () => collision });
    const ambiguousResult = await runTurn(
      "Plan Chef's Pie for Tuesday dinner for four.",
      ambiguous,
      [toolRequest('get_kitchen_context'), proposalRequest(ambiguous, planFields([{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 4 }])), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(ambiguousResult.confirmations).toHaveLength(1);
    expect(ambiguousResult.confirmations[0]?.plan_recipe_title_ambiguous).toBe(true);
    expect(ambiguous.dispatches.plan).toBe(0);

    const stale = kitchenHarness();
    const staleProposal = toolRequest('propose_kitchen_task', {
      expected_plan_revision: 'stale-plan-revision',
      expected_shopping_revision: stale.context.shopping_revision,
      ...planFields([uniqueEdit]),
    });
    const staleResult = await runTurn(
      uniqueMessage,
      stale,
      [toolRequest('get_kitchen_context'), staleProposal, reply()],
      { confirm: () => true },
    );
    expect(stale.dispatches.plan).toBe(0);
    expect(staleResult.confirmations).toHaveLength(0);
    expect(staleResult.outcome.message).toContain('meal plan changed');

    expect(JSON.stringify([planGrant, shoppingGrant, cookingGrant, timerGrant, wideGrant])).toBe(grantSnapshot);
  });
});
