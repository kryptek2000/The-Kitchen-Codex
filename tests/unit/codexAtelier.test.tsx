// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CodexAtelier } from '../../src/components/CodexAtelier';
import {
  AI_SELECTION_SETTINGS_KEY,
  hydrateAiSelections,
  resetAiSelection,
  type SavedAiSelections,
} from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { ProviderCatalogView } from '../../src/application-ui/providerCatalog';

const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const SENTINEL = 'sk-or-v1-ASA05-NEVER-RENDER';

function memorySettings(initial?: SavedAiSelections) {
  const values = new Map<string, unknown>();
  if (initial) values.set(AI_SELECTION_SETTINGS_KEY, initial);
  const adapter: SettingsAdapter = {
    get: async <T,>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
  return { adapter, values };
}

function catalogFixture(overrides: {
  textAllowed?: boolean;
  imageAllowed?: boolean;
  imageExecutable?: boolean;
} = {}): ProviderCatalogView {
  return {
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
          costClass: 'budget',
        }],
      },
      {
        providerId: 'openrouter',
        name: 'OpenRouter',
        configured: false,
        enabled: true,
        available: true,
        storageScope: 'server_environment',
        credentialPersistence: 'server_environment',
        readiness: { state: 'not_configured', guidance: 'connect' },
        supportsSecretWrites: false,
        connectionTest: 'network_probe',
        selectable: true,
        sessionKeySupported: true,
        models: [{
          id: 'openai/gpt-4o-mini',
          displayName: 'GPT-4o Mini',
          default: true,
          capabilities: { reasoning: false, structuredOutput: true, recipeGeneration: true, webSearch: false },
          pricing: { promptPerToken: 0.00000015, completionPerToken: 0.0000006, imageOutputPerToken: null, variable: false },
          pricingVerified: true,
          costClass: 'budget',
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
          costClass: 'paid',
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
          default: true,
        }],
      },
    ],
    selection: {
      text: { selectionMode: 'server_default', valid: true },
      image: { selectionMode: 'server_default', valid: true },
      userSelectionAllowed: {
        text: overrides.textAllowed ?? true,
        image: overrides.imageAllowed ?? true,
      },
      executable: { text: true, image: overrides.imageExecutable ?? true },
    },
    sessionByokSupported: true,
  };
}

function readinessFixture(overrides: Record<string, unknown> = {}) {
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

function providerStatuses() {
  return {
    providers: [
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
        capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: true, webSearch: true },
      },
      {
        providerId: 'openrouter',
        name: 'OpenRouter',
        configured: false,
        enabled: true,
        available: true,
        storageScope: 'server_environment',
        credentialPersistence: 'server_environment',
        readiness: { state: 'not_configured', guidance: 'connect' },
        supportsSecretWrites: false,
        capabilities: { reasoning: false, structuredOutput: true, recipeGeneration: true, webSearch: false },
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
        capabilities: { reasoning: true, structuredOutput: false, recipeGeneration: false, webSearch: false },
      },
    ],
    readiness: readinessFixture(),
  };
}

function makeNetwork(options: {
  catalog?: ProviderCatalogView;
  status?: unknown;
  sessionStatus?: unknown;
} = {}) {
  const calls: { method: string; path: string; body?: unknown }[] = [];
  const network = {
    request: async (request) => {
      calls.push({ method: request.method, path: request.path, body: request.body });
      return { status: 200, ok: true, data: undefined };
    },
    get: async (path) => {
      calls.push({ method: 'GET', path });
      if (path === '/api/providers/catalog') {
        return { status: 200, ok: true, data: { catalog: options.catalog ?? catalogFixture() } };
      }
      if (path === '/api/providers' || path.startsWith('/api/providers?')) {
        return { status: 200, ok: true, data: options.status ?? providerStatuses() };
      }
      if (path === '/api/providers/session-key/status') {
        return {
          status: 200,
          ok: true,
          data: options.sessionStatus ?? {
            providers: [
              { providerId: 'openrouter-image', storageScope: 'desktop_persistent', configured: true, version: 'v1' },
            ],
            persistence: { enabled: true, error: null },
          },
        };
      }
      return { status: 404, ok: false, data: undefined };
    },
    post: async (path, body) => {
      calls.push({ method: 'POST', path, body });
      return { status: 200, ok: true, data: { ok: true } };
    },
  } as unknown as NetworkAdapter;
  return { network, calls };
}

