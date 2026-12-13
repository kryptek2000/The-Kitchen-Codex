/**
 * ASA-02 — Studio/SHISO truth surfaces.
 *
 * Verifies the client allowlists accept readiness/persistence without letting
 * arbitrary server keys through, and that local diagnostics carry metadata only.
 */

import { describe, expect, it } from 'vitest';
import {
  credentialPersistenceLabel,
  fetchProviderStatusSnapshot,
  normalizeProviderStatus,
  readinessStateLabel,
} from '../../src/application-ui/providerStatus';
import { normalizeProviderCatalog } from '../../src/application-ui/providerCatalog';
import {
  getRecentExecutionDiagnostics,
  resetExecutionDiagnosticsForTests,
  startExecutionTrace,
} from '../../server/ai/executionDiagnostics';
import { providerFailureFromError } from '../../server/ai/providerFailure';
import { ProviderOperationError } from '../../server/ai/providerErrors';

describe('ASA-02 truthful provider surfaces', () => {
  it('keeps readiness and persistence while dropping unknown fields', () => {
    const rows = normalizeProviderStatus({
      providers: [{
        providerId: 'chatgpt-plan',
        name: 'ChatGPT plan',
        configured: true,
        enabled: true,
        available: true,
        storageScope: 'session_only',
        credentialPersistence: 'encrypted_desktop',
        readiness: {
          state: 'catalog_unavailable',
          guidance: 'check_service',
          checkedAt: 123,
          detail: 'Catalog discovery failed; execution is blocked until a successful check.',
        },
        supportsSecretWrites: false,
        capabilities: { reasoning: true, structuredOutput: false, recipeGeneration: false, webSearch: false },
        secret: 'must-not-survive',
        accessToken: 'must-not-survive',
      }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      credentialPersistence: 'encrypted_desktop',
      readiness: { state: 'catalog_unavailable', guidance: 'check_service' },
    });
    expect(JSON.stringify(rows[0])).not.toContain('must-not-survive');
    expect(credentialPersistenceLabel(rows[0].credentialPersistence)).toBe('Encrypted on this device');
    expect(readinessStateLabel('catalog_unavailable')).toBe('Catalog unavailable');
  });

  it('consumes operation readiness instead of discarding it in Studio', async () => {
    const network = {
      get: async () => ({
        ok: true,
        status: 200,
        data: {
          providers: [{
            providerId: 'chatgpt-plan',
            name: 'ChatGPT plan',
            configured: true,
            enabled: true,
            available: true,
            storageScope: 'session_only',
            credentialPersistence: 'encrypted_desktop',
            readiness: { state: 'ready', guidance: 'none' },
            supportsSecretWrites: false,
            capabilities: { reasoning: true, structuredOutput: false, recipeGeneration: false, webSearch: false, research: true },
          }],
          readiness: {
            operation: 'nutrition',
            effective: { providerId: 'chatgpt-plan', model: 'gpt-plan-test', source: 'user_selected', credentialSource: 'native_plan' },
            policy: { selectionMode: 'server_default', valid: true, conflict: false },
            credential: { source: 'native_plan', persistence: 'encrypted_desktop', configured: true, authorization: 'authorized' },
            catalog: { state: 'fresh', modelAvailable: true },
            capability: { ready: true, required: ['structuredOutput'], missing: [] },
            guidance: 'none',
          },
        },
      }),
    };
    const snapshot = await fetchProviderStatusSnapshot(network as never, 'nutrition');
    expect(snapshot.readiness).toMatchObject({
      operation: 'nutrition',
      effective: { providerId: 'chatgpt-plan', model: 'gpt-plan-test' },
      policy: { conflict: false },
      capability: { ready: true },
    });
  });

  it('carries the same fields through the catalog view', () => {
    const catalog = normalizeProviderCatalog({
      catalog: {
        textProviders: [{
          providerId: 'chatgpt-plan',
          name: 'ChatGPT plan',
          configured: true,
          enabled: true,
          available: true,
          storageScope: 'session_only',
          credentialPersistence: 'encrypted_desktop',
          readiness: { state: 'ready', guidance: 'none', checkedAt: 99 },
          supportsSecretWrites: false,
          connectionTest: 'unavailable',
          selectable: false,
          sessionKeySupported: false,
          models: [],
        }],
        imageProviders: [],
        selection: {
          text: { selectionMode: 'server_default', valid: true },
          image: { selectionMode: 'server_default', valid: true },
          userSelectionAllowed: { text: true, image: true },
          executable: { text: false, image: false },
        },
        sessionByokSupported: false,
        dynamicCatalog: {
          source: 'curated',
          fetchedAt: 0,
          pricingFresh: false,
          textModelCount: 0,
          freeTextModelCount: 0,
          verifiedFreeTextCount: 0,
          selectableTextCount: 0,
          imageModelCount: 0,
          freeImageModelCount: 0,
          selectableImageCount: 0,
          freeRouterVerified: false,
        },
      },
    });
    expect(catalog.textProviders[0]).toMatchObject({
      credentialPersistence: 'encrypted_desktop',
      readiness: { state: 'ready', guidance: 'none' },
    });
  });

  it('records bounded operational metadata only', () => {
    resetExecutionDiagnosticsForTests();
    const trace = startExecutionTrace({
      operation: 'shisoConversation',
      providerId: 'chatgpt-plan',
      model: 'gpt-plan-test',
      credentialSource: 'native_plan',
    });
    const failure = providerFailureFromError(new ProviderOperationError('UNAVAILABLE', 'high demand', {
      status: 503,
      stage: 'dispatch',
      domainCode: 'TEMPORARY_UNAVAILABLE',
    }));
    trace.recordAttempt({ providerId: 'chatgpt-plan', model: 'gpt-plan-test', outcome: 'failure', failure });
    trace.settle({ outcome: 'failure', failure });
    const traces = getRecentExecutionDiagnostics(10);
    expect(traces).toHaveLength(1);
    const row = traces[0];
    expect(row).toMatchObject({
      operation: 'shisoConversation',
      providerId: 'chatgpt-plan',
      model: 'gpt-plan-test',
      outcome: 'failure',
      finalStage: 'dispatch',
      domainCode: 'TEMPORARY_UNAVAILABLE',
    });
    expect(row.attempts[0]).toMatchObject({ attempt: 1, outcome: 'failure', retryable: true });
    const serialized = JSON.stringify(row);
    for (const forbidden of ['prompt', 'messages', 'recipe', 'authorization', 'accountKey', 'secret']) {
      expect(serialized.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });
});
