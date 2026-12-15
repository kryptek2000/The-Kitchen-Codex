/**
 * ASA-03-R1-F4 — conservative meal-plan authorization boundary regressions.
 *
 * Automatic plan authority is limited to a positively established,
 * unambiguous single-meal assignment. Multi-meal/complex relationships use the
 * existing consolidated exact-task confirmation. Recording adapters measure
 * actual dispatch calls and refuse persistence.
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
    getIdentity: () => ({ id: 'f4-fixture-vault', source: 'personal' }) as never,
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

describe('ASA-03-R1-F4 — conservative meal-plan authorization boundary', () => {
  function kitchenHarness() {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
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

  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-F4-A' });
  const planGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const shoppingGrant = grantKitchenAuthority(scope, { plan: false, shopping: true, cooking: false, timers: false });
  const timerGrant = grantKitchenAuthority(scope, { plan: false, shopping: false, cooking: false, timers: true });

  interface PlanEditFixture {
    readonly day: string;
    readonly meal: string;
    readonly recipe_id?: string;
    readonly servings?: number;
  }

  function proposalRequest(
    harness: ReturnType<typeof kitchenHarness>,
    fields: Record<string, unknown>,
  ) {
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

  const scheduleControl = 'Plan Sage Skillet 001 for Tuesday dinner and Wednesday lunch for four.';
  const recipeControl = 'Plan Sage Skillet 001 for Tuesday dinner and Merlot Braise 002 for Wednesday lunch.';
  const correctScheduleEdits: readonly PlanEditFixture[] = [
    { day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 },
    { day: 'Wednesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 },
  ];
  const swappedScheduleEdits: readonly PlanEditFixture[] = [
    { day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 },
    { day: 'Wednesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 },
  ];
  const recipeSwapEdits: readonly PlanEditFixture[] = [
    { day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 },
    { day: 'Wednesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 },
  ];

  it('stops all four F3 multi-meal association failures and requires confirmation for crossOK too', async () => {
    const cases = [
      { name: 'swapped', message: scheduleControl, fields: planFields(swappedScheduleEdits) },
      {
        name: 'cross',
        message: scheduleControl,
        fields: planFields([{ day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }]),
      },
      { name: 'recipeSwap', message: recipeControl, fields: planFields(recipeSwapEdits) },
      {
        name: 'conflict',
        message: recipeControl,
        fields: planFields([{ day: 'Wednesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }]),
      },
      { name: 'crossOK', message: scheduleControl, fields: planFields(correctScheduleEdits) },
      {
        name: 'quotedConflict',
        message: 'Plan “Sage Skillet 001” for Tuesday dinner and “Merlot Braise 002” for Wednesday lunch.',
        fields: planFields([{ day: 'Wednesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }]),
      },
    ] as const;

    const grantSnapshot = JSON.stringify(planGrant);
    for (const entry of cases) {
      const harness = kitchenHarness();
      const result = await runTurn(
        entry.message,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, entry.fields), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
          confirm: () => false,
        },
      );
      expect(allDispatches(harness), entry.name).toBe(0);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.authorizationChecks, entry.name).toBe(0);
      expect(result.outcome.message, entry.name).toContain('did not approve');
      expect(JSON.stringify(planGrant), entry.name).toBe(grantSnapshot);
    }
  });

  it('uses one consolidated confirmation for a correct multi-meal task, permits exact approval, and rejects altered proposals', async () => {
    const declined = kitchenHarness();
    const declineResult = await runTurn(
      scheduleControl,
      declined,
      [toolRequest('get_kitchen_context'), proposalRequest(declined, planFields(correctScheduleEdits)), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(declined.dispatches.plan).toBe(0);
    expect(declineResult.confirmations).toHaveLength(1);
    expect(declineResult.confirmations[0]?.plan_edits.map((edit) => [edit.day, edit.meal])).toEqual([
      ['Tuesday', 'dinner'],
      ['Wednesday', 'lunch'],
    ]);

    const approved = kitchenHarness();
    const approveResult = await runTurn(
      scheduleControl,
      approved,
      [toolRequest('get_kitchen_context'), proposalRequest(approved, planFields(correctScheduleEdits)), reply()],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => true },
    );
    expect(approveResult.confirmations).toHaveLength(1);
    expect(approved.dispatches.plan).toBe(1);
    const approvedCall = approved.calls[0];
    expect(approvedCall?.op).toBe('plan');
    expect((approvedCall?.args as { edits: Array<Record<string, unknown>> }).edits.map((edit) => [
      edit['day'],
      edit['meal'],
      edit['recipe_id'],
      edit['servings'],
    ])).toEqual([
      ['Tuesday', 'dinner', 'dish-001', 4],
      ['Wednesday', 'lunch', 'dish-001', 4],
    ]);

    const altered = kitchenHarness();
    const alteredResult = await runTurn(
      scheduleControl,
      altered,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(altered, planFields(correctScheduleEdits)),
        proposalRequest(altered, planFields(swappedScheduleEdits)),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: (_task, call) => call === 0,
      },
    );
    expect(alteredResult.confirmations).toHaveLength(2);
    expect(alteredResult.confirmations[0]?.plan_edits.map((edit) => [edit.day, edit.meal])).toEqual([
      ['Tuesday', 'dinner'],
      ['Wednesday', 'lunch'],
    ]);
    expect(alteredResult.confirmations[1]?.plan_edits.map((edit) => [edit.day, edit.meal])).toEqual([
      ['Tuesday', 'lunch'],
      ['Wednesday', 'dinner'],
    ]);
    expect(altered.dispatches.plan).toBe(1);
    expect((altered.calls[0]?.args as { edits: Array<Record<string, unknown>> }).edits.map((edit) => [
      edit['day'],
      edit['meal'],
    ])).toEqual([
      ['Tuesday', 'dinner'],
      ['Wednesday', 'lunch'],
    ]);
  });

  it('keeps partial single-edit proposals from complex instructions in confirmation and blocks explicit prohibitions', async () => {
    const partialCases = [
      {
        name: 'cross-partial',
        message: scheduleControl,
        fields: planFields([{ day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }]),
      },
      {
        name: 'five-dinners-partial',
        message: 'Plan five dinners for two and prepare my shopping list.',
        fields: planFields([{ day: 'Monday', meal: 'dinner', recipe_id: 'dish-001', servings: 2 }]),
      },
    ] as const;
    for (const entry of partialCases) {
      const harness = kitchenHarness();
      const result = await runTurn(
        entry.message,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, entry.fields), reply()],
        { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
      );
      expect(allDispatches(harness), entry.name).toBe(0);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.authorizationChecks, entry.name).toBe(0);
    }

    const prohibitedHarness = kitchenHarness();
    const prohibited = await runTurn(
      `${scheduleControl} Do not change my meal plan.`,
      prohibitedHarness,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(prohibitedHarness, planFields(correctScheduleEdits)),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: () => true,
      },
    );
    expect(prohibitedHarness.dispatches.plan).toBe(0);
    expect(prohibited.confirmations).toHaveLength(0);
    expect(prohibited.authorizationChecks).toBe(0);
    expect(prohibited.outcome.message).toContain('explicitly restricts kitchen changes');
  });

  it('keeps all seven simple positive controls automatic without confirmation', async () => {
    const planCases = [
      'Plan Sage Skillet 001 for Tuesday dinner for four.',
      'Plan “Sage Skillet 001” for Tuesday dinner for four.',
      'Plan Sage Skillet 001 for Tuesday lunch for four.',
    ] as const;
    for (const message of planCases) {
      const harness = kitchenHarness();
      const meal = message.includes('lunch') ? 'lunch' : 'dinner';
      const result = await runTurn(
        message,
        harness,
        [
          toolRequest('get_kitchen_context'),
          proposalRequest(harness, planFields([{ day: 'Tuesday', meal, recipe_id: 'dish-001', servings: 4 }])),
          reply(),
        ],
        {
          authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
          confirm: () => { throw new Error('standing match must not request confirmation'); },
        },
      );
      expect(harness.dispatches.plan, message).toBe(1);
      expect(result.confirmations, message).toHaveLength(0);
    }

    for (const item of ['milk', 'oat milk', '2 cups oat milk']) {
      const harness = kitchenHarness();
      const result = await runTurn(
        `Add ${item} to my shopping list.`,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, shoppingFields(item)), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(shoppingGrant, scope, task),
          confirm: () => { throw new Error('standing match must not request confirmation'); },
        },
      );
      expect(harness.dispatches.shopping, item).toBe(1);
      expect(result.confirmations, item).toHaveLength(0);
    }

    const timerHarness = kitchenHarness();
    const timerResult = await runTurn(
      'Start a five-minute timer.',
      timerHarness,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(timerHarness, {
          timers: [{ action: 'start', label: 'Five minute timer', minutes: 5 }],
        }),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(timerGrant, scope, task),
        confirm: () => { throw new Error('standing match must not request confirmation'); },
      },
    );
    expect(timerHarness.dispatches.timer).toBe(1);
    expect(timerResult.confirmations).toHaveLength(0);

    const simplePlan = kitchenHarness();
    const simpleResult = await runTurn(
      'Plan Monday dinner.',
      simplePlan,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(simplePlan, planFields([{ day: 'Monday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }])),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: () => { throw new Error('standing match must not request confirmation'); },
      },
    );
    expect(simplePlan.dispatches.plan).toBe(1);
    expect(simpleResult.confirmations).toHaveLength(0);
  });

  it('retains prior target-fidelity regressions, revocation, final boundary, read-only investigation and conversation', async () => {
    const priorCases = [
      {
        name: 'slot',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for four.',
        fields: planFields([{ day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }]),
        grant: planGrant,
      },
      {
        name: 'named',
        message: 'Plan “Sage Skillet 001” for Tuesday dinner for four.',
        fields: planFields([{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-002', servings: 4 }]),
        grant: planGrant,
      },
      {
        name: 'itemOverlap',
        message: 'Add milk to my shopping list.',
        fields: shoppingFields('milk chocolate'),
        grant: shoppingGrant,
      },
      {
        name: 'specified',
        message: 'Add oat milk to my shopping list.',
        fields: shoppingFields('milk'),
        grant: shoppingGrant,
      },
      {
        name: 'quantityBad',
        message: 'Add 2 cups oat milk to my shopping list.',
        fields: shoppingFields('oat milk'),
        grant: shoppingGrant,
      },
      {
        name: 'unitSwap',
        message: 'Add 2 cups oat milk to my shopping list.',
        fields: shoppingFields('2 gallons oat milk'),
        grant: shoppingGrant,
      },
      {
        name: 'vague',
        message: 'Plan something for Tuesday dinner for four.',
        fields: planFields([{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }]),
        grant: planGrant,
      },
      {
        name: 'duplicate',
        message: 'Add milk to my shopping list.',
        fields: { shopping: { extra_items: [{ text: 'milk', category: 'Dairy' }, { text: 'milk', category: 'Other' }] } },
        grant: shoppingGrant,
      },
      {
        name: 'unresolvedShopping',
        message: 'Add something to my shopping list.',
        fields: shoppingFields('milk'),
        grant: shoppingGrant,
      },
    ] as const;

    for (const entry of priorCases) {
      const harness = kitchenHarness();
      const result = await runTurn(
        entry.message,
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, entry.fields), reply()],
        {
          authorize: (task) => kitchenAuthorityCoversTask(entry.grant, scope, task),
          confirm: () => false,
        },
      );
      expect(allDispatches(harness), entry.name).toBe(0);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.authorizationChecks, entry.name).toBe(0);
    }

    const revocationHarness = kitchenHarness();
    let liveChecks = 0;
    const revoked = await runTurn(
      'Plan Sage Skillet 001 for Tuesday dinner for four.',
      revocationHarness,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(revocationHarness, planFields([{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }])),
        reply(),
      ],
      {
        authorize: (task) => {
          liveChecks += 1;
          return liveChecks === 1 && kitchenAuthorityCoversTask(planGrant, scope, task);
        },
        confirm: () => true,
      },
    );
    expect(revoked.authorizationChecks).toBe(2);
    expect(revocationHarness.dispatches.plan).toBe(0);
    expect(revoked.confirmations).toHaveLength(0);

    const guardHarness = kitchenHarness();
    const complexAuthority = classifyKitchenTurnAuthority(scheduleControl);
    const builtComplex = buildKitchenTask(guardHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: guardHarness.context.plan_revision,
      expected_shopping_revision: guardHarness.context.shopping_revision,
      plan_edits: correctScheduleEdits,
    } as never);
    expect(builtComplex.ok).toBe(true);
    if (!builtComplex.ok) return;
    expect(complexAuthority.targets.planSingleMealEligible).toBe(false);
    expect(turnAuthorizesKitchenTask(complexAuthority, builtComplex.task)).toBe(false);
    const guardedComplex = await executeKitchenTask(
      guardHarness.kitchen,
      builtComplex.task,
      undefined,
      undefined,
      () => turnAuthorizesKitchenTask(complexAuthority, builtComplex.task),
    );
    expect(guardedComplex.ok).toBe(false);
    expect(guardHarness.dispatches.plan).toBe(0);

    const falseGuardHarness = kitchenHarness();
    const exactTask = buildKitchenTask(falseGuardHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: falseGuardHarness.context.plan_revision,
      expected_shopping_revision: falseGuardHarness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
    });
    expect(exactTask.ok).toBe(true);
    if (!exactTask.ok) return;
    const falseGuard = await executeKitchenTask(falseGuardHarness.kitchen, exactTask.task, undefined, undefined, () => false);
    const throwGuard = await executeKitchenTask(falseGuardHarness.kitchen, exactTask.task, undefined, undefined, () => { throw new Error('guard failure'); });
    expect(falseGuard.ok).toBe(false);
    expect(throwGuard.ok).toBe(false);
    expect(falseGuardHarness.dispatches.plan).toBe(0);

    const inspectHarness = kitchenHarness();
    const inspected = await runTurn(
      'Read only. Review Friday dinner.',
      inspectHarness,
      [toolRequest('get_kitchen_context'), reply()],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: () => false,
      },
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
