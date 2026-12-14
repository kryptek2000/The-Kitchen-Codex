/**
 * ASA-02-F2 — objective-lease authority binding and active deadline.
 *
 * Real authenticated SHISO HTTP route, real session store and real DeepSeek
 * adapter with an intercepted transport. No network or paid inference.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../server/app';
import { createDeploymentNutritionProductAccessAuthority } from '../../server/nutritionProductAccessAuthority';
import {
  getSessionSecretStatus,
  revokeSessionSecret,
  setSessionSecret,
} from '../../server/ai/sessionSecrets';
import { fetchProviderStatusSnapshot } from '../../src/application-ui/providerStatus';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { createShisoExecutionLease } from '../../server/shiso/turnExecution';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import type { AiCapabilities, AiProvider } from '../../server/ai/types';
import { ProviderOperationError } from '../../server/ai/providerErrors';

const TOKEN = 'asa02-f2-route-token';
const FLASH = 'deepseek-v4-flash';
const PRO = 'deepseek-v4-pro';
const SELECTION = {
  mode: 'user_selected',
  providerId: 'deepseek',
  modelId: FLASH,
  credentialSource: 'session_only',
};
const HEADER = { 'x-kitchen-ai-text-selection': JSON.stringify(SELECTION) };

let server: http.Server;
let baseUrl = '';
let fetchCalls = 0;
let replyText = '{"kind":"tool_request","tool":"get_current_recipe","args":{}}';
const originalFetch = globalThis.fetch;

function decisionBody(overrides: Record<string, unknown> = {}) {
  return {
    turn_version: 'shiso_turn_request_v1',
    user_message: 'what am I cooking?',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
    ...overrides,
  };
}

async function post(body: Record<string, unknown>, headers: Record<string, string> = HEADER) {
  const res = await fetch(`${baseUrl}/api/shiso/turn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

beforeAll(async () => {
  process.env.AI_ENDPOINT_TOKEN = TOKEN;
  const authority = createDeploymentNutritionProductAccessAuthority('ai_advanced');
  const app = createApp({ isProduction: false, nutritionProductAccessAuthority: authority });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  delete process.env.AI_ENDPOINT_TOKEN;
});

beforeEach(() => {
  fetchCalls = 0;
  replyText = '{"kind":"tool_request","tool":"get_current_recipe","args":{}}';
  delete process.env.KITCHEN_CODEX_TEXT_PROVIDER;
  delete process.env.KITCHEN_CODEX_TEXT_MODEL;
  try { revokeSessionSecret('deepseek'); } catch { /* no live secret */ }
  setSessionSecret('deepseek', 'sk-deepseek-f2-test');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('https://api.deepseek.com/')) {
      fetchCalls += 1;
      return new Response(JSON.stringify({
        choices: [{ message: { content: replyText } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input as never, init as never);
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  try { revokeSessionSecret('deepseek'); } catch { /* best effort */ }
  delete process.env.KITCHEN_CODEX_TEXT_PROVIDER;
  delete process.env.KITCHEN_CODEX_TEXT_MODEL;
  delete process.env.GEMINI_API_KEY;
});

describe('ASA-02-F2 A — objective lease binds effective authority', () => {
  it('rejects a missing continuation lease before dispatch', async () => {
    const first = await post(decisionBody());
    expect(first.status).toBe(200);
    expect(typeof first.body['execution_turn_id']).toBe('string');
    expect(fetchCalls).toBe(1);
    const missing = await post(decisionBody({ model_invocations_used: 1 }));
    expect(missing.status).toBe(400);
    expect(missing.body['code']).toBe('invalid_request');
    expect(fetchCalls).toBe(1);
  });

  it('rejects a replaced session credential on the original lease', async () => {
    const first = await post(decisionBody());
    const leaseId = first.body['execution_turn_id'] as string;
    expect(fetchCalls).toBe(1);

    revokeSessionSecret('deepseek');
    setSessionSecret('deepseek', 'sk-deepseek-f2-replacement');

    const continuation = await post(decisionBody({
      model_invocations_used: 1,
      execution_turn_id: leaseId,
    }));
    expect(continuation.status).toBe(503);
    expect(continuation.body['code']).toBe('credentials_missing');
    expect(fetchCalls).toBe(1);
  });

  it('rejects a changed model on the original lease', async () => {
    const first = await post(decisionBody());
    const leaseId = first.body['execution_turn_id'] as string;
    expect(fetchCalls).toBe(1);

    const changedSelection = {
      ...SELECTION,
      modelId: PRO,
    };
    const continuation = await post(decisionBody({
      model_invocations_used: 1,
      execution_turn_id: leaseId,
    }), { 'x-kitchen-ai-text-selection': JSON.stringify(changedSelection) });
    expect(continuation.status).toBe(503);
    expect(continuation.body['code']).toBe('no_capability_available');
    expect(fetchCalls).toBe(1);
  });

  it('rejects a managed-policy change on the original lease', async () => {
    const first = await post(decisionBody());
    const leaseId = first.body['execution_turn_id'] as string;
    process.env.KITCHEN_CODEX_TEXT_PROVIDER = 'gemini';
    process.env.KITCHEN_CODEX_TEXT_MODEL = 'gemini-3.7-flash';
    const continuation = await post(decisionBody({
      model_invocations_used: 1,
      execution_turn_id: leaseId,
    }));
    expect(continuation.status).toBe(503);
    expect(continuation.body['code']).toBe('no_capability_available');
    expect(fetchCalls).toBe(1);
  });

  it('admits concurrent continuations without rebinding authority', async () => {
    const first = await post(decisionBody());
    const leaseId = first.body['execution_turn_id'] as string;
    replyText = '{"kind":"tool_request","tool":"get_kitchen_context","args":{}}';
    const [a, b] = await Promise.all([
      post(decisionBody({ model_invocations_used: 1, execution_turn_id: leaseId })),
      post(decisionBody({ model_invocations_used: 1, execution_turn_id: leaseId })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(fetchCalls).toBe(3);
  });

  it('allows an unchanged authorized continuation', async () => {
    const first = await post(decisionBody());
    const leaseId = first.body['execution_turn_id'] as string;
    replyText = '{"kind":"reply","text":"Use the pan."}';
    const continuation = await post(decisionBody({
      model_invocations_used: 1,
      execution_turn_id: leaseId,
    }));
    expect(continuation.status).toBe(200);
    expect(continuation.body).toMatchObject({ ok: true, kind: 'reply' });
    expect(fetchCalls).toBe(2);
  });
});

describe('ASA-02-F2 C — selection-aware Studio readiness', () => {
  it('uses the same selection as execution', async () => {
    process.env.GEMINI_API_KEY = 'synthetic-f2-gemini';
    const geminiHeader = {
      'x-kitchen-ai-text-selection': JSON.stringify({
        mode: 'user_selected',
        providerId: 'gemini',
        modelId: 'gemini-3.7-flash',
        credentialSource: 'server_environment',
      }),
    };
    const deepseekResponse = await fetch(`${baseUrl}/api/providers?operation=shisoConversation`, {
      headers: { authorization: `Bearer ${TOKEN}`, ...HEADER },
    });
    const deepseek = await deepseekResponse.json() as Record<string, any>;
    expect(deepseek.readiness).toMatchObject({
      effective: { providerId: 'deepseek', model: FLASH, credentialSource: 'session_only' },
      policy: { selectionMode: 'server_default' },
    });

    const geminiResponse = await fetch(`${baseUrl}/api/providers?operation=shisoConversation`, {
      headers: { authorization: `Bearer ${TOKEN}`, ...geminiHeader },
    });
    const gemini = await geminiResponse.json() as Record<string, any>;
    expect(gemini.readiness).toMatchObject({
      effective: { providerId: 'gemini', model: 'gemini-3.7-flash', credentialSource: 'server_environment' },
    });

    const adapter = {
      get: async (path: string, options?: { headers?: Record<string, string> }) => {
        const response = await fetch(`${baseUrl}${path}`, {
          headers: { authorization: `Bearer ${TOKEN}`, ...options?.headers },
        });
        return { ok: response.ok, status: response.status, data: await response.json() };
      },
    };
    const snapshot = await fetchProviderStatusSnapshot(adapter as never, 'shisoConversation', { headers: HEADER });
    expect(snapshot.readiness).toMatchObject({
      effective: { providerId: 'deepseek', model: FLASH, credentialSource: 'session_only' },
    });
  });
});

describe('ASA-02-F2 B — active inference deadline', () => {
  function deadlineProvider(observed: { aborted: boolean }) {
    const capabilities: AiCapabilities = {
      reasoning: true,
      structuredOutput: true,
      recipeGeneration: true,
      webSearch: false,
      webResearch: false,
    };
    const provider: AiProvider = {
      id: 'gemini',
      name: 'deadline fake',
      capabilities,
      isAvailable: () => true,
      testConnection: async () => true,
      generate: async () => '{"kind":"reply","text":"late"}',
      generateStructured: async <T = unknown>(_prompt: string, _schema: unknown, options?: { signal?: AbortSignal }) => {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 300);
          const signal = options?.signal;
          if (signal?.aborted) {
            clearTimeout(timer);
            observed.aborted = true;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
            return;
          }
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            observed.aborted = true;
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          }, { once: true });
        });
        return { kind: 'reply', text: 'late' } as T;
      },
    };
    const registered: RegisteredProvider = {
      provider,
      defaultCapabilities: { ...capabilities },
      enabled: true,
    };
    return registered;
  }

  it('propagates the absolute deadline into active inference and rejects the result', async () => {
    process.env.GEMINI_API_KEY = 'synthetic-f2-gemini';
    const observed = { aborted: false };
    const registered = deadlineProvider(observed);
    const parsed = readShisoTurnRequest(decisionBody());
    if (!parsed) throw new Error('fixture invalid');
    const startedAt = Date.now();
    const response = await runShisoTurn(parsed, {
      registry: [registered],
      userSelection: {
        mode: 'user_selected',
        providerId: 'gemini',
        modelId: 'gemini-3.7-flash',
        credentialSource: 'server_environment',
      },
      execution: createShisoExecutionLease({ deadlineMs: 100 }),
    });
    const elapsed = Date.now() - startedAt;
    expect(response).toMatchObject({ ok: false, code: 'provider_timeout', aiAttempts: 1 });
    expect(observed.aborted).toBe(true);
    expect(elapsed).toBeLessThan(280);
  });
});
