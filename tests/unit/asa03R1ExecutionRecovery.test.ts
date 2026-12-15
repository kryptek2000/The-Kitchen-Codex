/**
 * ASA-03-R1 — autonomous execution and durable evidence regressions.
 *
 * These are deterministic orchestration tests, not live-model evaluations.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { buildUserBlock } from '../../server/shiso/conversationTurn';
import { SHISO_LIMITS } from '../../src/core/shiso/protocol';
import { SHISO_EXECUTION_DEADLINE_MS, SHISO_MAX_PHYSICAL_ATTEMPTS } from '../../server/shiso/turnExecution';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { executeShisoTool } from '../../src/application/shisoTools';
import type { ShisoKitchenCapability } from '../../src/application/shisoKitchen';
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

function recipe(
  id: string,
  title: string,
  ingredient: string,
  instruction: string,
  cuisine = 'American',
) {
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
    ingredients: [{ name: ingredient, original: `2 lb ${ingredient}` }],
    instructions: [{ text: instruction }],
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
    getIdentity: () => ({ id: 'asa03-r1-fixture-vault', source: 'personal' }) as never,
  });
}

function toolRequest(tool: string, args: Record<string, unknown>) {
  return { ok: true, kind: 'tool_request', tool, args: { tool, ...args } };
}

function network(responses: readonly unknown[]) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    calls.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
    const next = responses[index++];
    if (next === undefined) {
      return {
        status: 200,
        ok: true,
        data: { ok: true, kind: 'reply', text: 'unexpected early reply', proposals: [] },
      };
    }
    if (next !== null && typeof next === 'object' && 'networkFailure' in next) {
      return {
        status: 200,
        ok: true,
        data: { ok: false, code: 'provider_error', message: String((next as unknown as { message: string }).message) },
      };
    }
    return { status: 200, ok: true, data: next };
  };
  return { network: { request: post, get: post, post } as unknown as NetworkAdapter, calls };
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

describe('ASA-03-R1 execution capacity and evidence', () => {
  it('keeps the budgets bounded and aligned to the eight-tool ceiling', () => {
    expect(SHISO_LIMITS.maxModelInvocationsPerTurn).toBe(9);
    expect(SHISO_LIMITS.maxToolCallsPerTurn).toBe(8);
    expect(SHISO_LIMITS.maxTaskEvidenceChars).toBe(10000);
    expect(SHISO_EXECUTION_DEADLINE_MS).toBe(180000);
    expect(SHISO_MAX_PHYSICAL_ATTEMPTS).toBe(12);
  });

  it('treats a zero-match Vault search as a successful observation', async () => {
    const capability = vault([
      recipe('one', 'Roast Chicken', 'chicken breast', 'Roast.'),
      recipe('two', 'Chicken Marsala', 'chicken thigh', 'Braise.'),
    ]);
    const result = await executeShisoTool(
      { tool: 'search_vault_recipes', query: 'no-such-recipe', field: 'all', limit: 10 } as never,
      { session: null, recipe: null, nutrition: null, vault: capability } as never,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.summary).toContain('No recipes matched');
    expect(result.data['results']).toEqual([]);
  });

  it('completes three distinct recipe reads after a legitimate empty search and index recovery', async () => {
    const recipes = [
      recipe('roast', 'Roast Chicken', 'chicken breast', 'Roast until crisp.', 'American'),
      recipe('marsala', 'Chicken Marsala', 'chicken breast', 'Sear and deglaze with Marsala.', 'Italian'),
      recipe('coq', 'Coq au Vin', 'chicken thigh', 'Braise in wine until tender.', 'French'),
      recipe('curry', 'Thai Green Curry', 'chicken thigh', 'Simmer with coconut milk.', 'Thai'),
      recipe('tikka', 'Chicken Tikka', 'chicken thigh', 'Marinate and grill.', 'Indian'),
      recipe('adobo', 'Chicken Adobo', 'chicken thigh', 'Simmer in vinegar and soy.', 'Filipino'),
      recipe('tagine', 'Chicken Tagine', 'chicken thigh', 'Braise with preserved lemon.', 'Moroccan'),
    ];
    const { network: adapter, calls } = network([
      toolRequest('search_vault_recipes', { query: 'chicken breast', limit: 10 }),
      toolRequest('search_vault_recipes', { query: 'not-in-this-vault', limit: 10 }),
      toolRequest('get_vault_index', { offset: 0, limit: 20 }),
      toolRequest('get_vault_recipe', { recipe_id: 'roast' }),
      toolRequest('get_vault_recipe', { recipe_id: 'marsala' }),
      toolRequest('get_vault_recipe', { recipe_id: 'coq' }),
      { ok: true, kind: 'reply', text: 'Recommendation: Coq au Vin for its braise.', proposals: [] },
    ]);
    const outcome = await runShisoConversationTurn(
      { network: adapter, context: CONTEXT, toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes) } as never },
      initialShisoConversation(),
      'Find three chicken recipes in my Vault, compare their ingredients and cooking techniques, and tell me which one you would recommend and why.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual([
      'search_vault_recipes',
      'search_vault_recipes',
      'get_vault_index',
      'get_vault_recipe',
      'get_vault_recipe',
      'get_vault_recipe',
    ]);
    expect(calls).toHaveLength(7);
    const evidence = String(calls[6]?.['task_evidence'] ?? '');
    expect(evidence).toContain('Roast Chicken');
    expect(evidence).toContain('Chicken Marsala');
    expect(evidence).toContain('Coq au Vin');
    expect(evidence).toContain('Roast until crisp.');
    expect(evidence).toContain('Sear and deglaze with Marsala.');
    expect(evidence).toContain('Braise in wine until tender.');
    expect(evidence).toContain('total_recipes: 7');
    expect(evidence).toContain('unique_rows_accumulated: 7');
    expect(evidence).toContain('complete: yes');
  });

  it('accumulates all 97 index rows across five pages before synthesis', async () => {
    const recipes = Array.from({ length: 97 }, (_, index) =>
      recipe(`recipe-${index}`, `Recipe ${index} ${index % 7 === 0 ? 'Chicken' : 'Stew'}`, index % 2 === 0 ? 'chicken breast' : 'chicken thigh', `Method ${index}.`),
    );
    const responses = Array.from({ length: 5 }, (_, page) =>
      toolRequest('get_vault_index', { offset: page * 20, limit: 20 }),
    );
    responses.push({ ok: true, kind: 'reply', text: 'Five additions recommended.', proposals: [] } as never);
    const { network: adapter, calls } = network(responses);
    const outcome = await runShisoConversationTurn(
      { network: adapter, context: CONTEXT, toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes) } as never },
      initialShisoConversation(),
      'Explore my entire Recipe Vault and identify five worthwhile additions that would improve its culinary diversity. Explain why each belongs in my collection. Do not create or save anything yet.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toHaveLength(5);
    expect(calls).toHaveLength(6);
    const evidence = String(calls[5]?.['task_evidence'] ?? '');
    expect(evidence).toContain('total_recipes: 97');
    expect(evidence).toContain('unique_rows_accumulated: 97');
    expect(evidence).toContain('complete: yes');
    expect(evidence).toContain('Recipe 0 Chicken');
    expect(evidence).toContain('Recipe 96 Stew');
    const finalBody = readShisoTurnRequest(calls[5]!);
    expect(finalBody).not.toBeNull();
    const userBlock = buildUserBlock(finalBody!);
    expect(userBlock).toContain('Recipe 0 Chicken');
    expect(userBlock).toContain('Recipe 96 Stew');
    expect(userBlock.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
  });

  it('preserves two verified recipes when the provider is interrupted', async () => {
    const recipes = [
      recipe('roast', 'Roast Chicken', 'chicken breast', 'Roast until crisp.'),
      recipe('coq', 'Coq au Vin', 'chicken thigh', 'Braise in wine until tender.'),
    ];
    const { network: adapter } = network([
      toolRequest('get_vault_recipe', { recipe_id: 'roast' }),
      toolRequest('get_vault_recipe', { recipe_id: 'coq' }),
      { networkFailure: true, message: 'provider unavailable' },
    ]);
    const outcome = await runShisoConversationTurn(
      { network: adapter, context: CONTEXT, toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes) } as never },
      initialShisoConversation(),
      'Compare these two recipes for me.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['get_vault_recipe', 'get_vault_recipe']);
    expect(outcome.message).toContain('Roast Chicken');
    expect(outcome.message).toContain('Coq au Vin');
    expect(outcome.message).toContain('2 lb chicken breast');
    expect(outcome.message).toContain('2 lb chicken thigh');
  });

  it('retains individual shopping entries after a later recipe read', async () => {
    const recipes = [recipe('fried', 'Fried Chicken', 'chicken', 'Fry until golden.')];
    const kitchen = {
      getContext: () => ({
        plan_revision: 'plan-1',
        shopping_revision: 'shop-1',
        meal_plan: [{ day: 'Friday', meal: 'dinner', recipe_title: 'Fried Chicken', servings: 4, resolved: true }],
        recipes: [{ id: 'fried', title: 'Fried Chicken', servings: 4, tags: [] }],
        recipe_count: 1,
        shopping: [
          { category: 'Meat & Seafood', text: '4 chicken breasts', checked: false },
          { category: 'Dairy & Eggs', text: '2 large eggs', checked: true },
        ],
        cooking: null,
        timers: [],
        vault: { connected: true, writable: true },
      }),
    } as unknown as ShisoKitchenCapability;
    const { network: adapter, calls } = network([
      toolRequest('get_kitchen_context', {}),
      toolRequest('get_vault_recipe', { recipe_id: 'fried' }),
      { ok: true, kind: 'reply', text: 'The shopping list covers the planned recipe with two entries to review.', proposals: [] },
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network: adapter,
        context: CONTEXT,
        toolContext: { session: null, recipe: null, nutrition: null, vault: vault(recipes), kitchen },
      },
      initialShisoConversation(),
      'Review my current meal plan and shopping list. Tell me what I have planned and whether my shopping list covers the necessary ingredients. Do not make any changes.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['get_kitchen_context', 'get_vault_recipe']);
    const finalBody = readShisoTurnRequest(calls[2]!);
    expect(finalBody).not.toBeNull();
    const block = buildUserBlock(finalBody!);
    expect(block).toContain('Friday dinner: Fried Chicken (4 servings)');
    expect(block).toContain('Current shopping list (2 items):');
    expect(block).toContain('- [ ] Meat & Seafood: 4 chicken breasts');
    expect(block).toContain('- [x] Dairy & Eggs: 2 large eggs');
  });
});
