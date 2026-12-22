import { beforeAll, describe, expect, it, vi } from 'vitest';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  RECIPE_DISCOVERY_ENDPOINT,
  RECIPE_DISCOVERY_VERSION,
  requestRecipeDiscovery,
} from '../../src/application/recipeDiscovery';
import {
  SHISO_DECISION_SCHEMA,
  SHISO_LIMITS,
  SHISO_TOOL_NAMES,
  type ShisoRecipeDiscoveryCandidate,
  type ShisoRecipeDiscoveryResult,
  type ShisoRecipeImportOutcome,
} from '../../src/core/shiso/protocol';
import { parseShisoDecision, buildShisoSystemPrompt } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

const CANDIDATE_URL = 'https://www.example-kitchen.test/recipes/lasagna';
const CANDIDATE_ID = 'recipe-candidate-0123456789abcdef01234567';
const CANDIDATE: ShisoRecipeDiscoveryCandidate = {
  candidate_id: CANDIDATE_ID,
  url: CANDIDATE_URL,
  title: 'Authentic Italian Lasagna | Example Kitchen',
  source_name: 'example-kitchen.test',
  selection_note: 'Direct recipe page.',
  verification: 'provider_search_candidate',
};

function discoverySuccess(overrides: Partial<ShisoRecipeDiscoveryResult & { ok: true }> = {}): ShisoRecipeDiscoveryResult {
  return {
    ok: true,
    request_version: RECIPE_DISCOVERY_VERSION,
    query: 'Find an authentic Italian lasagna recipe online',
    candidates: [CANDIDATE],
    queries: ['authentic italian lasagna recipe'],
    limitations: [],
    partial: false,
    cancelled: false,
    search_attempted: true,
    ai_attempted: true,
    discovery_route: { provider: 'fixture-research', model: 'fixture-model' },
    ...overrides,
  };
}

function context(overrides: Partial<ShisoToolContext> = {}): ShisoToolContext {
  return {
    session: null,
    recipe: null,
    nutrition: null,
    ...overrides,
  } as ShisoToolContext;
}

const importSuccess: ShisoRecipeImportOutcome = {
  ok: true,
  status: 'imported',
  message: 'Imported into an unsaved working recipe.',
  working_recipe_id: 'wr-1',
  candidate_id: CANDIDATE_ID,
  source_url: CANDIDATE_URL,
  source_attribution: 'Example Kitchen',
  title: 'Authentic Italian Lasagna',
  yield_label: '8 servings',
  servings: null,
  ingredient_count: 12,
  step_count: 5,
  extraction_status: 'complete',
  extraction_issues: [],
  ingredient_choices: [],
  requires_review: false,
  requires_choices: false,
  saved: false,
};

