import { beforeAll, describe, expect, it } from 'vitest';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';
import { SHISO_LIMITS } from '../../src/core/shiso/protocol';

const MAIN: ObsidianRecipe = {
  id: 'main-salmon',
  fileName: 'Honey Glazed Salmon.md',
  filePath: 'Recipes/Main/Honey Glazed Salmon.md',
  rawMarkdown: '',
  title: 'Honey Glazed Salmon',
  tags: ['main', 'salmon'],
  category: 'Main Course',
  cuisine: 'American',
  difficulty: 'Easy',
  rating: 0,
  servings: 2,
  prepTime: '15 mins',
  cookTime: '20 mins',
  totalTime: '35 mins',
  ingredients: [
    { original: '2 salmon fillets (6 oz each)', name: 'salmon fillets', amount: 2, unit: null },
    { original: '3 tbsp honey', name: 'honey', amount: 3, unit: 'tbsp' },
    { original: '1 tbsp soy sauce', name: 'soy sauce', amount: 1, unit: 'tbsp' },
  ],
  instructions: [
    { text: 'Heat the oven to 400°F.' },
    { text: 'Whisk the glaze and brush it over the salmon.' },
    { text: 'Roast until the salmon flakes, about 12 minutes.' },
  ],
  callouts: [],
  dataviewFields: {},
  wikilinks: [],
  frontmatter: {},
} as unknown as ObsidianRecipe;

const SIDE: ObsidianRecipe = {
  id: 'side-cucumber',
  fileName: 'Cucumber Salad with Sesame and Rice Vinegar.md',
  filePath: 'Recipes/Sides/Cucumber Salad with Sesame and Rice Vinegar.md',
  rawMarkdown: '',
  title: 'Cucumber Salad with Sesame and Rice Vinegar',
  tags: ['side', 'salad'],
  category: 'Side Dish',
  cuisine: 'Asian',
  difficulty: 'Easy',
  rating: 0,
  servings: 4,
  prepTime: '10 mins',
  totalTime: '10 mins',
  ingredients: [
    { original: '2 cucumbers, thinly sliced', name: 'cucumbers', amount: 2, unit: null },
    { original: '1 tbsp rice vinegar', name: 'rice vinegar', amount: 1, unit: 'tbsp' },
    { original: '1 tsp sesame oil', name: 'sesame oil', amount: 1, unit: 'tsp' },
  ],
  instructions: [
    { text: 'Salt the cucumbers and drain for 10 minutes.' },
    { text: 'Toss with rice vinegar and sesame oil.' },
  ],
  callouts: [],
  dataviewFields: {},
  wikilinks: [],
  frontmatter: {},
} as unknown as ObsidianRecipe;

function vaultCapability() {
  return createShisoVaultCapability({
    getRecipes: () => [MAIN, SIDE],
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'disposable-multi-recipe-vault', source: 'personal' }),
  });
}

function toolContext(): ShisoToolContext {
  return {
    session: null,
    recipe: null,
    nutrition: null,
    vault: vaultCapability(),
  } as unknown as ShisoToolContext;
}

const SEARCH_MAIN = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'main', limit: 10 },
} as const;
const SEARCH_SIDE = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'side', limit: 10 },
} as const;
const GET_SIDE = {
  ok: true,
  kind: 'tool_request',
  tool: 'get_vault_recipe',
  args: { tool: 'get_vault_recipe', recipe_id: SIDE.id },
} as const;
const SEARCH_SALMON = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'salmon', limit: 10 },
} as const;
const GET_MAIN = {
  ok: true,
  kind: 'tool_request',
  tool: 'get_vault_recipe',
  args: { tool: 'get_vault_recipe', recipe_id: MAIN.id },
} as const;
const REDUNDANT_SEARCH = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'Cucumber Salad', limit: 10 },
} as const;

const SEARCH_EMPTY_A = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'not-present-a', limit: 10 },
} as const;
const SEARCH_EMPTY_B = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'not-present-b', limit: 10 },
} as const;
const FINAL_ANSWER = [
  'Pairing: Honey Glazed Salmon with Cucumber Salad.',
  'Cooking sequence: start the salmon glaze, roast the salmon, then toss the salad while it rests.',
  'Combined ingredients: 2 salmon fillets, 3 tbsp honey, 1 tbsp soy sauce, 2 cucumbers, 1 tbsp rice vinegar, 1 tsp sesame oil.',
  'Suggestions: add sesame seeds or scallions to the salad. These are culinary suggestions, not verified recipe facts.',
  'Unavailable: the Vault does not provide exact salmon fillet weight beyond the authored line.',
].join(' ');

