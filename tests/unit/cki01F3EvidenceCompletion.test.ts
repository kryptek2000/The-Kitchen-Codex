import { beforeAll, describe, expect, it } from 'vitest';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { createShisoVaultCapability, type ShisoVaultCapabilitySource } from '../../src/application/shisoVaultCapabilities';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import { SHISO_LIMITS, type ShisoTurnResponse } from '../../src/core/shiso/protocol';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { buildUserBlock } from '../../server/shiso/conversationTurn';

function recipe(
  id: string,
  title: string,
  ingredients: string[],
  instructions: string[],
): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: `# ${title}`,
    title,
    tags: ['food/recipes'],
    category: 'Salad',
    cuisine: 'American',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    prepTime: '10 mins',
    totalTime: '15 mins',
    ingredients: ingredients.map((original) => ({
      original,
      name: original.replace(/^\d+\s+\S+\s+/, '').trim() || original,
    })),
    instructions: instructions.map((text, index) => ({ stepNumber: index + 1, text })),
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function saladVault(): ObsidianRecipe[] {
  return [
    recipe('citrus-kale', 'Citrus Kale Salad', ['4 cups kale', '1 lemon', '2 tbsp olive oil', '1/4 cup parmesan', '1/2 cup almonds'], ['Massage the kale with lemon and olive oil.', 'Top with parmesan and almonds.']),
    recipe('classic-caesar', 'Classic Caesar Salad', ['2 heads romaine', '1 lemon', '1/3 cup olive oil', '1/2 cup parmesan', '2 cloves garlic'], ['Whisk lemon, olive oil, parmesan and garlic.', 'Toss with romaine.']),
    recipe('garden-herb', 'Garden Herb Salad', ['6 cups lettuce', '1 lemon', '3 tbsp olive oil', '1 cucumber', '1 cup parsley'], ['Whisk the lemon dressing.', 'Toss the greens, cucumber and parsley.']),
    recipe('warm-quinoa', 'Warm Quinoa Salad', ['1 cup quinoa', '1 lemon', '2 tbsp olive oil', '1 cup parsley', '2 tomatoes'], ['Simmer quinoa.', 'Fold in lemon, olive oil, parsley and tomatoes.']),
    recipe('beef-stew', 'Sunday Beef Stew', ['2 lb beef chuck', '3 potatoes', '2 carrots', '1 onion'], ['Brown the beef.', 'Simmer with vegetables until tender.']),
  ];
}

function vaultCapability(recipes: ObsidianRecipe[]) {
  const source: ShisoVaultCapabilitySource = {
    getRecipes: () => recipes,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'cki01-f3-fixture-vault', source: 'personal' }),
    getLifecycleId: () => 'cki01-f3-lifecycle',
  };
  return createShisoVaultCapability(source);
}

function toolContextFor(
  vault = vaultCapability(saladVault()),
  activeRecipe: ObsidianRecipe | null = null,
): ShisoToolContext {
  return {
    session: null,
    recipe: activeRecipe === null ? null : {
      identity: activeRecipe.id,
      title: activeRecipe.title,
      servings: activeRecipe.servings,
      ingredients: activeRecipe.ingredients,
      instructions: activeRecipe.instructions,
    },
    nutrition: null,
    vault,
  } as unknown as ShisoToolContext;
}

function toolRequest(tool: string, args: Record<string, unknown>) {
  return { ok: true as const, kind: 'tool_request' as const, tool, args: { tool, ...args } };
}

function reply(text: string) {
  return { ok: true as const, kind: 'reply' as const, text, proposals: [] };
}

function scriptedNetwork(script: Array<Record<string, unknown> | 'invalid_response'>) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  let priorToolRequests = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    calls.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
    const entry = script[index] ?? reply('No scripted response remains.');
    index += 1;
    if (entry === 'invalid_response') {
      return {
        status: 503,
        ok: false,
        data: {
          ok: false,
          code: 'provider_invalid_response',
          message: 'The selected AI model returned a response Shiso could not validate. Try again or choose another text model in AI Settings.',
          aiAttempted: true,
          aiAttempts: 1,
        },
      };
    }
    const response = {
      ...entry,
      model_invocations_used: index,
      tool_calls_used: priorToolRequests,
    };
    if (response['kind'] === 'tool_request') priorToolRequests += 1;
    return { status: 200, ok: true, data: response as ShisoTurnResponse };
  };
  return {
    network: { post, request: post, get: post } as unknown as NetworkAdapter,
    calls,
  };
}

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
  sessionIdentity: 'cki01-f3-session',
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

