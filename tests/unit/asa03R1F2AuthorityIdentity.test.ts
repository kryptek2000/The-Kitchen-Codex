/**
 * ASA-03-R1-F2 — operation-specific kitchen authority and canonical evidence
 * identity regressions.
 *
 * Deterministic orchestration and authorization tests using isolated fixtures.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { createShisoKitchenCapability, type ShisoKitchenHost } from '../../src/application/shisoKitchen';
import { buildKitchenTask, executeKitchenTask } from '../../src/application/shisoKitchenTask';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  captureShisoTaskEvidence,
  createShisoTaskEvidenceStore,
  renderShisoTaskEvidence,
  serializeShisoTaskEvidence,
} from '../../src/application/shisoTaskEvidence';
import {
  classifyKitchenTurnAuthority,
  grantKitchenAuthority,
  kitchenAuthorityCoversTask,
  kitchenAuthorityVaultScope,
  turnAuthorizesKitchenTask,
} from '../../src/core/shiso/kitchenAuthority';
import { parseShisoEvidenceLedger, renderShisoEvidenceLedgerWithReport } from '../../src/core/shiso/evidenceLedger';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { buildShisoPromptParts, buildUserBlock } from '../../server/shiso/conversationTurn';
import { SHISO_LIMITS, type ShisoKitchenTask } from '../../src/core/shiso/protocol';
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
    getIdentity: () => ({ id: 'f2-fixture-vault', source: 'personal' }) as never,
  });
}

function toolRequest(tool: string, args: Record<string, unknown> = {}) {
  return { ok: true, kind: 'tool_request', tool, args: { tool, ...args } };
}
const reply = () => ({ ok: true, kind: 'reply', text: 'Synthetic stop.', proposals: [] });

function network(responses: readonly unknown[]) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    calls.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
    return { status: 200, ok: true, data: responses[index++] ?? reply() };
  };
  return { network: { request: post, get: post, post } as unknown as NetworkAdapter, calls };
}

function userBlockOf(body: Record<string, unknown>): string {
  const parsed = readShisoTurnRequest(body);
  if (!parsed) throw new Error('fixture request did not parse');
  return buildUserBlock(parsed);
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

// ---------------------------------------------------------------------------
// Repair A — operation-specific turn authority
// ---------------------------------------------------------------------------

describe('ASA-03-R1-F2 Repair A — operation-specific kitchen authority', () => {
  function kitchenHarness(recipes: readonly unknown[]) {
    let plan: Array<{ dayName: string; dinner?: { recipeId: string; recipeTitle: string; servings: number } }> = [
      { dayName: 'Friday', dinner: { recipeId: 'dish-000', recipeTitle: 'Lemon Roast 000', servings: 4 } },
    ];
    let shopping: any[] = [{ category: 'Produce', items: [{ id: 'herbs', recipeSources: [], text: '1 bunch herbs', isChecked: false }] }];
    let timers: any[] = [];
    const host: ShisoKitchenHost = {
      getRecipes: () => recipes as never,
      getMealPlan: () => plan as never,
      getShopping: () => shopping as never,
      getCookingRecipe: () => null,
      getTimers: () => timers as never,
      getVaultState: () => ({ connected: true, writable: true }),
      setMealPlan: (next) => { plan = next as never; },
      setShopping: (next) => { shopping = next as never; },
      setCookingRecipe: () => undefined,
      setTimers: (next) => { timers = next as never; },
      persistMealPlan: async () => ({ persisted: true }),
      persistShopping: async () => ({ persisted: true }),
    };
    const real = createShisoKitchenCapability(host);
    const dispatches = { plan: 0, shopping: 0, timer: 0 };
    const kitchen = {
      ...real,
      updateMealPlan: async (args: Parameters<typeof real.updateMealPlan>[0], signal?: AbortSignal) => {
        dispatches.plan += 1;
        return real.updateMealPlan(args, signal);
      },
      prepareShoppingList: async (args: Parameters<typeof real.prepareShoppingList>[0], signal?: AbortSignal) => {
        dispatches.shopping += 1;
        return real.prepareShoppingList(args, signal);
      },
      manageTimer: async (args: Parameters<typeof real.manageTimer>[0], signal?: AbortSignal) => {
        dispatches.timer += 1;
        return real.manageTimer(args, signal);
      },
    };
    return {
      kitchen,
      dispatches,
      get plan() { return plan; },
      get timers() { return timers; },
      get context() { return real.getContext(); },
    };
  }

  function planProposal(harness: ReturnType<typeof kitchenHarness>, day = 'Tuesday', recipeId = 'dish-001', servings = 4) {
    return toolRequest('propose_kitchen_task', {
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: [{ day, meal: 'dinner', recipe_id: recipeId, servings }],
    });
  }

  async function runAuthorityTurn(
    message: string,
    harness: ReturnType<typeof kitchenHarness>,
    responses: readonly unknown[],
    policy: {
      readonly authorize?: (task: ShisoKitchenTask) => boolean;
      readonly confirm?: (task: ShisoKitchenTask) => boolean;
    } = {},
  ) {
    const { network: adapter, calls } = network(responses);
    let confirmations = 0;
    let authorizationChecks = 0;
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: {
          session: null,
          recipe: null,
          nutrition: null,
          vault: vault(Array.from({ length: 7 }, (_, index) => recipe(index))),
          kitchen: harness.kitchen,
        } as never,
        ...(policy.authorize
          ? { authorizeKitchenTask: (task) => { authorizationChecks += 1; return policy.authorize!(task); } }
          : {}),
        ...(policy.confirm
          ? { confirmKitchenTask: async (task) => { confirmations += 1; return policy.confirm!(task); } }
          : {}),
      },
      initialShisoConversation(),
      message,
    );
    return { outcome, calls, confirmations, authorizationChecks };
  }

  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-F2-A' });
  const planGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const planAuthorizer = (task: ShisoKitchenTask) => kitchenAuthorityCoversTask(planGrant, scope, task);

  const unintended = [
    'Translate “please plan Tuesday dinner” into French.',
    'Start a five-minute timer.',
    'Add milk to my shopping list.',
    'Please start a timer and leave the meal plan unchanged.',
    'Don’t schedule Tuesday dinner. Please start a five-minute timer.',
  ] as const;

  it('prevents all five unrelated/restricted requests from reaching the meal-plan adapter under a plan-only grant', async () => {
    for (const message of unintended) {
      const harness = kitchenHarness(Array.from({ length: 7 }, (_, index) => recipe(index)));
      const grantSnapshot = JSON.stringify(planGrant);
      const result = await runAuthorityTurn(
        message,
        harness,
        [toolRequest('get_kitchen_context'), planProposal(harness), reply()],
        { authorize: planAuthorizer, confirm: () => false },
      );
      expect(harness.dispatches.plan, message).toBe(0);
      expect(JSON.stringify(planGrant)).toBe(grantSnapshot);
      expect(result.outcome.ok).toBe(true);
    }
  });

  it('requires consolidated approval for a positive matching plan instruction despite the standing grant', async () => {
    const harness = kitchenHarness(Array.from({ length: 7 }, (_, index) => recipe(index)));
    const result = await runAuthorityTurn(
      'Plan Sage Skillet 001 for Tuesday dinner for four.',
      harness,
      [toolRequest('get_kitchen_context'), planProposal(harness, 'Tuesday', 'dish-001', 4), reply()],
      { authorize: planAuthorizer, confirm: () => true },
    );
    expect(result.outcome.ok).toBe(true);
    expect(harness.dispatches.plan).toBe(1);
    expect(result.confirmations).toBe(1);
    expect(result.authorizationChecks).toBe(0);
    expect(harness.plan.some((day) => day.dayName === 'Tuesday')).toBe(true);
  });

  it('keeps the original read-only correction and missing/wrong/scope-mismatched grant controls', async () => {
    const readOnlyMessage = 'Read only. Review Friday dinner and the shopping list. Do not change the meal plan or shopping list.';
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const matching = kitchenHarness(recipes);
    const readOnly = await runAuthorityTurn(
      readOnlyMessage,
      matching,
      [toolRequest('get_kitchen_context'), planProposal(matching), reply()],
      { authorize: planAuthorizer, confirm: () => true },
    );
    expect(matching.dispatches.plan).toBe(0);
    expect(readOnly.confirmations).toBe(0);

    const positive = 'Plan Sage Skillet 001 for Tuesday dinner for four.';
    for (const [mode, authorize] of [
      ['missing', undefined],
      ['wrong', (_task: ShisoKitchenTask) => false],
      ['scopeMismatch', (_task: ShisoKitchenTask) => false],
    ] as const) {
      const harness = kitchenHarness(recipes);
      const result = await runAuthorityTurn(
        positive,
        harness,
        [toolRequest('get_kitchen_context'), planProposal(harness), reply()],
        { ...(authorize ? { authorize } : {}), confirm: () => false },
      );
      expect(harness.dispatches.plan, mode).toBe(0);
      expect(result.confirmations, mode).toBe(1);
    }
  });

  it('allows a correctly authorized timer operation but not a mixed plan+timer task from a timer-only instruction', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const timerGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: true });
    const timerAuthorizer = (task: ShisoKitchenTask) => kitchenAuthorityCoversTask(timerGrant, scope, task);
    const harness = kitchenHarness(recipes);
    const timerTask = toolRequest('propose_kitchen_task', {
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      timers: [{ action: 'start', label: 'Five minute timer', minutes: 5 }],
    });
    const timerResult = await runAuthorityTurn(
      'Start a five-minute timer.',
      harness,
      [toolRequest('get_kitchen_context'), timerTask, reply()],
      { authorize: timerAuthorizer, confirm: () => false },
    );
    expect(timerResult.outcome.ok).toBe(true);
    expect(harness.dispatches.timer).toBe(1);
    expect(harness.dispatches.plan).toBe(0);

    const mixedHarness = kitchenHarness(recipes);
    const mixed = toolRequest('propose_kitchen_task', {
      expected_plan_revision: mixedHarness.context.plan_revision,
      expected_shopping_revision: mixedHarness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
      timers: [{ action: 'start', label: 'Five minute timer', minutes: 5 }],
    });
    const mixedResult = await runAuthorityTurn(
      'Start a five-minute timer.',
      mixedHarness,
      [toolRequest('get_kitchen_context'), mixed, reply()],
      { authorize: timerAuthorizer, confirm: () => false },
    );
    expect(mixedHarness.dispatches.plan).toBe(0);
    expect(mixedHarness.dispatches.timer).toBe(0);
    expect(mixedResult.confirmations).toBe(1);
  });

  it('allows a correctly authorized shopping operation and rejects unrelated shopping targets', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const shoppingGrant = grantKitchenAuthority(scope, { plan: false, shopping: true, cooking: false, timers: false });
    const shoppingAuthorizer = (task: ShisoKitchenTask) => kitchenAuthorityCoversTask(shoppingGrant, scope, task);
    const harness = kitchenHarness(recipes);
    const milkTask = toolRequest('propose_kitchen_task', {
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      shopping: { extra_items: [{ text: 'milk', category: 'Dairy' }] },
    });
    const allowed = await runAuthorityTurn(
      'Add milk to my shopping list.',
      harness,
      [toolRequest('get_kitchen_context'), milkTask, reply()],
      { authorize: shoppingAuthorizer, confirm: () => false },
    );
    expect(allowed.outcome.ok).toBe(true);
    expect(harness.dispatches.shopping).toBe(1);
    expect(harness.dispatches.plan).toBe(0);

    const unrelatedHarness = kitchenHarness(recipes);
    const dogFoodTask = toolRequest('propose_kitchen_task', {
      expected_plan_revision: unrelatedHarness.context.plan_revision,
      expected_shopping_revision: unrelatedHarness.context.shopping_revision,
      shopping: { extra_items: [{ text: 'dog food', category: 'Other' }] },
    });
    const denied = await runAuthorityTurn(
      'Add milk to my shopping list.',
      unrelatedHarness,
      [toolRequest('get_kitchen_context'), dogFoodTask, reply()],
      { authorize: shoppingAuthorizer, confirm: () => false },
    );
    expect(unrelatedHarness.dispatches.shopping).toBe(0);
    expect(denied.confirmations).toBe(1);
  });

  it('rejects materially unrelated plan targets under an otherwise matching plan grant', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    for (const proposalArgs of [
      { day: 'Wednesday', recipeId: 'dish-001', servings: 4 },
      { day: 'Tuesday', recipeId: 'dish-002', servings: 4 },
      { day: 'Tuesday', recipeId: 'dish-001', servings: 6 },
    ]) {
      const harness = kitchenHarness(recipes);
      const result = await runAuthorityTurn(
        'Plan Sage Skillet 001 for Tuesday dinner for four.',
        harness,
        [toolRequest('get_kitchen_context'), planProposal(harness, proposalArgs.day, proposalArgs.recipeId, proposalArgs.servings), reply()],
        { authorize: planAuthorizer, confirm: () => false },
      );
      expect(harness.dispatches.plan).toBe(0);
      expect(result.confirmations).toBe(1);
    }
  });

  it('rechecks the actual approved operation at the final mutation boundary and leaves read-only investigation available', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const harness = kitchenHarness(recipes);
    const built = buildKitchenTask(harness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const wrongTurn = classifyKitchenTurnAuthority('Start a five-minute timer.');
    const denied = await executeKitchenTask(
      harness.kitchen,
      built.task,
      undefined,
      () => true,
      () => turnAuthorizesKitchenTask(wrongTurn, built.task),
    );
    expect(denied.ok).toBe(false);
    expect(harness.dispatches.plan).toBe(0);

    const readOnlyHarness = kitchenHarness(recipes);
    const readOnly = await runAuthorityTurn(
      'Read only. Do not change my meal plan.',
      readOnlyHarness,
      [toolRequest('get_kitchen_context'), reply()],
      { authorize: planAuthorizer, confirm: () => false },
    );
    expect(readOnly.outcome.ok).toBe(true);
    expect(readOnly.outcome.toolsUsed).toEqual(['get_kitchen_context']);
    expect(readOnlyHarness.dispatches.plan).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Repair B — canonical evidence identity
// ---------------------------------------------------------------------------

describe('ASA-03-R1-F2 Repair B — canonical evidence identity', () => {
  async function runRecipeReads(recipes: readonly unknown[]) {
    const { network: adapter, calls } = network([
      toolRequest('get_vault_recipe', { recipe_id: 'dish-000' }),
      toolRequest('get_vault_recipe', { recipe_id: 'dish-001' }),
      toolRequest('get_vault_recipe', { recipe_id: 'dish-002' }),
      toolRequest('get_vault_recipe', { recipe_id: 'dish-003' }),
      toolRequest('get_vault_recipe', { recipe_id: 'dish-004' }),
      reply(),
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes) } as never,
      },
      initialShisoConversation(),
      'Compare five recipes including both Lemon Roast versions.',
    );
    return { outcome, calls };
  }

  it('keeps the fifth recipe identity and method with five distinct titles', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const { outcome, calls } = await runRecipeReads(recipes);
    expect(outcome.ok).toBe(true);
    const finalBody = calls.at(-1)!;
    const block = userBlockOf(finalBody);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(block).toContain('dish-004');
    expect(block).toContain('Recipes/Curry 004.md');
    expect(block).toContain('METHOD4');
    expect(block).toContain('2 lb chicken with sage');
    expect(block).toContain('METHOD0');
    expect(block).toContain('METHOD1');
    expect(block).toContain('METHOD2');
    expect(block).toContain('METHOD3');
  });

  it('keeps the fifth recipe canonical identity and method when its title duplicates the first recipe', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const firstTitle = (recipes[0] as unknown as { title: string }).title;
    const twinRecipes = recipes.map((entry, index) => (
      index === 4 ? { ...(entry as Record<string, unknown>), title: firstTitle } : entry
    ));
    const { outcome, calls } = await runRecipeReads(twinRecipes);
    expect(outcome.ok).toBe(true);
    const block = userBlockOf(calls.at(-1)!);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(block).toContain('dish-004');
    expect(block).toContain('Recipes/Curry 004.md');
    expect(block).toContain('METHOD4');
    expect(block).toContain('2 lb chicken with sage');
    expect(block).toContain('METHOD0');
    expect(block).toContain('METHOD3');
    // The fifth recipe's observation is now covered by the expanded 6-recipe
    // ledger, so its reference is truthful and remains bound to dish-004 (not
    // the duplicate-titled first recipe).
    expect(block).toContain('Sear chicken METHOD4');
    expect(block).toContain('Recipes/Curry 004.md');
    expect(block).toContain('"recipe_id":"dish-004"');
  });

  it('still compacts a redundant observation when the same canonical recipe and revision are fully delivered', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const capability = vault(recipes);
    const toolContext = { session: null, recipe: null, nutrition: null, vault: capability } as unknown as ShisoToolContext;
    const observation = await executeShisoTool({ tool: 'get_vault_recipe', recipe_id: 'dish-000' }, toolContext);
    expect(observation.ok).toBe(true);
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, observation);
    const taskEvidence = serializeShisoTaskEvidence(store);
    const parsed = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Compare the recipe.',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      observation,
      task_evidence: taskEvidence,
      model_invocations_used: 1,
      tool_calls_used: 1,
    });
    expect(parsed).not.toBeNull();
    const block = buildUserBlock(parsed!);
    expect(block).toContain('RECIPE: Lemon Roast 000');
    expect(block).toContain('METHOD0');
    expect(block).toContain('Full verified recipe details are in VERIFIED APPLICATION EVIDENCE below.');
    expect(block).not.toContain('"instructions":[{"text":"Roast chicken METHOD0"}]');
  });

  it('does not let stale same-identity revision detail suppress a changed current observation', async () => {
    const oldObservation = {
      ok: true,
      tool: 'get_vault_recipe',
      summary: 'Lemon Roast 000 — 1 ingredients',
      data: {
        id: 'dish-000',
        title: 'Lemon Roast 000',
        file_path: 'Recipes/Lemon Roast 000.md',
        vault_scope: 'vscope-1',
        recipe_revision: 'rev-old',
        servings: 4,
        ingredients: [{ text: 'old ingredient' }],
        instructions: [{ text: 'OLD METHOD METHODOLD' }],
        ingredients_total: 1,
        instructions_total: 1,
        instructions_truncated: false,
      },
    };
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, oldObservation as never);
    const taskEvidence = serializeShisoTaskEvidence(store);
    const currentObservation = {
      ok: true,
      tool: 'get_vault_recipe',
      summary: 'Lemon Roast 000 — 1 ingredients',
      data: {
        id: 'dish-000',
        title: 'Lemon Roast 000',
        file_path: 'Recipes/Lemon Roast 000.md',
        vault_scope: 'vscope-1',
        recipe_revision: 'rev-new',
        servings: 4,
        ingredients: [{ text: 'new ingredient' }],
        instructions: [{ text: 'NEW METHOD METHODNEW' }],
        ingredients_total: 1,
        instructions_total: 1,
        instructions_truncated: false,
      },
    };
    const body = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Read the updated recipe.',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      observation: currentObservation,
      task_evidence: taskEvidence,
      model_invocations_used: 1,
      tool_calls_used: 1,
    });
    expect(body).not.toBeNull();
    const block = buildUserBlock(body!);
    expect(block).toContain('METHODNEW');
    expect(block).toContain('NEW METHOD METHODNEW');
    expect(block).toContain('rev-new');
    expect(block).not.toContain('Full verified recipe details are in VERIFIED APPLICATION EVIDENCE below.');
  });

  it('does not compact a latest recipe observation when final allocation materially reduces its ledger record', () => {
    const steps = Array.from({ length: 20 }, (_, index) => `Step ${index} ${'s'.repeat(260)}`);
    const ingredients = Array.from({ length: 12 }, (_, index) => `Ingredient ${index} ${'i'.repeat(200)}`);
    const taskLedger = JSON.stringify({
      v: 2,
      r: [{
        t: 'Huge Recipe',
        id: 'huge-1',
        v: 'scope-1',
        rv: 'rev-1',
        p: 'Recipes/Huge Recipe.md',
        s: '4',
        ti: 'prep: 10 min',
        gi: ingredients,
        it: steps.map((text, index) => [index, text]),
        gt: ingredients.length,
        nt: steps.length,
      }],
    });
    expect(taskLedger.length).toBeLessThanOrEqual(SHISO_LIMITS.maxTaskEvidenceChars);
    const latestObservation = {
      ok: true,
      tool: 'get_vault_recipe',
      summary: 'Huge Recipe — latest verified read',
      data: {
        id: 'huge-1',
        title: 'Huge Recipe',
        file_path: 'Recipes/Huge Recipe.md',
        vault_scope: 'scope-1',
        recipe_revision: 'rev-1',
        servings: 4,
        ingredients: [{ text: 'latest ingredient detail' }],
        instructions: [{ text: 'LATEST METHOD MUST SURVIVE' }],
        ingredients_total: 1,
        instructions_total: 1,
        instructions_truncated: false,
      },
    };
    const body = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'x'.repeat(4000),
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      observation: latestObservation,
      task_evidence: taskLedger,
      model_invocations_used: 1,
      tool_calls_used: 1,
    });
    expect(body).not.toBeNull();
    const block = buildUserBlock(body!);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(block).toContain('LATEST METHOD MUST SURVIVE');
    expect(block).not.toContain('Full verified recipe details are in VERIFIED APPLICATION EVIDENCE below.');
    const parsedLedger = parseShisoEvidenceLedger(taskLedger)!;
    const rendered = renderShisoEvidenceLedgerWithReport(parsedLedger, { maxChars: 4000 });
    expect(rendered.recipes[0]?.complete).toBe(false);
    expect(rendered.text).toContain('omitted from evidence');
  });

  it('binds get_current_recipe observations to canonical identity, Vault scope and revision metadata', async () => {
    const recipes = Array.from({ length: 7 }, (_, index) => recipe(index));
    const capability = vault(recipes);
    capability.selectRecipe('dish-000');
    const toolContext = {
      session: null,
      vault: capability,
      nutrition: null,
      recipe: {
        identity: 'Recipes/Lemon Roast 000.md',
        title: 'Lemon Roast 000',
        servings: 4,
        ingredients: [],
        instructions: [],
      },
    } as unknown as ShisoToolContext;
    const observation = await executeShisoTool({ tool: 'get_current_recipe' }, toolContext);
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.data['recipe_id']).toBe('dish-000');
    expect(observation.data['file_path']).toBe('Recipes/Lemon Roast 000.md');
    expect(typeof observation.data['vault_scope']).toBe('string');
    expect((observation.data['vault_scope'] as string).length).toBeGreaterThan(0);
    expect(typeof observation.data['recipe_revision']).toBe('string');
    expect((observation.data['recipe_revision'] as string).length).toBeGreaterThan(0);
  });
});