function installDesktopBridge(options: {
  enabled?: boolean;
  connected?: boolean;
} = {}) {
  const bridge = {
    status: vi.fn(async () => ({
      enabled: options.enabled ?? true,
      secureStorage: true,
      sessionOnly: false,
      persistence: 'encrypted_desktop',
      restoredFromDisk: true,
      signInRequiredAfterRestart: false,
      legacyCredentials: 'none',
      connected: options.connected ?? true,
      accounts: [],
      activeAccount: null,
      models: [],
      error: null,
    })),
    models: vi.fn(async () => ({ ok: true as const, value: [{ id: 'gpt-plan-test', name: 'ChatGPT Plan Model' }] })),
    connect: vi.fn(),
    cancelConnect: vi.fn(),
    reconnect: vi.fn(),
    selectAccount: vi.fn(),
    disconnect: vi.fn(),
    infer: vi.fn(),
    cancel: vi.fn(),
    manageUsage: vi.fn(),
  };
  Object.defineProperty(window, 'kitchenCodexDesktop', {
    value: { isDesktop: true, platform: 'linux', chatgpt: bridge },
    configurable: true,
  });
  return bridge;
}

afterEach(async () => {
  cleanup();
  delete (window as unknown as { kitchenCodexDesktop?: unknown }).kitchenCodexDesktop;
  const reset = memorySettings();
  await resetAiSelection(reset.adapter, 'text');
  await resetAiSelection(reset.adapter, 'image');
});

