/**
 * ASA-03-R1-F6 — canonical recipe uniqueness under automatic meal-plan
 * authorization.
 *
 * One supported instruction may automatically authorize only one canonical
 * recipe ID in the complete trusted Vault inventory. Recording adapters count
 * actual dispatch attempts and refuse persistence.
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

function defaultRecipes(): unknown[] {
  return Array.from({ length: 7 }, (_, index) => recipe(index));
}

function vault(recipes: readonly unknown[]) {
  return createShisoVaultCapability({
    getRecipes: () => recipes as never,
    getNoteCount: () => recipes.length,
    getIdentity: () => ({ id: 'f6-fixture-vault', source: 'personal' }) as never,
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

describe('ASA-03-R1-F6 — canonical recipe uniqueness', () => {
  function kitchenHarness(recipes: unknown[] = defaultRecipes()) {
    const host: ShisoKitchenHost = {
      getRecipes: () => recipes as never,
      getMealPlan: () => [] as never,
      getShopping: () => [] as never,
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
    const dispatches = { plan: 0 };
    const calls: unknown[] = [];
    const kitchen = {
      ...real,
      updateMealPlan: async (args: Parameters<typeof real.updateMealPlan>[0]) => {
        dispatches.plan += 1;
        calls.push(JSON.parse(JSON.stringify(args)));
        return { ok: false as const, message: 'Audit sink refused. No change.' } as never;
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

  const scope = kitchenAuthorityVaultScope({ kind: 'native', locator: 'Synthetic-F6-A' });
  const planGrant = grantKitchenAuthority(scope, { plan: true, shopping: false, cooking: false, timers: false });
  const planAuthorizer = (task: ShisoKitchenTask) => kitchenAuthorityCoversTask(planGrant, scope, task);

  function proposalRequest(harness: ReturnType<typeof kitchenHarness>, recipeId: string) {
    return toolRequest('propose_kitchen_task', {
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: recipeId, servings: 4 }],
    });
  }

  async function runTurn(
    message: string,
    harness: ReturnType<typeof kitchenHarness>,
    recipeId: string,
    policy: {
      readonly authorize?: (task: ShisoKitchenTask) => boolean;
      readonly confirm?: (task: ShisoKitchenTask) => boolean;
    } = {},
  ) {
    const { network: adapter } = network([
      toolRequest('get_kitchen_context'),
      proposalRequest(harness, recipeId),
      reply(),
    ]);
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

  const collisionPairs: Array<{
    readonly tag: string;
    readonly first: string;
    readonly second: string;
    readonly commandTitle: string;
    readonly message: string;
  }> = [
    {
      tag: 'identical',
      first: 'Sage Skillet 001',
      second: 'Sage Skillet 001',
      commandTitle: 'Sage Skillet 001',
      message: 'Plan Sage Skillet 001 for Tuesday dinner for four.',
    },
    {
      tag: 'case-whitespace',
      first: 'Sage Skillet 001',
      second: 'SAGE  SKILLET 001',
      commandTitle: 'Sage Skillet 001',
      message: 'Plan Sage Skillet 001 for Tuesday dinner for four.',
    },
    {
      tag: 'apostrophe',
      first: "Chef's Pie",
      second: 'Chef\u2019s Pie',
      commandTitle: "Chef's Pie",
      message: "Plan Chef's Pie for Tuesday dinner for four.",
    },
    {
      tag: 'unicode-digits',
      first: 'Sage Skillet 001',
      second: 'Sage Skillet \uff10\uff10\uff11',
      commandTitle: 'Sage Skillet 001',
      message: 'Plan Sage Skillet 001 for Tuesday dinner for four.',
    },
    {
      tag: 'accent-composition',
      first: 'Caf\u00e9 Soup',
      second: 'Cafe\u0301 Soup',
      commandTitle: 'Caf\u00e9 Soup',
      message: 'Plan Caf\u00e9 Soup for Tuesday dinner for four.',
    },
    {
      tag: 'literal-wrapper',
      first: 'Sage Skillet 001',
      second: '\u201cSage Skillet 001\u201d',
      commandTitle: 'Sage Skillet 001',
      message: 'Plan \u201cSage Skillet 001\u201d for Tuesday dinner for four.',
    },
  ];

  it('requires confirmation for both distinct recipe IDs across all six canonical collision pairs', async () => {
    for (const pair of collisionPairs) {
      const recipes = defaultRecipes();
      (recipes[1] as { title: string }).title = pair.first;
      (recipes[2] as { title: string }).title = pair.second;
      for (const id of ['dish-001', 'dish-002']) {
        const harness = kitchenHarness(recipes);
        const result = await runTurn(pair.message, harness, id, {
          authorize: planAuthorizer,
          confirm: () => false,
        });
        expect(harness.dispatches.plan, `${pair.tag}/${id}`).toBe(0);
        expect(result.confirmations, `${pair.tag}/${id}`).toHaveLength(1);
        expect(result.authorizationChecks, `${pair.tag}/${id}`).toBe(0);
        expect(result.confirmations[0]?.plan_recipe_title_ambiguous, `${pair.tag}/${id}`).toBe(true);
        expect(result.confirmations[0]?.plan_edits[0]?.recipe_id, `${pair.tag}/${id}`).toBe(id);
      }
    }
  });

  it('requires consolidated approval for a unique canonical title and preserves final boundary', async () => {
    const message = 'Plan Sage Skillet 001 for Tuesday dinner for four.';
    const declinedHarness = kitchenHarness();
    const declined = await runTurn(message, declinedHarness, 'dish-001', {
      authorize: planAuthorizer,
      confirm: () => false,
    });
    expect(declinedHarness.dispatches.plan).toBe(0);
    expect(declined.confirmations).toHaveLength(1);
    expect(declined.authorizationChecks).toBe(0);

    const approvedHarness = kitchenHarness();
    const approved = await runTurn(message, approvedHarness, 'dish-001', {
      authorize: planAuthorizer,
      confirm: () => true,
    });
    expect(approvedHarness.dispatches.plan).toBe(1);
    expect(approved.confirmations).toHaveLength(1);
    expect(approved.authorizationChecks).toBe(0);
    const dispatched = approvedHarness.calls[0] as { edits: Array<Record<string, unknown>> };
    expect(dispatched.edits[0]).toMatchObject({
      day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', recipe_title: 'Sage Skillet 001', servings: 4,
    });

    const built = buildKitchenTask(declinedHarness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: declinedHarness.context.plan_revision,
      expected_shopping_revision: declinedHarness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-001', servings: 4 }],
    }, message);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.task.plan_recipe_title_ambiguous).toBe(false);
    expect(turnAuthorizesKitchenTask(classifyKitchenTurnAuthority(message), built.task)).toBe(false);
    const finalHarness = kitchenHarness();
    const executed = await executeKitchenTask(
      finalHarness.kitchen,
      built.task,
      undefined,
      undefined,
      () => turnAuthorizesKitchenTask(classifyKitchenTurnAuthority(message), built.task),
    );
    expect(executed.ok).toBe(false);
    expect(finalHarness.dispatches.plan).toBe(0);
  });

  it('binds explicit approval of an ambiguous selection to the exact presented canonical task', async () => {
    for (const [id, title] of [['dish-001', "Chef's Pie"], ['dish-002', 'Chef\u2019s Pie']] as const) {
      const recipes = defaultRecipes();
      (recipes[1] as { title: string }).title = "Chef's Pie";
      (recipes[2] as { title: string }).title = 'Chef\u2019s Pie';
      const harness = kitchenHarness(recipes);
      const result = await runTurn("Plan Chef's Pie for Tuesday dinner for four.", harness, id, {
        authorize: planAuthorizer,
        confirm: () => true,
      });
      expect(result.confirmations).toHaveLength(1);
      expect(result.confirmations[0]?.plan_recipe_title_ambiguous).toBe(true);
      expect(harness.dispatches.plan).toBe(1);
      const dispatched = harness.calls[0] as { edits: Array<Record<string, unknown>> };
      expect(dispatched.edits).toHaveLength(1);
      expect(dispatched.edits[0]).toMatchObject({
        day: 'Tuesday',
        meal: 'dinner',
        recipe_id: id,
        recipe_title: title,
        servings: 4,
      });
    }
  });

  it('refuses automatic authority when complete trusted recipe inventory cannot be verified', async () => {
    const recipes = Array.from({ length: 81 }, (_, index) => recipe(index, `Unique Dish ${String(index).padStart(3, '0')}`));
    const harness = kitchenHarness(recipes);
    expect(harness.context.recipe_count).toBe(81);
    expect(harness.context.recipes).toHaveLength(80);
    const message = 'Plan Unique Dish 000 for Tuesday dinner for four.';
    const built = buildKitchenTask(harness.context, {
      tool: 'propose_kitchen_task',
      expected_plan_revision: harness.context.plan_revision,
      expected_shopping_revision: harness.context.shopping_revision,
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'dish-000', servings: 4 }],
    }, message);
    expect(built.ok).toBe(true);
    if (built.ok) expect(built.task.plan_recipe_title_ambiguous).toBe(true);

    const result = await runTurn(message, harness, 'dish-000', {
      authorize: planAuthorizer,
      confirm: () => false,
    });
    expect(harness.dispatches.plan).toBe(0);
    expect(result.confirmations).toHaveLength(1);
    expect(result.authorizationChecks).toBe(0);
  });

  it('preserves the final identity guarantee for collision tasks', async () => {
    const recipes = defaultRecipes();
    (recipes[1] as { title: string }).title = "Chef's Pie";
    (recipes[2] as { title: string }).title = 'Chef\u2019s Pie';
    const harness = kitchenHarness(recipes);
    const message = "Plan Chef's Pie for Tuesday dinner for four.";
    for (const id of ['dish-001', 'dish-002']) {
      const built = buildKitchenTask(harness.context, {
        tool: 'propose_kitchen_task',
        expected_plan_revision: harness.context.plan_revision,
        expected_shopping_revision: harness.context.shopping_revision,
        plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: id, servings: 4 }],
      }, message);
      expect(built.ok).toBe(true);
      if (!built.ok) continue;
      expect(built.task.plan_recipe_title_ambiguous).toBe(true);
      expect(turnAuthorizesKitchenTask(classifyKitchenTurnAuthority(message), built.task)).toBe(false);
      const blocked = await executeKitchenTask(
        harness.kitchen,
        built.task,
        undefined,
        undefined,
        () => turnAuthorizesKitchenTask(classifyKitchenTurnAuthority(message), built.task),
      );
      expect(blocked.ok).toBe(false);
    }
    expect(harness.dispatches.plan).toBe(0);
  });
});