describe('KCI-01 — SHISO recipe discovery and import tools', () => {
  it('adds exactly two closed capabilities with bounded schema fields', () => {
    expect(SHISO_TOOL_NAMES).toContain('discover_recipes');
    expect(SHISO_TOOL_NAMES).toContain('import_recipe');
    expect(SHISO_TOOL_NAMES).toHaveLength(38);
    const schema = JSON.stringify(SHISO_DECISION_SCHEMA);
    expect(schema).toContain('discover_recipes');
    expect(schema).toContain('import_recipe');
    expect(schema).toContain('max_results');
    expect(schema).toContain('candidate_id');
    expect(schema).toContain('url');
    const prompt = buildShisoSystemPrompt(readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Find a recipe online.',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      model_invocations_used: 0,
      tool_calls_used: 0,
    })!);
    expect(prompt).toContain('discover_recipes');
    expect(prompt).toContain('import_recipe');
  });

  it('parses bounded discovery/import arguments and refuses unknown or malformed forms', () => {
    const discover = parseShisoDecision({
      kind: 'tool_request',
      tool: 'discover_recipes',
      args: { tool: 'discover_recipes', query: '  lasagna online  ', max_results: 3 },
    });
    expect(discover).toEqual({
      kind: 'tool_request',
      tool: 'discover_recipes',
      args: { tool: 'discover_recipes', query: 'lasagna online', max_results: 3 },
    });
    const byCandidate = parseShisoDecision({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { candidate_id: `  ${CANDIDATE_ID}  ` },
    });
    expect(byCandidate).toEqual({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { tool: 'import_recipe', candidate_id: CANDIDATE_ID },
    });
    const byUrl = parseShisoDecision({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { url: ' https://example-kitchen.test/recipes/lasagna ' },
    });
    expect(byUrl).toEqual({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { tool: 'import_recipe', url: 'https://example-kitchen.test/recipes/lasagna' },
    });
    for (const malformed of [
      { query: 'lasagna', max_results: 6 },
      { query: 'lasagna', rollout: true },
      { query: '' },
    ]) {
      const decision = parseShisoDecision({ kind: 'tool_request', tool: 'discover_recipes', args: malformed });
      expect(decision?.kind).toBe('tool_request');
      if (decision?.kind !== 'tool_request') continue;
      // Invalid args preserve the tool identity for a precise browser refusal.
      expect(decision.tool).toBe('discover_recipes');
      expect(decision.args).toEqual({ tool: 'discover_recipes', query: '' });
    }
    for (const malformed of [
      {},
      { candidate_id: CANDIDATE_ID, url: CANDIDATE_URL },
      { url: 'javascript:alert(1)' },
      { url: 'https://user:pass@example.test/recipe' },
      { url: 'ftp://example.test/recipe' },
      { candidate_id: 'x'.repeat(201) },
      { url: 'https://example.test/recipe', extra: true },
    ]) {
      const decision = parseShisoDecision({ kind: 'tool_request', tool: 'import_recipe', args: malformed });
      expect(decision?.kind).toBe('tool_request');
      if (decision?.kind !== 'tool_request') continue;
      expect(decision.tool).toBe('import_recipe');
      expect(decision.args).toEqual({ tool: 'import_recipe' });
    }
  });

  it('executes discovery as candidate-only, read-only observation data', async () => {
    const discoverRecipes = vi.fn(async () => discoverySuccess());
    const observation = await executeShisoTool(
      { tool: 'discover_recipes', query: 'Find an authentic Italian lasagna recipe online', max_results: 3 },
      context({ discoverRecipes }),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(discoverRecipes).toHaveBeenCalledWith(expect.objectContaining({ query: 'Find an authentic Italian lasagna recipe online', maxResults: 3 }));
    expect(observation.summary).toMatch(/search candidates only/i);
    expect(observation.summary).toMatch(/no page has been extracted, imported or saved/i);
    expect(observation.data).toMatchObject({
      verification: 'provider_search_candidate',
      extracted: false,
      imported: false,
      saved: false,
    });
    expect((observation.data['candidates'] as unknown[]).length).toBe(1);
  });

  it('surfaces the bounded requested-author constraint in discovery observations without claiming authorship verification', async () => {
    const observation = await executeShisoTool(
      { tool: 'discover_recipes', query: 'Find a recipe by Bobby Flay online' },
      context({
        discoverRecipes: vi.fn(async () => discoverySuccess({
          query: 'Find a recipe by Bobby Flay online',
          requested_author: 'Bobby Flay',
        })),
      }),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.data['requested_author']).toBe('Bobby Flay');
    expect(observation.summary).toMatch(/Requested author constraint preserved/i);
    expect(observation.summary).toMatch(/not proof/i);
    expect(observation.summary).not.toMatch(/author verified|verified match/i);

    const malformedAuthor = await executeShisoTool(
      { tool: 'discover_recipes', query: 'Find a recipe online' },
      context({
        discoverRecipes: vi.fn(async () => discoverySuccess({ requested_author: '' })),
      }),
    );
    expect(malformedAuthor).toMatchObject({ ok: false, code: 'recipe_discovery_unavailable' });
  });

  it('fails closed when discovery is unmounted, returns no candidates, malformed data or is cancelled', async () => {
    const missing = await executeShisoTool({ tool: 'discover_recipes', query: 'lasagna' }, context());
    expect(missing).toMatchObject({ ok: false, tool: 'discover_recipes', code: 'recipe_discovery_unavailable' });

    const noCandidates = await executeShisoTool(
      { tool: 'discover_recipes', query: 'lasagna' },
      context({ discoverRecipes: vi.fn(async () => ({ ok: false as const, code: 'no_candidates', message: 'No genuine recipe page matching that request was found.' })) }),
    );
    expect(noCandidates).toMatchObject({ ok: false, code: 'no_recipe_candidates' });

    const malformed = await executeShisoTool(
      { tool: 'discover_recipes', query: 'lasagna' },
      context({ discoverRecipes: vi.fn(async () => discoverySuccess({
        candidates: [{ ...CANDIDATE, verification: 'inspected_source' } as never],
      })) }),
    );
    expect(malformed).toMatchObject({ ok: false, code: 'recipe_discovery_unavailable' });

    const wrongQuery = await executeShisoTool(
      { tool: 'discover_recipes', query: 'lasagna' },
      context({ discoverRecipes: vi.fn(async () => discoverySuccess({ query: 'different query' })) }),
    );
    expect(wrongQuery).toMatchObject({ ok: false, code: 'recipe_discovery_unavailable' });

    const controller = new AbortController();
    controller.abort();
    const aborted = await executeShisoTool(
      { tool: 'discover_recipes', query: 'lasagna' },
      context({ discoverRecipes: vi.fn(async () => discoverySuccess()) }),
      controller.signal,
    );
    expect(aborted).toMatchObject({ ok: false, code: 'recipe_discovery_unavailable' });

    const invalid = await executeShisoTool(
      { tool: 'discover_recipes', query: 'lasagna', max_results: 99 },
      context({ discoverRecipes: vi.fn(async () => discoverySuccess()) }),
    );
    expect(invalid).toMatchObject({ ok: false, code: 'invalid_arguments' });
  });

  it('imports a direct URL or selected candidate only through the application port and never saves', async () => {
    const importRecipe = vi.fn(async () => importSuccess);
    const viaUrl = await executeShisoTool(
      { tool: 'import_recipe', url: 'https://example-kitchen.test/recipes/lasagna' },
      context({ importRecipe }),
    );
    expect(viaUrl.ok).toBe(true);
    if (!viaUrl.ok) return;
    expect(importRecipe).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://example-kitchen.test/recipes/lasagna' }));
    expect(viaUrl.data).toMatchObject({ imported: true, saved: false, extraction_status: 'complete' });
    expect(viaUrl.summary).toMatch(/UNSAVED working recipe/i);
    expect(viaUrl.summary).toMatch(/Nothing has been saved to the Vault/i);

    importRecipe.mockClear();
    const viaCandidate = await executeShisoTool(
      { tool: 'import_recipe', candidate_id: CANDIDATE_ID },
      context({ importRecipe }),
    );
    expect(viaCandidate.ok).toBe(true);
    expect(importRecipe).toHaveBeenCalledWith(expect.objectContaining({ candidateId: CANDIDATE_ID }));
  });

  it('reports incomplete imports and ingredient alternatives honestly without claiming review or save', async () => {
    const outcome: ShisoRecipeImportOutcome = {
      ...importSuccess,
      status: 'incomplete',
      extraction_status: 'incomplete',
      extraction_issues: ['No cooking instructions were extracted.'],
      ingredient_choices: [{
        label: 'Cheese',
        options: [
          { label: 'Option 1', ingredient_count: 2 },
          { label: 'Option 2', ingredient_count: 1 },
        ],
      }],
      requires_review: true,
      requires_choices: true,
      saved: false,
    };
    const observation = await executeShisoTool(
      { tool: 'import_recipe', url: CANDIDATE_URL },
      context({ importRecipe: vi.fn(async () => outcome) }),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.summary).toMatch(/INCOMPLETE/i);
    expect(observation.summary).toMatch(/requires review/i);
    expect(observation.summary).toMatch(/ingredient alternative/i);
    expect(observation.data).toMatchObject({
      saved: false,
      extraction_status: 'incomplete',
      requires_review: true,
      requires_choices: true,
    });
    expect(observation.data['extraction_issues']).toEqual(['No cooking instructions were extracted.']);
  });

  it('reports authored-identity verification and mismatch/unverified failures truthfully', async () => {
    const verified = await executeShisoTool(
      { tool: 'import_recipe', candidate_id: CANDIDATE_ID },
      context({
        importRecipe: vi.fn(async () => ({
          ...importSuccess,
          requested_author: 'Bobby Flay',
          extracted_author: 'Bobby Flay',
          author_verification: 'verified_match' as const,
        })),
      }),
    );
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.data).toMatchObject({
      requested_author: 'Bobby Flay',
      extracted_author: 'Bobby Flay',
      author_verification: 'verified_match',
      saved: false,
    });
    expect(verified.summary).toMatch(/Verified source authorship/i);

    for (const code of ['recipe_author_mismatch', 'recipe_author_unverified'] as const) {
      const rejected = await executeShisoTool(
        { tool: 'import_recipe', candidate_id: CANDIDATE_ID },
        context({
          importRecipe: vi.fn(async (): Promise<ShisoRecipeImportOutcome> => ({
            ok: false,
            status: 'rejected',
            code,
            message: 'The requested author could not be verified. Nothing was imported.',
            saved: false,
          })),
        }),
      );
      expect(rejected).toMatchObject({ ok: false, code });
      expect(rejected).not.toHaveProperty('data');
    }
  });

  it('refuses missing owner, unauthorized/rejected import outcomes, malformed outcomes and prohibited turns', async () => {
    const missing = await executeShisoTool({ tool: 'import_recipe', url: CANDIDATE_URL }, context());
    expect(missing).toMatchObject({ ok: false, code: 'recipe_import_unavailable' });

    for (const malformed of [
      { tool: 'import_recipe' } as never,
      { tool: 'import_recipe', candidate_id: CANDIDATE_ID, url: CANDIDATE_URL } as never,
      { tool: 'import_recipe', url: 'javascript:alert(1)' } as never,
    ]) {
      const observation = await executeShisoTool(malformed, context({ importRecipe: vi.fn(async () => importSuccess) }));
      expect(observation).toMatchObject({ ok: false, code: 'invalid_arguments' });
    }

    const unauthorized = await executeShisoTool(
      { tool: 'import_recipe', url: CANDIDATE_URL },
      context({
        importRecipe: vi.fn(async (): Promise<ShisoRecipeImportOutcome> => ({
          ok: false,
          status: 'rejected',
          code: 'recipe_url_not_authorized',
          message: 'That URL was not supplied by the owner.',
          saved: false,
        })),
      }),
    );
    expect(unauthorized).toMatchObject({ ok: false, code: 'recipe_url_not_authorized' });

    const existing = await executeShisoTool(
      { tool: 'import_recipe', candidate_id: CANDIDATE_ID },
      context({
        importRecipe: vi.fn(async (): Promise<ShisoRecipeImportOutcome> => ({
          ok: false,
          status: 'rejected',
          code: 'existing_working_recipe',
          message: 'An unsaved working recipe already exists.',
          saved: false,
        })),
      }),
    );
    expect(existing).toMatchObject({ ok: false, code: 'existing_working_recipe' });

    const claimsSaved = await executeShisoTool(
      { tool: 'import_recipe', url: CANDIDATE_URL },
      context({ importRecipe: vi.fn(async () => ({ ...importSuccess, saved: true as never })) }),
    );
    expect(claimsSaved).toMatchObject({ ok: false, code: 'recipe_import_rejected' });

    const readOnly = await executeShisoTool(
      { tool: 'import_recipe', url: CANDIDATE_URL },
      context({
        importRecipe: vi.fn(async () => importSuccess),
        turnRestrictions: {
          version: 'shiso_turn_restrictions_v1',
          readOnly: true,
          prohibitWorkingReviewMutation: true,
          prohibitRecipeMutation: true,
          prohibitApply: true,
          prohibitSave: true,
          prohibitVaultAccess: false,
          restricted: true,
        },
      }),
    );
    expect(readOnly).toMatchObject({ ok: false, code: 'operation_prohibited' });
  });

  it('validates and bounds the client discovery transport response', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const network = {
      post: async (path: string, body: unknown) => {
        calls.push({ path, body });
        return { status: 200, ok: true, data: discoverySuccess() };
      },
    } as unknown as NetworkAdapter;
    const result = await requestRecipeDiscovery({
      network,
      query: 'Find an authentic Italian lasagna recipe online',
      maxResults: 3,
    });
    expect(result.ok).toBe(true);
    expect(calls[0]).toEqual({
      path: RECIPE_DISCOVERY_ENDPOINT,
      body: {
        request_version: RECIPE_DISCOVERY_VERSION,
        query: 'Find an authentic Italian lasagna recipe online',
        max_results: 3,
      },
    });
    if (result.ok) {
      expect(result.candidates[0]?.verification).toBe('provider_search_candidate');
    }

    // Requested-author constraint is sent and must be echoed exactly.
    const authorCalls: Array<{ path: string; body: unknown }> = [];
    const authorNetwork = {
      post: async (path: string, body: unknown) => {
        authorCalls.push({ path, body });
        return {
          status: 200,
          ok: true,
          data: discoverySuccess({
            query: 'Find a recipe by Bobby Flay online',
            requested_author: 'Bobby Flay',
          }),
        };
      },
    } as unknown as NetworkAdapter;
    const withAuthor = await requestRecipeDiscovery({
      network: authorNetwork,
      query: 'Find a recipe by Bobby Flay online',
      requestedAuthor: 'Bobby Flay',
    });
    expect(withAuthor.ok).toBe(true);
    expect(authorCalls[0]?.body).toMatchObject({ requested_author: 'Bobby Flay' });
    if (withAuthor.ok) expect(withAuthor.requested_author).toBe('Bobby Flay');

    const missingEcho = {
      post: async () => ({
        status: 200,
        ok: true,
        data: discoverySuccess({ query: 'Find a recipe by Bobby Flay online' }),
      }),
    } as unknown as NetworkAdapter;
    expect(await requestRecipeDiscovery({
      network: missingEcho,
      query: 'Find a recipe by Bobby Flay online',
      requestedAuthor: 'Bobby Flay',
    })).toMatchObject({ ok: false, code: 'invalid_response' });

    const mismatchedEcho = {
      post: async () => ({
        status: 200,
        ok: true,
        data: discoverySuccess({
          query: 'Find a recipe by Bobby Flay online',
          requested_author: 'Someone Else',
        }),
      }),
    } as unknown as NetworkAdapter;
    expect(await requestRecipeDiscovery({
      network: mismatchedEcho,
      query: 'Find a recipe by Bobby Flay online',
      requestedAuthor: 'Bobby Flay',
    })).toMatchObject({ ok: false, code: 'invalid_response' });

    expect(await requestRecipeDiscovery({
      network: authorNetwork,
      query: 'Find a recipe online',
      requestedAuthor: 'x'.repeat(121),
    })).toMatchObject({ ok: false, code: 'invalid_request' });

    const malformedNetwork = {
      post: async () => ({
        status: 200,
        ok: true,
        data: discoverySuccess({ candidates: [{ ...CANDIDATE, url: 'http://insecure.test/x' } as never] }),
      }),
    } as unknown as NetworkAdapter;
    expect(await requestRecipeDiscovery({ network: malformedNetwork, query: 'lasagna' })).toMatchObject({
      ok: false,
      code: 'invalid_response',
    });

    const unavailableNetwork = {
      post: async () => ({
        status: 200,
        ok: true,
        data: { ok: false, code: 'WEB_RESEARCH_UNAVAILABLE', message: 'No research provider selected.' },
      }),
    } as unknown as NetworkAdapter;
    expect(await requestRecipeDiscovery({ network: unavailableNetwork, query: 'lasagna' })).toMatchObject({
      ok: false,
      code: 'web_unavailable',
      message: 'No research provider selected.',
    });
  });

  it('keeps research-class budget alignment for discovery on the wire contract', () => {
    expect(SHISO_LIMITS.maxRecipeDiscoveryResults).toBe(5);
    expect(SHISO_LIMITS.maxRecipeDiscoveryQueryChars).toBe(500);
    const parsed = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Find lasagna online.',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      observation: { ok: true, tool: 'discover_recipes', summary: 'candidates', data: {} },
      model_invocations_used: 2,
      tool_calls_used: 1,
      research_calls_used: 1,
    });
    expect(parsed?.observation?.tool).toBe('discover_recipes');
  });
});
