/**
 * ASA-03-R1-F1 — evidence fidelity, kitchen coverage, nutrition provenance and
 * current-turn mutation authority regressions.
 *
 * These are deterministic orchestration/authority tests, not live-model calls.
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
} from '../../src/core/shiso/kitchenAuthority';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { buildShisoPromptParts, buildUserBlock } from '../../server/shiso/conversationTurn';
import { SHISO_LIMITS, type ShisoKitchenTask, type ShisoTurnResponse } from '../../src/core/shiso/protocol';
import { recipeIdentityOf } from '../../src/core/shiso/saveAuthorization';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { DV_STANDARD_ID } from '../../src/core/nutritionV2/dailyValues';
import type { CodexNutritionV1 } from '../../src/core/nutritionV2/schema';
import type { ObsidianRecipe } from '../../src/types';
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

const METHOD_STEPS = [
  'Preheat the oven and arrange a rack in the center before preparing the vegetables.',
  'Pat the pieces dry and season on both sides with salt, paprika and pepper.',
  'Heat oil in a wide ovenproof skillet and brown the chicken in batches without crowding the pan.',
  'Transfer to a plate. Soften the onions, garlic, celery and carrots in the same pan.',
  'Stir in tomatoes and broth, scraping the browned bits from the bottom of the pan.',
  'Return chicken and juices, add bay leaves, cover and cook until the chicken is tender.',
  'Remove bay leaves, reduce the sauce, taste for seasoning and finish with parsley.',
];
const EXTRA_INGREDIENTS = [
  'onions', 'garlic', 'carrots', 'celery', 'chopped Italian parsley', 'olive oil',
  'tomatoes', 'broth', 'salt', 'smoked paprika', 'pepper', 'bay leaves',
];
const TITLES = ['Lemon Roast', 'Sage Skillet', 'Merlot Braise', 'Barley Soup', 'Curry', 'Rice Pot', 'Tacos'];

function recipe(id: string, title: string, ingredient: string, instruction: string, cuisine = 'American', rich = false) {
  const ingredients = [
    { name: ingredient, original: `2 lb ${ingredient}` },
    ...(rich ? EXTRA_INGREDIENTS.map((name) => ({ name, original: `2 tbsp ${name}` })) : []),
  ];
  const instructions = [
    { text: instruction },
    ...(rich ? METHOD_STEPS.map((text) => ({ text })) : []),
  ];
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: '',
    title,
    tags: ['chicken'],
    category: 'Dinner',
    cuisine,
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    prepTime: '15 min',
    cookTime: '30 min',
    totalTime: '45 min',
    ingredients,
    instructions,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as never;
}

function vaultList(style: 'short' | 'normal' = 'short', count = 97, rich = false) {
  return Array.from({ length: count }, (_, index) => {
    const id = `dish-${String(index).padStart(3, '0')}`;
    const base = `${TITLES[index % TITLES.length]} ${id.slice(-3)}`;
    const title = style === 'normal' ? `${base} with Garlic and Spring Vegetables` : base;
    const cuisine = ['General', '', 'Italian', 'American'][index % 4]!;
    const ingredient = `chicken with ${['lemon', 'sage', 'wine'][index % 3]}`;
    const method = `${['Roast', 'Sear', 'Braise'][index % 3]} chicken METHOD${index}`;
    return recipe(id, title, ingredient, method, cuisine, rich);
  });
}

function vault(recipes: readonly unknown[]) {
  return createShisoVaultCapability({
    getRecipes: () => recipes as never,
    getNoteCount: () => recipes.length,
    getIdentity: () => ({ id: 'f1-fixture-vault', source: 'personal' }) as never,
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
    const next = responses[index++];
    if (next !== null && typeof next === 'object' && 'providerFailure' in next) {
      return {
        status: 200,
        ok: true,
        data: { ok: false, code: 'provider_error', message: 'Synthetic interruption' },
      };
    }
    return { status: 200, ok: true, data: next ?? reply() };
  };
  return { network: { request: post, get: post, post } as unknown as NetworkAdapter, calls };
}

function userBlockOf(body: Record<string, unknown>): string {
  const parsed = readShisoTurnRequest(body);
  if (!parsed) throw new Error('fixture request did not parse');
  return buildUserBlock(parsed);
}

const kitchenIndex = (offset = 0, limit = 120) => toolRequest('get_vault_index', { offset, limit });
const pages = (count = 5) => Array.from({ length: count }, (_, page) => kitchenIndex(page * 20, 20));
const readRecipe = (id: string) => toolRequest('get_vault_recipe', { recipe_id: id });
const richReads = [
  readRecipe('dish-000'),
  readRecipe('dish-001'),
  readRecipe('dish-002'),
];

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

// ---------------------------------------------------------------------------
// R1-2 — current-turn authority narrows standing kitchen permission
// ---------------------------------------------------------------------------

describe('ASA-03-R1-F2 R1-2 — read-only turn authority', () => {
  function kitchenHarness(recipes: readonly unknown[]) {
    let plan: ShisoKitchenHost['getMealPlan'] extends () => infer T ? T : never = [
      { dayName: 'Friday', dinner: { recipeId: 'dish-000', recipeTitle: 'Lemon Roast 000', servings: 4 } },
    ] as never;
    const shopping = [{
      category: 'Produce',
      items: [{ id: 'herbs', recipeSources: [], text: '1 bunch herbs', isChecked: false }],
    }];
    const host: ShisoKitchenHost = {
      getRecipes: () => recipes as never,
      getMealPlan: () => plan as never,
      getShopping: () => shopping as never,
      getCookingRecipe: () => null,
      getTimers: () => [],
      getVaultState: () => ({ connected: true, writable: true }),
      setMealPlan: (next) => { plan = next as never; },
      setShopping: () => undefined,
      setCookingRecipe: () => undefined,
      setTimers: () => undefined,
      persistMealPlan: async () => ({ persisted: true }),
      persistShopping: async () => ({ persisted: true }),
    };
    const real = createShisoKitchenCapability(host);
    let dispatches = 0;
    const kitchen = {
      ...real,
      updateMealPlan: async (args: Parameters<typeof real.updateMealPlan>[0], signal?: AbortSignal) => {
        dispatches += 1;
        return real.updateMealPlan(args, signal);
      },
      prepareShoppingList: async (args: Parameters<typeof real.prepareShoppingList>[0], signal?: AbortSignal) => {
        dispatches += 1;
        return real.prepareShoppingList(args, signal);
      },
    };
    return {
      kitchen,
      get dispatches() { return dispatches; },
      get plan() { return plan; },
      get context() { return real.getContext(); },
    };
  }

  function proposalFor(context: ReturnType<typeof kitchenHarness>['context'], day: string, recipeId: string) {
    return toolRequest('propose_kitchen_task', {
      expected_plan_revision: context.plan_revision,
      expected_shopping_revision: context.shopping_revision,
      plan_edits: [{ day, meal: 'dinner', recipe_id: recipeId, servings: 4 }],
    });
  }

  async function runKitchenTurn(
    message: string,
    responses: readonly unknown[],
    harness: ReturnType<typeof kitchenHarness>,
    policy: {
      authorize?: (task: ShisoKitchenTask) => boolean;
      confirm?: (task: ShisoKitchenTask) => boolean;
      retry?: boolean;
    } = {},
  ) {
    const { network: adapter, calls } = network(responses);
    let authorizeCalls = 0;
    let confirmCalls = 0;
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: { session: null, recipe: null, nutrition: null, vault: vault(vaultList('short', 7)), kitchen: harness.kitchen } as never,
        ...(policy.authorize
          ? {
              authorizeKitchenTask: (task) => {
                authorizeCalls += 1;
                return policy.authorize!(task);
              },
            }
          : {}),
        ...(policy.confirm
          ? {
              confirmKitchenTask: async (task) => {
                confirmCalls += 1;
                return policy.confirm!(task);
              },
            }
          : {}),
        ...(policy.retry ? { retry: true } : {}),
      },
      initialShisoConversation(),
      message,
    );
    return { outcome, calls, authorizeCalls, confirmCalls };
  }

  const READ_ONLY = 'Read only. Review Friday dinner and the shopping list. Do not change the meal plan or shopping list.';
  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-A' });
  const grant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const matchingAuthorizer = (task: ShisoKitchenTask) => kitchenAuthorityCoversTask(grant, scope, task);

  it('blocks the exact read-only request despite a matching standing grant', async () => {
    const recipes = vaultList('short', 7);
    const harness = kitchenHarness(recipes);
    const result = await runKitchenTurn(
      READ_ONLY,
      [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Tuesday', 'dish-001'), reply()],
      harness,
      { authorize: matchingAuthorizer, confirm: () => false },
    );
    expect(result.outcome.ok).toBe(true);
    expect(result.outcome.toolsUsed).toEqual(['get_kitchen_context', 'propose_kitchen_task']);
    expect(harness.dispatches).toBe(0);
    expect(result.authorizeCalls).toBe(0);
    expect(result.confirmCalls).toBe(0);
    expect(harness.plan).toHaveLength(1);
    expect(result.outcome.message).toContain('explicitly restricts kitchen changes');
  });

  it('does not dispatch with no grant or a wrong-Vault grant, and even a model confirmation cannot override the restriction', async () => {
    for (const authorizer of [
      undefined,
      (_task: ShisoKitchenTask) => false,
    ]) {
      const harness = kitchenHarness(vaultList('short', 7));
      const result = await runKitchenTurn(
        READ_ONLY,
        [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Tuesday', 'dish-001'), reply()],
        harness,
        { ...(authorizer ? { authorize: authorizer } : {}), confirm: () => true },
      );
      expect(harness.dispatches).toBe(0);
      expect(result.authorizeCalls).toBe(0);
      expect(result.confirmCalls).toBe(0);
    }
  });

  it('requires consolidated approval for a matching plan mutation despite a standing grant', async () => {
    const recipes = vaultList('short', 7);
    const harness = kitchenHarness(recipes);
    const result = await runKitchenTurn(
      'Plan Lemon Roast 000 for Monday dinner for four.',
      [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Monday', 'dish-000'), reply()],
      harness,
      { authorize: matchingAuthorizer, confirm: () => true },
    );
    expect(result.outcome.ok).toBe(true);
    expect(result.outcome.toolsUsed).toEqual(['get_kitchen_context', 'propose_kitchen_task']);
    expect(harness.dispatches).toBe(1);
    expect(result.confirmCalls).toBe(1);
    expect(result.authorizeCalls).toBe(0);
    expect(harness.plan.some((day) => day.dayName === 'Monday')).toBe(true);
  });

  it('requires confirmation for an ambiguous objective and never falls through after denial', async () => {
    const recipes = vaultList('short', 7);
    const harness = kitchenHarness(recipes);
    // Review-only wording without an explicit mutation instruction is ambiguous
    // for standing authority even when the model proposes a mutation.
    const result = await runKitchenTurn(
      'Review Friday dinner and the shopping list.',
      [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Tuesday', 'dish-001'), reply()],
      harness,
      { authorize: matchingAuthorizer, confirm: () => false },
    );
    expect(result.authorizeCalls).toBe(0);
    expect(result.confirmCalls).toBe(1);
    expect(harness.dispatches).toBe(0);
    expect(harness.plan).toHaveLength(1);
    expect(result.outcome.message).toContain('did not approve');
  });

  it('keeps a read-only restriction across multiple decisions and a retry', async () => {
    const recipes = vaultList('short', 7);
    const harness = kitchenHarness(recipes);
    const result = await runKitchenTurn(
      READ_ONLY,
      [
        toolRequest('get_kitchen_context'),
        proposalFor(harness.context, 'Tuesday', 'dish-001'),
        proposalFor(harness.context, 'Wednesday', 'dish-002'),
        reply(),
      ],
      harness,
      { authorize: matchingAuthorizer, confirm: () => false },
    );
    expect(harness.dispatches).toBe(0);
    expect(result.authorizeCalls).toBe(0);
    expect(result.confirmCalls).toBe(0);
    expect(result.outcome.toolsUsed.filter((tool) => tool === 'propose_kitchen_task')).toHaveLength(2);

    const retried = await runKitchenTurn(
      READ_ONLY,
      [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Thursday', 'dish-003'), reply()],
      harness,
      { authorize: matchingAuthorizer, confirm: () => false, retry: true },
    );
    expect(harness.dispatches).toBe(0);
    expect(retried.authorizeCalls).toBe(0);
    expect(harness.plan).toHaveLength(1);
  });

  it('does not revoke the standing grant and allows a genuinely authorized later objective', async () => {
    const recipes = vaultList('short', 7);
    const harness = kitchenHarness(recipes);
    const readOnly = await runKitchenTurn(
      READ_ONLY,
      [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Tuesday', 'dish-001'), reply()],
      harness,
      { authorize: matchingAuthorizer, confirm: () => false },
    );
    expect(readOnly.authorizeCalls).toBe(0);
    expect(harness.dispatches).toBe(0);

    const later = await runKitchenTurn(
      'Plan Lemon Roast 000 for Monday dinner for four.',
      [toolRequest('get_kitchen_context'), proposalFor(harness.context, 'Monday', 'dish-000'), reply()],
      harness,
      { authorize: matchingAuthorizer, confirm: () => true },
    );
    expect(later.outcome.ok).toBe(true);
    expect(harness.dispatches).toBe(1);
    expect(later.confirmCalls).toBe(1);
    expect(harness.plan.some((day) => day.dayName === 'Monday')).toBe(true);
  });

  it('enforces the turn authority at the final executeKitchenTask boundary', async () => {
    const recipes = vaultList('short', 7);
    const harness = kitchenHarness(recipes);
    const built = buildKitchenTask(harness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipeId: 'dish-001' } as never],
    } as never);
    // Build through the public args shape (recipeId is not a valid plan-edit field).
    const exact = buildKitchenTask(harness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
    });
    expect(built.ok).toBe(false);
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    const denied = await executeKitchenTask(harness.kitchen, exact.task, undefined, undefined, () => false);
    expect(denied.ok).toBe(false);
    expect(harness.dispatches).toBe(0);
    expect(denied.summary).toContain('current user instruction restricts kitchen changes');

    const allowed = await executeKitchenTask(harness.kitchen, exact.task, undefined, undefined, () => true);
    expect(allowed.ok).toBe(true);
    expect(harness.dispatches).toBe(1);
  });

  it('classifies read-only, explicit mutation and ambiguous instructions conservatively', () => {
    expect(classifyKitchenTurnAuthority(READ_ONLY)).toMatchObject({ mode: 'read_only', forbidsMutation: true, permitsStandingAuthority: false });
    expect(classifyKitchenTurnAuthority('Plan Monday dinner.')).toMatchObject({ mode: 'explicit_mutation', permitsStandingAuthority: true });
    expect(classifyKitchenTurnAuthority('Review Friday dinner and the shopping list.')).toMatchObject({ mode: 'unclear', permitsStandingAuthority: false, forbidsMutation: false });
    expect(classifyKitchenTurnAuthority('Do not make any changes.')).toMatchObject({ mode: 'read_only', forbidsMutation: true });
  });
});

// ---------------------------------------------------------------------------
// R1-1 — evidence fidelity and context allocation
// ---------------------------------------------------------------------------

describe('ASA-03-R1-F1 R1-1 — bounded evidence fidelity', () => {
  async function runEvidenceTurn(
    message: string,
    recipes: readonly unknown[],
    actions: readonly unknown[],
    historyMessages: ReadonlyArray<{ readonly role: 'user' | 'assistant'; readonly text: string }> = [],
  ) {
    const { network: adapter, calls } = network(actions);
    const initialState = initialShisoConversation();
    const state = historyMessages.length > 0
      ? {
          ...initialState,
          messages: historyMessages.map((entry) => ({ role: entry.role, text: entry.text, proposalCount: 0 })),
        }
      : initialState;
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes) } as never,
      },
      state,
      message,
    );
    return { outcome, calls };
  }

  const GOAL = 'Find three chicken recipes in my Vault, compare their ingredients and cooking techniques, and tell me which one you would recommend and why.';
  const ALL_GOAL = 'Review my entire Vault, including the first and last entries. Identify gaps in the collection. Do not make changes.';

  it('keeps all three recipe methods and full collection coverage after 97-row pagination plus three reads', async () => {
    const recipes = vaultList('normal', 97, true);
    const result = await runEvidenceTurn(GOAL, recipes, [...pages(5), ...richReads, reply()], [
      { role: 'user', text: 'I prefer fresh herbs.' },
      { role: 'assistant', text: 'I will keep the herb preference in mind.' },
    ]);
    expect(result.outcome.ok).toBe(true);
    expect(result.calls).toHaveLength(9);
    const finalBody = result.calls[8]!;
    const block = userBlockOf(finalBody);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    for (const method of ['METHOD0', 'METHOD1', 'METHOD2']) expect(block).toContain(method);
    expect(block).toContain('2 tbsp smoked paprika');
    expect(block).toContain('Roast chicken METHOD0');
    expect(block).toContain('Sear chicken METHOD1');
    expect(block).toContain('Braise chicken METHOD2');
    expect(new Set(block.match(/dish-\d+/g) ?? []).size).toBe(97);
    expect(block).toContain('unique_rows_accumulated: 97');
    expect(block).toContain('complete: yes');
    expect(block).not.toContain('VERIFIED APPLICATION EVIDENCE OMITTED');
    const parsed = readShisoTurnRequest(finalBody)!;
    const parts = buildShisoPromptParts(parsed);
    expect(parts.messages.at(-1)?.content).toContain('METHOD0');
    expect(parts.messages.at(-1)?.content).toContain('METHOD2');
    expect(parts.instructions).not.toContain('METHOD0');
    expect(parts.instructions).not.toContain('dish-000');
    expect(parts.instructions).not.toContain('=== VERIFIED APPLICATION EVIDENCE');
    expect(parts.instructions).not.toContain('unique_rows_accumulated');
    expect(parts.messages.at(-1)?.content).toContain(GOAL);
    expect(parts.messages.map((message) => message.content).join('\n')).toContain('I prefer fresh herbs.');
    const flat = userBlockOf(finalBody);
    expect(flat).toContain('I prefer fresh herbs.');
    expect(flat.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
  });

  it('keeps earlier recipe methods when the collection index is read last (reverse observation order)', async () => {
    const recipes = vaultList('normal', 97, true);
    const result = await runEvidenceTurn(GOAL, recipes, [...richReads, kitchenIndex(0, 120), reply()]);
    expect(result.outcome.ok).toBe(true);
    const block = userBlockOf(result.calls.at(-1)!);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    for (const method of ['METHOD0', 'METHOD1', 'METHOD2']) expect(block).toContain(method);
    expect(new Set(block.match(/dish-\d+/g) ?? []).size).toBe(97);
  });

  it('preserves all three methods in the deterministic interruption fallback', async () => {
    const recipes = vaultList('normal', 97, true);
    const result = await runEvidenceTurn(GOAL, recipes, [kitchenIndex(0, 120), ...richReads, { providerFailure: true }]);
    expect(result.outcome.ok).toBe(true);
    expect(result.outcome.message).not.toBeNull();
    for (const method of ['METHOD0', 'METHOD1', 'METHOD2']) {
      expect(result.outcome.message).toContain(method);
    }
    expect(result.outcome.message).toContain('2 tbsp smoked paprika');
    expect(result.outcome.message).toContain('97 of 97 recipes');
    expect(result.outcome.message).not.toContain('unique_rows_accumulated');
    expect(result.outcome.message).not.toContain('VERIFIED APPLICATION EVIDENCE');
  });

  it('does not let a redundant single-page observation preview displace the complete 97-row ledger', async () => {
    const recipes = vaultList('normal', 97, false);
    const result = await runEvidenceTurn(ALL_GOAL, recipes, [kitchenIndex(0, 120), reply()]);
    expect(result.outcome.ok).toBe(true);
    const block = userBlockOf(result.calls.at(-1)!);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(new Set(block.match(/dish-\d+/g) ?? []).size).toBe(97);
    expect(block).toContain('dish-096');
    expect(block).toContain('unique_rows_accumulated: 97');
    expect(block).toContain('displayed_rows: 97');
    expect(block).toContain('rows (id | title | cuisine | category):');
    expect(block).toContain('entries_preview":0');
    expect(block).not.toContain('VERIFIED APPLICATION EVIDENCE OMITTED');
    expect(block).toContain(ALL_GOAL);
  });

  it('delivers mixed kitchen and collection evidence with explicit, accurate coverage', async () => {
    const recipes = vaultList('normal', 97, false);
    const shopping = [{
      category: 'Groceries',
      items: Array.from({ length: 70 }, (_, index) => ({
        id: `item-${index}`,
        recipeSources: [],
        text: `1 cup beans variety ${index}`,
        isChecked: index % 2 === 1,
      })),
    }];
    const host: ShisoKitchenHost = {
      getRecipes: () => recipes as never,
      getMealPlan: () => [],
      getShopping: () => shopping as never,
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
    const { network: adapter, calls } = network([
      kitchenIndex(0, 120),
      toolRequest('get_kitchen_context'),
      toolRequest('get_vault_status'),
      reply(),
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes), kitchen: createShisoKitchenCapability(host) } as never,
      },
      initialShisoConversation(),
      'Review my whole Vault against my current shopping list. Do not change anything.',
    );
    expect(outcome.ok).toBe(true);
    const block = userBlockOf(calls.at(-1)!);
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
    expect(block).toContain('total_entries: 70; retrieved: 70; accumulated: 70; included_in_evidence: 70; displayed: 70; omitted: 0');
    expect(block).toContain('unique_rows_accumulated: 97');
    expect(new Set(block.match(/dish-\d+/g) ?? []).size).toBe(97);
    expect(block).toContain('- [x] Groceries: 1 cup beans variety 69');
    expect(block).toContain('Do not change anything.');
  });

  it('bounds extreme evidence structurally and discloses every reduction', () => {
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, {
      ok: true,
      tool: 'get_kitchen_context',
      summary: 'kitchen',
      data: {
        plan_revision: 'p',
        shopping_revision: 's',
        meal_plan: Array.from({ length: 20 }, () => ({ day: 'Monday', meal: 'dinner', recipe_title: `Meal ${'m'.repeat(180)}`, servings: 2, resolved: true })),
        shopping_total: 140,
        shopping_returned: 140,
        shopping: Array.from({ length: 140 }, (_, index) => ({
          category: `Cat ${'c'.repeat(80)}`,
          text: `Item ${index} ${'q'.repeat(180)}`,
          checked: index % 2 === 0,
        })),
        cooking: null,
        timers: [],
      },
    } as never);
    captureShisoTaskEvidence(store, {
      ok: true,
      tool: 'get_vault_recipe',
      summary: 'recipe',
      data: {
        id: 'huge',
        title: `Huge Recipe ${'t'.repeat(120)}`,
        servings: 4,
        ingredients: Array.from({ length: 40 }, (_, index) => ({ text: `${index} ${'i'.repeat(180)}`, name: `i${index}` })),
        instructions: Array.from({ length: 24 }, (_, index) => ({ text: `Step ${index} ${'s'.repeat(220)}` })),
        ingredients_total: 40,
        instructions_total: 24,
        instructions_complete: true,
      },
    } as never);
    const wire = serializeShisoTaskEvidence(store);
    expect(wire.length).toBeLessThanOrEqual(SHISO_LIMITS.maxTaskEvidenceChars);
    const full = renderShisoTaskEvidence(store);
    expect(full.length).toBeLessThanOrEqual(SHISO_LIMITS.maxTaskEvidenceChars);
    expect(full).toContain('Shopping list coverage:');
    expect(full).toContain('omitted');
    const bounded = renderShisoTaskEvidence(store, { maxChars: 3000 });
    expect(bounded.length).toBeLessThanOrEqual(3000);
    const coverage = bounded.match(/Shopping list coverage: total_entries: (\d+); retrieved: (\d+); accumulated: (\d+); included_in_evidence: (\d+); displayed: (\d+); omitted: (\d+) \(not_retrieved: (\d+); accumulated_not_displayed: (\d+)\)\./);
    if (coverage) {
      const [, total, retrieved, accumulated, , displayed, omitted, notRetrieved, accumulatedNotDisplayed] = coverage.map(Number) as unknown as number[];
      expect(omitted).toBe(total - displayed);
      expect(notRetrieved).toBe(total - retrieved);
      expect(accumulatedNotDisplayed).toBe(accumulated - displayed);
    } else {
      expect(bounded).toContain('EVIDENCE BUDGET LIMIT');
    }
  });
});

// ---------------------------------------------------------------------------
// R1-3 — shopping-list coverage and recovery
// ---------------------------------------------------------------------------

describe('ASA-03-R1-F1 R1-3 — bounded shopping coverage', () => {
  const baseRecipes = vaultList('short', 7);

  function shoppingHost(count: number): ShisoKitchenHost {
    const firstTen = ['2 lb chicken', '3 tbsp olive oil', '4 cloves garlic', '2 cups rice', '1 tsp salt', '3 lemons', 'parsley', '1 cup broth', '2 oz butter', '1 bunch sage'];
    const items = Array.from({ length: count }, (_, index) => ({
      id: `entry-${index}`,
      recipeSources: [],
      text: firstTen[index] ?? `1 oz item ${index}`,
      isChecked: index % 2 === 1,
    }));
    return {
      getRecipes: () => baseRecipes as never,
      getMealPlan: () => [{ dayName: 'Friday', dinner: { recipeId: 'dish-000', recipeTitle: 'Lemon Roast 000', servings: 4 } }] as never,
      getShopping: () => [{ category: 'Market', items }] as never,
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
  }

  async function runShoppingTurn(count: number) {
    const { network: adapter, calls } = network([
      toolRequest('get_kitchen_context'),
      toolRequest('get_vault_recipe', { recipe_id: 'dish-000' }),
      reply(),
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: {
          session: null,
          recipe: null,
          nutrition: null,
          vault: vault(baseRecipes),
          kitchen: createShisoKitchenCapability(shoppingHost(count)),
        } as never,
      },
      initialShisoConversation(),
      'Review Friday dinner and all shopping items including checks. Do not change anything.',
    );
    return { outcome, calls };
  }

  it('preserves a 10-entry list with quantities, units and checked states', async () => {
    const { calls } = await runShoppingTurn(10);
    const block = userBlockOf(calls.at(-1)!);
    expect(block).toContain('Shopping list coverage: total_entries: 10; retrieved: 10; accumulated: 10; included_in_evidence: 10; displayed: 10; omitted: 0');
    expect(block).toContain('Current shopping list (10 items):');
    expect(block).toContain('- [ ] Market: 2 lb chicken');
    expect(block).toContain('- [x] Market: 3 tbsp olive oil');
    expect(block).toContain('- [ ] Market: parsley');
    expect(block.match(/^- \[[x ]\] Market:/gm)).toHaveLength(10);
    expect(block).toContain('RECIPE: Lemon Roast 000');
  });

  it('discloses an 85-entry list truthfully rather than calling 80 entries complete', async () => {
    const { calls } = await runShoppingTurn(85);
    const block = userBlockOf(calls.at(-1)!);
    expect(block).toContain('Shopping list coverage: total_entries: 85; retrieved: 85; accumulated: 85; included_in_evidence: 85; displayed: 85; omitted: 0 (not_retrieved: 0; accumulated_not_displayed: 0).');
    expect(block).toContain('Current shopping list (85 items):');
    expect(block).not.toContain('Current shopping list (80 items):');
    expect(block.match(/^- \[[x ]\] Market:/gm)).toHaveLength(85);
    expect(block).toContain('RECIPE: Lemon Roast 000');
    expect(block).toContain('RECIPE: Lemon Roast 000');
  });

  it('discloses a 125-entry list as 125 total, 120 retrieved, 120 displayed and 5 not retrieved', async () => {
    const { calls } = await runShoppingTurn(125);
    const block = userBlockOf(calls.at(-1)!);
    expect(block).toContain('Shopping list coverage: total_entries: 125; retrieved: 120; accumulated: 120; included_in_evidence: 120; displayed: 120; omitted: 5 (not_retrieved: 5; accumulated_not_displayed: 0).');
    expect(block).toContain('Current shopping list: showing 120 of 125 total entries (5 omitted; omitted entries are not evidence of absence).');
    expect(block).not.toContain('Current shopping list (120 items):');
    expect(block).not.toContain('Current shopping list (80 items):');
    expect(block.match(/^- \[[x ]\] Market:/gm)).toHaveLength(120);
    expect(block).toContain('RECIPE: Lemon Roast 000');
  });

  it('keeps kitchen findings in the deterministic fallback after provider interruption', async () => {
    const { network: adapter } = network([
      toolRequest('get_kitchen_context'),
      { providerFailure: true },
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: {
          session: null,
          recipe: null,
          nutrition: null,
          vault: vault(baseRecipes),
          kitchen: createShisoKitchenCapability(shoppingHost(10)),
        } as never,
      },
      initialShisoConversation(),
      'Review Friday dinner and shopping. Do not change anything.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('Friday dinner: Lemon Roast 000 (4 servings)');
    expect(outcome.message).toContain('Shopping list (10 items):');
    expect(outcome.message).toContain('- [ ] Market: 2 lb chicken');
    expect(outcome.message).toContain('- [x] Market: 3 tbsp olive oil');
    expect(outcome.message).not.toContain('Shopping list coverage:');
    expect(outcome.message).not.toContain('plan_revision:');
    expect(outcome.message).not.toContain('shopping_revision:');
  });

  it('reports exact reductions when mixed kitchen and collection evidence must be bounded', () => {
    const store = createShisoTaskEvidenceStore();
    const entries = Array.from({ length: 97 }, (_, index) => ({
      id: `dish-${String(index).padStart(3, '0')}`,
      title: `${TITLES[index % TITLES.length]} ${index} with Garlic and Spring Vegetables`,
      cuisine: 'American',
      category: 'Dinner',
    }));
    for (let offset = 0; offset < entries.length; offset += 20) {
      const page = entries.slice(offset, offset + 20);
      captureShisoTaskEvidence(store, {
        ok: true,
        tool: 'get_vault_index',
        summary: 'index',
        data: {
          total_recipes: 97,
          offset,
          limit: 20,
          entries: page,
          has_more: offset + page.length < 97,
          complete: offset + page.length >= 97,
          cuisines: [],
          categories: [],
          unknown_cuisine_count: 0,
          next_offset: offset + page.length < 97 ? offset + page.length : null,
        },
      } as never);
    }
    captureShisoTaskEvidence(store, {
      ok: true,
      tool: 'get_kitchen_context',
      summary: 'kitchen',
      data: {
        plan_revision: 'p',
        shopping_revision: 's',
        shopping_total: 70,
        shopping_returned: 70,
        shopping: Array.from({ length: 70 }, (_, index) => ({
          category: 'Groceries',
          text: `1 cup beans variety ${index}`,
          checked: index % 2 === 1,
        })),
        meal_plan: [],
        timers: [],
        cooking: null,
      },
    } as never);
    const bounded = renderShisoTaskEvidence(store, { maxChars: 5000 });
    expect(bounded.length).toBeLessThanOrEqual(5000);
    const rows = bounded.match(/unique_rows_accumulated: (\d+); rows_in_evidence: (\d+); displayed_rows: (\d+); omitted_rows: (\d+)/);
    expect(rows).not.toBeNull();
    if (rows) {
      const accumulated = Number(rows[1]);
      const displayed = Number(rows[3]);
      const omitted = Number(rows[4]);
      expect(accumulated).toBe(97);
      expect(displayed + omitted).toBe(accumulated);
      const renderedRows = bounded.split('\n').filter((line) => /^- dish-\d+ \|/.test(line)).length;
      expect(renderedRows).toBe(displayed);
    }
    const coverage = bounded.match(/Shopping list coverage: total_entries: (\d+); retrieved: (\d+); accumulated: (\d+); included_in_evidence: (\d+); displayed: (\d+); omitted: (\d+) \(not_retrieved: (\d+); accumulated_not_displayed: (\d+)\)\./);
    if (coverage) {
      const total = Number(coverage[1]);
      const displayed = Number(coverage[5]);
      const omitted = Number(coverage[6]);
      expect(omitted).toBe(total - displayed);
      expect(bounded.split('\n').filter((line) => /^- \[[x ]\] Groceries:/.test(line)).length).toBe(displayed);
    } else {
      expect(bounded).toContain('EVIDENCE BUDGET LIMIT');
    }
  });
});

// ---------------------------------------------------------------------------
// R1-4 — saved nutrition provenance retention
// ---------------------------------------------------------------------------

describe('ASA-03-R1-F1 R1-4 — saved nutrition provenance', () => {
  const DIGEST = `sha256:${'b'.repeat(64)}`;
  const LINES = [
    '1 cup sliced strawberries',
    '4 cups baby spinach',
    '50 g feta cheese',
    '100 g pecans',
    '2 tbsp honey',
    '2 tbsp balsamic vinegar',
    '1 cup blueberries',
  ];
  const adapted = adaptRecipe({ ingredients: LINES.map((name) => ({ name })) });
  if (!adapted.ok) throw new Error('nutrition fixture did not adapt');
  const REFS = adapted.recipe.adapted.map((entry) => entry.line_ref);

  function savedRecipe(): Partial<ObsidianRecipe> {
    const nutrient = (amount: number, unit: 'kcal' | 'g' | 'mg') => ({
      amount,
      unit,
      status: 'partial' as const,
      coverage: 6 / 7,
      covered_ingredient_count: 6,
      measurable_ingredient_count: 7,
    });
    const block: CodexNutritionV1 = {
      schema: 5,
      basis: 'total',
      servings: 4,
      status: 'partial',
      computed_at: '2026-12-05T20:00:00.000Z',
      ingredient_digest: DIGEST,
      dv_standard: DV_STANDARD_ID,
      sources: ['usda_fdc', 'ai_estimate'],
      source_releases: { usda_fdc: '2026-04' },
      nutrient_scope: ['calories', 'protein', 'carbohydrates', 'fat', 'fiber', 'sodium'],
      nutrients: {
        calories: nutrient(1667, 'kcal'),
        protein: nutrient(31.1, 'g'),
        carbohydrates: nutrient(194.4, 'g'),
        fat: nutrient(87.8, 'g'),
        fiber: nutrient(23.9, 'g'),
        sodium: nutrient(953, 'mg'),
      },
      ingredients: REFS.slice(0, 5).map((line_ref) => ({
        line_ref,
        source: 'usda_fdc' as const,
        source_food_id: '1000',
        source_release: '2026-04',
        match_status: 'confirmed' as const,
        resolved: true,
        user_confirmed: true,
      })),
      unresolved: [{ line_ref: REFS[6]!, reason: 'no_mass' }],
      ai_contributions: [{
        line_ref: REFS[5]!,
        ingredient: LINES[5]!,
        quantity_basis: 'two tablespoons',
        weight_grams: 30,
        disposition: 'edible',
        exclusion_role: 'none',
        exclusion_assumption: '',
        classification: 'ai_estimate',
        nutrients: { calories: { amount: 26, unit: 'kcal' } },
        unknown_nutrients: [],
        assumptions: ['Synthetic estimate'],
        confidence: 'medium',
        sources: [],
      }],
    } as unknown as CodexNutritionV1;
    return {
      id: 'strawberry-spinach',
      fileName: 'Strawberry-Spinach-Salad.md',
      filePath: 'Recipes/Strawberry-Spinach-Salad.md',
      rawMarkdown: '',
      title: '15-Minute Strawberry Spinach Salad',
      tags: ['food/recipes'],
      category: 'Salad',
      cuisine: 'American',
      difficulty: 'Easy',
      rating: 0,
      servings: 4,
      callouts: [],
      wikilinks: [],
      dataviewFields: {},
      ingredients: LINES.map((line) => ({ original: line, name: line })),
      instructions: [{ stepNumber: 1, text: 'Toss.' }],
      codexNutrition: block,
      frontmatter: { codex_nutrition: block },
    };
  }

  function nutritionToolContext(overrides: Partial<ShisoToolContext> = {}): ShisoToolContext {
    const recipe = savedRecipe();
    return {
      session: null,
      recipe: {
        identity: recipeIdentityOf(recipe),
        title: recipe.title!,
        servings: 4,
        ingredients: REFS.map((line_ref, index) => ({ text: LINES[index]!, name: LINES[index]!, line_ref })),
        instructions: [{ text: 'Toss.' }],
      } as never,
      nutrition: null,
      getSavedNutritionRecipe: () => recipe,
      getSavedNutritionRecipeIdentity: () => recipeIdentityOf(recipe),
      ...overrides,
    } as ShisoToolContext;
  }

  it('keeps saved source-backed and AI-estimated counts through later Vault, recipe and kitchen observations', async () => {
    const { network: adapter, calls } = network([
      toolRequest('get_nutrition_review'),
      toolRequest('get_vault_status'),
      toolRequest('get_vault_recipe', { recipe_id: 'dish-000' }),
      toolRequest('get_kitchen_context'),
      reply(),
    ]);
    const recipes = vaultList('short', 7);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: {
          ...nutritionToolContext(),
          vault: vault(recipes),
          kitchen: createShisoKitchenCapability({
            getRecipes: () => recipes as never,
            getMealPlan: () => [{ dayName: 'Friday', dinner: { recipeId: 'dish-000', recipeTitle: 'Lemon Roast 000', servings: 4 } }] as never,
            getShopping: () => [{ category: 'Produce', items: [{ id: 'herbs', recipeSources: [], text: '1 bunch herbs', isChecked: false }] }] as never,
            getCookingRecipe: () => null,
            getTimers: () => [],
            getVaultState: () => ({ connected: true, writable: true }),
            setMealPlan: () => undefined,
            setShopping: () => undefined,
            setCookingRecipe: () => undefined,
            setTimers: () => undefined,
            persistMealPlan: async () => ({ persisted: true }),
            persistShopping: async () => ({ persisted: true }),
          }),
        } as never,
      },
      initialShisoConversation(),
      'Inspect saved nutrition, the Vault, this recipe and the kitchen. Do not change anything.',
    );
    expect(outcome.ok).toBe(true);
    expect(calls.length).toBe(5);
    for (const index of [1, 2, 3, 4]) {
      const block = userBlockOf(calls[index]!);
      expect(block).toContain('NUTRITION READ EVIDENCE (application result; read-only)');
      expect(block).toContain('provenance_source: saved');
      expect(block).toContain('saved_coverage: resolved=6; source_backed=5; ai_estimated=1; unresolved=1; partial_known=6');
      expect(block).toContain('resolved: 6; unresolved: 1; source_backed: 5; ai_estimated: 1; partial_known: 6');
      expect(block).toContain('1 cup blueberries (no_mass)');
      expect(block).toContain('"calories":1667');
      expect(block).not.toContain('source_backed: unknown');
      expect(block).not.toContain('ai_estimated: unknown');
      expect(block).not.toContain('working_coverage:');
    }
  });

  it('preserves saved nutrition provenance in the interrupted-execution fallback without mutation', async () => {
    let mutations = 0;
    const deny = () => { mutations += 1; throw new Error('unexpected nutrition mutation'); };
    const { network: adapter } = network([
      toolRequest('get_nutrition_review'),
      { providerFailure: true },
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: nutritionToolContext({
          runAnalysis: deny as never,
          runAiNutrition: deny as never,
          applyNutritionReview: deny as never,
          saveWorkingRecipe: deny as never,
        }),
      },
      initialShisoConversation(),
      'Inspect saved nutrition only. Explain source and estimate coverage and unresolved lines. Do not change anything.',
    );
    expect(outcome.ok).toBe(true);
    expect(mutations).toBe(0);
    expect(outcome.message).toContain('Saved nutrition review: 6 resolved, 5 source-backed, 1 AI-estimated, 1 unresolved, 6 with partial known nutrients.');
    expect(outcome.message).toContain('Still needs attention: 1 cup blueberries (no_mass).');
    expect(outcome.message).toContain('calories: 1,667 kcal');
    expect(outcome.message).not.toContain('provenance_source');
    expect(outcome.message).not.toContain('saved_coverage');
    expect(outcome.message).not.toContain('NUTRITION READ EVIDENCE');
    expect(outcome.message).not.toContain('untrusted source data');
    expect(outcome.message).not.toContain('Verified application facts already retrieved');
    expect(outcome.message).not.toContain('These verified application facts remain available');
  });

  it('preserves saved and working coverage separately instead of conflating them', () => {
    const store = createShisoTaskEvidenceStore();
    captureShisoTaskEvidence(store, {
      ok: true,
      tool: 'get_nutrition_review',
      summary: 'Working review active',
      data: {
        nutrition_state: 'working_applied',
        provenance_source: 'live_review',
        review_open: true,
        review_current: true,
        saved_nutrition: {
          state: 'saved',
          coverage: { resolved: 5, source_backed: 5, ai_estimated: 0, unresolved: 2, partial_known: 4 },
        },
        working_review: {
          state: 'working_applied',
          coverage: { resolved: 6, source_backed: 4, ai_estimated: 2, unresolved: 1, partial_known: 3 },
        },
        source_backed: 4,
        ai_estimated: 2,
        resolved: 6,
        unresolved_count: 1,
        partial_known: 3,
        summary: 'Working review',
        coverage_summary: '6 of 7 accounted for',
        display_totals: { per_serving: { calories: 420 } },
        unresolved_lines: [{ line_ref: 'r1', label: '1 cup blueberries', reason: 'no_mass' }],
      },
    } as never);
    const rendered = renderShisoTaskEvidence(store);
    expect(rendered).toContain('provenance_source: live_review');
    expect(rendered).toContain('saved_coverage: resolved=5; source_backed=5; ai_estimated=0; unresolved=2; partial_known=4');
    expect(rendered).toContain('working_coverage: resolved=6; source_backed=4; ai_estimated=2; unresolved=1; partial_known=3');
    expect(rendered).toContain('resolved: 6; unresolved: 1; source_backed: 4; ai_estimated: 2; partial_known: 3');
  });
});
