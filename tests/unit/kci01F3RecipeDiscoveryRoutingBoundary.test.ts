import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { RECIPE_DISCOVERY_VERSION } from '../../src/application/recipeDiscovery';
import type {
  ShisoRecipeDiscoveryCandidate,
  ShisoRecipeDiscoveryResult,
  ShisoRecipeImportOutcome,
  ShisoTurnResponse,
} from '../../src/core/shiso/protocol';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null });
});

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
  sessionIdentity: 'kci01-f3-routing-session',
};

const CANDIDATE_A: ShisoRecipeDiscoveryCandidate = {
  candidate_id: 'recipe-candidate-0123456789abcdef01234567',
  url: 'https://www.example-kitchen.test/recipes/bobby-flay-burger',
  title: 'Bobby Flay Burger | Example Kitchen',
  source_name: 'example-kitchen.test',
  selection_note: 'Published recipe page.',
  verification: 'provider_search_candidate',
};
const CANDIDATE_B: ShisoRecipeDiscoveryCandidate = {
  candidate_id: 'recipe-candidate-abcdef0123456789abcdef01',
  url: 'https://www.example-kitchen.test/recipes/bobby-flay-grilled-burger',
  title: 'Bobby Flay Grilled Burger | Example Kitchen',
  source_name: 'example-kitchen.test',
  selection_note: 'Second cited recipe page.',
  verification: 'provider_search_candidate',
};

function toolRequest(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  return { ok: true, kind: 'tool_request', tool, args: { tool, ...args } };
}

function reply(text: string): Record<string, unknown> {
  return { ok: true, kind: 'reply', text, proposals: [] };
}

function scriptedNetwork(script: Array<Record<string, unknown>>): NetworkAdapter {
  let index = 0;
  return {
    post: async (path: string) => {
      if (path !== '/api/shiso/turn') return { status: 404, ok: false, data: undefined };
      const next = script[index] ?? reply('No scripted response remains.');
      index += 1;
      const data = {
        ...next,
        model_invocations_used: index,
        tool_calls_used: index - 1,
      } as unknown as ShisoTurnResponse;
      return { status: 200, ok: true, data };
    },
    get: async () => ({ status: 404, ok: false, data: undefined }),
    request: async () => ({ status: 404, ok: false, data: undefined }),
  } as unknown as NetworkAdapter;
}

function discoverySuccess(query: string, candidates: readonly ShisoRecipeDiscoveryCandidate[]): ShisoRecipeDiscoveryResult {
  return {
    ok: true,
    request_version: RECIPE_DISCOVERY_VERSION,
    query,
    candidates,
    queries: ['bobby flay burger recipe'],
    limitations: [],
    partial: false,
    cancelled: false,
    search_attempted: true,
    ai_attempted: true,
    discovery_route: { provider: 'fixture-research', model: 'fixture-model' },
  };
}

function importSuccess(candidate: ShisoRecipeDiscoveryCandidate): ShisoRecipeImportOutcome {
  return {
    ok: true,
    status: 'imported',
    message: `Imported "${candidate.title}" into an UNSAVED working recipe.`,
    working_recipe_id: 'wr-1',
    candidate_id: candidate.candidate_id,
    source_url: candidate.url,
    source_attribution: 'Bobby Flay',
    title: candidate.title,
    yield_label: '4 servings',
    servings: null,
    ingredient_count: 2,
    step_count: 2,
    extraction_status: 'complete',
    extraction_issues: [],
    ingredient_choices: [],
    requires_review: false,
    requires_choices: false,
    requested_author: 'Bobby Flay',
    extracted_author: 'Bobby Flay',
    author_verification: 'verified_match',
    saved: false,
  };
}

