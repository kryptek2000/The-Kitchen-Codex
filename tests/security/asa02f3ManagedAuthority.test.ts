/**
 * ASA-02-F3 — managed-provider authority at the authenticated route boundary.
 *
 * Managed Gemini overrides a valid DeepSeek Flash preference. Synthetic providers
 * and intercepted transport only; no network or paid inference.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../server/app';
import { createDeploymentNutritionProductAccessAuthority } from '../../server/nutritionProductAccessAuthority';
import { revokeSessionSecret, setSessionSecret } from '../../server/ai/sessionSecrets';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import type { AiCapabilities, AiProvider } from '../../server/ai/types';

const harness = vi.hoisted(() => ({
  registry: [] as RegisteredProvider[],
  geminiCalls: 0,
  deepseekCalls: 0,
  geminiAvailable: true,
  deepseekAvailable: false,
  reply: '{"kind":"tool_request","tool":"get_current_recipe","args":{}}' as string,
}));

vi.mock('../../server/ai/providerRegistry.js', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('../../server/ai/providerRegistry.js');
  return {
    ...actual,
    getRegisteredProviders: () => harness.registry,
  };
});

const TOKEN = 'asa02-f3-route-token';
const GEMINI_MODEL = 'gemini-3.7-flash';
const DEEPSEEK_MODEL = 'deepseek-v4-flash';
const DEEPSEEK_HEADER = {
  'x-kitchen-ai-text-selection': JSON.stringify({
    mode: 'user_selected',
    providerId: 'deepseek',
    modelId: DEEPSEEK_MODEL,
    credentialSource: 'session_only',
  }),
};
const GEMINI_HEADER = {
  'x-kitchen-ai-text-selection': JSON.stringify({
    mode: 'user_selected',
    providerId: 'gemini',
    modelId: GEMINI_MODEL,
    credentialSource: 'server_environment',
  }),
};

let server: http.Server;
let baseUrl = '';

function provider(id: 'gemini' | 'deepseek'): AiProvider {
  const capabilities: AiCapabilities = {
    reasoning: true,
    structuredOutput: true,
    recipeGeneration: false,
    webSearch: false,
    webResearch: false,
  };
  return {
    id,
    name: id,
    capabilities,
    isAvailable: () => id === 'gemini' ? harness.geminiAvailable : harness.deepseekAvailable,
    testConnection: async () => true,
    generate: async () => harness.reply,
    generateStructured: async () => {
      if (id === 'gemini') harness.geminiCalls += 1;
      else harness.deepseekCalls += 1;
      return JSON.parse(harness.reply) as never;
    },
  } as AiProvider;
}

function registry(): RegisteredProvider[] {
  return [
    { provider: provider('gemini'), defaultCapabilities: { ...provider('gemini').capabilities }, enabled: true },
    { provider: provider('deepseek'), defaultCapabilities: { ...provider('deepseek').capabilities }, enabled: true },
  ];
}

async function post(body: Record<string, unknown>, headers: Record<string, string> = DEEPSEEK_HEADER) {
  const res = await fetch(`${baseUrl}/api/shiso/turn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      ...headers,
    },
    body: JSON.stringify({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'what should I cook?',
      history: [],
      context: { recipe: null, nutrition: { available: false } },
      model_invocations_used: 0,
      tool_calls_used: 0,
      ...body,
    }),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

async function readiness(headers: Record<string, string> = DEEPSEEK_HEADER) {
  const res = await fetch(`${baseUrl}/api/providers?operation=shisoConversation`, {
    headers: { authorization: `Bearer ${TOKEN}`, ...headers },
  });
  return { status: res.status, body: await res.json() as Record<string, any> };
}

beforeAll(async () => {
  process.env.AI_ENDPOINT_TOKEN = TOKEN;
  process.env.GEMINI_API_KEY = 'synthetic-f3-gemini';
  const authority = createDeploymentNutritionProductAccessAuthority('ai_advanced');
  const app = createApp({ isProduction: false, nutritionProductAccessAuthority: authority });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.AI_ENDPOINT_TOKEN;
  delete process.env.GEMINI_API_KEY;
});

beforeEach(() => {
  harness.geminiCalls = 0;
  harness.deepseekCalls = 0;
  harness.geminiAvailable = true;
  harness.deepseekAvailable = false;
  harness.reply = '{"kind":"tool_request","tool":"get_current_recipe","args":{}}';
  harness.registry = registry();
  process.env.KITCHEN_CODEX_TEXT_PROVIDER = 'gemini';
  process.env.KITCHEN_CODEX_TEXT_MODEL = GEMINI_MODEL;
  process.env.GEMINI_API_KEY = 'synthetic-f3-gemini';
  delete process.env.DEEPSEEK_API_KEY;
  try { revokeSessionSecret('deepseek'); } catch { /* no live secret */ }
  setSessionSecret('deepseek', 'sk-deepseek-f3-preference');
});

