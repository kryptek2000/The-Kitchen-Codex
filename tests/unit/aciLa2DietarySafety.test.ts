/**
 * ACI-LA2-A dietary safety: an explicit allergy constraint stays part of the
 * active SHISO task and every candidate reaches the model with real ingredient
 * evidence, never a title/category guess.
 *
 * The provider is a deterministic stub; the Vault capability and the turn
 * pipeline are production code.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { buildShisoSystemPrompt, SHISO_VAULT_MODULE } from '../../server/shiso/conversationTurn';
import type { ObsidianRecipe } from '../../src/types';

function recipe(
  id: string,
  title: string,
  category: string,
  cuisine: string,
  ingredients: ReadonlyArray<string>,
): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: '',
    title,
    tags: [],
    category,
    cuisine,
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    prepTime: '',
    cookTime: '',
    totalTime: '',
    ingredients: ingredients.map((original) => ({ original, name: original })),
    instructions: [{ text: 'Cook it.' }],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

const RECIPES = [
  recipe('ham-stromboli', 'Easy Ham and Cheese Stromboli', 'Main', 'Italian', [
    '1 lb pizza dough',
    '8 oz deli ham',
    '2 cups mozzarella cheese',
    '2 tbsp butter, melted',
  ]),
  recipe('chicken-schnitzel', 'Chicken Schnitzel With Cucumber Salad', 'Main', 'German', [
    '4 chicken breast cutlets',
    '1 cup breadcrumbs',
    '2 eggs, beaten',
    '1 cucumber, sliced',
  ]),
  recipe('jambalaya', 'Slow Cooker Jambalaya', 'Main', 'Cajun', [
    '1 lb andouille sausage',
    '1 lb chicken thighs',
    '2 cups rice',
    '1 green bell pepper, diced',
  ]),
  recipe('late-bacon', 'Chicken with Late Bacon', 'Main', 'American', [
    '4 chicken breasts',
    '1 tbsp olive oil',
    '1 tsp salt',
    '4 slices bacon, chopped',
    '1 cup chicken stock',
  ]),
  recipe('creamy-chicken', 'Creamy Chicken', 'Main', 'French', [
    '4 chicken breasts',
    '2 tbsp butter',
    '1 cup heavy cream',
  ]),
  recipe(
    'very-long-chicken',
    'Very Long Chicken',
    'Main',
    'Test',
    Array.from({ length: 90 }, (_, index) => `${index + 1} g ingredient ${index + 1}`),
  ),
];

function toolContext(): ShisoToolContext {
  return {
    session: null,
    recipe: null,
    nutrition: null,
    vault: createShisoVaultCapability({
      getRecipes: () => RECIPES,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'la2-dietary-vault', source: 'personal' }),
    }),
  } as unknown as ShisoToolContext;
}

const SEARCH = {
  ok: true,
  kind: 'tool_request',
  tool: 'search_vault_recipes',
  args: { tool: 'search_vault_recipes', query: 'main', limit: 10 },
} as const;

function get(id: string) {
  return {
    ok: true,
    kind: 'tool_request',
    tool: 'get_vault_recipe',
    args: { tool: 'get_vault_recipe', recipe_id: id },
  } as const;
}

const FINAL = 'Chicken Schnitzel is the best fit. The ham stromboli and the andouille jambalaya contain mammalian meat, so I would not recommend them for alpha-gal. Check the breadcrumbs and any butter for dairy and cross-contact; I cannot guarantee medical safety.';

function network(steps: readonly unknown[]) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    const sent = JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>;
    calls.push(sent);
    if (sent['finalize'] === true) {
      return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: FINAL, proposals: [] } };
    }
    const next = steps[index++] ?? { ok: true, kind: 'reply', text: FINAL, proposals: [] };
    return { status: 200, ok: true, data: next };
  };
  return { network: { request: post, get: post, post } as unknown as NetworkAdapter, calls };
}

const CONTEXT = {
  recipe: null,
  nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
  recipeKey: null,
  sessionIdentity: null,
};

const QUESTION = 'what can I make tomorrow for dinner that is alpha gal friendly?';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

describe('ACI-LA2-A dietary safety', () => {
  it('keeps the owner constraint in the task and gives the model real ingredient evidence for every candidate', async () => {
    const { network: adapter, calls } = network([
      SEARCH,
      get('ham-stromboli'),
      get('late-bacon'),
      get('creamy-chicken'),
      get('very-long-chicken'),
    ]);
    const outcome = await runShisoConversationTurn(
      { network: adapter, context: CONTEXT, toolContext: toolContext() },
      initialShisoConversation(),
      QUESTION,
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed[0]).toBe('search_vault_recipes');
    expect(outcome.toolsUsed.filter((tool) => tool === 'get_vault_recipe')).toHaveLength(4);
    // No write capability was used for a discovery question.
    expect(outcome.toolsUsed.some((tool) => /save|apply|edit/.test(tool))).toBe(false);

    // The constraint remains the owner's words in the active task.
    expect(String(calls[0]!['user_message'])).toContain('alpha gal');
    const final = calls.at(-1)!;
    // The current turn carries the owner's words in user_message; later turns
    // preserve the opening objective in bounded continuation memory. Neither is
    // duplicated into history.
    expect(String(final['user_message'])).toContain('alpha gal');

    // Search results carry authored ingredient lines, not only a title.
    const searchData = (calls[1]!['observation'] as Record<string, unknown>)['data'] as Record<string, unknown>;
    const results = searchData['results'] as Array<Record<string, unknown>>;
    expect(results.length).toBeGreaterThanOrEqual(3);
    for (const result of results) {
      expect(Array.isArray(result['ingredient_preview'])).toBe(true);
    }
    const previews = results.flatMap((result) => result['ingredient_preview'] as string[]).join(' ');
    expect(previews).toContain('deli ham');
    expect(previews).toContain('andouille sausage');
    expect(previews).toContain('chicken breast');
    // A bounded preview is evidence, not the whole recipe: a mammalian
    // ingredient after the first three lines is deliberately absent here and
    // must come from the full recipe read below.
    expect(previews).not.toContain('bacon');

    // Full ingredient evidence for the late-occurring mammalian ingredient,
    // dairy, and an honestly truncated record.
    const recipeObservations = calls
      .map((call) => call['observation'] as Record<string, unknown> | undefined)
      .filter((observation): observation is Record<string, unknown> => observation?.['tool'] === 'get_vault_recipe');
    const byTitle = (title: string) => recipeObservations.find((observation) => {
      const data = observation['data'] as Record<string, unknown> | undefined;
      return String(data?.['title'] ?? '') === title;
    });
    const late = byTitle('Chicken with Late Bacon');
    expect(late).toBeDefined();
    const lateIngredients = ((late!['data'] as Record<string, unknown>)['ingredients'] as Array<Record<string, unknown>>).map((entry) => entry['text']);
    expect(lateIngredients).toContain('4 slices bacon, chopped');
    expect(lateIngredients).toContain('1 cup chicken stock');
    const creamy = byTitle('Creamy Chicken');
    expect(JSON.stringify(creamy)).toContain('heavy cream');
    const long = byTitle('Very Long Chicken');
    const longData = long!['data'] as Record<string, unknown>;
    expect(longData['ingredients_truncated']).toBe(true);
    expect((longData['ingredients'] as unknown[]).length).toBe(80);

    // Full recipe reads also reach the synthesis request as task evidence.
    const evidence = String(final['task_evidence'] ?? '');
    expect(evidence).toContain('pizza dough');
    expect(evidence).toContain('bacon');
    expect(evidence).toContain('heavy cream');
    // Truncation is disclosed rather than presented as complete evidence.
    expect(evidence.toLowerCase()).toContain('truncat');
  });

  it('states the allergy constraint as a hard task constraint and forbids guaranteed safety', () => {
    expect(SHISO_VAULT_MODULE).toContain('allergy or dietary constraint');
    expect(SHISO_VAULT_MODULE).toContain('never infer suitability from a title, category or course name');
    expect(SHISO_VAULT_MODULE).toContain('never guarantee that a dish is medically safe');
    expect(SHISO_VAULT_MODULE).toContain('not a permanent medical record');
    expect(SHISO_VAULT_MODULE).toContain('individual variation');
    expect(SHISO_VAULT_MODULE).toContain('composition or cross-contact cannot be verified');
  });
});

describe('Vault discovery module composition', () => {
  it('loads the dietary-constraint discipline when a Vault capability actually runs', () => {
    const body = {
      turn_version: 'shiso_turn_request_v1',
      user_message: 'what can I make that is alpha gal friendly?',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      observation: { ok: true, tool: 'search_vault_recipes', summary: '1 recipe matched', data: { results: [] } },
      model_invocations_used: 1,
      tool_calls_used: 1,
    } as never;
    expect(buildShisoSystemPrompt(body)).toContain('VAULT DISCOVERY MODULE');
    const noVault = {
      turn_version: 'shiso_turn_request_v1',
      user_message: 'hello',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      model_invocations_used: 0,
      tool_calls_used: 0,
    } as never;
    expect(buildShisoSystemPrompt(noVault)).not.toContain('VAULT DISCOVERY MODULE');
  });
});