describe('KCI-01-F3 recipe discovery routing boundary regressions', () => {
  it('selects or opens a capitalized existing Vault recipe without starting web discovery', async () => {
    for (const message of [
      'Select the Candidate Long Salad recipe.',
      'Open the Candidate Long Salad recipe.',
      'Choose the Candidate Long Salad recipe.',
    ]) {
      const selectRecipe = vi.fn((id: string) => ({ recipe_id: id, title: 'Candidate Long Salad' }));
      const onVaultRecipeSelected = vi.fn();
      const discoverRecipes = vi.fn(async () => {
        throw new Error('web discovery must not run for an existing Vault selection');
      });
      const outcome = await runShisoConversationTurn(
        {
          network: scriptedNetwork([
            toolRequest('select_vault_recipe', { recipe_id: 'candidate-long' }),
            reply('Selected Candidate Long Salad.'),
          ]),
          context: CONTEXT,
          toolContext: {
            session: null,
            recipe: null,
            nutrition: null,
            vault: { selectRecipe } as never,
            onVaultRecipeSelected,
            discoverRecipes,
          } as unknown as ShisoToolContext,
        },
        initialShisoConversation(),
        message,
      );

      expect(outcome.ok, message).toBe(true);
      expect(outcome.message, message).toBe('Selected Candidate Long Salad.');
      expect(outcome.toolsUsed, message).toEqual(['select_vault_recipe']);
      expect(selectRecipe, message).toHaveBeenCalledWith('candidate-long');
      expect(onVaultRecipeSelected, message).toHaveBeenCalledWith('candidate-long');
      expect(discoverRecipes, message).not.toHaveBeenCalled();
      expect(outcome.recipeDiscoveryWorkflow, message).toBeUndefined();
    }
  });

  it('does not force web search for ambiguous or author-like requests without external evidence', async () => {
    for (const message of [
      'Find a Bobby Flay recipe for dinner.',
      'Find a chicken recipe for dinner.',
      'Pick a Gordon Ramsay chicken recipe for dinner.',
      'What should I cook tonight?',
    ]) {
      const discoverRecipes = vi.fn(async () => discoverySuccess('Bobby Flay recipe', [CANDIDATE_A]));
      const importRecipe = vi.fn(async () => importSuccess(CANDIDATE_A));
      const saveWorkingRecipe = vi.fn(async () => ({ ok: true as const, saved: true as const, message: 'Saved.' }));
      const outcome = await runShisoConversationTurn(
        {
          network: scriptedNetwork([reply('I can help with dinner ideas without starting a web search.')]),
          context: CONTEXT,
          toolContext: {
            session: null,
            recipe: null,
            nutrition: null,
            discoverRecipes,
            importRecipe,
            saveWorkingRecipe,
          } as unknown as ShisoToolContext,
        },
        initialShisoConversation(),
        message,
      );
      expect(outcome.ok, message).toBe(true);
      expect(outcome.message, message).toBe('I can help with dinner ideas without starting a web search.');
      expect(discoverRecipes, message).not.toHaveBeenCalled();
      expect(importRecipe, message).not.toHaveBeenCalled();
      expect(saveWorkingRecipe, message).not.toHaveBeenCalled();
      expect(outcome.recipeDiscoveryWorkflow, message).toBeUndefined();
    }
  });

  it('honors an explicit random-selection request among eligible cited candidates and keeps canonical Save authority', async () => {
    let importedCandidateId: string | undefined;
    let imported = false;
    const discoverRecipes = vi.fn(async ({ query }: { readonly query: string }) =>
      discoverySuccess(query, [CANDIDATE_A, CANDIDATE_B]));
    const importRecipe = vi.fn(async ({ candidateId }: { readonly candidateId?: string }) => {
      const candidate = candidateId === CANDIDATE_B.candidate_id ? CANDIDATE_B : CANDIDATE_A;
      importedCandidateId = candidate.candidate_id;
      imported = true;
      return importSuccess(candidate);
    });
    const saveWorkingRecipe = vi.fn(async () => ({
      ok: true as const,
      saved: true as const,
      message: 'Recipe saved successfully to the Vault.',
    }));
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      const outcome = await runShisoConversationTurn(
        {
          network: scriptedNetwork([reply('I will search the web and import a recipe.')]),
          context: CONTEXT,
          toolContext: {
            session: null,
            get recipe() {
              return imported
                ? {
                    identity: 'wr-1',
                    title: importedCandidateId === CANDIDATE_B.candidate_id
                      ? 'Bobby Flay Grilled Burger'
                      : 'Bobby Flay Burger',
                    servings: 4,
                    ingredients: [],
                    instructions: [],
                  }
                : null;
            },
            nutrition: null,
            discoverRecipes,
            importRecipe,
            saveWorkingRecipe,
          } as unknown as ShisoToolContext,
        },
        initialShisoConversation(),
        'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.',
      );

      expect(outcome.ok).toBe(true);
      expect(outcome.toolsUsed).toEqual(['discover_recipes', 'discover_recipes', 'import_recipe', 'save_working_recipe']);
      expect(discoverRecipes).toHaveBeenCalledTimes(2);
      expect(importRecipe).toHaveBeenCalledTimes(1);
      expect(importRecipe).toHaveBeenCalledWith(expect.objectContaining({ candidateId: CANDIDATE_B.candidate_id }));
      expect(saveWorkingRecipe).toHaveBeenCalledTimes(1);
      expect(outcome.message).toMatch(/Recipe saved successfully/i);
      expect(outcome.recipeDiscoveryWorkflow?.completed).toBe(true);
    } finally {
      random.mockRestore();
    }
  });
});
