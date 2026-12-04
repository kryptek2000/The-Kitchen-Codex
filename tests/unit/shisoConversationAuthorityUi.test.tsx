// @vitest-environment jsdom
/**
 * SHISO conversation authority at the surface boundary.
 *
 * These regressions prove that an async load or an async turn belongs to the
 * exact conversation generation that started it:
 *   - a late provider reply is never appended to another conversation;
 *   - a late stored-conversation load never paints over the newer transcript.
 *
 * Deterministic adapters and provider fixtures only. No live provider, Vault or
 * personal data.
 */
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ShisoModal } from '../../src/components/ShisoModal';
import { ShisoEntryProvider } from '../../src/application-ui/shisoEntryPoints';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  SHISO_CONVERSATION_STORAGE_VERSION,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

afterEach(() => cleanup());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function reply(text: string) {
  return {
    status: 200,
    ok: true,
    data: {
      ok: true,
      kind: 'reply',
      text,
      proposals: [],
      model_invocations_used: 1,
      tool_calls_used: 0,
    },
  };
}

function storedConversation(key: string, question: string, answer: string) {
  return {
    version: SHISO_CONVERSATION_STORAGE_VERSION,
    conversationKey: key,
    messages: [
      { role: 'user', text: question },
      { role: 'assistant', text: answer },
    ],
    entries: [
      { key: 'u1', role: 'user', text: question, tools: [] },
      { key: 'a2', role: 'assistant', text: answer, tools: [] },
    ],
    findings: [],
    nextSeq: 2,
    updatedAt: '2026-11-24T00:00:00.000Z',
  };
}

interface ControllableSettings {
  readonly settings: SettingsAdapter;
  readonly values: Map<string, unknown>;
  readonly startedGets: string[];
  gateGet(key: string): { readonly promise: Promise<void>; readonly resolve: () => void };
}

function controllableSettings(seed: Record<string, unknown> = {}): ControllableSettings {
  const values = new Map<string, unknown>(Object.entries(seed));
  const startedGets: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  const settings: SettingsAdapter = {
    get: async <T,>(key: string) => {
      startedGets.push(key);
      const gate = gates.get(key);
      if (gate !== undefined) await gate.promise;
      return values.get(key) as T | undefined;
    },
    set: async <T,>(key: string, value: T) => { values.set(key, value); },
    remove: async (key: string) => { values.delete(key); },
  };
  return {
    settings,
    values,
    startedGets,
    gateGet(key: string) {
      const existing = gates.get(key);
      if (existing !== undefined) return existing;
      const gate = deferred<void>();
      gates.set(key, gate);
      return gate;
    },
  };
}

function AuthorityHost(props: {
  readonly settings: SettingsAdapter;
  readonly network: NetworkAdapter;
  readonly initialKey: string;
}) {
  const [key, setKey] = useState(props.initialKey);
  return (
    <ShisoEntryProvider>
      <button type="button" onClick={() => setKey('global:a')}>switch to A</button>
      <button type="button" onClick={() => setKey('global:b')}>switch to B</button>
      <ShisoModal
        isOpen
        onClose={() => {}}
        activeConversationKeyOverride={key}
        settings={props.settings}
        network={props.network}
        recipe={null}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />
    </ShisoEntryProvider>
  );
}

async function waitForComposer(): Promise<HTMLTextAreaElement> {
  await waitFor(() => expect(screen.queryByTestId('shiso-conversation-restoring')).toBeNull());
  return screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
}

describe('SHISO conversation authority at the surface boundary', () => {
  it('drops a late provider reply from the conversation that no longer owns the turn', async () => {
    const pending = deferred<unknown>();
    const network = {
      post: async () => pending.promise,
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
    const control = controllableSettings();

    render(<AuthorityHost settings={control.settings} network={network} initialKey="global:a" />);
    const composer = await waitForComposer();
    fireEvent.change(composer, { target: { value: 'question owned by A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('question owned by A');

    // Switch conversations while A's provider request is still pending. The
    // switch flushes A and advances the conversation generation.
    fireEvent.click(screen.getByRole('button', { name: 'switch to B' }));
    await waitFor(() => expect(screen.queryByText('question owned by A')).toBeNull());

    pending.resolve(reply('late answer from A'));
    await waitFor(() => expect(screen.queryByText('late answer from A')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'switch to A' }));
    expect(await screen.findByText('question owned by A')).toBeTruthy();
    expect(screen.queryByText('late answer from A')).toBeNull();
  });

  it('ignores a stale stored-conversation load that resolves after a key switch', async () => {
    const keyA = 'global:a';
    const keyB = 'global:b';
    const control = controllableSettings({
      [shisoConversationStorageKey(keyA)]: storedConversation(keyA, 'old A question', 'old A answer'),
      [shisoConversationStorageKey(keyB)]: storedConversation(keyB, 'B question', 'B answer'),
    });
    const gateA = control.gateGet(shisoConversationStorageKey(keyA));
    const network = {
      post: async () => reply('unused'),
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;

    render(<AuthorityHost settings={control.settings} network={network} initialKey={keyA} />);
    await waitFor(() => expect(control.startedGets).toContain(shisoConversationStorageKey(keyA)));

    fireEvent.click(screen.getByRole('button', { name: 'switch to B' }));
    expect(await screen.findByText('B answer')).toBeTruthy();

    gateA.resolve();
    await waitFor(() => expect(screen.getByText('B answer')).toBeTruthy());
    expect(screen.queryByText('old A answer')).toBeNull();
    expect(screen.queryByText('old A question')).toBeNull();
  });
});
