import { describe, expect, it } from 'vitest';
import {
  resolveImageAssignmentPresentation,
  resolveTextAssignmentPresentation,
} from '../../src/application-ui/atelierAssignment';
import type { SavedSelection } from '../../src/application/aiSelection';
import type { ProviderCatalogView } from '../../src/application-ui/providerCatalog';
import type { ProviderOperationReadinessView } from '../../src/application-ui/providerStatus';

const catalog: ProviderCatalogView = {
  textProviders: [
    {
      providerId: 'gemini',
      name: 'Google Gemini',
      configured: true,
      enabled: true,
      available: true,
      storageScope: 'server_environment',
      credentialPersistence: 'server_environment',
      readiness: { state: 'ready', guidance: 'none' },
      supportsSecretWrites: false,
      connectionTest: 'network_probe',
      selectable: true,
      sessionKeySupported: true,
      models: [{
        id: 'gemini-3.7-flash',
        displayName: 'Gemini Flash',
        default: true,
        capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: true, webSearch: true },
        pricing: { promptPerToken: 0.000001, completionPerToken: 0.000002, imageOutputPerToken: null, variable: false },
        pricingVerified: true,
      }],
    },
    {
      providerId: 'chatgpt-plan',
      name: 'ChatGPT plan',
      configured: true,
      enabled: true,
      available: true,
      storageScope: 'session_only',
      credentialPersistence: 'encrypted_desktop',
      readiness: { state: 'ready', guidance: 'none' },
      supportsSecretWrites: false,
      connectionTest: 'unavailable',
      selectable: false,
      sessionKeySupported: false,
      models: [{
        id: 'gpt-plan-test',
        displayName: 'ChatGPT Plan Model',
        default: true,
        capabilities: { reasoning: true, structuredOutput: false, recipeGeneration: false, webSearch: false },
      }],
    },
  ],
  imageProviders: [
    {
      providerId: 'gemini-image',
      name: 'Google Gemini Image',
      configured: true,
      enabled: true,
      available: true,
      connectionTest: 'credential_check',
      selectable: true,
      sessionKeySupported: true,
      imageGeneration: true,
      formats: ['image/png'],
      maxBytes: 4 * 1024 * 1024,
      models: [{
        id: 'gemini-3.1-flash-image',
        displayName: 'Nano Banana 2',
        default: true,
        pricing: { promptPerToken: null, completionPerToken: null, imageOutputPerToken: 0.0000002, variable: false },
        pricingVerified: true,
      }],
    },
    {
      providerId: 'openrouter-image',
      name: 'OpenRouter Image',
      configured: false,
      enabled: false,
      available: false,
      connectionTest: 'unavailable',
      selectable: false,
      sessionKeySupported: true,
      imageGeneration: true,
      formats: ['image/png'],
      maxBytes: 4 * 1024 * 1024,
      models: [{
        id: 'google/gemini-2.5-flash-image',
        displayName: 'Gemini 2.5 Flash Image',
        default: false,
      }],
    },
  ],
  selection: {
    text: { selectionMode: 'server_default', valid: true },
    image: { selectionMode: 'server_default', valid: true },
    userSelectionAllowed: { text: true, image: true },
    executable: { text: true, image: true },
  },
  sessionByokSupported: true,
};

function operationReadiness(
  overrides: Partial<ProviderOperationReadinessView> = {},
): ProviderOperationReadinessView {
  return {
    operation: 'shisoConversation',
    effective: {
      providerId: 'gemini',
      model: 'gemini-3.7-flash',
      source: 'user_selected',
      credentialSource: 'server_environment',
    },
    policy: { selectionMode: 'server_default', valid: true, conflict: false },
    credential: {
      source: 'server_environment',
      persistence: 'server_environment',
      configured: true,
      authorization: 'configured',
    },
    catalog: { state: 'fresh', modelAvailable: true },
    capability: { ready: true, required: [], missing: [] },
    guidance: 'none',
    ...overrides,
  };
}

