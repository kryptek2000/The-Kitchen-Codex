/**
 * ASA-02 — bounded physical execution and recovery.
 *
 * These are synthetic adapter boundaries: every invocation is counted, no
 * network is used and no provider is contacted.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  runWithAiFallback,
  type AiCandidate,
  type RegisteredProvider,
} from '../../server/ai/providerRegistry';
import { ProviderOperationError } from '../../server/ai/providerErrors';
import type { ProviderErrorCode } from '../../server/ai/providerErrors';
import type { AiCapabilities, AiProvider } from '../../server/ai/types';

function fakeProvider(id: string): AiProvider {
  const capabilities: AiCapabilities = {
    reasoning: true,
    structuredOutput: true,
    recipeGeneration: true,
    webSearch: false,
    webResearch: false,
  };
  return {
    id,
    name: id,
    capabilities,
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async () => 'ok',
    generateStructured: async () => ({ ok: true }),
  } as AiProvider;
}

function registry(...providers: AiProvider[]): RegisteredProvider[] {
  return providers.map((provider) => ({
    provider,
    defaultCapabilities: { ...provider.capabilities },
    enabled: true,
  }));
}

function retryPolicy(overrides: Record<string, unknown> = {}) {
  return {
    maxAttemptsPerCandidate: 2,
    backoffMs: 5,
    retryableCodes: ['RATE_LIMIT', 'UNAVAILABLE', 'TIMEOUT', 'PROVIDER_ERROR'] as ProviderErrorCode[],
    sleep: async () => {},
    ...overrides,
  };
}

describe('ASA-02 execution policy', () => {
  it('preserves a trusted singleAttempt candidate under an opt-in retry policy', async () => {
    const provider = fakeProvider('a');
    const run = vi.fn(async () => {
      throw new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm', singleAttempt: true }],
      requiredCapabilities: [],
      registry: registry(provider),
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('respects terminalOnFailure without advancing to another candidate', async () => {
    const a = fakeProvider('a');
    const b = fakeProvider('b');
    const run = vi.fn(async (candidate: AiCandidate) => {
      if (candidate.provider.id === 'a') {
        throw new ProviderOperationError('UNAVAILABLE', 'down', { status: 503 });
      }
      return 'b';
    });
    await expect(runWithAiFallback({
      candidates: [
        { provider: a, model: 'ma', terminalOnFailure: true },
        { provider: b, model: 'mb' },
      ],
      requiredCapabilities: [],
      registry: registry(a, b),
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('caps same-model recovery at one retry and counts physical attempts', async () => {
    const provider = fakeProvider('a');
    let calls = 0;
    const result = await runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      retry: retryPolicy({ maxAttemptsPerCandidate: 9 }),
      run: async () => {
        calls += 1;
        if (calls === 1) throw new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 });
        return 'ok';
      },
    });
    expect(calls).toBe(2);
    expect(result.physicalAttempts).toBe(2);
  });

  it('does not retry a permanent HTTP 400 request rejection', async () => {
    const provider = fakeProvider('a');
    const run = vi.fn(async () => {
      throw new ProviderOperationError('PROVIDER_ERROR', 'invalid request', { status: 400 });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not replay an ambiguous timeout', async () => {
    const provider = fakeProvider('a');
    const run = vi.fn(async () => {
      throw new ProviderOperationError('TIMEOUT', 'timed out', {
        stage: 'transport',
        submitted: true,
        completion: 'uncertain',
      });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never dispatches after cancellation during backoff', async () => {
    const provider = fakeProvider('a');
    const controller = new AbortController();
    const run = vi.fn(async () => {
      throw new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      signal: controller.signal,
      retry: retryPolicy({ sleep: async () => { controller.abort(); } }),
      run,
    })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never dispatches when cancellation is already known', async () => {
    const provider = fakeProvider('a');
    const controller = new AbortController();
    controller.abort();
    const run = vi.fn(async () => 'ok');
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      signal: controller.signal,
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(run).not.toHaveBeenCalled();
  });

  it('enforces the final physical-attempt budget slot', async () => {
    const provider = fakeProvider('a');
    const run = vi.fn(async () => {
      throw new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      maxPhysicalAttempts: 1,
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('revalidates availability immediately before a retry dispatch', async () => {
    const provider = fakeProvider('a');
    let available = true;
    (provider as unknown as { isAvailable: () => boolean }).isAvailable = () => available;
    const run = vi.fn(async () => {
      available = false; // account revoked/credential removed during backoff
      throw new ProviderOperationError('UNAVAILABLE', 'high demand', { status: 503 });
    });
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      retry: retryPolicy(),
      run,
    })).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('enforces an absolute deadline before dispatch', async () => {
    const provider = fakeProvider('a');
    const run = vi.fn(async () => 'ok');
    await expect(runWithAiFallback({
      candidates: [{ provider, model: 'm' }],
      requiredCapabilities: [],
      registry: registry(provider),
      deadlineAt: Date.now() - 1,
      run,
    })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(run).not.toHaveBeenCalled();
  });
});
