// @vitest-environment jsdom
/**
 * ARC-1B-F3 — real-App residual metadata cleanup retry.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import App from '../../src/App';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import {
  buildConversationIndex,
  renameConversation,
  SHISO_CONVERSATION_INDEX_KEY,
} from '../../src/application/shisoConversationIndex';
import {
  loadShisoConversation,
  saveShisoConversation,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';
import {
  BrowserSettingsAdapter,
  type StorageLike,
} from '../../src/platform/browser/BrowserSettingsAdapter';
import { hydrateAiSelections } from '../../src/application/aiSelection';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

afterEach(() => cleanup());

function sharedStorage(): StorageLike & { readonly data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
    get length() { return data.size; },
    key: (index) => [...data.keys()][index] ?? null,
  };
}

function reply(text: string) {
  return {
    status: 200,
    ok: true,
    data: { ok: true, kind: 'reply', text, proposals: [], model_invocations_used: 1, tool_calls_used: 0 },
  };
}

function generic(path: string) {
  return {
    status: 200,
    ok: true,
    data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true },
  };
}

function OpenGlobal() {
  const shiso = useShiso();
  const open = shiso.open;
  useEffect(() => { open('global'); }, [open]);
  return null;
}

describe('ARC-1B-F3 residual metadata cleanup', () => {
  it('retries only the failed history-row cleanup after the transcript is gone', async () => {
    const storage = sharedStorage();
    const adapter = new BrowserSettingsAdapter(storage);
    await saveShisoConversation(adapter, 'global', {
      messages: [
        { role: 'user', text: 'question A' },
        { role: 'assistant', text: 'answer A' },
      ],
      entries: [
        { key: 'u1', role: 'user', text: 'question A', tools: [] },
        { key: 'a2', role: 'assistant', text: 'answer A', tools: [] },
      ],
      findings: [],
      nextSeq: 2,
    });
    await buildConversationIndex(adapter);

    const network = {
      post: async (path: string) => path === '/api/shiso/turn' ? reply('reply') : generic(path),
      get: async (path: string) => generic(path),
      request: async (request: { path: string }) => generic(request.path),
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <OpenGlobal />
        <App shisoSettingsAdapterOverride={adapter} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open full SHISO workspace' }));
    expect((await screen.findAllByText('question A')).length).toBeGreaterThan(0);

    const transcriptKey = shisoConversationStorageKey('global');
    const originalSet = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === SHISO_CONVERSATION_INDEX_KEY) throw new Error('index persistence denied');
      originalSet(key, value);
    };

    fireEvent.click(await screen.findByRole('button', { name: 'Delete question A' }));
    fireEvent.click(await screen.findByTestId('shiso-history-delete-confirm'));

    expect(await screen.findByTestId('shiso-history-delete-error')).toBeTruthy();
    expect(screen.getByTestId('shiso-history-retry-cleanup')).toBeTruthy();
    expect(storage.getItem(transcriptKey)).toBeNull();
    const residual = JSON.parse(storage.getItem(SHISO_CONVERSATION_INDEX_KEY) ?? '{}') as {
      conversations?: Array<{ key?: string }>;
    };
    expect(residual.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(true);
    // The row and transcript are gone from the surface, but the banner remains.
    expect(screen.queryByText('question A')).toBeNull();

    storage.setItem = originalSet;
    fireEvent.click(screen.getByTestId('shiso-history-retry-cleanup'));

    await waitFor(() => expect(screen.queryByTestId('shiso-history-delete-error')).toBeNull());
    const cleaned = JSON.parse(storage.getItem(SHISO_CONVERSATION_INDEX_KEY) ?? '{}') as {
      conversations?: Array<{ key?: string }>;
    };
    expect(cleaned.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(false);
    expect(storage.getItem(transcriptKey)).toBeNull();
    expect(screen.queryByText('question A')).toBeNull();
  }, 30000);

  it('keeps the exact pending cleanup actionable through an unrelated conversation resume', async () => {
    const storage = sharedStorage();
    const adapter = new BrowserSettingsAdapter(storage);
    await saveShisoConversation(adapter, 'global', {
      messages: [
        { role: 'user', text: 'active question' },
        { role: 'assistant', text: 'active answer' },
      ],
      entries: [
        { key: 'u1', role: 'user', text: 'active question', tools: [] },
        { key: 'a2', role: 'assistant', text: 'active answer', tools: [] },
      ],
      findings: [],
      nextSeq: 2,
    });
    await saveShisoConversation(adapter, 'global:other', {
      messages: [
        { role: 'user', text: 'other question' },
        { role: 'assistant', text: 'other answer' },
      ],
      entries: [
        { key: 'u1', role: 'user', text: 'other question', tools: [] },
        { key: 'a2', role: 'assistant', text: 'other answer', tools: [] },
      ],
      findings: [],
      nextSeq: 2,
    });
    await buildConversationIndex(adapter);
    await renameConversation(adapter, 'global:other', 'Other conversation');

    const otherKey = shisoConversationStorageKey('global:other');
    const network = {
      post: async (path: string) => path === '/api/shiso/turn' ? reply('reply') : generic(path),
      get: async (path: string) => generic(path),
      request: async (request: { path: string }) => generic(request.path),
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <OpenGlobal />
        <App shisoSettingsAdapterOverride={adapter} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Open full SHISO workspace' }));
    expect((await screen.findAllByText('active question')).length).toBeGreaterThan(0);

    const transcriptKey = shisoConversationStorageKey('global');
    let transcriptRemovals = 0;
    const originalRemove = storage.removeItem;
    storage.removeItem = (key: string) => {
      if (key === transcriptKey) transcriptRemovals += 1;
      originalRemove(key);
    };
    const originalSet = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === SHISO_CONVERSATION_INDEX_KEY) throw new Error('index persistence denied');
      originalSet(key, value);
    };

    fireEvent.click(await screen.findByRole('button', { name: 'Delete active question' }));
    fireEvent.click(await screen.findByTestId('shiso-history-delete-confirm'));
    expect(await screen.findByTestId('shiso-history-delete-error')).toBeTruthy();
    expect(storage.getItem(transcriptKey)).toBeNull();
    expect(transcriptRemovals).toBe(1);

    fireEvent.click(await screen.findByRole('button', { name: 'Resume Other conversation' }));
    expect(await screen.findByText('other question')).toBeTruthy();
    const activeAfterResume = await adapter.get<string>('tkc_shiso_active_conversation_v1');
    expect(activeAfterResume).toBe('global:other');
    // The pending cleanup target and action must survive the resume.
    expect(await screen.findByTestId('shiso-history-delete-error')).toBeTruthy();
    expect(screen.getByTestId('shiso-history-retry-cleanup')).toBeTruthy();

    // A retry while persistence is still denied must retain the exact target.
    fireEvent.click(screen.getByTestId('shiso-history-retry-cleanup'));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByTestId('shiso-history-delete-error')).toBeTruthy();
    expect(screen.getByTestId('shiso-history-retry-cleanup')).toBeTruthy();
    const residual = JSON.parse(storage.getItem(SHISO_CONVERSATION_INDEX_KEY) ?? '{}') as {
      conversations?: Array<{ key?: string }>;
    };
    expect(residual.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(true);

    storage.setItem = originalSet;
    fireEvent.click(screen.getByTestId('shiso-history-retry-cleanup'));
    await waitFor(() => expect(screen.queryByTestId('shiso-history-delete-error')).toBeNull());
    const cleaned = JSON.parse(storage.getItem(SHISO_CONVERSATION_INDEX_KEY) ?? '{}') as {
      conversations?: Array<{ key?: string }>;
    };
    expect(cleaned.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(false);
    expect(storage.getItem(transcriptKey)).toBeNull();
    expect(transcriptRemovals).toBe(1);
    const otherAfter = await loadShisoConversation(adapter, 'global:other');
    expect(otherAfter?.entries.map((entry) => entry.text)).toEqual(['other question', 'other answer']);
    expect(storage.getItem(shisoConversationStorageKey('global'))).toBeNull();
    expect(await adapter.get<string>('tkc_shiso_active_conversation_v1')).toBe('global:other');
    expect(screen.getByText('other question')).toBeTruthy();
  }, 30000);
});
