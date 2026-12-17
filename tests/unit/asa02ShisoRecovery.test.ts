/**
 * ASA-02 — SHISO execution-boundary recovery.
 *
 * Runs the real turn boundary with a synthetic provider. Counts physical adapter
 * invocations and asserts terminal/permanent conditions are never retried.
 */

import { describe, expect, it } from 'vitest';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import type { AiCapabilities, AiProvider } from '../../server/ai/types';
import { ProviderOperationError } from '../../server/ai/providerErrors';

type Step =
  | { throws: unknown }
  | { text: string }
  | { structured: unknown };

function fakeProvider(script: Step[], capabilitiesOverride: Partial<AiCapabilities> = {}) {
  const capabilities: AiCapabilities = {
    reasoning: true,
    structuredOutput: true,
    recipeGeneration: true,
    webSearch: false,
    webResearch: false,
    ...capabilitiesOverride,
  };
  const state = { calls: 0 };
  const next = (): Step => {
    const step = script[Math.min(state.calls - 1, script.length - 1)];
    return step ?? { text: '{"kind":"reply","text":"ok"}' };
  };
  const provider: AiProvider = {
    id: 'gemini',
    name: 'Synthetic Gemini',
    capabilities,
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async () => {
      state.calls += 1;
      const step = next();
      if ('throws' in step) throw step.throws;
      return 'text' in step ? step.text : JSON.stringify(step.structured);
    },
    generateStructured: async () => {
      state.calls += 1;
      const step = next();
      if ('throws' in step) throw step.throws;
      return 'structured' in step ? step.structured : { kind: 'reply', text: 'Synthetic reply.' };
    },
  } as AiProvider;
  const registered: RegisteredProvider = {
    provider,
    defaultCapabilities: { ...capabilities },
    enabled: true,
  };
  return { provider, registered, state };
}

function body() {
  const parsed = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: 'what should I cook?',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
  });
  if (!parsed) throw new Error('fixture body invalid');
  return parsed;
}

describe('ASA-02 SHISO recovery', () => {
  it('retries an eligible transient failure exactly once and reports physical attempts', async () => {
    const fake = fakeProvider([
      { throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) },
      { structured: { kind: 'reply', text: 'Recovered.' } },
    ]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
    });
    expect(response).toMatchObject({ ok: true, kind: 'reply', text: 'Recovered.', aiAttempts: 2 });
    expect(fake.state.calls).toBe(2);
  });

  it('does not retry a permanent HTTP 400 request rejection', async () => {
    const fake = fakeProvider([
      { throws: new ProviderOperationError('PROVIDER_ERROR', 'invalid request', { status: 400 }) },
      { structured: { kind: 'reply', text: 'must not run' } },
    ]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
    });
    expect(response).toMatchObject({ ok: false, code: 'no_capability_available', aiAttempts: 1 });
    expect(fake.state.calls).toBe(1);
  });

  it('does not replay an ambiguous timeout', async () => {
    const fake = fakeProvider([
      { throws: new ProviderOperationError('TIMEOUT', 'timed out', {
        stage: 'transport',
        submitted: true,
        completion: 'uncertain',
      }) },
      { structured: { kind: 'reply', text: 'must not run' } },
    ]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
    });
    expect(response).toMatchObject({ ok: false, code: 'provider_timeout', aiAttempted: true, aiAttempts: 1 });
    expect(fake.state.calls).toBe(1);
  });

  it('does not retry an explicit quota exhaustion', async () => {
    const fake = fakeProvider([
      { throws: new ProviderOperationError('QUOTA', 'usage limit', { status: 429 }) },
      { structured: { kind: 'reply', text: 'must not run' } },
    ]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
    });
    expect(response).toMatchObject({ ok: false, code: 'quota_exhausted', aiAttempts: 1 });
    expect(fake.state.calls).toBe(1);
  });

  it('cancels during backoff without a post-cancel adapter dispatch', async () => {
    const fake = fakeProvider([
      { throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) },
      { structured: { kind: 'reply', text: 'must not run' } },
    ]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
      signal: controller.signal,
    });
    expect(response).toMatchObject({ ok: false, code: 'cancelled', aiAttempted: true, aiAttempts: 1 });
    expect(fake.state.calls).toBe(1);
  });

  it('keeps the single model-decision counter while exposing physical attempts', async () => {
    const fake = fakeProvider([
      { throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) },
      { structured: { kind: 'reply', text: 'Second attempt.' } },
    ]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
    });
    expect(response).toMatchObject({
      ok: true,
      model_invocations_used: 1,
      aiAttempts: 2,
    });
  });

  it('classifies unvalidated model output as an invalid response without retry', async () => {
    const fake = fakeProvider([
      { text: '{"kind":"reply","text":"cut off"' },
      { text: '{"kind":"reply","text":"must not run"}' },
    ], { structuredOutput: false });
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
    });
    expect(response).toMatchObject({ ok: false, code: 'provider_invalid_response', aiAttempts: 1 });
    expect(fake.state.calls).toBe(1);
  });
});
