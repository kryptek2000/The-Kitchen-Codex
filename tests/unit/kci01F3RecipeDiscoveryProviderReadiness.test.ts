/**
 * KCI-01-F3 — native ChatGPT-plan recipe-discovery runtime readiness.
 *
 * Uses the real server discovery operation, provider registry and native bridge
 * client against a local loopback HTTP stub. No live account or paid request.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { discoverRecipesOnServer, RECIPE_DISCOVERY_VERSION } from '../../server/recipeDiscovery';
import { parseTextSelectionHeader } from '../../server/ai/parseSelectionMetadata';
import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';

const TOKEN = 'e'.repeat(64);
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-6-luna';
const CANDIDATE_URL = 'https://www.example-kitchen.test/recipes/bobby-flay-burger';

let server: http.Server;
let url = '';
let modelsCalls = 0;
let researchCalls = 0;
let connected = true;
let planEnabled = true;
let models: Array<{ id: string; name: string }> = [{ id: MODEL, name: MODEL }];
let modelsFailure = false;
let researchFailure: { code: string; message: string } | null = null;

function json(res: http.ServerResponse, value: unknown) {
  const body = JSON.stringify(value);
  res.statusCode = 200;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      modelsCalls += 1;
      if (modelsFailure) {
        json(res, {
          ok: false,
          error: { code: 'NETWORK', message: 'Bridge discovery failed.', retryable: true },
        });
        return;
      }
      json(res, {
        ok: true,
        connected,
        planEnabled,
        activeAccountKey: connected ? ACCOUNT : null,
        models: connected && planEnabled ? models : [],
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/research') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        researchCalls += 1;
        if (researchFailure) {
          json(res, { ok: false, error: { ...researchFailure, retryable: false } });
          return;
        }
        json(res, {
          ok: true,
          value: {
            requestId: `research-${researchCalls}`,
            model: MODEL,
            text: JSON.stringify({
              candidates: [{ url: CANDIDATE_URL, reason: 'Published recipe page.' }],
              limitations: [],
            }),
            citations: [{ url: CANDIDATE_URL, title: 'Bobby Flay Burger | Example Kitchen' }],
            queries: ['bobby flay burger recipe'],
            searchRequests: 1,
            completed: true,
          },
        });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No bridge port.');
  url = `http://127.0.0.1:${address.port}`;
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, url);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  modelsCalls = 0;
  researchCalls = 0;
  connected = true;
  planEnabled = true;
  models = [{ id: MODEL, name: MODEL }];
  modelsFailure = false;
  researchFailure = null;
  resetChatGptPlanCatalogForTests();
});

function selection(model = MODEL) {
  return parseTextSelectionHeader({
    'x-kitchen-ai-text-selection': JSON.stringify({
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: model,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    }),
  });
}

const REQUEST = {
  request_version: RECIPE_DISCOVERY_VERSION,
  query: 'recipe by Bobby Flay',
  requested_author: 'Bobby Flay',
};

describe('KCI-01-F3 — discovery route native plan readiness', () => {
  it('refreshes a cold/stale native-plan catalog before resolving the discovery model', async () => {
    const result = await discoverRecipesOnServer(REQUEST, selection());
    expect(result).toMatchObject({
      ok: true,
      query: 'recipe by Bobby Flay',
      requested_author: 'Bobby Flay',
      discovery_route: { provider: 'chatgpt-plan', model: MODEL },
    });
    expect(modelsCalls).toBe(1);
    expect(researchCalls).toBe(1);
    if (result.ok) {
      expect(result.candidates[0]).toMatchObject({
        url: CANDIDATE_URL,
        title: 'Bobby Flay Burger | Example Kitchen',
        verification: 'provider_search_candidate',
      });
    }

    // Within the short readiness window the same live catalog is reused.
    const second = await discoverRecipesOnServer(REQUEST, selection());
    expect(second.ok).toBe(true);
    expect(modelsCalls).toBe(1);
    expect(researchCalls).toBe(2);
  });

  it('reports disconnected native-plan account accurately without calling research or inventing candidates', async () => {
    connected = false;
    planEnabled = false;
    const result = await discoverRecipesOnServer(REQUEST, selection());
    expect(result).toMatchObject({ ok: false, code: 'web_unavailable', aiAttempted: false });
    if (result.ok === false) {
      expect(result.message).toMatch(/no eligible account is connected/i);
      expect(result.message).toMatch(/No search or recipe import was performed/i);
      expect(result.message).not.toMatch(/does not support provider-backed web research/i);
    }
    expect(modelsCalls).toBe(1);
    expect(researchCalls).toBe(0);
  });

  it('reports a model absent from the live catalog as model unavailability, not missing capability', async () => {
    const result = await discoverRecipesOnServer(REQUEST, selection('gpt-not-in-catalog'));
    expect(result).toMatchObject({ ok: false, code: 'web_unavailable', aiAttempted: false });
    if (result.ok === false) {
      expect(result.message).toMatch(/selected ChatGPT model is not available/i);
      expect(result.message).toMatch(/No search or recipe import was performed/i);
    }
    expect(modelsCalls).toBe(1);
    expect(researchCalls).toBe(0);
  });

  it('reports a failed catalog refresh as temporary unavailability without calling research', async () => {
    modelsFailure = true;
    const result = await discoverRecipesOnServer(REQUEST, selection());
    expect(result).toMatchObject({ ok: false, code: 'web_unavailable', aiAttempted: false });
    if (result.ok === false) {
      expect(result.message).toMatch(/catalog is stale or temporarily unavailable/i);
      expect(result.message).toMatch(/No search or recipe import was performed/i);
    }
    expect(modelsCalls).toBe(1);
    expect(researchCalls).toBe(0);
  });

  it('reports an actual research-provider failure truthfully after readiness succeeds', async () => {
    researchFailure = { code: 'USAGE_UNAVAILABLE', message: 'Plan usage unavailable.' };
    const result = await discoverRecipesOnServer(REQUEST, selection());
    expect(result).toMatchObject({ ok: false, code: 'search_failed', aiAttempted: true });
    if (result.ok === false) {
      expect(result.message).toMatch(/temporarily unavailable for recipe discovery/i);
      expect(result.message).toMatch(/No candidate was imported/i);
    }
    expect(modelsCalls).toBe(1);
    expect(researchCalls).toBe(1);
  });
});