describe('ASA-05 assignment presentation contracts', () => {
  it('distinguishes locally available text credentials from a proven native connection', () => {
    const localCredential = resolveTextAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'gemini',
        modelId: 'gemini-3.7-flash',
        credentialSource: 'server_environment',
      },
      operationReadiness: operationReadiness(),
    });
    expect(localCredential.readiness).toBe('available');
    expect(localCredential.readinessLabel).toBe('Available');
    expect(localCredential.readinessDetail).toContain('remote connection has not been tested');
    expect(localCredential.readinessDetail).toContain('Configured here');
    expect(localCredential.providerName).toBe('Google Gemini');
    expect(localCredential.modelName).toBe('Gemini Flash');
    expect(localCredential.credentialPersistence).toBe('Managed by the server');
    expect(localCredential.pricing).toContain('Catalog pricing:');
  });

  it('reports the native subscription ready only when its operation readiness is authorized', () => {
    const ready = resolveTextAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'chatgpt-plan',
        modelId: 'gpt-plan-test',
        credentialSource: 'native_plan',
        accountKey: 'acct_0123456789abcdef0123456789abcdef',
      },
      operationReadiness: operationReadiness({
        effective: {
          providerId: 'chatgpt-plan',
          model: 'gpt-plan-test',
          source: 'user_selected',
          credentialSource: 'native_plan',
        },
        credential: {
          source: 'native_plan',
          persistence: 'encrypted_desktop',
          configured: true,
          authorization: 'authorized',
        },
        catalog: { state: 'fresh', modelAvailable: true },
      }),
    });
    expect(ready.readiness).toBe('ready');
    expect(ready.readinessLabel).toBe('Ready');
    expect(ready.credentialSource).toBe('ChatGPT subscription');
    expect(ready.credentialPersistence).toBe('Encrypted on this device');
    expect(ready.usage).toContain('Remaining plan usage is not reported');
  });

  it('reports a disconnected native account without silently presenting a default', () => {
    const disconnected = resolveTextAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'chatgpt-plan',
        modelId: 'gpt-plan-test',
        credentialSource: 'native_plan',
        accountKey: 'acct_0123456789abcdef0123456789abcdef',
      },
      operationReadiness: operationReadiness({
        effective: null,
        credential: {
          source: 'native_plan',
          persistence: 'encrypted_desktop',
          configured: false,
          authorization: 'missing',
        },
        catalog: { state: 'fresh', modelAvailable: false },
        capability: { ready: false, required: [], missing: [] },
        failure: {
          stage: 'credential',
          domainCode: 'ACCOUNT_MISSING',
          code: 'AUTH',
          retryable: false,
          submitted: false,
          completion: 'not_started',
          guidance: 'connect',
          message: 'A native account is required.',
        },
        guidance: 'connect',
      }),
    });
    expect(disconnected.readiness).toBe('disconnected');
    expect(disconnected.providerId).toBe('chatgpt-plan');
    expect(disconnected.modelId).toBe('gpt-plan-test');
    expect(disconnected.readinessDetail).toContain('No other provider will be used');
    expect(disconnected.readinessDetail).toContain("ChatGPT isn't connected");
  });

  it('preserves a stale text-model assignment and reports Model unavailable', () => {
    const stale = resolveTextAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'gemini',
        modelId: 'removed-model',
        credentialSource: 'server_environment',
      },
      operationReadiness: operationReadiness({
        effective: null,
        catalog: { state: 'fresh', modelAvailable: false },
        capability: { ready: false, required: [], missing: [] },
        failure: {
          stage: 'selection',
          domainCode: 'MODEL_UNSUPPORTED',
          code: 'UNSUPPORTED_CAPABILITY',
          retryable: false,
          submitted: false,
          completion: 'not_started',
          guidance: 'choose_model',
          message: 'The selected model is not available.',
        },
        guidance: 'choose_model',
      }),
    });
    expect(stale.readiness).toBe('model_unavailable');
    expect(stale.providerId).toBe('gemini');
    expect(stale.modelId).toBe('removed-model');
  });

  it('uses the server-managed text pin over a saved browser preference', () => {
    const pinnedCatalog: ProviderCatalogView = {
      ...catalog,
      selection: {
        ...catalog.selection,
        text: { selectionMode: 'server_managed', selectedProviderId: 'gemini', selectedModelId: 'gemini-3.7-flash', valid: true },
        userSelectionAllowed: { text: false, image: true },
      },
    };
    const pinned = resolveTextAssignmentPresentation({
      loadState: 'ready',
      catalog: pinnedCatalog,
      savedSelection: { mode: 'user_selected', providerId: 'chatgpt-plan', modelId: 'gpt-plan-test', credentialSource: 'native_plan' },
      operationReadiness: operationReadiness({
        effective: {
          providerId: 'gemini',
          model: 'gemini-3.7-flash',
          source: 'server_managed',
          credentialSource: 'server_environment',
        },
        policy: { selectionMode: 'server_managed', valid: true, conflict: true },
      }),
    });
    expect(pinned.providerId).toBe('gemini');
    expect(pinned.selectionSource).toBe('Managed by the server');
    expect(pinned.credentialSource).toBe('Server API key');
  });

  it('uses a user-selected image session credential and reports its actual persistence', () => {
    const image = resolveImageAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'openrouter-image',
        modelId: 'google/gemini-2.5-flash-image',
        credentialSource: 'session_only',
      },
      sessionStatus: {
        ok: true,
        providers: [{
          providerId: 'openrouter-image',
          storageScope: 'desktop_persistent',
          configured: true,
          version: 'non-secret-version',
        }],
        persistence: { enabled: true, error: null },
      },
    });
    expect(image.readiness).toBe('available');
    expect(image.providerName).toBe('OpenRouter Image');
    expect(image.modelName).toBe('Gemini 2.5 Flash Image');
    expect(image.credentialSource).toBe('Your API key');
    expect(image.credentialPersistence).toBe('Encrypted on this device');
    expect(image.readinessDetail).toContain('API key configured');
    expect(image.readinessDetail).toContain('not yet verified remotely');
    expect(image.pricing).toContain('not reported');
  });

  it('does not confuse an absent image session key with a ready assignment', () => {
    const image = resolveImageAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'openrouter-image',
        modelId: 'google/gemini-2.5-flash-image',
        credentialSource: 'session_only',
      },
      sessionStatus: {
        ok: true,
        providers: [{ providerId: 'openrouter-image', storageScope: 'session_only', configured: false }],
        persistence: { enabled: false, error: null },
      },
    });
    expect(image.readiness).toBe('not_configured');
    expect(image.readinessLabel).toBe('Not configured');
  });

  it('reports unavailable deployment and stale image models without falling back', () => {
    const unsupportedDeployment = resolveImageAssignmentPresentation({
      loadState: 'ready',
      catalog: { ...catalog, sessionByokSupported: false },
      savedSelection: {
        mode: 'user_selected',
        providerId: 'openrouter-image',
        modelId: 'google/gemini-2.5-flash-image',
        credentialSource: 'session_only',
      },
      sessionStatus: { ok: false, status: 503 },
    });
    expect(unsupportedDeployment.readiness).toBe('unavailable');
    expect(unsupportedDeployment.providerId).toBe('openrouter-image');

    const staleModel = resolveImageAssignmentPresentation({
      loadState: 'ready',
      catalog,
      savedSelection: {
        mode: 'user_selected',
        providerId: 'openrouter-image',
        modelId: 'removed-image-model',
        credentialSource: 'session_only',
      },
      sessionStatus: { ok: true, providers: [] },
    });
    expect(staleModel.readiness).toBe('model_unavailable');
    expect(staleModel.modelId).toBe('removed-image-model');
  });

  it('shows loading before any assignment truth arrives', () => {
    const loadingText = resolveTextAssignmentPresentation({
      loadState: 'loading',
      catalog: null,
      savedSelection: { mode: 'server_default' },
      operationReadiness: null,
    });
    const loadingImage = resolveImageAssignmentPresentation({
      loadState: 'loading',
      catalog: null,
      savedSelection: { mode: 'server_default' },
      sessionStatus: null,
    });
    expect(loadingText.readiness).toBe('loading');
    expect(loadingText.readinessLabel).toBe('Loading');
    expect(loadingImage.readiness).toBe('loading');
    expect(loadingImage.providerName).toBe('No provider available');
    expect(loadingImage.modelName).toBe('Checking…');
  });

  it('does not substitute any assignment while catalog or readiness is unknown', () => {
    const unknownText = resolveTextAssignmentPresentation({
      loadState: 'error',
      catalog: null,
      savedSelection: { mode: 'server_default' },
      operationReadiness: null,
    });
    const unknownImage = resolveImageAssignmentPresentation({
      loadState: 'error',
      catalog: null,
      savedSelection: { mode: 'server_default' },
      sessionStatus: null,
    });
    expect(unknownText.readiness).toBe('unknown');
    expect(unknownImage.readiness).toBe('unknown');
    expect(unknownText.providerId).toBeUndefined();
    expect(unknownImage.providerId).toBeUndefined();
    expect(unknownText.providerName).toBe('No provider available');
    expect(unknownText.modelName).toBe('No model selected');
    expect(unknownText.readinessDetail).toContain('Nothing else will be used');
    expect(unknownImage.readinessDetail).toContain("couldn't verify this assignment");
  });
});
