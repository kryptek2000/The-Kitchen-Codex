/**
 * ASA-02 — typed provider failure contract.
 *
 * Distinguishes account, authorization, scope, eligibility, model, request,
 * discovery, transport, rate-limit and quota conditions; verifies retry safety
 * never treats an ambiguous submission or a generic 429 as retry authority.
 */

import { describe, expect, it } from 'vitest';
import { ProviderOperationError } from '../../server/ai/providerErrors';
import {
  isSafeToRetry,
  providerFailureFromError,
} from '../../server/ai/providerFailure';

function failureFor(error: ProviderOperationError) {
  return providerFailureFromError(error);
}

describe('ASA-02 typed provider failures', () => {
  it('keeps a discovery failure separate from disconnection', () => {
    const f = failureFor(new ProviderOperationError('NETWORK', 'bridge unreachable', {
      providerId: 'chatgpt-plan',
      stage: 'discovery',
      domainCode: 'TEMPORARY_UNAVAILABLE',
      retryable: true,
      submitted: false,
      completion: 'not_started',
    }));
    expect(f).toMatchObject({
      stage: 'discovery',
      domainCode: 'TEMPORARY_UNAVAILABLE',
      submitted: false,
      completion: 'not_started',
      guidance: 'check_service',
    });
    expect(f.message).toMatch(/catalog could not be checked/i);
  });

  it('distinguishes missing account, rejected authorization and restricted scope', () => {
    const missing = failureFor(new ProviderOperationError('AUTH', 'x', {
      stage: 'credential',
      domainCode: 'ACCOUNT_MISSING',
      submitted: false,
      completion: 'not_started',
    }));
    const rejected = failureFor(new ProviderOperationError('AUTH', 'x', {
      stage: 'credential',
      domainCode: 'AUTHORIZATION_REJECTED',
      submitted: false,
      completion: 'not_started',
    }));
    const scope = failureFor(new ProviderOperationError('AUTH', 'x', {
      stage: 'credential',
      domainCode: 'SCOPE_REJECTED',
      submitted: false,
      completion: 'not_started',
    }));
    expect(missing.guidance).toBe('connect');
    expect(rejected.guidance).toBe('reconnect');
    expect(scope.guidance).toBe('review_access');
  });

  it('preserves HTTP status and request-invalid terminal evidence', () => {
    const f = failureFor(new ProviderOperationError('PROVIDER_ERROR', 'bad request', {
      status: 400,
      stage: 'response',
    }));
    expect(f).toMatchObject({
      domainCode: 'REQUEST_INVALID',
      status: 400,
      retryable: false,
      guidance: 'fix_request',
    });
    expect(isSafeToRetry(f)).toBe(false);
  });

  it('does not infer quota exhaustion from a generic 429', () => {
    const generic = failureFor(new ProviderOperationError('RATE_LIMIT', 'rate limited', { status: 429 }));
    const explicit = failureFor(new ProviderOperationError('QUOTA', 'usage limit exceeded', { status: 429 }));
    expect(generic.domainCode).toBe('RATE_LIMITED');
    expect(generic.guidance).toBe('retry_later');
    expect(explicit.domainCode).toBe('QUOTA_EXHAUSTED');
    expect(explicit.guidance).toBe('manage_usage');
  });

  it('keeps timeout/network completion uncertain and unsafe to replay', () => {
    const timeout = failureFor(new ProviderOperationError('TIMEOUT', 'timed out', {
      stage: 'transport',
      submitted: true,
      completion: 'uncertain',
    }));
    const network = failureFor(new ProviderOperationError('NETWORK', 'reset', {
      stage: 'transport',
      submitted: true,
      completion: 'uncertain',
    }));
    expect(timeout.completion).toBe('uncertain');
    expect(network.completion).toBe('uncertain');
    expect(isSafeToRetry(timeout)).toBe(false);
    expect(isSafeToRetry(network)).toBe(false);
  });

  it('allows a positively transient capacity failure to be retried', () => {
    const unavailable = failureFor(new ProviderOperationError('UNAVAILABLE', 'high demand', {
      status: 503,
      stage: 'dispatch',
      submitted: true,
      completion: 'failed',
    }));
    expect(unavailable.domainCode).toBe('TEMPORARY_UNAVAILABLE');
    expect(unavailable.retryable).toBe(true);
    expect(isSafeToRetry(unavailable)).toBe(true);
  });

  it('never exposes raw upstream text in the user-facing message', () => {
    const f = failureFor(new ProviderOperationError('PROVIDER_ERROR', '{"error":{"message":"secret sk-live-123"}}', {
      status: 500,
    }));
    expect(f.message).not.toContain('sk-live');
    expect(f.message).not.toContain('{');
  });
});
