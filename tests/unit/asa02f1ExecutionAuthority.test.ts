/**
 * ASA-02-F1 — turn-wide execution authority, deadline, revocation and truthful
 * diagnostics. Synthetic providers only; no network or paid inference.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import {
  createShisoExecutionLease,
  resetShisoExecutionLeasesForTests,
} from '../../server/shiso/turnExecution';
import {
  runWithAiFallback,
  type AiCandidate,
  type RegisteredProvider,
} from '../../server/ai/providerRegistry';
import { ProviderOperationError } from '../../server/ai/providerErrors';
import { aiInterpret } from '../../server/kitchenInterpret';
import {
  getRecentExecutionDiagnostics,
  resetExecutionDiagnosticsForTests,
} from '../../server/ai/executionDiagnostics';
import type { AiCapabilities, AiProvider } from '../../server/ai/types';

type Step =
  | { throws: unknown }
  | { structured: unknown }
  | { text: string };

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
    return step ?? { structured: { kind: 'reply', text: 'ok' } };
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
      return 'structured' in step ? step.structured : { kind: 'reply', text: step.text };
    },
  } as AiProvider;
  const registered: RegisteredProvider = {
    provider,
    defaultCapabilities: { ...capabilities },
    enabled: true,
  };
  return { provider, registered, state };
}

function body(overrides: Record<string, unknown> = {}) {
  const parsed = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: 'what should I cook?',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
    ...overrides,
  });
  if (!parsed) throw new Error('fixture body invalid');
  return parsed;
}

describe('ASA-02-F1 turn-wide execution authority', () => {
  beforeEach(() => {
    resetShisoExecutionLeasesForTests();
    resetExecutionDiagnosticsForTests();
  });

  it('carries one physical allowance across successive decisions', async () => {
    const lease = createShisoExecutionLease();
    const fake = fakeProvider([
      { throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) },
      { structured: { kind: 'tool_request', tool: 'get_current_recipe', args: {} } },
      { structured: { kind: 'reply', text: 'Done.' } },
    ]);
    const first = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
      execution: lease,
    });
    expect(first).toMatchObject({ ok: true, kind: 'tool_request', aiAttempts: 2 });
    expect(lease.remainingAttempts()).toBe(10);
    const second = await runShisoTurn(body({ model_invocations_used: 1 }), {
      registry: [fake.registered],
      userSelection: undefined,
      execution: lease,
    });
    expect(second).toMatchObject({ ok: true, kind: 'reply', aiAttempts: 1 });
    expect(lease.remainingAttempts()).toBe(9);
    expect(fake.state.calls).toBe(3);
  });

  it('caps continuous decisions at twelve cumulative physical attempts', async () => {
    const lease = createShisoExecutionLease();
    const script: Step[] = [];
    for (let i = 0; i < 6; i += 1) {
      script.push({ throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) });
      script.push({ structured: { kind: 'tool_request', tool: 'get_current_recipe', args: {} } });
    }
    const fake = fakeProvider(script);
    for (let decision = 0; decision < 6; decision += 1) {
      const response = await runShisoTurn(body({ model_invocations_used: decision }), {
        registry: [fake.registered],
        userSelection: undefined,
        execution: lease,
      });
      expect(response.ok).toBe(true);
    }
    expect(fake.state.calls).toBe(12);
    expect(lease.remainingAttempts()).toBe(0);
    const seventh = await runShisoTurn(body({ model_invocations_used: 6 }), {
      registry: [fake.registered],
      userSelection: undefined,
      execution: lease,
    });
    expect(seventh).toMatchObject({ ok: false, code: 'budget_exhausted', aiAttempts: 0 });
    expect(fake.state.calls).toBe(12);
  });

  it('does not admit a retry in the final physical slot', async () => {
    const lease = createShisoExecutionLease();
    for (let i = 0; i < 11; i += 1) lease.consumeAttempt();
    const fake = fakeProvider([
      { throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) },
      { structured: { kind: 'reply', text: 'must not run' } },
    ]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
      execution: lease,
    });
    expect(response.ok).toBe(false);
    expect(fake.state.calls).toBe(1);
    expect(lease.remainingAttempts()).toBe(0);
  });

  it('does not reset the absolute deadline between decisions', async () => {
    const lease = createShisoExecutionLease({ deadlineMs: 25 });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const fake = fakeProvider([{ structured: { kind: 'reply', text: 'must not run' } }]);
    const response = await runShisoTurn(body({ model_invocations_used: 1 }), {
      registry: [fake.registered],
      userSelection: undefined,
      execution: lease,
    });
    expect(response).toMatchObject({ ok: false, code: 'provider_timeout', aiAttempts: 0 });
    expect(fake.state.calls).toBe(0);
  });

  it('rejects a provider result that completes after the deadline', async () => {
    const provider = fakeProvider([{ structured: { kind: 'reply', text: 'late' } }]);
    const run = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return 'late';
    });
    await expect(runWithAiFallback({
      candidates: [{ provider: provider.provider, model: 'm' }],
      requiredCapabilities: [],
      registry: [provider.registered],
      deadlineAt: Date.now() + 10,
      run,
    })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('revalidates authority before a retry and stops after revocation', async () => {
    const provider = fakeProvider([
      { throws: new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 }) },
      { structured: { kind: 'reply', text: 'must not run' } },
    ]);
    let revoked = false;
    const run = vi.fn(async () => {
      revoked = true;
      throw new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider: provider.provider, model: 'm' }],
      requiredCapabilities: [],
      registry: [provider.registered],
      retry: { maxAttemptsPerCandidate: 2, backoffMs: 1, retryableCodes: ['UNAVAILABLE'], sleep: async () => {} },
      preDispatch: () => {
        if (revoked) {
          throw new ProviderOperationError('AUTH', 'revoked', {
            stage: 'preflight',
            domainCode: 'CREDENTIAL_MISSING',
            terminal: true,
            submitted: false,
            completion: 'not_started',
          });
        }
      },
      run,
    })).rejects.toMatchObject({ code: 'AUTH' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never records validated success for an invalid SHISO decision', async () => {
    const fake = fakeProvider([{ structured: { kind: 'bogus_decision', text: 'x' } }]);
    const response = await runShisoTurn(body(), {
      registry: [fake.registered],
      userSelection: undefined,
      execution: createShisoExecutionLease(),
    });
    expect(response).toMatchObject({ ok: false, code: 'provider_invalid_response', aiAttempts: 1 });
    const trace = getRecentExecutionDiagnostics(1)[0];
    expect(trace).toMatchObject({
      outcome: 'failure',
      processingStage: 'parsed',
      verifiedCompletionStage: 'not_completed',
    });
    expect(trace.attempts).toHaveLength(1);
  });
});

describe('ASA-02-F1 uncertain completion across candidates', () => {
  function registry(...providers: AiProvider[]): RegisteredProvider[] {
    return providers.map((provider) => ({
      provider,
      defaultCapabilities: { ...provider.capabilities },
      enabled: true,
    }));
  }

  it('aiInterpret stops before a second model on uncertain submission', async () => {
    const flash = fakeProvider([{ throws: new ProviderOperationError('TIMEOUT', 'timed out', {
      providerId: 'gemini',
      model: 'gemini-3.7-flash',
      submitted: true,
      completion: 'uncertain',
    }) }]);
    const lite = fakeProvider([{ structured: { intent: 'find_recipes' } }]);
    await expect(aiInterpret('find pasta', undefined, {
      candidates: [
        { provider: flash.provider, model: 'gemini-3.7-flash' },
        { provider: lite.provider, model: 'gemini-3.1-flash-lite' },
      ],
      registry: registry(flash.provider, lite.provider),
    })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(flash.state.calls).toBe(1);
    expect(lite.state.calls).toBe(0);
  });

  it('aiInterpret retains fallback when non-submission is proven', async () => {
    const flash = fakeProvider([{ throws: new ProviderOperationError('UNAVAILABLE', 'not submitted', {
      providerId: 'gemini',
      model: 'gemini-3.7-flash',
      submitted: false,
      completion: 'not_started',
    }) }]);
    const lite = fakeProvider([{ structured: { intent: 'find_recipes' } }]);
    const result = await aiInterpret('find pasta', undefined, {
      candidates: [
        { provider: flash.provider, model: 'gemini-3.7-flash' },
        { provider: lite.provider, model: 'gemini-3.1-flash-lite' },
      ],
      registry: registry(flash.provider, lite.provider),
    });
    expect(result).toMatchObject({ intent: 'find_recipes' });
    expect(flash.state.calls).toBe(1);
    expect(lite.state.calls).toBe(1);
  });
});
