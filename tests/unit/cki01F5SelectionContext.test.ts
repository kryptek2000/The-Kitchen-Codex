import { beforeAll, describe, expect, it } from 'vitest';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import {
  createShisoVaultCapability,
  type ShisoVaultCapability,
} from '../../src/application/shisoVaultCapabilities';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoTurnResponse } from '../../src/core/shiso/protocol';
import { parseShisoDecision } from '../../server/shiso/conversationTurn';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';

function recipe(
  id: string,
  title: string,
  stepCount: number,
): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: `# ${title}`,
    title,
    tags: ['food/recipes'],
    category: 'Salad',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 0,
    servings: 2,
    prepTime: '5 mins',
    cookTime: '5 mins',
    totalTime: '10 mins',
    ingredients: [
      { original: '2 cups kale', name: 'kale' },
      { original: '1 lemon', name: 'lemon' },
    ],
    instructions: Array.from({ length: stepCount }, (_, index) => ({
      stepNumber: index + 1,
      text: `Detailed step ${index + 1}.`,
    })),
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function vaultFor(recipes: readonly ObsidianRecipe[]): ShisoVaultCapability {
  return createShisoVaultCapability({
    getRecipes: () => recipes,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'cki01-f5-fixture-vault', source: 'personal' }),
    getLifecycleId: () => 'cki01-f5-lifecycle',
  });
}