describe('CKI-01-F3 evidence-complete orchestration', () => {
  it('rejects an early similar-recipes reply and reads the full candidate recipes before synthesizing', async () => {
    const recipes = saladVault();
    const active = recipes[0]!;
    const vault = vaultCapability(recipes);
    const investigation = vault.investigateRecipes!({ mode: 'similar', source_recipe_id: 'citrus-kale', limit: 3 });
    expect(investigation.similar).toHaveLength(3);
    const candidates = investigation.similar.map((entry) => ({ id: entry.id, title: entry.title }));
    const finalText = `For Citrus Kale Salad, the closest matches are ${candidates.map((entry) => `**${entry.title}**`).join(', ')}. I compared their full ingredient lists and methods before recommending them.`;
    const script = [
      toolRequest('investigate_vault_recipes', { mode: 'similar', limit: 3 }),
      reply('I found three related salads and will read their full recipes next.'),
      toolRequest('get_vault_recipe', { recipe_id: candidates[0]!.id }),
      reply('I read the first full recipe and will check the remaining ones.'),
      toolRequest('get_vault_recipe', { recipe_id: candidates[1]!.id }),
      toolRequest('get_vault_recipe', { recipe_id: candidates[2]!.id }),
      reply(finalText),
    ];
    const { network, calls } = scriptedNetwork(script);
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          ...CONTEXT,
          recipe: {
            title: active.title,
            servings: active.servings,
            ingredientCount: active.ingredients.length,
            stepCount: active.instructions.length,
          },
          recipeKey: active.id,
        },
        toolContext: toolContextFor(vault, active),
      },
      initialShisoConversation(),
      'Find three recipes similar to the active recipe.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe(finalText);
    expect(outcome.toolsUsed).toEqual([
      'investigate_vault_recipes',
      'get_vault_recipe',
      'get_vault_recipe',
      'get_vault_recipe',
    ]);
    expect(calls).toHaveLength(7);
    const firstRecovery = (calls[2]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'];
    expect(String(firstRecovery ?? '')).toContain('full recipe details are missing for 3 candidate recipes');
    expect(String(firstRecovery ?? '')).toContain(candidates[0]!.id);
    const secondRecovery = (calls[4]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'];
    expect(String(secondRecovery ?? '')).toContain('full recipe details are missing for 2 candidate recipes');
    expect((calls[6]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
    const finalEvidence = String(calls[6]!['task_evidence'] ?? '');
    for (const candidate of candidates) {
      expect(finalEvidence).toContain(candidate.title);
    }
    // Premature progress replies are never appended to user-visible messages.
    expect(outcome.state.messages).toEqual([
      { role: 'user', text: 'Find three recipes similar to the active recipe.' },
      { role: 'assistant', text: finalText, proposalCount: 0 },
    ]);
  });

  it('continues after a Vault-index-only promise until the shared-ingredient investigation is verified', async () => {
    const vault = vaultCapability(saladVault());
    const finalText = 'The shared-ingredient investigation is complete across the active Vault; the strongest overlap is the lemon-and-olive-oil salad family.';
    const script = [
      toolRequest('get_vault_index', { limit: 200 }),
      reply('I retrieved your Vault index and will now investigate the shared ingredients.'),
      toolRequest('investigate_vault_recipes', { mode: 'shared' }),
      reply(finalText),
    ];
    const { network, calls } = scriptedNetwork(script);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext: toolContextFor(vault) },
      initialShisoConversation(),
      'Find three dinners sharing several main ingredients.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe(finalText);
    expect(outcome.toolsUsed).toEqual(['get_vault_index', 'investigate_vault_recipes']);
    expect(calls).toHaveLength(4);
    const recovery = (calls[2]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'];
    expect(String(recovery ?? '')).toContain('no completed shared relationship investigation');
    expect(String(recovery ?? '')).toContain('investigate_vault_recipes');
    expect((calls[3]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
    expect(outcome.state.messages).toEqual([
      { role: 'user', text: 'Find three dinners sharing several main ingredients.' },
      { role: 'assistant', text: finalText, proposalCount: 0 },
    ]);
  });

  it('preserves legitimate manual multi-recipe investigation that already read the requested full recipes', async () => {
    const manualRecipes = saladVault().slice(0, 3);
    const vault = vaultCapability(manualRecipes);
    const finalText = 'Compared the three full salad recipes, the lemon-dressed classic is the crispest choice.';
    const script = [
      toolRequest('get_vault_recipe', { recipe_id: 'citrus-kale' }),
      toolRequest('get_vault_recipe', { recipe_id: 'classic-caesar' }),
      toolRequest('get_vault_recipe', { recipe_id: 'garden-herb' }),
      reply(finalText),
    ];
    const { network, calls } = scriptedNetwork(script);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext: toolContextFor(vault) },
      initialShisoConversation(),
      'Find three salad recipes, compare them and recommend one.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toBe(finalText);
    expect(outcome.toolsUsed).toEqual(['get_vault_recipe', 'get_vault_recipe', 'get_vault_recipe']);
    expect(calls).toHaveLength(4);
    expect((calls[3]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
  });

  it('keeps internal recovery requirements out of the verified-findings report when the provider then returns INVALID_RESPONSE', async () => {
    const recipes = saladVault();
    const active = recipes[0]!;
    const vault = vaultCapability(recipes);
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'similar', limit: 3 }),
      reply('I identified three similar recipes and will read them next.'),
      'invalid_response',
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          ...CONTEXT,
          recipe: {
            title: active.title,
            servings: active.servings,
            ingredientCount: active.ingredients.length,
            stepCount: active.instructions.length,
          },
          recipeKey: active.id,
        },
        toolContext: toolContextFor(vault, active),
      },
      initialShisoConversation(),
      'Find three recipes similar to the active recipe.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message ?? '').toContain('Citrus Kale Salad');
    expect(outcome.message ?? '').toContain('Vault investigation (similar)');
    expect(outcome.message ?? '').not.toMatch(/Verified Vault evidence is incomplete|full recipe details are missing|investigate_vault_recipes|Read the missing full recipes|Application evidence requirement/i);
    expect(outcome.toolsUsed).toEqual(['investigate_vault_recipes']);
    expect(calls).toHaveLength(3);
    expect(outcome.state.messages).toEqual([
      { role: 'user', text: 'Find three recipes similar to the active recipe.' },
    ]);
  });

  it('keeps internal recovery requirements out of a no-evidence failure status after an early promise', async () => {
    const vault = vaultCapability(saladVault());
    const { network, calls } = scriptedNetwork([
      reply('I will investigate the shared dinner ingredients now.'),
      'invalid_response',
    ]);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext: toolContextFor(vault) },
      initialShisoConversation(),
      'Find three dinners sharing several main ingredients.',
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBeNull();
    expect(outcome.status).toContain('could not validate');
    expect(outcome.status).not.toMatch(/Verified Vault evidence|investigate_vault_recipes|shared relationship|Application evidence requirement/i);
    expect(calls).toHaveLength(2);
    expect(String((calls[1]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'] ?? '')).toContain('shared');
  });

  it('bounds and carries the internal evidence requirement through the real turn parser and prompt', () => {
    const parsed = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Find three recipes similar to the active recipe.',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      continuation: {
        evidence_gap: `  ${'x'.repeat(1000)}  `,
      },
      model_invocations_used: 0,
      tool_calls_used: 0,
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.continuation?.evidence_gap).toHaveLength(SHISO_LIMITS.maxContinuationWorkingStateChars);
    const block = buildUserBlock(parsed!);
    expect(block).toContain('Application evidence requirement while continuing:');
    expect(block).toContain('x'.repeat(40));
    expect(block.length).toBeLessThanOrEqual(SHISO_LIMITS.maxContextChars);
  });

  it('accepts the last reply once evidence recovery reaches the existing invocation ceiling', async () => {
    const recipes = saladVault();
    const active = recipes[0]!;
    const vault = vaultCapability(recipes);
    const script = Array.from({ length: SHISO_LIMITS.maxModelInvocationsPerTurn }, (_, index) => (
      reply(`still investigating step ${index + 1}`)
    ));
    const { network, calls } = scriptedNetwork(script);
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          ...CONTEXT,
          recipe: {
            title: active.title,
            servings: active.servings,
            ingredientCount: active.ingredients.length,
            stepCount: active.instructions.length,
          },
          recipeKey: active.id,
        },
        toolContext: toolContextFor(vault, active),
      },
      initialShisoConversation(),
      'Find three recipes similar to the active recipe.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe(`still investigating step ${SHISO_LIMITS.maxModelInvocationsPerTurn}`);
    expect(outcome.toolsUsed).toEqual([]);
    expect(calls).toHaveLength(SHISO_LIMITS.maxModelInvocationsPerTurn);
    expect(outcome.state.messages).toEqual([
      { role: 'user', text: 'Find three recipes similar to the active recipe.' },
      { role: 'assistant', text: `still investigating step ${SHISO_LIMITS.maxModelInvocationsPerTurn}`, proposalCount: 0 },
    ]);
  });
});
