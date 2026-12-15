/**
 * ASA-03-R1-F5 — positive whole-instruction meal-plan authorization regressions.
 *
 * Automatic meal-plan execution is available only when the entire normalized
 * user instruction equals a canonical command generated from the exact
 * normalized proposed edit. Recording adapters count actual dispatch attempts
 * and refuse persistence.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import { buildKitchenTask, executeKitchenTask } from '../../src/application/shisoKitchenTask';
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

function recipe(index: number) {
  const id = `dish-${String(index).padStart(3, '0')}`;
  const title = `${TITLES[index % TITLES.length]} ${id.slice(-3)}`;
  const ingredient = `chicken with ${['lemon', 'sage', 'wine'][index % 3]}`;
  const method = `${['Roast', 'Sear', 'Braise'][index % 3]} chicken METHOD${index}`;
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
    ingredients: [{ name: ingredient, original: `2 lb ${ingredient}` }],
    instructions: [{ text: method }],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as never;
}

function vault(recipes: readonly unknown[]) {
  return createShisoVaultCapability({
    getRecipes: () => recipes as never,
    getNoteCount: () => recipes.length,
    getIdentity: () => ({ id: 'f5-fixture-vault', source: 'personal' }) as never,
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

describe('ASA-03-R1-F5 — exact meal-plan authorization boundary', () => {
  function kitchenHarness(recipes = Array.from({ length: 7 }, (_, index) => recipe(index))) {
    const host: ShisoKitchenHost = {
      getRecipes: () => recipes as never,
      getMealPlan: () => [
        { dayName: 'Friday', dinner: { recipeId: 'dish-000', recipeTitle: 'Lemon Roast 000', servings: 4 } },
      ] as never,
      getShopping: () => [
        { category: 'Produce', items: [{ id: 'herbs', recipeSources: [], text: '1 bunch herbs', isChecked: false }] },
      ] as never,
      getCookingRecipe: () => null,
      getTimers: () => [],
      getVaultState: () => ({ connected: true, writable: true }),
      setMealPlan: () => undefined,
      setShopping: () => undefined,
      setCookingRecipe: () => undefined,
      setTimers: () => undefined,
      persistMealPlan: async () => ({ persisted: true }),
      persistShopping: async () => ({ persisted: true }),
    };
    const real = createShisoKitchenCapability(host);
    const dispatches = { plan: 0, shopping: 0, timer: 0 };
    const calls: Array<{ readonly op: string; readonly args: unknown }> = [];
    const refused = (message: string) => ({ ok: false as const, message }) as never;
    const kitchen = {
      ...real,
      updateMealPlan: async (args: Parameters<typeof real.updateMealPlan>[0]) => {
        dispatches.plan += 1;
        calls.push({ op: 'plan', args });
        return refused('Audit sink refused. No change.');
      },
      prepareShoppingList: async (args: Parameters<typeof real.prepareShoppingList>[0]) => {
        dispatches.shopping += 1;
        calls.push({ op: 'shopping', args });
        return refused('Audit sink refused. No change.');
      },
      manageTimer: async (args: Parameters<typeof real.manageTimer>[0]) => {
        dispatches.timer += 1;
        calls.push({ op: 'timer', args });
        return refused('Audit sink refused. No change.');
      },
    };
    return {
      recipes,
      kitchen,
      dispatches,
      calls,
      get context() { return real.getContext(); },
    };
  }

  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-F5-A' });
  const planGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const shoppingGrant = grantKitchenAuthority(scope, { plan: false, shopping: true, cooking: false, timers: false });
  const timerGrant = grantKitchenAuthority(scope, { plan: false, shopping: false, cooking: false, timers: true });
  const wideGrant = grantKitchenAuthority(scope, { plan: true, shopping: true, cooking: false, timers: true });

  interface PlanEditFixture {
    readonly day: string;
    readonly meal: string;
    readonly recipe_id?: string;
    readonly servings?: number;
  }

  function proposalRequest(harness: ReturnType<typeof kitchenHarness>, fields: Record<string, unknown>) {
    return toolRequest('propose_kitchen_task', {
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      ...fields,
    });
  }

  function planFields(edits: readonly PlanEditFixture[]) {
    return { plan_edits: edits };
  }

  function shoppingFields(text: string) {
    return { shopping: { extra_items: [{ text, category: 'Other' }] } };
  }

  async function runTurn(
    message: string,
    harness: ReturnType<typeof kitchenHarness>,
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

  function allDispatches(harness: ReturnType<typeof kitchenHarness>): number {
    return Object.values(harness.dispatches).reduce((total, count) => total + count, 0);
  }

  const canonicalMessage = 'Plan Sage Skillet 001 for Tuesday dinner for four.';
  const canonicalEdit: PlanEditFixture = {
    day: 'Tuesday',
    meal: 'dinner',
    recipe_id: 'dish-001',
    servings: 4,
  };
  const scheduleControl = 'Plan Sage Skillet 001 for Tuesday dinner and Wednesday lunch for four.';
  const correctScheduleEdits: readonly PlanEditFixture[] = [
    { day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 },
    { day: 'Wednesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 },
  ];

  it('stops the four F4 failures and all unsupported whole instructions for matching and mismatching proposals', async () => {
    const cases: Array<{ name: string; message: string; edits: readonly PlanEditFixture[] }> = [
      {
        name: 'suffix-mismatch',
        message: 'Plan Tuesday dinner for four with Merlot Braise 002.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'suffix-matching',
        message: 'Plan Tuesday dinner for four with Merlot Braise 002.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 4 }],
      },
      {
        name: 'suffixMatch-mismatch',
        message: 'Plan Tuesday dinner for four with Sage Skillet 001.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 4 }],
      },
      {
        name: 'suffixMatch-matching',
        message: 'Plan Tuesday dinner for four with Sage Skillet 001.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'secondSentence-mismatch',
        message: 'Plan Tuesday dinner for four. Use Merlot Braise 002.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'secondSentence-matching',
        message: 'Plan Tuesday dinner for four. Use Merlot Braise 002.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 4 }],
      },
      {
        name: 'explicitSix-mismatch',
        message: 'Plan Sage Skillet 001 for Tuesday dinner, 6 servings.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'explicitSix-matching',
        message: 'Plan Sage Skillet 001 for Tuesday dinner, 6 servings.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 6 }],
      },
      {
        name: 'partialRelative-partial',
        message: 'Plan Sage Skillet 001 for Tuesday dinner and Merlot Braise 002 for the following evening.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'partialRelative-twoEdits',
        message: 'Plan Sage Skillet 001 for Tuesday dinner and Merlot Braise 002 for the following evening.',
        edits: correctScheduleEdits,
      },
      {
        name: 'twoRecipes-first',
        message: 'Plan Sage Skillet 001 and Merlot Braise 002 for Tuesday dinner for four.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'twoRecipes-second',
        message: 'Plan Sage Skillet 001 and Merlot Braise 002 for Tuesday dinner for four.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 4 }],
      },
      {
        name: 'twoServings-four',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for four and for six.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'twoServings-six',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for four and for six.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 6 }],
      },
      {
        name: 'alternative-first',
        message: 'Plan Sage Skillet 001 or Merlot Braise 002 for Tuesday dinner.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'twoDays-first',
        message: 'Plan Sage Skillet 001 for Tuesday dinner and Merlot Braise 002 for tomorrow evening.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'loosePlan',
        message: 'Plan Monday dinner.',
        edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'extraClause',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for four and add milk to my shopping list.',
        edits: canonicalEdit ? [canonicalEdit] : [],
      },
    ];

    const grantSnapshot = JSON.stringify(planGrant);
    for (const entry of cases) {
      const harness = kitchenHarness();
      const result = await runTurn(
        entry.message,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, planFields(entry.edits)), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
          confirm: () => false,
        },
      );
      expect(allDispatches(harness), entry.name).toBe(0);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.authorizationChecks, entry.name).toBe(0);
      expect(JSON.stringify(planGrant), entry.name).toBe(grantSnapshot);
    }
  });

  it('requires consolidated approval for complete canonical matching commands and rejects mismatches', async () => {
    const positiveCases: Array<{ name: string; message: string; edits: readonly PlanEditFixture[] }> = [
      { name: 'plain', message: canonicalMessage, edits: [canonicalEdit] },
      {
        name: 'quoted-curly',
        message: 'Plan “Sage Skillet 001” for Tuesday dinner for four.',
        edits: [canonicalEdit],
      },
      {
        name: 'quoted-straight',
        message: 'Plan "Sage Skillet 001" for Tuesday dinner for four.',
        edits: [canonicalEdit],
      },
      {
        name: 'lunch',
        message: 'Plan Sage Skillet 001 for Tuesday lunch for four.',
        edits: [{ day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }],
      },
      {
        name: 'digit-serving',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for 4.',
        edits: [canonicalEdit],
      },
      {
        name: 'six-serving',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for six.',
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 6 }],
      },
      {
        name: 'no-terminal-punctuation',
        message: 'plan   sage skillet 001 for tuesday dinner for four',
        edits: [canonicalEdit],
      },
    ];

    for (const entry of positiveCases) {
      const harness = kitchenHarness();
      const result = await runTurn(
        entry.message,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, planFields(entry.edits)), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
          confirm: () => true,
        },
      );
      expect(harness.dispatches.plan, entry.name).toBe(1);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.authorizationChecks, entry.name).toBe(0);
    }

    const mismatchCases: Array<{ name: string; message: string; edits: readonly PlanEditFixture[] }> = [
      {
        name: 'wrong-recipe',
        message: canonicalMessage,
        edits: [{ ...canonicalEdit, recipe_id: 'dish-002' }],
      },
      {
        name: 'wrong-day',
        message: canonicalMessage,
        edits: [{ ...canonicalEdit, day: 'Monday' }],
      },
      {
        name: 'wrong-meal',
        message: canonicalMessage,
        edits: [{ ...canonicalEdit, meal: 'lunch' }],
      },
      {
        name: 'wrong-servings',
        message: canonicalMessage,
        edits: [{ ...canonicalEdit, servings: 6 }],
      },
      {
        name: 'missing-servings',
        message: canonicalMessage,
        edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001' }],
      },
      {
        name: 'wrong-recipe-and-servings',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for six.',
        edits: [canonicalEdit],
      },
    ];

    for (const entry of mismatchCases) {
      const harness = kitchenHarness();
      const result = await runTurn(
        entry.message,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, planFields(entry.edits)), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
          confirm: () => false,
        },
      );
      expect(harness.dispatches.plan, entry.name).toBe(0);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.authorizationChecks, entry.name).toBe(0);
    }

    // Additional unrelated operations do not inherit authority from a
    // matching single-meal command, even under a broad standing grant.
    const combinedHarness = kitchenHarness();
    const combinedFields = {
      ...planFields([canonicalEdit]),
      ...shoppingFields('milk'),
    };
    const combined = await runTurn(
      canonicalMessage,
      combinedHarness,
      [toolRequest('get_kitchen_context'), proposalRequest(combinedHarness, combinedFields), reply()],
      {
        authorize: (task) => kitchenAuthorityCoversTask(wideGrant, scope, task),
        confirm: () => false,
      },
    );
    expect(allDispatches(combinedHarness)).toBe(0);
    expect(combined.confirmations).toHaveLength(1);
    expect(combined.authorizationChecks).toBe(0);
  });

  it('keeps consolidated approval, exact-task binding, partial-proposal refusal and hard prohibitions', async () => {
    const declined = kitchenHarness();
    const declineResult = await runTurn(
      scheduleControl,
      declined,
      [toolRequest('get_kitchen_context'), proposalRequest(declined, planFields(correctScheduleEdits)), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(declined.dispatches.plan).toBe(0);
    expect(declineResult.confirmations).toHaveLength(1);

    const approved = kitchenHarness();
    const approveResult = await runTurn(
      scheduleControl,
      approved,
      [toolRequest('get_kitchen_context'), proposalRequest(approved, planFields(correctScheduleEdits)), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => true },
    );
    expect(approveResult.confirmations).toHaveLength(1);
    expect(approved.dispatches.plan).toBe(1);
    expect((approved.calls[0]?.args as { edits: Array<Record<string, unknown>> }).edits.map((edit) => [
      edit['day'],
      edit['meal'],
      edit['recipe_id'],
      edit['servings'],
    ])).toEqual([
      ['Tuesday', 'dinner', 'dish-001', 4],
      ['Wednesday', 'lunch', 'dish-001', 4],
    ]);

    const alteredEdits: readonly PlanEditFixture[] = [
      { day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 },
      { day: 'Wednesday', meal: 'lunch', recipe_id: 'dish-002', servings: 4 },
    ];
    const altered = kitchenHarness();
    const alteredResult = await runTurn(
      scheduleControl,
      altered,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(altered, planFields(correctScheduleEdits)),
        proposalRequest(altered, planFields(alteredEdits)),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: (_task, call) => call === 0,
      },
    );
    expect(alteredResult.confirmations).toHaveLength(2);
    expect(altered.dispatches.plan).toBe(1);
    expect((altered.calls[0]?.args as { edits: Array<Record<string, unknown>> }).edits.map((edit) => [
      edit['day'],
      edit['meal'],
      edit['recipe_id'],
    ])).toEqual([
      ['Tuesday', 'dinner', 'dish-001'],
      ['Wednesday', 'lunch', 'dish-001'],
    ]);

    const partialHarness = kitchenHarness();
    const partial = await runTurn(
      scheduleControl,
      partialHarness,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(partialHarness, planFields([{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }])),
        reply(),
      ],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(partialHarness.dispatches.plan).toBe(0);
    expect(partial.confirmations).toHaveLength(1);

    const prohibitedHarness = kitchenHarness();
    const prohibited = await runTurn(
      `${scheduleControl} Do not change my meal plan.`,
      prohibitedHarness,
      [toolRequest('get_kitchen_context'), proposalRequest(prohibitedHarness, planFields(correctScheduleEdits)), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => true },
    );
    expect(prohibitedHarness.dispatches.plan).toBe(0);
    expect(prohibited.confirmations).toHaveLength(0);
    expect(prohibited.authorizationChecks).toBe(0);
  });

  it('requires confirmation when canonical recipe identity is ambiguous in the current Vault', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const duplicate = recipes.map((entry, index) => (
      index === 0 ? { ...(entry as Record<string, unknown>), title: 'Sage Skillet 001' } : entry
    ));
    const harness = kitchenHarness(duplicate as never);
    const built = buildKitchenTask(harness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: canonicalEdit ? [canonicalEdit] : [],
    } as never);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.task.plan_recipe_title_ambiguous).toBe(true);
    expect(turnAuthorizesKitchenTask(classifyKitchenTurnAuthority(canonicalMessage), built.task)).toBe(false);

    const result = await runTurn(
      canonicalMessage,
      harness,
      [toolRequest('get_kitchen_context'), proposalRequest(harness, planFields([canonicalEdit])), reply()],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: () => false,
      },
    );
    expect(harness.dispatches.plan).toBe(0);
    expect(result.confirmations).toHaveLength(1);
    expect(result.authorizationChecks).toBe(0);
  });

  it('retains shopping/timer contracts, revocation, final guards, read-only investigation and conversation', async () => {
    for (const item of ['milk', 'oat milk', '2 cups oat milk']) {
      const harness = kitchenHarness();
      const result = await runTurn(
        `Add ${item} to my shopping list.`,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, shoppingFields(item)), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(shoppingGrant, scope, task),
          confirm: () => { throw new Error('shopping match must not request confirmation'); },
        },
      );
      expect(harness.dispatches.shopping, item).toBe(1);
      expect(result.confirmations, item).toHaveLength(0);
    }

    const timerHarness = kitchenHarness();
    const timer = await runTurn(
      'Start a five-minute timer.',
      timerHarness,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(timerHarness, { timers: [{ action: 'start', label: 'Five minute timer', minutes: 5 }] }),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(timerGrant, scope, task),
        confirm: () => { throw new Error('timer match must not request confirmation'); },
      },
    );
    expect(timerHarness.dispatches.timer).toBe(1);
    expect(timer.confirmations).toHaveLength(0);

    const revocationHarness = kitchenHarness();
    let liveChecks = 0;
    const revoked = await runTurn(
      'Add milk to my shopping list.',
      revocationHarness,
      [toolRequest('get_kitchen_context'), proposalRequest(revocationHarness, shoppingFields('milk')), reply()],
      {
        authorize: (task) => {
          liveChecks += 1;
          return liveChecks === 1 && kitchenAuthorityCoversTask(shoppingGrant, scope, task);
        },
        confirm: () => true,
      },
    );
    expect(revoked.authorizationChecks).toBe(2);
    expect(revocationHarness.dispatches.shopping).toBe(0);
    expect(revoked.confirmations).toHaveLength(0);

    const guardHarness = kitchenHarness();
    const authority = classifyKitchenTurnAuthority(canonicalMessage);
    const exact = buildKitchenTask(guardHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: guardHarness.context.plan_revision,
      expected_shopping_revision: guardHarness.context.shopping_revision,
      plan_edits: [canonicalEdit],
    } as never);
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(turnAuthorizesKitchenTask(authority, exact.task)).toBe(false);
    const falseGuard = await executeKitchenTask(guardHarness.kitchen, exact.task, undefined, undefined, () => false);
    const throwGuard = await executeKitchenTask(guardHarness.kitchen, exact.task, undefined, undefined, () => {
      throw new Error('guard failure');
    });
    expect(falseGuard.ok).toBe(false);
    expect(throwGuard.ok).toBe(false);
    expect(guardHarness.dispatches.plan).toBe(0);

    const mismatched = buildKitchenTask(guardHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: guardHarness.context.plan_revision,
      expected_shopping_revision: guardHarness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }],
    });
    expect(mismatched.ok).toBe(true);
    if (!mismatched.ok) return;
    expect(turnAuthorizesKitchenTask(authority, mismatched.task)).toBe(false);

    const matchingHarness = kitchenHarness();
    const matching = buildKitchenTask(matchingHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: matchingHarness.context.plan_revision,
      expected_shopping_revision: matchingHarness.context.shopping_revision,
      plan_edits: [canonicalEdit],
    } as never);
    expect(matching.ok).toBe(true);
    if (!matching.ok) return;
    expect(turnAuthorizesKitchenTask(authority, matching.task)).toBe(false);
    const executed = await executeKitchenTask(
      matchingHarness.kitchen,
      matching.task,
      undefined,
      undefined,
      () => turnAuthorizesKitchenTask(authority, matching.task),
    );
    expect(executed.ok).toBe(false);
    expect(matchingHarness.dispatches.plan).toBe(0);

    const inspectHarness = kitchenHarness();
    const inspected = await runTurn(
      'Read only. Review Friday dinner.',
      inspectHarness,
      [toolRequest('get_kitchen_context'), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(inspected.outcome.ok).toBe(true);
    expect(inspected.outcome.toolsUsed).toContain('get_kitchen_context');
    expect(allDispatches(inspectHarness)).toBe(0);

    const chatHarness = kitchenHarness();
    const chat = await runTurn('What herbs go with chicken?', chatHarness, [reply()]);
    expect(chat.outcome.ok).toBe(true);
    expect(chat.outcome.toolsUsed).toEqual([]);
    expect(chat.outcome.message).toContain('Synthetic stop.');
    expect(allDispatches(chatHarness)).toBe(0);
  });
});