afterEach(() => {
  try { revokeSessionSecret('deepseek'); } catch { /* best effort */ }
  delete process.env.KITCHEN_CODEX_TEXT_PROVIDER;
  delete process.env.KITCHEN_CODEX_TEXT_MODEL;
  delete process.env.DEEPSEEK_API_KEY;
});

describe('ASA-02-F3 managed provider authority', () => {
  it('overrides a valid DeepSeek preference with managed Gemini', async () => {
    const ready = await readiness(DEEPSEEK_HEADER);
    expect(ready.body.readiness).toMatchObject({
      effective: { providerId: 'gemini', model: GEMINI_MODEL, credentialSource: 'server_environment' },
      policy: { selectionMode: 'server_managed', conflict: true },
      credential: { source: 'server_environment' },
      capability: { ready: true },
    });
    expect(ready.body.readiness.failure).toBeUndefined();

    const turn = await post({}, DEEPSEEK_HEADER);
    expect(turn.status).toBe(200);
    expect(turn.body).toMatchObject({ ok: true, kind: 'tool_request' });
    expect(harness.geminiCalls).toBe(1);
    expect(harness.deepseekCalls).toBe(0);
  });

  it('accepts a matching Gemini preference and executes managed Gemini', async () => {
    const ready = await readiness(GEMINI_HEADER);
    expect(ready.body.readiness).toMatchObject({
      effective: { providerId: 'gemini', model: GEMINI_MODEL, credentialSource: 'server_environment' },
      policy: { selectionMode: 'server_managed', conflict: false },
    });
    const turn = await post({}, GEMINI_HEADER);
    expect(turn.status).toBe(200);
    expect(harness.geminiCalls).toBe(1);
    expect(harness.deepseekCalls).toBe(0);
  });

  it('executes managed Gemini with no explicit preference', async () => {
    const turn = await post({}, {});
    expect(turn.status).toBe(200);
    expect(harness.geminiCalls).toBe(1);
    expect(harness.deepseekCalls).toBe(0);
  });

  it('keeps a malformed explicit selection fail-closed', async () => {
    const malformed = { 'x-kitchen-ai-text-selection': '{not-json' };
    const ready = await readiness(malformed);
    expect(ready.body.readiness.capability.ready).toBe(false);
    const turn = await post({}, malformed);
    expect(turn.status).toBe(503);
    expect(harness.geminiCalls).toBe(0);
    expect(harness.deepseekCalls).toBe(0);
  });

  it('refuses when the effective managed credential is missing', async () => {
    delete process.env.GEMINI_API_KEY;
    harness.geminiAvailable = false;
    const ready = await readiness(DEEPSEEK_HEADER);
    expect(ready.body.readiness).toMatchObject({
      capability: { ready: false },
      credential: { source: 'server_environment', configured: false, authorization: 'missing' },
      failure: { domainCode: 'CREDENTIAL_MISSING' },
    });
    const turn = await post({}, DEEPSEEK_HEADER);
    expect(turn.status).toBe(503);
    expect(turn.body).toMatchObject({ ok: false, code: 'credentials_missing' });
    expect(harness.geminiCalls).toBe(0);
    expect(harness.deepseekCalls).toBe(0);
  });

  it('rejects a managed-policy change after objective admission', async () => {
    const first = await post({}, GEMINI_HEADER);
    expect(first.status).toBe(200);
    const leaseId = first.body['execution_turn_id'] as string;
    expect(harness.geminiCalls).toBe(1);

    process.env.KITCHEN_CODEX_TEXT_PROVIDER = 'deepseek';
    process.env.KITCHEN_CODEX_TEXT_MODEL = DEEPSEEK_MODEL;
    const continuation = await post({
      model_invocations_used: 1,
      execution_turn_id: leaseId,
    }, GEMINI_HEADER);
    expect(continuation.status).toBe(503);
    expect(harness.geminiCalls).toBe(1);
    expect(harness.deepseekCalls).toBe(0);
  });
});
