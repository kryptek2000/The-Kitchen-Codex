// @vitest-environment jsdom
/**
 * ASA-05-F2 — mounted credential/native lifecycle synchronization regressions.
 *
 * These tests mount the real Codex Atelier + ProviderSettings + SessionKeyPanel +
 * ChatGptSubscriptionPanel against mutable synthetic provider/bridge fixtures.
 * They exercise transitions (not static final-state fixtures) and verify the
 * assignment cards are corrected by the existing Studio refresh mechanism.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CodexAtelier } from '../../src/components/CodexAtelier';
import {
  AI_SELECTION_SETTINGS_KEY,
  hydrateAiSelections,
  resetAiSelection,
  type SavedAiSelections,
  type SavedSelection,
} from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { ProviderCatalogView } from '../../src/application-ui/providerCatalog';

const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const SECRET_ONE = 'sk-or-v1-F2-SYNTHETIC-ENTRY-SENTINEL';
const SECRET_TWO = 'sk-or-v1-F2-SYNTHETIC-REPLACEMENT';

const TEXT_NATIVE: SavedSelection = {
  mode: 'user_selected',
  providerId: 'chatgpt-plan',
  modelId: 'gpt-plan-test',
  credentialSource: 'native_plan',
  accountKey: ACCOUNT,
};
const IMAGE_SESSION: SavedSelection = {
  mode: 'user_selected',
  providerId: 'openrouter-image',
  modelId: 'google/gemini-2.5-flash-image',
  credentialSource: 'session_only',
};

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

function catalogFixture(): ProviderCatalogView {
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
        selectable: false,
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
        selectable: true,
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
        enabled: true,
        available: true,
        connectionTest: 'credential_check',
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
      userSelectionAllowed: { text: true, image: true },
      executable: { text: true, image: true },
    },
    sessionByokSupported: true,
  };
}

function providerStatusRows(chatGptConnected: boolean) {
  const base = (providerId: string, name: string, configured: boolean, readiness: unknown, persistence: string) => ({
    providerId,
    name,
    configured,
    enabled: true,
    available: true,
    storageScope: providerId === 'chatgpt-plan' ? 'session_only' : 'server_environment',
    credentialPersistence: persistence,
    readiness,
    supportsSecretWrites: false,
    capabilities: { reasoning: true, structuredOutput: true, recipeGeneration: true, webSearch: false },
  });
  return [
    base('gemini', 'Google Gemini', true, { state: 'ready', guidance: 'none' }, 'server_environment'),
    base('openrouter', 'OpenRouter', false, { state: 'not_configured', guidance: 'connect' }, 'server_environment'),
    base(
      'chatgpt-plan',
      'ChatGPT plan',
      true,
      chatGptConnected
        ? { state: 'ready', guidance: 'none' }
        : { state: 'not_connected', guidance: 'connect', detail: 'No ChatGPT plan account is connected.' },
      'encrypted_desktop',
    ),
    base('gemini-image', 'Google Gemini Image', true, { state: 'ready', guidance: 'none' }, 'server_environment'),
    base('openrouter-image', 'OpenRouter Image', false, { state: 'not_configured', guidance: 'connect' }, 'server_environment'),
  ];
}

function bridgeStatus(connected: boolean) {
  return {
    enabled: true,
    secureStorage: true,
    sessionOnly: false,
    persistence: 'encrypted_desktop' as const,
    restoredFromDisk: connected,
    signInRequiredAfterRestart: false,
    legacyCredentials: 'none' as const,
    connected,
    accounts: connected
      ? [{ accountKey: ACCOUNT, email: 'synthetic@example.test', planEnabled: true, signedOut: false, active: true }]
      : [],
    activeAccount: connected
      ? {
          accountKey: ACCOUNT,
          email: 'synthetic@example.test',
          planEnabled: true,
          scopes: ['openid', 'offline_access', 'resource.invoke', 'chatgpt.tokens.use.direct'],
          signedOut: false,
          expiresAt: Date.now() + 3600000,
        }
      : null,
    models: connected ? [{ id: 'gpt-plan-test', name: 'ChatGPT Plan Model' }] : [],
    error: null,
  };
}

interface FixtureOptions {
  chatGptConnected?: boolean;
  chatGptAuthorized?: boolean;
  imageConfigured?: boolean;
  imageScope?: 'desktop_persistent' | 'session_only';
  imageVersion?: string;
  textConfigured?: boolean;
  textScope?: 'desktop_persistent' | 'session_only';
  textVersion?: string;
}

type GetInterceptor = (
  path: string,
  options: unknown,
  snapshot: { status: number; ok: boolean; data?: unknown },
) => Promise<unknown> | undefined;

function makeFixture(options: FixtureOptions = {}) {
  const state = {
    chatGptConnected: options.chatGptConnected ?? true,
    chatGptAuthorized: options.chatGptAuthorized ?? options.chatGptConnected ?? true,
    imageConfigured: options.imageConfigured ?? false,
    imageScope: options.imageScope ?? 'desktop_persistent',
    imageVersion: options.imageVersion,
    textConfigured: options.textConfigured ?? false,
    textScope: options.textScope ?? 'session_only',
    textVersion: options.textVersion,
    failProviderApis: false,
    failSessionStatus: false,
    failSave: false,
    failRevoke: false,
    saveRequestCount: 0,
    revokeRequestCount: 0,
  };
  const versionSeq = { image: 0, text: 0 };
  const calls: { method: string; path: string; body?: unknown }[] = [];
  let interceptGet: GetInterceptor | undefined;

  function imageVersion() {
    if (state.imageConfigured && !state.imageVersion) state.imageVersion = `img-v${++versionSeq.image}`;
    return state.imageVersion;
  }
  function textVersion() {
    if (state.textConfigured && !state.textVersion) state.textVersion = `txt-v${++versionSeq.text}`;
    return state.textVersion;
  }

  function sessionStatusPayload() {
    return {
      providers: [
        {
          providerId: 'openrouter',
          storageScope: state.textScope,
          configured: state.textConfigured,
          ...(state.textConfigured && textVersion() ? { version: textVersion() } : {}),
        },
        {
          providerId: 'openrouter-image',
          storageScope: state.imageScope,
          configured: state.imageConfigured,
          ...(state.imageConfigured && imageVersion() ? { version: imageVersion() } : {}),
        },
        { providerId: 'gemini-image', storageScope: 'session_only', configured: false },
      ],
      persistence: { enabled: true, error: null },
    };
  }

  function parseTextSelection(options: unknown): SavedSelection | null {
    const headers = (options as { headers?: Record<string, string> } | undefined)?.headers || {};
    const key = Object.keys(headers).find((name) => name.toLowerCase() === 'x-kitchen-ai-text-selection');
    if (!key) return null;
    try {
      const parsed = JSON.parse(headers[key]);
      return parsed && typeof parsed === 'object' ? parsed as SavedSelection : null;
    } catch {
      return null;
    }
  }

  function readinessFor(options: unknown) {
    const selected = parseTextSelection(options);
    if (selected?.providerId === 'openrouter' && selected.credentialSource === 'session_only') {
      if (state.textConfigured) {
        return {
          operation: 'shisoConversation',
          effective: {
            providerId: 'openrouter',
            model: selected.modelId || 'openai/gpt-4o-mini',
            source: 'user_selected',
            credentialSource: 'session_only',
          },
          policy: { selectionMode: 'server_default', valid: true, conflict: false },
          credential: { source: 'session_only', persistence: 'session_memory', configured: true, authorization: 'configured' },
          catalog: { state: 'fresh', modelAvailable: true },
          capability: { ready: true, required: [], missing: [] },
          guidance: 'none',
        };
      }
      return {
        operation: 'shisoConversation',
        effective: null,
        policy: { selectionMode: 'server_default', valid: true, conflict: false },
        credential: { source: 'session_only', persistence: 'session_memory', configured: false, authorization: 'missing' },
        catalog: { state: 'fresh', modelAvailable: false },
        capability: { ready: false, required: [], missing: [] },
        failure: {
          stage: 'credential', domainCode: 'CREDENTIAL_MISSING', code: 'AUTH',
          retryable: false, submitted: false, completion: 'not_started', guidance: 'connect',
          message: 'The selected credential source has no configured credential.',
        },
        guidance: 'connect',
      };
    }
    if (selected?.providerId === 'chatgpt-plan') {
      if (state.chatGptConnected && state.chatGptAuthorized) {
        return {
          operation: 'shisoConversation',
          effective: {
            providerId: 'chatgpt-plan',
            model: selected.modelId || 'gpt-plan-test',
            source: 'user_selected',
            credentialSource: 'native_plan',
          },
          policy: { selectionMode: 'server_default', valid: true, conflict: false },
          credential: { source: 'native_plan', persistence: 'encrypted_desktop', configured: true, authorization: 'authorized' },
          catalog: { state: 'fresh', modelAvailable: true },
          capability: { ready: true, required: [], missing: [] },
          guidance: 'none',
        };
      }
      return {
        operation: 'shisoConversation',
        effective: null,
        policy: { selectionMode: 'server_default', valid: true, conflict: false },
        credential: { source: 'native_plan', persistence: 'encrypted_desktop', configured: false, authorization: 'missing' },
        catalog: { state: 'fresh', modelAvailable: false },
        capability: { ready: false, required: [], missing: [] },
        failure: {
          stage: 'credential', domainCode: 'ACCOUNT_MISSING', code: 'AUTH',
          retryable: false, submitted: false, completion: 'not_started', guidance: 'connect',
          message: 'A native account is required.',
        },
        guidance: 'connect',
      };
    }
    return {
      operation: 'shisoConversation',
      effective: { providerId: 'gemini', model: 'gemini-3.7-flash', source: 'server_default', credentialSource: 'server_environment' },
      policy: { selectionMode: 'server_default', valid: true, conflict: false },
      credential: { source: 'server_environment', persistence: 'server_environment', configured: true, authorization: 'configured' },
      catalog: { state: 'fresh', modelAvailable: true },
      capability: { ready: true, required: [], missing: [] },
      guidance: 'none',
    };
  }

  function buildGetResponse(path: string, options?: unknown) {
    if (path === '/api/providers/catalog') {
      return { status: 200, ok: true, data: { catalog: catalogFixture() } };
    }
    if (path === '/api/providers' || path.startsWith('/api/providers?')) {
      if (state.failProviderApis) {
        return { status: 503, ok: false, data: { error: 'Synthetic provider API unavailable.', code: 'SYNTHETIC_UNAVAILABLE' } };
      }
      return {
        status: 200,
        ok: true,
        data: {
          providers: providerStatusRows(state.chatGptConnected),
          readiness: readinessFor(options),
        },
      };
    }
    if (path === '/api/providers/session-key/status') {
      if (state.failSessionStatus) throw new Error('Synthetic session key status unavailable.');
      return { status: 200, ok: true, data: sessionStatusPayload() };
    }
    return { status: 404, ok: false, data: undefined };
  }

  const network = {
    get: vi.fn(async (path: string, options?: unknown) => {
      calls.push({ method: 'GET', path });
      const snapshot = buildGetResponse(path, options);
      if (interceptGet) {
        const intercepted = interceptGet(path, options, snapshot);
        if (intercepted !== undefined) return await intercepted;
      }
      return snapshot;
    }),
    post: vi.fn(async (path: string, body?: unknown) => {
      calls.push({ method: 'POST', path, body });
      if (path === '/api/providers/session-key') {
        state.saveRequestCount += 1;
        if (state.failSave) {
          return { status: 500, ok: false, data: { error: 'Synthetic save rejected.' } };
        }
        const providerId = (body as { providerId?: string } | undefined)?.providerId;
        if (providerId === 'openrouter-image') {
          if (state.imageConfigured && state.imageVersion) versionSeq.image = Math.max(versionSeq.image, parseInt(state.imageVersion.replace(/\D/g, ''), 10) || 0);
          state.imageConfigured = true;
          state.imageVersion = `img-v${++versionSeq.image}`;
          return {
            status: 200,
            ok: true,
            data: { providerId, storageScope: state.imageScope, configured: true, version: state.imageVersion },
          };
        }
        if (providerId === 'openrouter') {
          if (state.textConfigured && state.textVersion) versionSeq.text = Math.max(versionSeq.text, parseInt(state.textVersion.replace(/\D/g, ''), 10) || 0);
          state.textConfigured = true;
          state.textVersion = `txt-v${++versionSeq.text}`;
          return {
            status: 200,
            ok: true,
            data: { providerId, storageScope: state.textScope, configured: true, version: state.textVersion },
          };
        }
        return { status: 400, ok: false, data: { error: 'Unknown synthetic provider.' } };
      }
      if (path === '/api/providers/test-connection') {
        return { status: 200, ok: true, data: { ok: true, providerId: (body as { providerId?: string })?.providerId, latencyMs: 12 } };
      }
      if (path === '/api/providers/session-key/reuse') {
        return { status: 400, ok: false, data: { error: 'Synthetic reuse unavailable.' } };
      }
      return { status: 404, ok: false, data: undefined };
    }),
    request: vi.fn(async (request: { method: string; path: string; body?: unknown }) => {
      calls.push({ method: request.method, path: request.path, body: request.body });
      if (request.method === 'DELETE' && request.path.startsWith('/api/providers/session-key/')) {
        state.revokeRequestCount += 1;
        if (state.failRevoke) {
          return { status: 500, ok: false, data: { error: 'Synthetic revoke rejected.' } };
        }
        if (request.path.endsWith('/openrouter-image')) {
          state.imageConfigured = false;
          state.imageVersion = undefined;
          return { status: 200, ok: true, data: { ok: true, providerId: 'openrouter-image' } };
        }
        if (request.path.endsWith('/openrouter')) {
          state.textConfigured = false;
          state.textVersion = undefined;
          return { status: 200, ok: true, data: { ok: true, providerId: 'openrouter' } };
        }
      }
      return { status: 404, ok: false, data: undefined };
    }),
  } as unknown as NetworkAdapter;

  const bridge = {
    status: vi.fn(async () => bridgeStatus(state.chatGptConnected)),
    models: vi.fn(async () => {
      if (!state.chatGptConnected) return { ok: false, error: { code: 'CHATGPT_NOT_CONNECTED', message: 'Not connected.' } };
      return { ok: true, value: [{ id: 'gpt-plan-test', name: 'ChatGPT Plan Model' }] };
    }),
    connect: vi.fn(async () => {
      state.chatGptConnected = true;
      state.chatGptAuthorized = true;
      return { ok: true, value: bridgeStatus(true) };
    }),
    cancelConnect: vi.fn(async () => ({ ok: true, value: { cancelled: true } })),
    reconnect: vi.fn(async () => {
      state.chatGptConnected = true;
      state.chatGptAuthorized = true;
      return { ok: true, value: bridgeStatus(true) };
    }),
    selectAccount: vi.fn(async () => ({ ok: true, value: bridgeStatus(state.chatGptConnected) })),
    disconnect: vi.fn(async () => {
      state.chatGptConnected = false;
      state.chatGptAuthorized = false;
      return { ok: true, value: { status: bridgeStatus(false), remoteRevocationConfirmed: true } };
    }),
    infer: vi.fn(async () => ({ ok: false, error: { code: 'TEST_BLOCKED', message: 'Inference is not part of F2 tests.' } })),
    cancel: vi.fn(async () => ({ ok: true, value: { cancelled: true } })),
    manageUsage: vi.fn(async () => ({ ok: true, value: { opened: true } })),
  };

  return {
    state,
    calls,
    network,
    bridge,
    setGetInterceptor(fn: GetInterceptor | undefined) { interceptGet = fn; },
    sessionStatusReads() {
      return calls.filter((call) => call.method === 'GET' && call.path === '/api/providers/session-key/status').length;
    },
    readinessReads() {
      return calls.filter((call) => call.method === 'GET' && call.path.startsWith('/api/providers?')).length;
    },
    installBridge() {
      Object.defineProperty(window, 'kitchenCodexDesktop', {
        value: { isDesktop: true, platform: 'linux', chatgpt: bridge },
        configurable: true,
      });
    },
  };
}

function setupSettings(initial: SavedAiSelections) {
  const settings = memorySettings(initial);
  return { settings, hydrate: () => hydrateAiSelections(settings.adapter) };
}

async function openConnectionsNative() {
  fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));
  await screen.findByText('Connections & credentials');
  await screen.findByText('Native ChatGPT subscription');
  fireEvent.click(screen.getByText('Native ChatGPT subscription'));
  await screen.findByText('Use ChatGPT subscription');
}

async function openImageControls() {
  fireEvent.click(document.querySelector('[data-assignment-configure="image"]')!);
  await waitFor(() => expect(document.querySelector('[data-assignment-controls="image"]')).toBeTruthy());
  await waitFor(() => expect(document.querySelector('[data-session-key-input="true"]')).toBeTruthy());
}

async function openTextControls() {
  fireEvent.click(document.querySelector('[data-assignment-configure="text"]')!);
  await waitFor(() => expect(document.querySelector('[data-assignment-controls="text"]')).toBeTruthy());
  await waitFor(() => expect(document.querySelector('[data-session-key-input="true"]')).toBeTruthy());
}

function cardStatus(surface: 'text' | 'image') {
  return document.querySelector(`[data-assignment-status="${surface}"]`)?.textContent?.trim() || '';
}

function cardDetail(surface: 'text' | 'image') {
  return document.querySelector(`[data-assignment-readiness-detail="${surface}"]`)?.textContent?.trim() || '';
}

afterEach(async () => {
  cleanup();
  delete (window as unknown as { kitchenCodexDesktop?: unknown }).kitchenCodexDesktop;
  const reset = memorySettings();
  await resetAiSelection(reset.adapter, 'text');
  await resetAiSelection(reset.adapter, 'image');
});

describe('ASA-05-F2 — native ChatGPT lifecycle synchronization', () => {
  it('a successful native sign-out corrects the assignment to Disconnected without manual Studio refresh', async () => {
    const fixture = makeFixture({ chatGptConnected: true, imageConfigured: true, imageScope: 'desktop_persistent' });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Ready'));
    expect(cardDetail('text')).toContain('Connected and authorized for SHISO conversation.');

    await openConnectionsNative();
    const disconnectButton = await screen.findByRole('button', { name: /Disconnect \/ Sign out/i });
    const sessionReadsBefore = fixture.sessionStatusReads();
    const readinessBefore = fixture.readinessReads();

    fireEvent.click(disconnectButton);
    await screen.findByText('ChatGPT session disconnected.');
    expect(fixture.bridge.disconnect).toHaveBeenCalledTimes(1);
    expect(fixture.bridge.disconnect).toHaveBeenCalledWith(ACCOUNT);
    // Re-reads are initiated automatically while still in the same mounted Studio session.
    await waitFor(() => expect(fixture.readinessReads()).toBeGreaterThan(readinessBefore + 1));
    expect(fixture.calls.filter((c) => c.method === 'GET' && c.path === '/api/providers/session-key/status').length)
      .toBeGreaterThanOrEqual(sessionReadsBefore);

    fireEvent.click(screen.getByRole('tab', { name: 'Assignments' }));
    await waitFor(() => expect(cardStatus('text')).toContain('Disconnected'));
    expect(cardDetail('text')).toContain('No other provider will be used');
    expect(cardStatus('image')).toContain('Available');
    expect(fixture.bridge.infer).not.toHaveBeenCalled();
  });

  it('native connect refreshes the authoritative readiness to Ready without restarting Studio', async () => {
    const fixture = makeFixture({ chatGptConnected: false });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Disconnected'));

    await openConnectionsNative();
    const connectButton = await screen.findByRole('button', { name: /Continue with ChatGPT/i });
    const readinessBefore = fixture.readinessReads();
    fireEvent.click(connectButton);
    await screen.findByText('ChatGPT account connected for this session.');
    expect(fixture.bridge.connect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(fixture.readinessReads()).toBeGreaterThan(readinessBefore + 1));

    fireEvent.click(screen.getByRole('tab', { name: 'Assignments' }));
    await waitFor(() => expect(cardStatus('text')).toContain('Ready'));
    expect(cardDetail('text')).toContain('Connected and authorized for SHISO conversation.');
    expect(fixture.bridge.infer).not.toHaveBeenCalled();
  });

  it('native reconnect refreshes authoritative readiness when the local status was insufficient', async () => {
    const fixture = makeFixture({ chatGptConnected: true, chatGptAuthorized: false });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Disconnected'));
    await openConnectionsNative();
    const reconnectButton = await screen.findByRole('button', { name: /^Reconnect$/i });
    const readinessBefore = fixture.readinessReads();

    fireEvent.click(reconnectButton);
    await screen.findByText('ChatGPT connection renewed for this session.');
    expect(fixture.bridge.reconnect).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(fixture.readinessReads()).toBeGreaterThan(readinessBefore + 1));

    fireEvent.click(screen.getByRole('tab', { name: 'Assignments' }));
    await waitFor(() => expect(cardStatus('text')).toContain('Ready'));
    expect(cardDetail('text')).toContain('Connected and authorized for SHISO conversation.');
  });

  it('a failed readiness refresh after sign-out yields Unknown, never stale Ready', async () => {
    const fixture = makeFixture({ chatGptConnected: true });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Ready'));
    await openConnectionsNative();
    const disconnectButton = await screen.findByRole('button', { name: /Disconnect \/ Sign out/i });
    fixture.state.failProviderApis = true;
    fireEvent.click(disconnectButton);
    await screen.findByText('ChatGPT session disconnected.');
    await waitFor(() => expect(fixture.state.failProviderApis).toBe(true));

    fireEvent.click(screen.getByRole('tab', { name: 'Assignments' }));
    await waitFor(() => expect(cardStatus('text')).toContain('Unknown'));
    expect(cardDetail('text')).not.toContain('Connected and authorized');
    expect(cardDetail('text')).toContain("We couldn't verify this assignment");
  });

  it('a delayed pre-disconnect readiness response cannot restore Ready after sign-out', async () => {
    const fixture = makeFixture({ chatGptConnected: true });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Ready'));
    await openConnectionsNative();
    const disconnectButton = await screen.findByRole('button', { name: /Disconnect \/ Sign out/i });

    let releaseOldReadiness!: () => void;
    let holdNextReadiness = true;
    let oldReadinessStarted!: () => void;
    const started = new Promise<void>((resolve) => { oldReadinessStarted = resolve; });
    fixture.setGetInterceptor((path, _options, snapshot) => {
      if (holdNextReadiness && path.startsWith('/api/providers?operation=')) {
        holdNextReadiness = false;
        oldReadinessStarted();
        return new Promise((resolve) => {
          releaseOldReadiness = () => resolve(snapshot);
        });
      }
      return undefined;
    });

    // Start a refresh while the pre-sign-out Ready truth is still current.
    fireEvent.click(document.querySelector('[data-studio-refresh]')!);
    await started;

    fireEvent.click(disconnectButton);
    await screen.findByText('ChatGPT session disconnected.');
    expect(fixture.bridge.disconnect).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('tab', { name: 'Assignments' }));
    await waitFor(() => expect(cardStatus('text')).toContain('Disconnected'));

    // Now let the older, superseded (pre-sign-out) response resolve late.
    releaseOldReadiness();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cardStatus('text')).toContain('Disconnected');
    expect(cardDetail('text')).toContain('No other provider will be used');
    expect(cardStatus('text')).not.toContain('Ready');
  });
});

describe('ASA-05-F2 — API credential lifecycle synchronization', () => {
  it('image key entry, replacement and forget refresh the owning card automatically with no secret leakage', async () => {
    const fixture = makeFixture({ imageConfigured: false, imageScope: 'desktop_persistent', chatGptConnected: true });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Ready'));
    await waitFor(() => expect(cardStatus('image')).toContain('Not configured'));
    expect(cardDetail('image')).toContain('No API key is configured');

    await openImageControls();
    const controls = document.querySelector('[data-assignment-controls="image"]') as HTMLElement;
    await waitFor(() => expect(controls.querySelector('[data-session-status="not-configured"]')).toBeTruthy());

    // Initial credential entry: missing -> configured.
    const keyInput = within(controls).getByLabelText('Session API key') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: SECRET_ONE } });
    fireEvent.click(within(controls).getByRole('button', { name: 'Save secure key' }));
    await waitFor(() => expect(cardStatus('image')).toContain('Available'));
    expect(cardDetail('image')).toContain('API key configured; not yet verified remotely.');
    await waitFor(() => expect(controls.querySelector('[data-session-status="configured"]')?.textContent).toContain('Configured securely'));
    await waitFor(() => expect(keyInput.value).toBe(''));
    const firstPost = fixture.calls.find((c) => c.method === 'POST' && c.path === '/api/providers/session-key') as { body?: any };
    expect(firstPost?.body).toMatchObject({ providerId: 'openrouter-image', apiKey: SECRET_ONE });
    expect(firstPost?.body?.expectedVersion).toBeUndefined();

    // Replacement: configured true -> configured true, revision must still refresh the card.
    const readsBeforeReplace = fixture.sessionStatusReads();
    fireEvent.change(keyInput, { target: { value: SECRET_TWO } });
    fireEvent.click(within(controls).getByRole('button', { name: 'Update secure key' }));
    await waitFor(() => expect(fixture.state.saveRequestCount).toBe(2));
    await waitFor(() => expect(keyInput.value).toBe(''));
    await waitFor(() => expect(fixture.sessionStatusReads()).toBeGreaterThan(readsBeforeReplace + 1));
    await waitFor(() => expect(cardStatus('image')).toContain('Available'));
    const savePosts = fixture.calls.filter((c) => c.method === 'POST' && c.path === '/api/providers/session-key') as { body?: any }[];
    expect(savePosts[1].body).toMatchObject({ providerId: 'openrouter-image', apiKey: SECRET_TWO, expectedVersion: 'img-v1' });
    expect(fixture.state.imageVersion).toBe('img-v2');
    expect(cardStatus('text')).toContain('Ready');

    // Removal: configured -> unconfigured, automatic Not configured card.
    fireEvent.click(within(controls).getByRole('button', { name: 'Forget API key' }));
    await waitFor(() => expect(fixture.state.revokeRequestCount).toBe(1));
    await waitFor(() => expect(cardStatus('image')).toContain('Not configured'));
    expect(cardDetail('image')).toContain('No API key is configured for this provider.');
    await waitFor(() => expect(controls.querySelector('[data-session-status="not-configured"]')).toBeTruthy());
    const deletes = fixture.calls.filter((c) => c.method === 'DELETE');
    expect(deletes).toEqual([{ method: 'DELETE', path: '/api/providers/session-key/openrouter-image', body: undefined }]);
    expect(cardStatus('text')).toContain('Ready');
    expect(document.body.textContent).not.toContain(SECRET_ONE);
    expect(document.body.textContent).not.toContain(SECRET_TWO);
    expect(fixture.bridge.infer).not.toHaveBeenCalled();
  });

  it('failed credential mutation is not reported as success and leaves the card truthful', async () => {
    const fixture = makeFixture({ imageConfigured: false, imageScope: 'desktop_persistent', chatGptConnected: true });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('image')).toContain('Not configured'));
    await openImageControls();
    const controls = document.querySelector('[data-assignment-controls="image"]') as HTMLElement;
    await waitFor(() => expect(controls.querySelector('[data-session-status="not-configured"]')).toBeTruthy());
    fixture.state.failSave = true;

    const keyInput = within(controls).getByLabelText('Session API key') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: SECRET_ONE } });
    fireEvent.click(within(controls).getByRole('button', { name: 'Save secure key' }));
    await within(controls).findByText('Synthetic save rejected.');
    await waitFor(() => expect(fixture.state.saveRequestCount).toBe(1));

    expect(cardStatus('image')).toContain('Not configured');
    expect(cardDetail('image')).toContain('No API key is configured');
    expect(controls.querySelector('[data-session-status="configured"]')).toBeNull();
    expect(fixture.state.imageConfigured).toBe(false);
  });

  it('failed status confirmation refreshes toward Unknown instead of retaining an unjustified Available assertion', async () => {
    const fixture = makeFixture({ imageConfigured: false, imageScope: 'desktop_persistent', chatGptConnected: true });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('image')).toContain('Not configured'));
    await openImageControls();
    const controls = document.querySelector('[data-assignment-controls="image"]') as HTMLElement;
    await waitFor(() => expect(controls.querySelector('[data-session-status="not-configured"]')).toBeTruthy());
    const keyInput = within(controls).getByLabelText('Session API key') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: SECRET_ONE } });
    // Save POST succeeds, but the confirming status read and the Studio refresh read fail.
    fixture.state.failSessionStatus = true;
    fireEvent.click(within(controls).getByRole('button', { name: 'Save secure key' }));

    await within(controls).findByText(/session status could not be confirmed/i);
    await within(controls).findByText('Could not read session key status.');
    await waitFor(() => expect(cardStatus('image')).toContain('Unknown'));
    expect(cardDetail('image')).toContain('API key status could not be read.');
    expect(cardStatus('image')).not.toContain('Available');
    expect(document.body.textContent).not.toContain(SECRET_ONE);
  });

  it('a delayed pre-removal credential response cannot restore Available after Forget', async () => {
    const fixture = makeFixture({
      imageConfigured: true,
      imageScope: 'desktop_persistent',
      imageVersion: 'img-v1',
      chatGptConnected: true,
    });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('image')).toContain('Available'));
    await openImageControls();
    const controls = document.querySelector('[data-assignment-controls="image"]') as HTMLElement;
    await waitFor(() => expect(controls.querySelector('[data-session-status="configured"]')?.textContent).toContain('Configured securely'));

    let releaseOldStatus!: () => void;
    let holdNextStatus = true;
    let oldStatusStarted!: () => void;
    const started = new Promise<void>((resolve) => { oldStatusStarted = resolve; });
    fixture.setGetInterceptor((path, _options, snapshot) => {
      if (holdNextStatus && path === '/api/providers/session-key/status') {
        holdNextStatus = false;
        oldStatusStarted();
        return new Promise((resolve) => {
          releaseOldStatus = () => resolve(snapshot);
        });
      }
      return undefined;
    });

    // Begin a Studio refresh whose session-key snapshot still says configured.
    fireEvent.click(document.querySelector('[data-studio-refresh]')!);
    await started;

    fireEvent.click(within(controls).getByRole('button', { name: 'Forget API key' }));
    await waitFor(() => expect(fixture.state.revokeRequestCount).toBe(1));
    await waitFor(() => expect(cardStatus('image')).toContain('Not configured'));
    expect(cardDetail('image')).toContain('No API key is configured for this provider.');

    releaseOldStatus();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cardStatus('image')).toContain('Not configured');
    expect(cardStatus('image')).not.toContain('Available');
    expect(cardStatus('text')).toContain('Ready');
  });

  it('text BYOK entry/removal updates the text card independently of the image assignment', async () => {
    const textByok: SavedSelection = {
      mode: 'user_selected',
      providerId: 'openrouter',
      modelId: 'openai/gpt-4o-mini',
      credentialSource: 'session_only',
    };
    const imageServer: SavedSelection = {
      mode: 'user_selected',
      providerId: 'gemini-image',
      modelId: 'gemini-3.1-flash-image',
      credentialSource: 'server_environment',
    };
    const fixture = makeFixture({
      chatGptConnected: true,
      textConfigured: false,
      textScope: 'session_only',
    });
    const { settings } = setupSettings({ textAi: textByok, imageAi: imageServer });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('text')).toContain('Not configured'));
    await waitFor(() => expect(cardStatus('image')).toContain('Available'));
    expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('Google Gemini Image');
    expect(document.querySelector('[data-assignment-provider="text"]')?.textContent).toContain('OpenRouter');

    await openTextControls();
    const controls = document.querySelector('[data-assignment-controls="text"]') as HTMLElement;
    await waitFor(() => expect(controls.querySelector('[data-session-status="not-configured"]')).toBeTruthy());
    const keyInput = within(controls).getByLabelText('Session API key') as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: SECRET_ONE } });
    fireEvent.click(within(controls).getByRole('button', { name: 'Save session key' }));

    await waitFor(() => expect(cardStatus('text')).toContain('Available'));
    expect(cardDetail('text')).toContain('Configured here. The remote connection has not been tested yet.');
    expect(cardStatus('image')).toContain('Available');
    expect(cardDetail('image')).toContain('Available on this server; not yet verified remotely.');
    expect(document.querySelector('[data-assignment-persistence="image"]')?.textContent).toBe('Managed by the server');

    fireEvent.click(within(controls).getByRole('button', { name: 'Revoke session key' }));
    await waitFor(() => expect(cardStatus('text')).toContain('Not configured'));
    expect(cardDetail('text')).toContain('No API key is configured for this selection.');
    expect(cardStatus('image')).toContain('Available');
    expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('Google Gemini Image');
    expect(fixture.state.textConfigured).toBe(false);
    expect(fixture.state.imageConfigured).toBe(false);
    expect(document.body.textContent).not.toContain(SECRET_ONE);
  });

  it('changing image provider while a refresh is pending cannot attach the old provider status to the new one', async () => {
    const fixture = makeFixture({
      imageConfigured: true,
      imageScope: 'desktop_persistent',
      imageVersion: 'img-v1',
      chatGptConnected: true,
    });
    const { settings } = setupSettings({ textAi: TEXT_NATIVE, imageAi: IMAGE_SESSION });
    await hydrateAiSelections(settings.adapter);
    fixture.installBridge();
    render(<CodexAtelier network={fixture.network} settings={settings.adapter} />);

    await waitFor(() => expect(cardStatus('image')).toContain('Available'));
    await openImageControls();
    const controls = document.querySelector('[data-assignment-controls="image"]') as HTMLElement;
    await waitFor(() => expect(controls.querySelector('[data-session-status="configured"]')?.textContent).toContain('Configured securely'));

    let releaseOldStatus!: () => void;
    let holdNextStatus = true;
    let oldStatusStarted!: () => void;
    const started = new Promise<void>((resolve) => { oldStatusStarted = resolve; });
    fixture.setGetInterceptor((path, _options, snapshot) => {
      if (holdNextStatus && path === '/api/providers/session-key/status') {
        holdNextStatus = false;
        oldStatusStarted();
        return new Promise((resolve) => {
          releaseOldStatus = () => resolve(snapshot);
        });
      }
      return undefined;
    });

    fireEvent.click(document.querySelector('[data-studio-refresh]')!);
    await started;

    // Switch to a different session-capable image provider whose key is not configured.
    const providerSelect = within(controls).getByLabelText('Provider') as HTMLSelectElement;
    fireEvent.change(providerSelect, { target: { value: 'gemini-image' } });

    await waitFor(() => expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('Google Gemini Image'));
    await waitFor(() => expect(document.querySelector('[data-assignment-model="image"]')?.textContent).toContain('Nano Banana 2'));
    await waitFor(() => expect(cardStatus('image')).toContain('Not configured'));
    expect(cardDetail('image')).toContain('No API key is configured for this provider.');

    releaseOldStatus();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelector('[data-assignment-provider="image"]')?.textContent).toContain('Google Gemini Image');
    expect(cardStatus('image')).toContain('Not configured');
    expect(cardStatus('image')).not.toContain('Available');
    expect(cardDetail('image')).not.toContain('OpenRouter Image');
  });
});