function recipeContext(recipeValue: ObsidianRecipe) {
  return {
    identity: recipeValue.id,
    title: recipeValue.title,
    servings: recipeValue.servings,
    ingredients: recipeValue.ingredients.map((ingredient) => ({
      text: ingredient.original,
      name: ingredient.name,
    })),
    instructions: recipeValue.instructions.map((step) => ({ text: step.text })),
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
  recipeKey: null as string | null,
  sessionIdentity: 'cki01-f5-session',
};

function contextWithRecipe(recipeValue: ObsidianRecipe) {
  return {
    ...CONTEXT,
    recipe: {
      title: recipeValue.title,
      servings: recipeValue.servings,
      ingredientCount: recipeValue.ingredients.length,
      stepCount: recipeValue.instructions.length,
    },
    recipeKey: recipeValue.id,
  };
}

function toolRequest(tool: string, args: Record<string, unknown>) {
  return { ok: true as const, kind: 'tool_request' as const, tool, args: { tool, ...args } };
}

function reply(text: string) {
  return { ok: true as const, kind: 'reply' as const, text, proposals: [] };
}

function scriptedNetwork(
  script: Array<Record<string, unknown> | 'invalid_response'>,
  hooks: { readonly onPost?: (callIndex: number) => void } = {},
) {
  const calls: Array<Record<string, unknown>> = [];
  let index = 0;
  let priorToolRequests = 0;
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
    const callIndex = calls.length;
    calls.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
    hooks.onPost?.(callIndex);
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

/**
 * Mirrors the production callback seam: selects are applied only through the
 * app callback, and the tool-context recipe reflects the current selection.
 */
function selectedContextFor(
  recipes: readonly ObsidianRecipe[],
  initialSelected: string,
  vault: ShisoVaultCapability,
) {
  let selected = initialSelected;
  const selectionCalls: string[] = [];
  const find = (id: string) => recipes.find((entry) => entry.id === id);
  const ctx = {
    session: null,
    nutrition: null,
    vault,
    get recipe() {
      const current = find(selected);
      return current === undefined ? null : recipeContext(current);
    },
    onVaultRecipeSelected: (recipeId: string) => {
      selectionCalls.push(recipeId);
      selected = recipeId;
    },
  } as unknown as ShisoToolContext;
  return {
    ctx,
    selectionCalls,
    selected: () => selected,
  };
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

describe('CKI-01-F5 — read-only investigation preserves owner selection context', () => {
  it('preserves get_vault_recipe read-only pagination arguments through the real decision parser', () => {
    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'get_vault_recipe',
      args: {
        tool: 'get_vault_recipe',
        recipe_id: 'candidate-long',
        instruction_offset: 20,
        instruction_limit: 20,
      },
    });
    expect(decision).toMatchObject({
      kind: 'tool_request',
      tool: 'get_vault_recipe',
      args: {
        tool: 'get_vault_recipe',
        recipe_id: 'candidate-long',
        instruction_offset: 20,
        instruction_limit: 20,
      },
    });
  });

  it('completes read-only candidate pagination without calling onVaultRecipeSelected', async () => {
    const owner = recipe('owner-source', 'Owner Source Salad', 1);
    const candidate = recipe('candidate-long', 'Candidate Long Salad', 30);
    const recipes = [owner, candidate];
    const vault = vaultFor(recipes);
    const before = JSON.stringify(recipes);
    const selection = selectedContextFor(recipes, owner.id, vault);
    const finalText = 'The full candidate method was reviewed read-only; it is a composed salad with a lemon dressing.';
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 2 }),
      reply('I found the candidate salad and will read the rest of its method.'),
      toolRequest('get_vault_recipe', { recipe_id: candidate.id, instruction_offset: 0, instruction_limit: 20 }),
      toolRequest('get_vault_recipe', { recipe_id: candidate.id, instruction_offset: 20, instruction_limit: 20 }),
      reply(finalText),
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: contextWithRecipe(owner),
        toolContext: selection.ctx,
      },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe(finalText);
    expect(outcome.toolsUsed).toEqual([
      'investigate_vault_recipes',
      'get_vault_recipe',
      'get_vault_recipe',
    ]);
    expect(selection.selectionCalls).toEqual([]);
    expect(selection.selected()).toBe(owner.id);
    expect((selection.ctx.recipe as { identity?: string } | null)?.identity).toBe(owner.id);
    expect(JSON.stringify(recipes)).toBe(before);
    expect(calls).toHaveLength(5);
    const firstGap = String((calls[2]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'] ?? '');
    expect(firstGap).toContain('read-only paged get_vault_recipe');
    expect(firstGap).not.toContain('select_vault_recipe');
    expect((calls[4]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
    expect(calls.every((body) => !(body['available_tools'] as readonly string[]).includes('select_vault_recipe'))).toBe(true);
  });

  it('refuses an automatic candidate selection during a read-only relationship investigation', async () => {
    const owner = recipe('owner-source', 'Owner Source Salad', 1);
    const candidate = recipe('candidate-long', 'Candidate Long Salad', 30);
    const recipes = [owner, candidate];
    const vault = vaultFor(recipes);
    const selection = selectedContextFor(recipes, owner.id, vault);
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 2 }),
      reply('I found the candidate and will page its method next.'),
      toolRequest('select_vault_recipe', { recipe_id: candidate.id }),
      toolRequest('get_vault_recipe', { recipe_id: candidate.id, instruction_offset: 0, instruction_limit: 20 }),
      toolRequest('get_vault_recipe', { recipe_id: candidate.id, instruction_offset: 20, instruction_limit: 20 }),
      reply('The candidate method was reviewed without changing the active recipe.'),
    ]);
    const outcome = await runShisoConversationTurn(
      { network, context: contextWithRecipe(owner), toolContext: selection.ctx },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.ok).toBe(true);
    expect(selection.selectionCalls).toEqual([]);
    expect(selection.selected()).toBe(owner.id);
    expect(JSON.stringify(recipes)).toBe(JSON.stringify([owner, candidate]));
    expect(calls).toHaveLength(6);
    expect(calls[3]!['observation']).toMatchObject({
      ok: false,
      tool: 'select_vault_recipe',
      code: 'operation_prohibited',
    });
    expect(outcome.toolsUsed).toEqual([
      'investigate_vault_recipes',
      'select_vault_recipe',
      'get_vault_recipe',
      'get_vault_recipe',
    ]);
  });

  it('prefers read-only active-recipe pagination when the candidate is already active', async () => {
    const longActive = recipe('active-long', 'Active Long Salad', 70);
    const vault = vaultFor([longActive]);
    const finalText = 'The full active-recipe method was reviewed with read-only pagination.';
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 1 }),
      reply('I found the active recipe details and will page its method.'),
      toolRequest('get_current_recipe', { instruction_offset: 0, instruction_limit: 20 }),
      toolRequest('get_current_recipe', { instruction_offset: 20, instruction_limit: 20 }),
      toolRequest('get_current_recipe', { instruction_offset: 40, instruction_limit: 20 }),
      toolRequest('get_current_recipe', { instruction_offset: 60, instruction_limit: 20 }),
      reply(finalText),
    ]);
    let selectionCalls = 0;
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: contextWithRecipe(longActive),
        toolContext: {
          session: null,
          nutrition: null,
          vault,
          recipe: recipeContext(longActive),
          onVaultRecipeSelected: () => { selectionCalls += 1; },
        } as unknown as ShisoToolContext,
      },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toBe(finalText);
    expect(outcome.toolsUsed).toEqual([
      'investigate_vault_recipes',
      'get_current_recipe',
      'get_current_recipe',
      'get_current_recipe',
      'get_current_recipe',
    ]);
    expect(selectionCalls).toBe(0);
    expect(calls).toHaveLength(7);
    const gap = String((calls[2]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'] ?? '');
    expect(gap).toContain('paged get_current_recipe for the active recipe');
    expect(gap).not.toContain('select_vault_recipe');
    expect((calls[6]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
  });

  it('reports an honest limitation when read-only retrieval cannot expand a truncated candidate', async () => {
    const owner = recipe('owner-source', 'Owner Source Salad', 1);
    const longCandidate = recipe('candidate-70', 'Candidate Seventy Salad', 70);
    const recipes = [owner, longCandidate];
    const vault = vaultFor(recipes);
    const selection = selectedContextFor(recipes, owner.id, vault);
    const finalReply = 'The candidate has a long method; only the read-only portion was available.';
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', recipe_ids: [longCandidate.id], limit: 1 }),
      reply('I found the candidate and will inspect its method read-only.'),
      toolRequest('get_vault_recipe', { recipe_id: longCandidate.id, instruction_offset: 0, instruction_limit: 20 }),
      reply(finalReply),
    ]);
    const outcome = await runShisoConversationTurn(
      { network, context: contextWithRecipe(owner), toolContext: selection.ctx },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.toolsUsed).toEqual(['investigate_vault_recipes', 'get_vault_recipe']);
    expect(selection.selectionCalls).toEqual([]);
    expect(selection.selected()).toBe(owner.id);
    expect(calls).toHaveLength(4);
    const recoveryGap = String((calls[3]!['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'] ?? '');
    expect(recoveryGap).toContain('instructions 20/70 truncated');
    expect(recoveryGap).toContain('without changing the active recipe');
    expect(recoveryGap).not.toContain('select_vault_recipe');
    expect(outcome.message).toContain(finalReply);
    expect(outcome.message).toContain('Evidence limitation:');
    expect(outcome.message).toContain('20 of 70 instructions captured (truncated/incomplete)');
    expect(outcome.message).not.toMatch(/Application evidence|get_current_recipe|select_vault_recipe/);
  });

  it('preserves the original owner selection on cancellation during recovery', async () => {
    const owner = recipe('owner-source', 'Owner Source Salad', 1);
    const candidate = recipe('candidate-long', 'Candidate Long Salad', 30);
    const recipes = [owner, candidate];
    const vault = vaultFor(recipes);
    const selection = selectedContextFor(recipes, owner.id, vault);
    const controller = new AbortController();
    const { network } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 2 }),
      reply('I found the candidate and will page its method.'),
      toolRequest('get_vault_recipe', { recipe_id: candidate.id, instruction_offset: 0, instruction_limit: 20 }),
      reply('This response should be discarded after cancellation.'),
    ], {
      onPost: (callIndex) => {
        if (callIndex === 3) controller.abort();
      },
    });
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: contextWithRecipe(owner),
        toolContext: selection.ctx,
        signal: controller.signal,
      },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.cancelled).toBe(true);
    expect(outcome.message).toBeNull();
    expect(selection.selectionCalls).toEqual([]);
    expect(selection.selected()).toBe(owner.id);
    expect((selection.ctx.recipe as { identity?: string } | null)?.identity).toBe(owner.id);
    expect(JSON.stringify(recipes)).toBe(JSON.stringify([owner, candidate]));
  });

  it('preserves the original owner selection on provider failure during recovery', async () => {
    const owner = recipe('owner-source', 'Owner Source Salad', 1);
    const candidate = recipe('candidate-long', 'Candidate Long Salad', 30);
    const recipes = [owner, candidate];
    const vault = vaultFor(recipes);
    const selection = selectedContextFor(recipes, owner.id, vault);
    const { network, calls } = scriptedNetwork([
      toolRequest('investigate_vault_recipes', { mode: 'compare', query: 'salad', limit: 2 }),
      'invalid_response',
    ]);
    const outcome = await runShisoConversationTurn(
      { network, context: contextWithRecipe(owner), toolContext: selection.ctx },
      initialShisoConversation(),
      'Compare one salad recipe and recommend it.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message ?? '').toContain('Vault investigation (compare)');
    expect(selection.selectionCalls).toEqual([]);
    expect(selection.selected()).toBe(owner.id);
    expect((selection.ctx.recipe as { identity?: string } | null)?.identity).toBe(owner.id);
    expect(JSON.stringify(recipes)).toBe(JSON.stringify([owner, candidate]));
    expect(outcome.toolsUsed).toEqual(['investigate_vault_recipes']);
    expect(calls).toHaveLength(2);
  });

  it('preserves explicit user-requested recipe selection', async () => {
    const owner = recipe('owner-source', 'Owner Source Salad', 1);
    const candidate = recipe('candidate-long', 'Candidate Long Salad', 30);
    const recipes = [owner, candidate];
    const vault = vaultFor(recipes);
    const selection = selectedContextFor(recipes, owner.id, vault);
    const { network } = scriptedNetwork([
      toolRequest('select_vault_recipe', { recipe_id: candidate.id }),
      reply('Selected Candidate Long Salad.'),
    ]);
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: CONTEXT,
        toolContext: {
          ...selection.ctx,
          // Explicit selection is a legitimate app-state transition.
          recipe: null,
        } as ShisoToolContext,
      },
      initialShisoConversation(),
      'Select the Candidate Long Salad recipe.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.message).toBe('Selected Candidate Long Salad.');
    expect(outcome.toolsUsed).toEqual(['select_vault_recipe']);
    expect(selection.selectionCalls).toEqual([candidate.id]);
    expect(selection.selected()).toBe(candidate.id);
  });
});
