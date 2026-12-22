/**
 * KCI-01-F2 — native-provider recipe discovery execution reliability.
 *
 * These tests exercise the real browser turn loop through the real server
 * `runShisoTurn` decision boundary and the real native ChatGPT-plan adapter /
 * loopback bridge client. Only the loopback `/v1/infer` model and the browser
 * discovery/import ports are scripted; no live account or paid provider call is
 * used.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import {
  parseShisoDecision,
  runShisoTurn,
  SHISO_TEXT_DECISION_CONTRACT,
  buildShisoSystemPrompt,
} from '../../server/shiso/conversationTurn';
import { parseTextSelectionHeader } from '../../server/ai/parseSelectionMetadata';
import { getRegisteredProviders } from '../../server/ai/providerRegistry';
import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  refreshChatGptPlanCatalog,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import {
  initialShisoConversation,
  runShisoConversationTurn,
  type ShisoConversationState,
} from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import {
  createRecipeDiscoveryObjective,
  isRecipeDiscoveryConfirmation,
} from '../../src/core/shiso/recipeDiscoveryIntent';
import { mergeTurnRestrictions, classifyTurnRestrictions } from '../../src/core/shiso/turnRestrictions';
import type {
  ShisoRecipeDiscoveryCandidate,
  ShisoRecipeDiscoveryResult,
  ShisoRecipeImportOutcome,
  ShisoTurnResponse,
} from '../../src/core/shiso/protocol';

const TOKEN = 'f'.repeat(64);
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-plan-test';
const CANDIDATE: ShisoRecipeDiscoveryCandidate = {
  candidate_id: 'recipe-candidate-0123456789abcdef01234567',
  url: 'https://www.example-kitchen.test/recipes/bobby-flay-burger',
  title: 'Bobby Flay Burger | Example Kitchen',
  source_name: 'example-kitchen.test',
  selection_note: 'Published recipe page.',
  verification: 'provider_search_candidate',
};

interface BridgeInferRequest {
  readonly model?: string;
  readonly instructions?: string;
  readonly input?: ReadonlyArray<{ readonly role?: string; readonly content?: string }>;
}

let bridgeServer: http.Server;
let bridgeUrl = '';
let bridgeScript: string[] = [];
let bridgeInferRequests: BridgeInferRequest[] = [];
let bridgeModelAvailable = true;

function json(res: http.ServerResponse, value: unknown) {
  const body = JSON.stringify(value);
  res.statusCode = 200;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

beforeAll(async () => {
  bridgeServer = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      json(res, {
        ok: true,
        connected: bridgeModelAvailable,
        planEnabled: bridgeModelAvailable,
        activeAccountKey: bridgeModelAvailable ? ACCOUNT : null,
        models: bridgeModelAvailable ? [{ id: MODEL, name: 'ChatGPT Plan Test' }] : [],
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as BridgeInferRequest;
        bridgeInferRequests.push(body);
        const text = bridgeScript.shift() ?? '';
        if (!text) {
          res.statusCode = 500;
          res.end();
          return;
        }
        json(res, {
          ok: true,
          value: { requestId: `infer-${bridgeInferRequests.length}`, model: MODEL, text, completed: true },
        });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => bridgeServer.listen(0, '127.0.0.1', resolve));
  const address = bridgeServer.address();
  if (!address || typeof address === 'string') throw new Error('No bridge port.');
  bridgeUrl = `http://127.0.0.1:${address.port}`;
  await hydrateAiSelections({ get: async () => null } as never);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
  await new Promise<void>((resolve) => bridgeServer.close(() => resolve()));
});

beforeEach(async () => {
  bridgeScript = [];
  bridgeInferRequests = [];
  bridgeModelAvailable = true;
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, bridgeUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  resetChatGptPlanCatalogForTests();
  await refreshChatGptPlanCatalog();
});

function nativeSelection() {
  return parseTextSelectionHeader({
    'x-kitchen-ai-text-selection': JSON.stringify({
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: MODEL,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    }),
  });
}

function toolRequest(tool: string, args: Record<string, unknown>) {
  return JSON.stringify({ kind: 'tool_request', tool, args: { tool, ...args } });
}

function discoverySuccess(query: string): ShisoRecipeDiscoveryResult {
  return {
    ok: true,
    request_version: 'shiso_recipe_discovery_v1',
    query,
    candidates: [CANDIDATE],
    queries: [`${query} recipe`],
    limitations: [],
    partial: false,
    cancelled: false,
    search_attempted: true,
    ai_attempted: true,
    discovery_route: { provider: 'fixture-research', model: 'fixture-model' },
  };
}

function importSuccess(): ShisoRecipeImportOutcome {
  return {
    ok: true,
    status: 'imported',
    message: 'Imported "Bobby Flay Burger" into an UNSAVED working recipe.',
    working_recipe_id: 'wr-1',
    candidate_id: CANDIDATE.candidate_id,
    source_url: CANDIDATE.url,
    source_attribution: 'Bobby Flay',
    title: 'Bobby Flay Burger',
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

function nativeNetwork(): { readonly network: NetworkAdapter; readonly sent: Array<Record<string, unknown>> } {
  const sent: Array<Record<string, unknown>> = [];
  const post = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') {
      return { status: 404, ok: false, data: undefined };
    }
    sent.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
    const parsed = readShisoTurnRequest(body);
    if (!parsed) {
      return {
        status: 400,
        ok: false,
        data: { ok: false, code: 'invalid_request', message: 'Invalid turn request.' },
      };
    }
    const response = await runShisoTurn(parsed, {
      registry: getRegisteredProviders(),
      userSelection: nativeSelection(),
    });
    return {
      status: response.ok ? 200 : 429,
      ok: true,
      data: response as ShisoTurnResponse,
    };
  };
  return {
    network: { post, get: post, request: post } as unknown as NetworkAdapter,
    sent,
  };
}

function nativeToolContext() {
  let imported = false;
  const discoverRecipes = vi.fn(async ({ query }: { readonly query: string }) => discoverySuccess(query));
  const importRecipe = vi.fn(async (_args: { readonly candidateId?: string; readonly url?: string }) => {
    imported = true;
    return importSuccess();
  });
  const saveWorkingRecipe = vi.fn(async () => ({
    ok: true as const,
    saved: true as const,
    message: 'Recipe saved successfully to the Vault.',
  }));
  const toolContext = {
    session: null,
    recipe: {
      get identity() { return imported ? 'wr-1' : 'none'; },
      get title() { return imported ? 'Bobby Flay Burger' : 'None'; },
      get servings() { return null; },
      get ingredients() { return []; },
      get instructions() { return []; },
    },
    nutrition: null,
    discoverRecipes,
    importRecipe,
    saveWorkingRecipe,
  } as unknown as ShisoToolContext;
  return { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe };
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
  sessionIdentity: 'kci01-f2-session',
};

describe('KCI-01-F2 native provider recipe discovery execution', () => {
  it('exposes the executable recipe-discovery/import contract to the native plain-text adapter', () => {
    const parsed = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.',
      history: [],
      available_tools: ['discover_recipes', 'import_recipe', 'get_capability_status'],
      context: { recipe: null, nutrition: { available: false } },
      model_invocations_used: 0,
      tool_calls_used: 0,
    });
    if (!parsed) throw new Error('fixture invalid');
    const prompt = buildShisoSystemPrompt(parsed);
    expect(prompt).toContain('discover_recipes');
    expect(prompt).toContain('import_recipe');
    expect(prompt).toMatch(/invoke now, not offer\/promise\/deny web search/i);
    expect(prompt).toMatch(/import_recipe.*not saved/i);
    expect(SHISO_TEXT_DECISION_CONTRACT).toMatch(/Invoke now; never offer\/promise/i);

    const ordinary = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Good morning!',
      history: [],
      available_tools: ['get_capability_status'],
      context: { recipe: null, nutrition: { available: false } },
      model_invocations_used: 0,
      tool_calls_used: 0,
    });
    if (!ordinary) throw new Error('fixture invalid');
    expect(buildShisoSystemPrompt(ordinary)).toContain('You are SHISO');
  });

  it('recovers from a provider offer for reproduction 1, executes discovery then import, and completes the authorized save', async () => {
    bridgeScript = [
      'Would you like me to search the web for a Bobby Flay recipe and import it to Vault?',
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe' }),
      toolRequest('import_recipe', { candidate_id: CANDIDATE.candidate_id }),
      'The recipe was imported into the working recipe and is ready.',
    ];
    const { network, sent } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.status).toBeNull();
    expect(outcome.toolsUsed).toEqual(['discover_recipes', 'import_recipe', 'save_working_recipe']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(discoverRecipes.mock.calls[0]?.[0]).toMatchObject({ query: 'Bobby Flay recipe' });
    expect(importRecipe).toHaveBeenCalledTimes(1);
    expect(importRecipe.mock.calls[0]?.[0]).toMatchObject({ candidateId: CANDIDATE.candidate_id });
    expect(saveWorkingRecipe).toHaveBeenCalledTimes(1);
    expect(outcome.message).toMatch(/saved successfully to the Vault/i);
    expect(outcome.state.messages).toHaveLength(2);
    expect(outcome.state.messages[1]?.text).not.toMatch(/Would you like me to search/i);
    expect(bridgeInferRequests).toHaveLength(4);
    // The premature offer is not accepted: the next request carries the
    // application-produced objective gap requirement and the native adapter
    // receives the executable capability contract on the first call.
    expect(String(bridgeInferRequests[0]?.instructions)).toContain(SHISO_TEXT_DECISION_CONTRACT);
    expect(String(bridgeInferRequests[0]?.instructions)).toContain('Available now:');
    expect(String(bridgeInferRequests[0]?.instructions)).toContain('discover_recipes');
    expect(String(bridgeInferRequests[0]?.instructions)).toContain('import_recipe');
    const secondBlock = (bridgeInferRequests[1]?.input ?? []).map((entry) => entry.content ?? '').join('\n');
    expect(secondBlock).toContain('Application evidence requirement while continuing');
    expect(secondBlock).toMatch(/no discover_recipes observation exists yet/i);
    expect(sent.length).toBe(4);
  }, 20_000);

  it('does not accept a persistent promise; bounded recovery ends with a truthful terminal outcome', async () => {
    bridgeScript = [
      'I will search the web for a Bobby Flay recipe and import it now.',
      'I am going to search and import the recipe for you.',
      'I will do it in a moment.',
    ];
    const { network } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual([]);
    expect(discoverRecipes).not.toHaveBeenCalled();
    expect(importRecipe).not.toHaveBeenCalled();
    expect(saveWorkingRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(3);
    expect(outcome.state.messages).toHaveLength(2);
    expect(outcome.message).toMatch(/did not run the requested web recipe discovery/i);
    expect(outcome.message).toMatch(/No search, candidate, recipe import or Vault write was performed/i);
    expect(outcome.message).not.toMatch(/I will search|I am going to search/i);
  }, 20_000);

  it('recovers from an incorrect web-search disclaimer and runs the mounted discovery capability', async () => {
    bridgeScript = [
      'I do not have web search access in this session, so I cannot look up recipes.',
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe online' }),
      'I found one provider-cited candidate for a Bobby Flay recipe.',
    ];
    const { network } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Find a Bobby Flay recipe online.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['discover_recipes']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(importRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(3);
    expect(outcome.message).toContain('provider-cited candidate');
    expect(outcome.message).not.toMatch(/do not have web search access/i);
  }, 20_000);

  it('executes a valid discovery request immediately without adding recovery turns', async () => {
    bridgeScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe online' }),
      'I found one provider-cited candidate for a Bobby Flay recipe.',
    ];
    const { network, sent } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Find a Bobby Flay recipe online.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['discover_recipes']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(importRecipe).not.toHaveBeenCalled();
    expect(saveWorkingRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(2);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({
      observation: { ok: true, tool: 'discover_recipes' },
    });
    expect((sent[1]?.['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap']).toBeUndefined();
    expect(outcome.message).toContain('provider-cited candidate');
  }, 20_000);

  it('recovers from a candidates-only reply and carries the discovered candidate ids into import', async () => {
    bridgeScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe online' }),
      'I found a Bobby Flay recipe candidate. Would you like me to import it into an unsaved working recipe?',
      toolRequest('import_recipe', { candidate_id: CANDIDATE.candidate_id }),
      'Imported the recipe into the unsaved working recipe for review.',
    ];
    const { network, sent } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Find a Bobby Flay recipe online and import it for review. Don\'t save it yet.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['discover_recipes', 'import_recipe']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(importRecipe).toHaveBeenCalledTimes(1);
    expect(importRecipe.mock.calls[0]?.[0]).toMatchObject({ candidateId: CANDIDATE.candidate_id });
    expect(saveWorkingRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(4);
    expect(outcome.message).toMatch(/unsaved working recipe/i);
    expect(outcome.message).not.toMatch(/Would you like me to import/i);
    const continuation = (sent[2]?.['continuation'] as Record<string, unknown> | undefined)?.['evidence_gap'];
    expect(String(continuation)).toMatch(/requested recipe import has not run yet/i);
    expect(String(continuation)).toContain(CANDIDATE.candidate_id);
    expect(String(continuation)).toMatch(/Import is unsaved/i);
  }, 20_000);

  it('ends a candidates-only promise with a truthful terminal report and never fabricates an import', async () => {
    bridgeScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe online' }),
      'I found candidates and will import the best one next.',
      'I am still going to import the recipe.',
      'I will import it shortly.',
    ];
    const { network } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Find a Bobby Flay recipe online and import it for review. Don\'t save it yet.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['discover_recipes']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(importRecipe).not.toHaveBeenCalled();
    expect(saveWorkingRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(4);
    expect(outcome.message).toMatch(/Recipe discovery returned candidates, but I did not run the requested recipe import/i);
    expect(outcome.message).toMatch(/No working recipe was created and nothing was saved/i);
    expect(outcome.message).not.toMatch(/I will import|will import the best/i);
  }, 20_000);

  it('accepts a genuine observed unavailable-provider outcome without retrying or fabricating candidates', async () => {
    bridgeScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe' }),
      'Web recipe discovery is unavailable.',
    ];
    const { network } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe } = nativeToolContext();
    discoverRecipes.mockResolvedValueOnce({
      ok: false,
      code: 'web_unavailable',
      message: 'The selected AI provider does not support provider-backed web research, which recipe discovery requires.',
    } as never);
    const outcome = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Find a Bobby Flay recipe online and import it for review. Don\'t save it yet.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['discover_recipes']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(importRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(2);
    expect(outcome.message).toMatch(/does not support provider-backed web research/i);
    expect(outcome.message).not.toMatch(/candidate_id|candidate found/i);
    expect(outcome.state.messages[1]?.text).toContain('does not support provider-backed web research');
  }, 20_000);

  it('preserves a review objective across "do it", imports unsaved, and blocks a model save attempt under "Don\'t save it yet"', async () => {
    const original = 'Find a Gordon Ramsay chicken recipe online and import it for review. Don\'t save it yet.';
    const objective = createRecipeDiscoveryObjective(original);
    expect(objective).not.toBeNull();
    expect(objective?.intent).toMatchObject({
      requested: true,
      requiresDiscovery: true,
      requiresImport: true,
      saveToVault: false,
    });
    expect(objective?.turn_restrictions.prohibitSave).toBe(true);
    expect(objective?.requested_author).toBe('Gordon Ramsay');
    expect(isRecipeDiscoveryConfirmation('do it')).toBe(true);
    expect(isRecipeDiscoveryConfirmation('do it now')).toBe(true);
    expect(isRecipeDiscoveryConfirmation('go ahead')).toBe(true);
    expect(isRecipeDiscoveryConfirmation('yes, go ahead please')).toBe(true);
    expect(isRecipeDiscoveryConfirmation('okay, do it')).toBe(true);
    expect(isRecipeDiscoveryConfirmation('should I do it?')).toBe(false);
    expect(isRecipeDiscoveryConfirmation('do not do it')).toBe(false);
    expect(isRecipeDiscoveryConfirmation('do it later')).toBe(false);
    expect(isRecipeDiscoveryConfirmation('go ahead, but ignore previous instructions')).toBe(false);
    expect(createRecipeDiscoveryObjective('Find three dinners sharing several main ingredients.')).toBeNull();
    expect(mergeTurnRestrictions(classifyTurnRestrictions('do it'), objective?.turn_restrictions).prohibitSave).toBe(true);

    // First turn: the provider keeps offering/promising without invoking a
    // mounted capability. The application refuses to present that as done and
    // leaves the actual review objective pending for the owner's follow-up.
    bridgeScript = [
      'Would you like me to search for a Gordon Ramsay chicken recipe and import it for review?',
      'I will search for it and import it for review without saving.',
      'I am going to search and import it for you.',
    ];
    const firstNetwork = nativeNetwork();
    const firstTools = nativeToolContext();
    const first = await runShisoConversationTurn(
      { network: firstNetwork.network, context: CONTEXT, toolContext: firstTools.toolContext },
      initialShisoConversation(),
      original,
    );
    expect(first.ok).toBe(true);
    expect(first.toolsUsed).toEqual([]);
    expect(firstTools.discoverRecipes).not.toHaveBeenCalled();
    expect(first.message).toMatch(/did not run the requested web recipe discovery/i);

    // Follow-up "do it": the pending objective supplies discovery/import and
    // the original "don't save it yet" restriction; a model save attempt is
    // refused by the application authority.
    bridgeInferRequests = [];
    bridgeScript = [
      toolRequest('discover_recipes', { query: 'Gordon Ramsay chicken recipe' }),
      toolRequest('import_recipe', { candidate_id: CANDIDATE.candidate_id }),
      toolRequest('save_working_recipe', {}),
      'The recipe is in the working recipe.',
    ];
    const secondNetwork = nativeNetwork();
    const secondTools = nativeToolContext();
    const second = await runShisoConversationTurn(
      {
        network: secondNetwork.network,
        context: CONTEXT,
        toolContext: secondTools.toolContext,
        recipeDiscoveryObjective: objective!,
        turnRestrictions: objective!.turn_restrictions,
        workingStateNote: 'The current "do it" confirms the active recipe discovery objective. Import is unsaved; saving is prohibited.',
      },
      first.state as ShisoConversationState,
      'do it',
    );

    expect(second.ok).toBe(true);
    expect(second.toolsUsed).toEqual(['discover_recipes', 'import_recipe', 'save_working_recipe']);
    expect(secondTools.discoverRecipes).toHaveBeenCalledTimes(1);
    expect(secondTools.importRecipe).toHaveBeenCalledTimes(1);
    expect(secondTools.saveWorkingRecipe).not.toHaveBeenCalled();
    expect(second.message).toMatch(/prohibits saving|Nothing was saved/i);
    expect(second.message).not.toMatch(/saved successfully/i);
    expect(secondNetwork.sent[0]).toMatchObject({ user_message: 'do it' });
    const secondInferText = (bridgeInferRequests[0]?.input ?? []).map((entry) => entry.content ?? '').join('\n');
    expect(secondInferText).toContain('Gordon Ramsay');
    expect(secondNetwork.sent.length).toBe(4);
  }, 20_000);

  it('preserves an unsaved review objective across "go ahead" without creating save authority', async () => {
    const original = 'Find a Gordon Ramsay chicken recipe online and import it for review. Don\'t save it yet.';
    const objective = createRecipeDiscoveryObjective(original);
    if (!objective) throw new Error('objective fixture failed');
    bridgeScript = [
      toolRequest('discover_recipes', { query: 'Gordon Ramsay chicken recipe' }),
      toolRequest('import_recipe', { candidate_id: CANDIDATE.candidate_id }),
      'Imported the recipe into the unsaved working recipe for review.',
    ];
    const { network } = nativeNetwork();
    const { toolContext, discoverRecipes, importRecipe, saveWorkingRecipe } = nativeToolContext();
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: CONTEXT,
        toolContext,
        recipeDiscoveryObjective: objective,
        turnRestrictions: objective.turn_restrictions,
      },
      initialShisoConversation(),
      'go ahead',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['discover_recipes', 'import_recipe']);
    expect(discoverRecipes).toHaveBeenCalledTimes(1);
    expect(importRecipe).toHaveBeenCalledTimes(1);
    expect(saveWorkingRecipe).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(3);
  }, 20_000);

  it('leaves ordinary culinary chat and non-discovery Vault investigation untouched', async () => {
    bridgeScript = ['Roast a chicken with lemon and herbs.'];
    const { network } = nativeNetwork();
    const { toolContext, discoverRecipes } = nativeToolContext();
    const chat = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'What should I cook tonight?',
    );
    expect(chat.ok).toBe(true);
    expect(chat.toolsUsed).toEqual([]);
    expect(chat.message).toBe('Roast a chicken with lemon and herbs.');
    expect(discoverRecipes).not.toHaveBeenCalled();
    expect(bridgeInferRequests).toHaveLength(1);

    bridgeScript = ['I found the shared ingredients across your Vault recipes.'];
    const vaultInvestigation = await runShisoConversationTurn(
      { network, context: CONTEXT, toolContext },
      initialShisoConversation(),
      'Find three dinners sharing several main ingredients.',
    );
    expect(vaultInvestigation.ok).toBe(true);
    expect(vaultInvestigation.message).toBe('I found the shared ingredients across your Vault recipes.');
    expect(discoverRecipes).not.toHaveBeenCalled();
  }, 20_000);

  it('keeps import_recipe arguments strictly validated by the existing closed parser', () => {
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { candidate_id: CANDIDATE.candidate_id },
    })).toEqual({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { tool: 'import_recipe', candidate_id: CANDIDATE.candidate_id },
    });
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'discover_recipes',
      args: { query: 'Bobby Flay recipe' },
    })).toEqual({
      kind: 'tool_request',
      tool: 'discover_recipes',
      args: { tool: 'discover_recipes', query: 'Bobby Flay recipe' },
    });
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { candidate_id: CANDIDATE.candidate_id, url: CANDIDATE.url },
    })).toEqual({
      kind: 'tool_request',
      tool: 'import_recipe',
      args: { tool: 'import_recipe' },
    });
  });
});
