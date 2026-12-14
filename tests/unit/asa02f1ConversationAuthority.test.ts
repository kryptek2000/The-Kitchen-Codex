/**
 * ASA-02-F1 — current authority at the real SHISO dispatch boundary.
 *
 * Uses the real session-credential store and OpenRouter adapter with an
 * intercepted transport. No network or paid inference occurs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { createShisoExecutionLease } from '../../server/shiso/turnExecution';
import {
  getSessionSecretStatus,
  revokeSessionSecret,
  setSessionSecret,
} from '../../server/ai/sessionSecrets';

const PROVIDER = 'openrouter';
const MODEL = 'openai/gpt-4o-mini';
const SELECTION = {
  mode: 'user_selected' as const,
  providerId: PROVIDER,
  modelId: MODEL,
  credentialSource: 'session_only' as const,
};

function body() {
  const parsed = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: 'find a quick pasta',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
  });
  if (!parsed) throw new Error('fixture invalid');
  return parsed;
}

function busyResponse() {
  return new Response(JSON.stringify({ error: { message: 'busy' } }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
}

describe('ASA-02-F1 dispatch authority', () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  beforeEach(() => {
    fetchCalls = 0;
    delete process.env.KITCHEN_CODEX_TEXT_PROVIDER;
    delete process.env.KITCHEN_CODEX_TEXT_MODEL;
    delete process.env.OPENROUTER_API_KEY;
    try { revokeSessionSecret(PROVIDER); } catch { /* no live secret */ }
    setSessionSecret(PROVIDER, 'sk-or-v1-F1_TEST_SECRET');
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return busyResponse();
    }) as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    try { revokeSessionSecret(PROVIDER); } catch { /* best effort */ }
    delete process.env.KITCHEN_CODEX_TEXT_PROVIDER;
    delete process.env.KITCHEN_CODEX_TEXT_MODEL;
  });

  it('stops after session revocation during retry backoff', async () => {
    setTimeout(() => revokeSessionSecret(PROVIDER), 30);
    const response = await runShisoTurn(body(), {
      userSelection: SELECTION,
      execution: createShisoExecutionLease(),
    });
    expect(response.ok).toBe(false);
    expect(response).toMatchObject({ code: 'credentials_missing' });
    expect(fetchCalls).toBe(1);
  });

  it('stops when managed policy changes during retry backoff', async () => {
    setTimeout(() => {
      process.env.KITCHEN_CODEX_TEXT_PROVIDER = 'gemini';
      process.env.KITCHEN_CODEX_TEXT_MODEL = 'gemini-3.7-flash';
    }, 30);
    const response = await runShisoTurn(body(), {
      userSelection: SELECTION,
      execution: createShisoExecutionLease(),
    });
    expect(response.ok).toBe(false);
    expect(response).toMatchObject({ code: 'no_capability_available' });
    expect(fetchCalls).toBe(1);
  });

  it('rejects a replacement credential without acquiring it', async () => {
    const version = getSessionSecretStatus(PROVIDER).version;
    if (!version) throw new Error('fixture secret missing');
    setTimeout(() => setSessionSecret(PROVIDER, 'sk-or-v1-REPLACEMENT', version), 30);
    const response = await runShisoTurn(body(), {
      userSelection: SELECTION,
      execution: createShisoExecutionLease(),
    });
    expect(response.ok).toBe(false);
    expect(response).toMatchObject({ code: 'credentials_missing' });
    expect(fetchCalls).toBe(1);
  });
});
