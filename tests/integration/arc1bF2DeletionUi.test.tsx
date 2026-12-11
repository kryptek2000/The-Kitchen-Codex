// @vitest-environment jsdom
/**
 * ARC-1B-F2 — real-App physical deletion feedback control.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import App from '../../src/App';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import {
  buildConversationIndex,
  SHISO_CONVERSATION_INDEX_KEY,
} from '../../src/application/shisoConversationIndex';
import {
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

describe('ARC-1B-F2 physical deletion feedback', () => {
  it('shows a retryable failure when physical removal is denied, then deletes after retry', async () => {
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
    const originalRemove = storage.removeItem;
    storage.removeItem = (key: string) => {
      if (key === transcriptKey) throw new Error('physical removal denied');
      originalRemove(key);
    };

    fireEvent.click(await screen.findByRole('button', { name: 'Delete question A' }));
    fireEvent.click(await screen.findByTestId('shiso-history-delete-confirm'));

    expect(await screen.findByTestId('shiso-history-delete-error')).toBeTruthy();
    expect(storage.getItem(transcriptKey)).not.toBeNull();
    expect(screen.getAllByText('question A').length).toBeGreaterThan(0);
    // The inline confirmation remains available for the retry.
    expect(screen.getByTestId('shiso-history-delete-confirm')).toBeTruthy();

    storage.removeItem = originalRemove;
    fireEvent.click(screen.getByTestId('shiso-history-delete-confirm'));
    await waitFor(() => expect(screen.queryByText('question A')).toBeNull());
    await waitFor(() => expect(storage.getItem(transcriptKey)).toBeNull());
    expect(screen.queryByTestId('shiso-history-delete-error')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete question A' })).toBeNull();

    // The metadata row is physically gone as well.
    const rawIndex = storage.getItem(SHISO_CONVERSATION_INDEX_KEY);
    if (rawIndex !== null) {
      const parsed = JSON.parse(rawIndex) as { conversations?: Array<{ key?: string }> };
      expect(parsed.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(false);
    }
  }, 30000);
});