function network(mode: 'reply' | 'budget', steps: readonly unknown[]) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    const sent = JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>;
    calls.push(sent);
    if (sent['finalize'] === true) {
      return {
        status: 200,
        ok: true,
        data: mode === 'reply'
          ? { ok: true, kind: 'reply', text: FINAL_ANSWER, proposals: [] }
          : { ok: false, code: 'budget_exhausted', message: 'This conversation turn reached its reasoning budget. Please rephrase or start a new message.' },
      };
    }
    const next = steps[index++] ?? { ok: true, kind: 'reply', text: 'unexpected early reply', proposals: [] };
    return { status: 200, ok: true, data: next };
  };
  return {
    network: { request: post, get: post, post } as unknown as NetworkAdapter,
    calls,
  };
}

const CONTEXT = {
  recipe: null,
  nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
  recipeKey: null,
  sessionIdentity: null,
};

const REQUEST = 'Search my Vault for a main dish and a side dish. Read both recipes. Explain why they pair, suggest realistic improvements, coordinate the cooking order, and give me a combined ingredient list with quantities. If something is unavailable, say so.';

beforeAll(async () => { await hydrateAiSelections({ get: async () => null }); });

describe('SHISO culinary task completion', () => {
  it('reserves the final model call for synthesis and carries both recipe facts into it', async () => {
    const { network: adapter, calls } = network('reply', [
      SEARCH_MAIN, SEARCH_SIDE, GET_SIDE, SEARCH_SALMON, GET_MAIN, REDUNDANT_SEARCH, SEARCH_EMPTY_A, SEARCH_EMPTY_B,
    ]);
    const outcome = await runShisoConversationTurn(
      { network: adapter, context: CONTEXT, toolContext: toolContext() },
      initialShisoConversation(),
      REQUEST,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual([
      'search_vault_recipes',
      'search_vault_recipes',
      'get_vault_recipe',
      'search_vault_recipes',
      'get_vault_recipe',
      'search_vault_recipes',
      'search_vault_recipes',
      'search_vault_recipes',
    ]);
    expect(outcome.toolsUsed).not.toContain('apply_nutrition_review');
    expect(outcome.toolsUsed).not.toContain('save_working_recipe');
    expect(outcome.message).toBe(FINAL_ANSWER);
    expect(calls).toHaveLength(9);
    const finalBody = calls[8]!;
    expect(finalBody['finalize']).toBe(true);
    expect(finalBody['model_invocations_used']).toBe(SHISO_LIMITS.maxModelInvocationsPerTurn - 1);
    const evidence = String(finalBody['task_evidence'] ?? '');
    expect(evidence).toContain('Honey Glazed Salmon');
    expect(evidence).toContain('Cucumber Salad with Sesame and Rice Vinegar');
    expect(evidence).toContain('2 salmon fillets');
    expect(evidence).toContain('1 tbsp rice vinegar');
    expect(evidence).toContain('Heat the oven to 400°F.');
    expect(evidence).toContain('Salt the cucumbers');
  });

  it('returns a verified partial deliverable when eight tool requests exhaust the finalize budget', async () => {
    const { network: adapter, calls } = network('budget', [
      SEARCH_MAIN, SEARCH_SIDE, GET_SIDE, SEARCH_SALMON, GET_MAIN, REDUNDANT_SEARCH, SEARCH_EMPTY_A, SEARCH_EMPTY_B,
    ]);
    const outcome = await runShisoConversationTurn(
      { network: adapter, context: CONTEXT, toolContext: toolContext() },
      initialShisoConversation(),
      REQUEST,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toHaveLength(8);
    expect(calls).toHaveLength(9);
    expect(calls[8]!['finalize']).toBe(true);
    expect(outcome.message).toContain('reasoning budget');
    expect(outcome.message).toContain('What SHISO already verified');
    expect(outcome.message).toContain('Honey Glazed Salmon');
    expect(outcome.message).toContain('Cucumber Salad with Sesame and Rice Vinegar');
    expect(outcome.message).toContain('2 salmon fillets');
    expect(outcome.message).toContain('1 tbsp rice vinegar');
    expect(outcome.message).toContain('Heat the oven to 400°F.');
    expect(outcome.message).not.toContain('Verified application facts already retrieved');
    expect(outcome.message).not.toContain('untrusted source data');
    expect(outcome.message).not.toContain('NUTRITION READ EVIDENCE');
    expect(outcome.message).not.toContain('These verified application facts remain available');
    expect(outcome.message).not.toBe('This conversation turn reached its reasoning budget. Please rephrase or start a new message.');
  });
});
