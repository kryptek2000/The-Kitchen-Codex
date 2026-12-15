/**
 * ASA-03-R1-F3 — conservative kitchen target fidelity regressions.
 *
 * Deterministic orchestration tests with recording adapters. Every mutation
 * adapter counts actual dispatch attempts even though it refuses persistence.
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
  turnForbidsKitchenTask,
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
    getIdentity: () => ({ id: 'f3-fixture-vault', source: 'personal' }) as never,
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

describe('ASA-03-R1-F3 — conservative kitchen mutation targets', () => {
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
    const dispatches = { plan: 0, shopping: 0, timer: 0, cooking: 0 };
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
      startCooking: async (args: Parameters<typeof real.startCooking>[0]) => {
        dispatches.cooking += 1;
        calls.push({ op: 'cooking', args });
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

  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-F3-A' });
  const planGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const shoppingGrant = grantKitchenAuthority(scope, { plan: false, shopping: true, cooking: false, timers: false });
  const timerGrant = grantKitchenAuthority(scope, { plan: false, shopping: false, cooking: false, timers: true });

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

  function planFields(day: string, meal: string, recipeId: string, servings = 4) {
    return { plan_edits: [{ day, meal, recipe_id: recipeId, servings }] };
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
      readonly confirm?: (task: ShisoKitchenTask) => boolean;
    } = {},
  ) {
    const { network: adapter } = network(responses);
    const confirmations: ShisoKitchenTask[] = [];
    let authorizationChecks = 0;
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
          ? { confirmKitchenTask: async (task: ShisoKitchenTask) => { confirmations.push(task); return policy.confirm!(task); } }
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

  it('stops all four blocking F2 mismatches with zero dispatches and exact-task confirmation fallback', async () => {
    const cases = [
      {
        name: 'extra-slot',
        message: 'Plan Sage Skillet 001 for Tuesday dinner for four.',
        grant: planGrant,
        fields: planFields('Tuesday', 'lunch', 'dish-001', 4),
        operation: 'plan',
      },
      {
        name: 'extra-named',
        message: 'Plan “Sage Skillet 001” for Tuesday dinner for four.',
        grant: planGrant,
        fields: planFields('Tuesday', 'dinner', 'dish-002', 4),
        operation: 'plan',
      },
      {
        name: 'extra-itemOverlap',
        message: 'Add milk to my shopping list.',
        grant: shoppingGrant,
        fields: shoppingFields('milk chocolate'),
        operation: 'shopping',
      },
      {
        name: 'extra-specified',
        message: 'Add oat milk to my shopping list.',
        grant: shoppingGrant,
        fields: shoppingFields('milk'),
        operation: 'shopping',
      },
    ] as const;

    for (const entry of cases) {
      const harness = kitchenHarness();
      const grantSnapshot = JSON.stringify(entry.grant);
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
      expect(harness.dispatches[entry.operation as keyof typeof harness.dispatches], entry.name).toBe(0);
      expect(result.confirmations, entry.name).toHaveLength(1);
      expect(result.outcome.message, entry.name).toContain('did not approve');
      expect(JSON.stringify(entry.grant), entry.name).toBe(grantSnapshot);
    }
  });

  it('keeps the matching plan, quoted plan, shopping and timer controls automatic without confirmation', async () => {
    for (const message of [
      'Plan Sage Skillet 001 for Tuesday dinner for four.',
      'Plan “Sage Skillet 001” for Tuesday dinner for four.',
    ]) {
      const harness = kitchenHarness();
      const result = await runTurn(
        message,
        harness,
        [
          toolRequest('get_kitchen_context'),
          proposalRequest(harness, planFields('Tuesday', 'dinner', 'dish-001', 4)),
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

    for (const item of ['milk', 'oat milk']) {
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
  });

  it('distinguishes meal slots, preserved quoted recipe targets and quoted/translated instructions', async () => {
    const lunchMismatch = kitchenHarness();
    const mismatchResult = await runTurn(
      'Plan Sage Skillet 001 for Tuesday dinner for four.',
      lunchMismatch,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(lunchMismatch, planFields('Tuesday', 'lunch', 'dish-001', 4)),
        reply(),
      ],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(lunchMismatch.dispatches.plan).toBe(0);
    expect(mismatchResult.confirmations).toHaveLength(1);

    const lunchPositive = kitchenHarness();
    const lunchResult = await runTurn(
      'Plan Sage Skillet 001 for Tuesday lunch for four.',
      lunchPositive,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(lunchPositive, planFields('Tuesday', 'lunch', 'dish-001', 4)),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: () => { throw new Error('standing match must not request confirmation'); },
      },
    );
    expect(lunchPositive.dispatches.plan).toBe(1);
    expect(lunchResult.confirmations).toHaveLength(0);

    const translated = kitchenHarness();
    const translatedResult = await runTurn(
      'Translate “Plan Sage Skillet 001 for Tuesday dinner for four.” into French.',
      translated,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(translated, planFields('Tuesday', 'dinner', 'dish-001', 4)),
        reply(),
      ],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(translated.dispatches.plan).toBe(0);
    expect(translatedResult.confirmations).toHaveLength(1);

    for (const quotedMessage of [
      'Plan “Sage Skillet 001” for Tuesday dinner for four.',
      'Plan "Sage Skillet 001" for Tuesday dinner for four.',
      "Plan 'Sage Skillet 001' for Tuesday dinner for four.",
    ]) {
      const quoted = classifyKitchenTurnAuthority(quotedMessage);
      expect(quoted.targets.recipe, quotedMessage).toBe('sage skillet 001');
      expect(quoted.targets.meals, quotedMessage).toEqual(['dinner']);
      expect(quoted.targets.recipeTargetUnresolved, quotedMessage).toBe(false);
    }
  });

  it('requires confirmation when an indicated plan recipe target is unresolved or ambiguous', async () => {
    const vague = kitchenHarness();
    const vagueAuthority = classifyKitchenTurnAuthority('Plan something for Tuesday dinner for four.');
    expect(vagueAuthority.targets.recipeTargetUnresolved).toBe(true);
    const vagueResult = await runTurn(
      'Plan something for Tuesday dinner for four.',
      vague,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(vague, planFields('Tuesday', 'dinner', 'dish-001', 4)),
        reply(),
      ],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(vague.dispatches.plan).toBe(0);
    expect(vagueResult.confirmations).toHaveLength(1);
    expect(vagueResult.authorizationChecks).toBe(0);

    const ambiguousMessage = 'Plan “Sage Skillet 001” with “Merlot Braise 002” for Tuesday dinner for four.';
    const ambiguous = kitchenHarness();
    const ambiguousAuthority = classifyKitchenTurnAuthority(ambiguousMessage);
    expect(ambiguousAuthority.targets.recipeTargetUnresolved).toBe(true);
    const ambiguousResult = await runTurn(
      ambiguousMessage,
      ambiguous,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(ambiguous, planFields('Tuesday', 'dinner', 'dish-001', 4)),
        reply(),
      ],
      { authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task), confirm: () => false },
    );
    expect(ambiguous.dispatches.plan).toBe(0);
    expect(ambiguousResult.confirmations).toHaveLength(1);
  });

  it('uses conservative shopping equality and preserves explicit quantity and unit restrictions', async () => {
    const quantityPositive = kitchenHarness();
    const positiveResult = await runTurn(
      'Add 2 cups oat milk to my shopping list.',
      quantityPositive,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(quantityPositive, shoppingFields('2 cups oat milk')),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(shoppingGrant, scope, task),
        confirm: () => { throw new Error('standing match must not request confirmation'); },
      },
    );
    expect(quantityPositive.dispatches.shopping).toBe(1);
    expect(positiveResult.confirmations).toHaveLength(0);

    for (const proposed of ['oat milk', '2 cups milk', '1 cup oat milk', '2 cups oat']) {
      const harness = kitchenHarness();
      const result = await runTurn(
        'Add 2 cups oat milk to my shopping list.',
        harness,
        [toolRequest('get_kitchen_context'), proposalRequest(harness, shoppingFields(proposed)), reply()],
        { authorize: (task) => kitchenAuthorityCoversTask(shoppingGrant, scope, task), confirm: () => false },
      );
      expect(harness.dispatches.shopping, proposed).toBe(0);
      expect(result.confirmations, proposed).toHaveLength(1);
    }
  });

  it('retains the final mutation recheck, exact-task confirmation binding, revocation and explicit prohibitions', async () => {
    const planHarness = kitchenHarness();
    const lunchTask = buildKitchenTask(planHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: planHarness.context.plan_revision,
      expected_shopping_revision: planHarness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'lunch', recipe_id: 'dish-001', servings: 4 }],
    });
    expect(lunchTask.ok).toBe(true);
    if (!lunchTask.ok) return;
    const dinnerAuthority = classifyKitchenTurnAuthority('Plan Sage Skillet 001 for Tuesday dinner for four.');
    expect(turnAuthorizesKitchenTask(dinnerAuthority, lunchTask.task)).toBe(false);
    const blockedPlan = await executeKitchenTask(
      planHarness.kitchen,
      lunchTask.task,
      undefined,
      undefined,
      () => turnAuthorizesKitchenTask(dinnerAuthority, lunchTask.task),
    );
    expect(blockedPlan.ok).toBe(false);
    expect(planHarness.dispatches.plan).toBe(0);

    const shoppingHarness = kitchenHarness();
    const chocolateTask = buildKitchenTask(shoppingHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: shoppingHarness.context.plan_revision,
      expected_shopping_revision: shoppingHarness.context.shopping_revision,
      shopping: { extra_items: [{ text: 'milk chocolate', category: 'Other' }] },
    });
    expect(chocolateTask.ok).toBe(true);
    if (!chocolateTask.ok) return;
    const milkAuthority = classifyKitchenTurnAuthority('Add milk to my shopping list.');
    expect(turnAuthorizesKitchenTask(milkAuthority, chocolateTask.task)).toBe(false);
    const blockedShopping = await executeKitchenTask(
      shoppingHarness.kitchen,
      chocolateTask.task,
      undefined,
      undefined,
      () => turnAuthorizesKitchenTask(milkAuthority, chocolateTask.task),
    );
    expect(blockedShopping.ok).toBe(false);
    expect(shoppingHarness.dispatches.shopping).toBe(0);

    // An unclear objective uses one consolidated exact-task confirmation. The
    // first approval authorizes only Tuesday; the later Monday proposal must ask
    // again and a denial stops it without dispatch.
    const confirmationHarness = kitchenHarness();
    const confirmationResult = await runTurn(
      'What do you suggest for Tuesday?',
      confirmationHarness,
      [
        proposalRequest(confirmationHarness, planFields('Tuesday', 'dinner', 'dish-001', 4)),
        proposalRequest(confirmationHarness, planFields('Monday', 'dinner', 'dish-002', 4)),
        reply(),
      ],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: (task) => task.plan_edits[0]?.day === 'Tuesday' && task.plan_edits.length === 1,
      },
    );
    expect(confirmationResult.confirmations).toHaveLength(2);
    expect(confirmationResult.confirmations[0]?.plan_edits[0]?.day).toBe('Tuesday');
    expect(confirmationResult.confirmations[1]?.plan_edits[0]?.day).toBe('Monday');
    expect(confirmationHarness.dispatches.plan).toBe(1);
    expect(confirmationHarness.calls).toHaveLength(1);
    expect(confirmationHarness.calls[0]?.op).toBe('plan');

    const revocationHarness = kitchenHarness();
    let liveChecks = 0;
    const revoked = await runTurn(
      'Plan Sage Skillet 001 for Tuesday dinner for four.',
      revocationHarness,
      [
        toolRequest('get_kitchen_context'),
        proposalRequest(revocationHarness, planFields('Tuesday', 'dinner', 'dish-001', 4)),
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

    const prohibitedHarness = kitchenHarness();
    const prohibitedAuthority = classifyKitchenTurnAuthority('Plan Sage Skillet 001 for Tuesday dinner for four. Do not change my meal plan.');
    const prohibitedProposal = buildKitchenTask(prohibitedHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: prohibitedHarness.context.plan_revision,
      expected_shopping_revision: prohibitedHarness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
    });
    expect(prohibitedProposal.ok).toBe(true);
    if (!prohibitedProposal.ok) return;
    expect(turnForbidsKitchenTask(prohibitedAuthority, prohibitedProposal.task)).toBe(true);
    const prohibited = await runTurn(
      'Plan Sage Skillet 001 for Tuesday dinner for four. Do not change my meal plan.',
      prohibitedHarness,
      [toolRequest('get_kitchen_context'), proposalRequest(prohibitedHarness, planFields('Tuesday', 'dinner', 'dish-001', 4)), reply()],
      {
        authorize: (task) => kitchenAuthorityCoversTask(planGrant, scope, task),
        confirm: () => true,
      },
    );
    expect(prohibitedHarness.dispatches.plan).toBe(0);
    expect(prohibited.confirmations).toHaveLength(0);
  });
});