describe('ASA-05 Codex Atelier primary experience', () => {
  it('shows two separate effective assignments with honest access, persistence, price and usage', async () => {
    const initial: SavedAiSelections = {
      textAi: { mode: 'user_selected', providerId: 'gemini', modelId: 'gemini-3.7-flash', credentialSource: 'server_environment' },
      imageAi: { mode: 'user_selected', providerId: 'openrouter-image', modelId: 'google/gemini-2.5-flash-image', credentialSource: 'session_only' },
    };
    const settings = memorySettings(initial);
    await hydrateAiSelections(settings.adapter);
    const { network, calls } = makeNetwork();
    const bridge = installDesktopBridge();
    render(<CodexAtelier network={network} settings={settings.adapter} />);

    await screen.findByText('Culinary Intelligence');
    await screen.findByText('The Image Atelier');
    await waitFor(() => {
      expect(document.querySelector('[data-assignment-status="text"]')?.textContent).toContain('Available');
      expect(document.querySelector('[data-assignment-status="image"]')?.textContent).toContain('Available');
    });

    expect(document.querySelector('[data-assignment-provider="text"]')?.textContent).toContain('Google Gemini');
    expect(document.querySelector('[data-assignment-model="text"]')?.textContent).toContain('Gemini Flash');
    expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('OpenRouter Image');
    expect(document.querySelector('[data-assignment-model="image"]')?.textContent).toContain('Gemini 2.5 Flash Image');
    expect(document.querySelector('[data-assignment-persistence="text"]')?.textContent).toBe('Managed by the server');
    expect(document.querySelector('[data-assignment-persistence="image"]')?.textContent).toBe('Encrypted on this device');
    expect(document.querySelector('[data-assignment-pricing="text"]')?.textContent).toContain('Catalog pricing');
    expect(document.querySelector('[data-assignment-usage="image"]')?.textContent).toContain('not reported');

    // Opening the Studio and reading its catalogs/statuses makes no provider POST,
    // inference, connection probe, or image-generation call.
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(bridge.infer).not.toHaveBeenCalled();
    expect(bridge.models).not.toHaveBeenCalled();
  });

  it('honors server-managed pins and presents an unavailable selected model without fallback', async () => {
    const pinnedCatalog = catalogFixture({ textAllowed: false, imageAllowed: false, imageExecutable: false });
    pinnedCatalog.selection.text = {
      selectionMode: 'server_managed',
      selectedProviderId: 'gemini',
      selectedModelId: 'gemini-3.7-flash',
      valid: true,
    };
    pinnedCatalog.selection.image = {
      selectionMode: 'server_managed',
      selectedProviderId: 'openrouter-image',
      selectedModelId: 'removed-image-model',
      valid: false,
    };
    const settings = memorySettings({
      textAi: { mode: 'user_selected', providerId: 'chatgpt-plan', modelId: 'gpt-plan-test', credentialSource: 'native_plan' },
      imageAi: { mode: 'user_selected', providerId: 'gemini-image', modelId: 'gemini-3.1-flash-image', credentialSource: 'server_environment' },
    });
    await hydrateAiSelections(settings.adapter);
    const { network } = makeNetwork({
      catalog: pinnedCatalog,
      status: {
        ...providerStatuses(),
        readiness: readinessFixture({
          effective: {
            providerId: 'gemini',
            model: 'gemini-3.7-flash',
            source: 'server_managed',
            credentialSource: 'server_environment',
          },
          policy: { selectionMode: 'server_managed', valid: true, conflict: true },
        }),
      },
    });
    render(<CodexAtelier network={network} settings={settings.adapter} />);

    await screen.findByText('Culinary Intelligence');
    await waitFor(() => expect(document.querySelector('[data-assignment-provider="text"]')?.textContent).toContain('Google Gemini'));
    expect(document.querySelector('[data-assignment-selection-source="text"]')?.textContent).toBe('Managed by the server');
    expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('OpenRouter Image');
    expect(document.querySelector('[data-assignment-model="image"]')?.textContent).toContain('removed-image-model');
    expect(document.querySelector('[data-assignment-status="image"]')?.textContent).toContain('Unavailable');
    expect(document.querySelector('[data-assignment-readiness-detail="image"]')?.textContent).toContain('Nothing else will be used in its place');
  });

  it('distinguishes a disconnected native ChatGPT account from a configured provider', async () => {
    const settings = memorySettings({
      textAi: {
        mode: 'user_selected',
        providerId: 'chatgpt-plan',
        modelId: 'gpt-plan-test',
        credentialSource: 'native_plan',
        accountKey: ACCOUNT,
      },
      imageAi: { mode: 'server_default' },
    });
    await hydrateAiSelections(settings.adapter);
    const disconnectedReadiness = readinessFixture({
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
    });
    const { network } = makeNetwork({
      status: { ...providerStatuses(), readiness: disconnectedReadiness },
    });
    render(<CodexAtelier network={network} settings={settings.adapter} />);

    await screen.findByText('Culinary Intelligence');
    await waitFor(() => expect(document.querySelector('[data-assignment-status="text"]')?.textContent).toContain('Disconnected'));
    expect(document.querySelector('[data-assignment-provider="text"]')?.textContent).toContain('ChatGPT plan');
    expect(document.querySelector('[data-assignment-readiness-detail="text"]')?.textContent).toContain('No other provider will be used');
  });

  it('opens the actual per-surface controls and saves only the selected surface preference', async () => {
    const settings = memorySettings({
      textAi: { mode: 'server_default' },
      imageAi: { mode: 'user_selected', providerId: 'gemini-image', modelId: 'gemini-3.1-flash-image', credentialSource: 'server_environment' },
    });
    await hydrateAiSelections(settings.adapter);
    const { network, calls } = makeNetwork();
    installDesktopBridge();
    render(<CodexAtelier network={network} settings={settings.adapter} />);

    await screen.findByText('Culinary Intelligence');
    fireEvent.click(document.querySelector('[data-assignment-configure="text"]')!);
    const controls = await screen.findByRole('region', { name: /Culinary Intelligence assignment controls/i });
    const providerSelect = await within(controls).findByLabelText('Provider');
    fireEvent.change(providerSelect, { target: { value: 'openrouter' } });

    await waitFor(() => {
      const saved = settings.values.get(AI_SELECTION_SETTINGS_KEY) as SavedAiSelections;
      expect(saved.textAi).toMatchObject({
        mode: 'user_selected',
        providerId: 'openrouter',
        modelId: 'openai/gpt-4o-mini',
      });
    });
    const saved = settings.values.get(AI_SELECTION_SETTINGS_KEY) as SavedAiSelections;
    expect(saved.imageAi.providerId).toBe('gemini-image');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(controls.querySelector('[data-surface-test="text"]')).toBeTruthy();
  });

  it('keeps native account management explicit and never infers when the Connections surface opens', async () => {
    const settings = memorySettings();
    await hydrateAiSelections(settings.adapter);
    const { network, calls } = makeNetwork();
    const bridge = installDesktopBridge({ enabled: true, connected: true });
    render(<CodexAtelier network={network} settings={settings.adapter} />);
    await screen.findByText('Culinary Intelligence');

    fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));
    expect(await screen.findByText('Connections & credentials')).toBeTruthy();
    fireEvent.click(screen.getByText(/Native ChatGPT subscription/i));
    expect(await screen.findByText('Default Text AI')).toBeTruthy();
    expect(bridge.infer).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });

  it('uses the catalog-unavailable state without inventing a default assignment', async () => {
    const settings = memorySettings({
      textAi: { mode: 'user_selected', providerId: 'openrouter', modelId: 'openai/gpt-4o-mini', credentialSource: 'session_only' },
      imageAi: { mode: 'user_selected', providerId: 'openrouter-image', modelId: 'google/gemini-2.5-flash-image', credentialSource: 'session_only' },
    });
    await hydrateAiSelections(settings.adapter);
    const network = {
      request: async () => ({ status: 200, ok: true, data: undefined }),
      get: async (path: string) => {
        if (path === '/api/providers/catalog') throw new Error('catalog unavailable');
        if (path === '/api/providers/session-key/status') throw new Error('status unavailable');
        if (path === '/api/providers' || path.startsWith('/api/providers?')) throw new Error('readiness unavailable');
        return { status: 404, ok: false, data: undefined };
      },
      post: vi.fn(async () => ({ status: 200, ok: true, data: {} })),
    } as unknown as NetworkAdapter;
    installDesktopBridge();
    render(<CodexAtelier network={network} settings={settings.adapter} />);

    await screen.findByText('Culinary Intelligence');
    await waitFor(() => expect(document.querySelector('[data-assignment-status="text"]')?.textContent).toContain('Unknown'));
    expect(document.querySelector('[data-assignment-status="image"]')?.textContent).toContain('Unknown');
    expect(document.querySelector('[data-assignment-provider="text"]')?.textContent).toContain('No provider available');
    expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('No provider available');
    expect(document.querySelector('[data-assignment-model="text"]')?.textContent).toContain('No model selected');
    expect(document.querySelector('[data-assignment-model="image"]')?.textContent).toContain('No model selected');
  });

  it('presents model-first hierarchy, consumer copy and progressive disclosure without losing controls', async () => {
    const initial: SavedAiSelections = {
      textAi: { mode: 'user_selected', providerId: 'gemini', modelId: 'gemini-3.7-flash', credentialSource: 'server_environment' },
      imageAi: { mode: 'user_selected', providerId: 'openrouter-image', modelId: 'google/gemini-2.5-flash-image', credentialSource: 'session_only' },
    };
    const settings = memorySettings(initial);
    await hydrateAiSelections(settings.adapter);
    const { network, calls } = makeNetwork();
    installDesktopBridge();
    render(<CodexAtelier network={network} settings={settings.adapter} />);

    expect(await screen.findByText('Choose the intelligence and artistry behind your kitchen.')).toBeTruthy();
    await screen.findByText('Culinary Intelligence');
    await waitFor(() => {
      expect(document.querySelector('[data-assignment-model="text"]')?.textContent).toBe('Gemini Flash');
      expect(document.querySelector('[data-assignment-provider="text"]')?.textContent).toBe('Google Gemini');
      expect(document.querySelector('[data-assignment-model="image"]')?.textContent).toBe('Gemini 2.5 Flash Image');
      expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toBe('OpenRouter Image');
    });

    const textCard = document.querySelector('[data-assignment-surface="text"]')!;
    const imageCard = document.querySelector('[data-assignment-surface="image"]')!;
    expect(textCard.textContent).not.toContain('EFFECTIVE ASSIGNMENT');
    expect(textCard.querySelector('[data-assignment-model]')?.compareDocumentPosition(
      textCard.querySelector('[data-assignment-provider]')!,
    )).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(textCard.querySelector('[data-assignment-model]')?.className).toContain('font-serif');
    expect(textCard.textContent).toContain('Credential storage');
    expect(textCard.textContent).toContain('Selected by');
    expect(imageCard.textContent).toContain('API key configured; not yet verified remotely.');
    expect(imageCard.querySelector('[data-assignment-persistence]')?.textContent).toBe('Encrypted on this device');

    const details = textCard.querySelector('[data-assignment-details="text"]') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('Pricing, usage & selection');
    expect(details.textContent).toContain('Your selection');
    expect(details.textContent).toContain('Catalog pricing');
    expect(details.textContent).toContain('not reported');
    expect(imageCard.querySelector('[data-assignment-details="image"] summary')?.textContent).toContain('Pricing, usage & selection');

    expect(textCard.querySelector('[data-assignment-configure="text"]')?.textContent).toContain('Configure intelligence');
    expect(imageCard.querySelector('[data-assignment-configure="image"]')?.textContent).toContain('Configure images');
    expect(textCard.textContent).toContain('Connection details');
    expect(imageCard.textContent).toContain('Connection details');
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });
});
