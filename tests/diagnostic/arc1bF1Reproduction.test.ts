/**
 * ARC-1B-F1 reproduction fixtures.
 *
 * These are the deterministic adversarial sequences independently reproduced
 * by Luna's ARC-1B audit. They are intentionally written against the same
 * application persistence boundaries the App uses: real BrowserSettingsAdapter
 * wrappers over one disposable backing store, and controllable asynchronous
 * SettingsAdapter doubles for delayed reads/writes.
 *
 * No provider, Vault, personal profile or credential is contacted.
 */
import { describe, expect, it } from 'vitest';

import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  clearShisoConversation,
  createShisoConversationOwner,
  flushShisoConversation,
  loadShisoConversation,
  saveShisoConversation,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';
import {
  SHISO_CONVERSATION_INDEX_KEY,
  buildConversationIndex,
  deleteConversation,
  renameConversation,
} from '../../src/application/shisoConversationIndex';
import {
  BrowserSettingsAdapter,
  type StorageLike,
} from '../../src/platform/browser/BrowserSettingsAdapter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function exchange(question: string, answer: string) {
  return {
    messages: [
      { role: 'user' as const, text: question },
      { role: 'assistant' as const, text: answer },
    ],
    entries: [
      { key: `u:${question}`, role: 'user' as const, text: question, tools: [] },
      { key: `a:${answer}`, role: 'assistant' as const, text: answer, tools: [] },
    ],
    findings: [],
    nextSeq: 2,
  };
}

function combinedTranscript(): {
  readonly messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  readonly entries: Array<{ key: string; role: 'user' | 'assistant'; text: string; tools: string[] }>;
  readonly findings: never[];
  readonly nextSeq: number;
} {
  return {
    messages: [
      { role: 'user', text: 'Q1' },
      { role: 'assistant', text: 'A1' },
      { role: 'user', text: 'Q2' },
      { role: 'assistant', text: 'A2' },
    ],
    entries: [
      { key: 'u:Q1', role: 'user', text: 'Q1', tools: [] },
      { key: 'a:A1', role: 'assistant', text: 'A1', tools: [] },
      { key: 'u:Q2', role: 'user', text: 'Q2', tools: [] },
      { key: 'a:A2', role: 'assistant', text: 'A2', tools: [] },
    ],
    findings: [],
    nextSeq: 4,
  };
}

function texts(stored: Awaited<ReturnType<typeof loadShisoConversation>>): string[] {
  return stored === null ? [] : stored.entries.map((entry) => entry.text);
}

function rawStored(question: string, answer: string, key: string) {
  return {
    version: 1,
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
    updatedAt: '2026-12-03T00:00:00.000Z',
  };
}

function memorySettings(): SettingsAdapter & { readonly data: Map<string, unknown>; keys: () => string[] } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async <T,>(key: string) => data.get(key) as T | undefined,
    set: async <T,>(key: string, value: T) => { data.set(key, value); },
    remove: async (key: string) => { data.delete(key); },
    keys: () => [...data.keys()],
  };
}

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

describe('ARC-1B-F1 reproduction', () => {
  it('P1: a stale same-adapter flush cannot overwrite a newer transcript', async () => {
    const settings = memorySettings();
    const oldOwner = createShisoConversationOwner();
    const newOwner = createShisoConversationOwner();
    await saveShisoConversation(settings, 'global', exchange('Q1', 'A1'), oldOwner);
    expect(await loadShisoConversation(settings, 'global', newOwner)).not.toBeNull();
    await saveShisoConversation(settings, 'global', combinedTranscript(), newOwner);
    // A teardown/close from the obsolete owner submits the old exchange.
    const stale = await flushShisoConversation(settings, 'global', exchange('Q1', 'A1'), oldOwner);
    expect(stale).toMatchObject({ ok: false, failure: 'stale_owner' });
    expect(texts(await loadShisoConversation(settings, 'global'))).toEqual(['Q1', 'A1', 'Q2', 'A2']);
  });

  it('P1: a stale browser storage flush cannot overwrite a newer transcript', async () => {
    const storage = sharedStorage();
    const first = new BrowserSettingsAdapter(storage);
    const replacement = new BrowserSettingsAdapter(storage);
    const oldOwner = createShisoConversationOwner();
    const newOwner = createShisoConversationOwner();
    await saveShisoConversation(first, 'global', exchange('Q1', 'A1'), oldOwner);
    expect(await loadShisoConversation(replacement, 'global', newOwner)).not.toBeNull();
    await saveShisoConversation(replacement, 'global', combinedTranscript(), newOwner);
    const stale = await flushShisoConversation(first, 'global', exchange('Q1', 'A1'), oldOwner);
    expect(stale).toMatchObject({ ok: false, failure: 'stale_owner' });
    expect(texts(await loadShisoConversation(new BrowserSettingsAdapter(storage), 'global')))
      .toEqual(['Q1', 'A1', 'Q2', 'A2']);
  });

  it('P2-A: a delayed load returns the newest snapshot staged while it waited', async () => {
    const values = new Map<string, unknown>();
    const gate = deferred<void>();
    let delayed = false;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => {
        const value = values.get(key) as T | undefined;
        if (key === shisoConversationStorageKey('global') && !delayed) {
          delayed = true;
          await gate.promise;
        }
        return value;
      },
      set: async <T,>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    };
    await settings.set(shisoConversationStorageKey('global'), rawStored('Q1', 'A1', 'global'));

    const pending = loadShisoConversation(settings, 'global');
    await Promise.resolve();
    await saveShisoConversation(settings, 'global', exchange('Q2', 'A2'));
    gate.resolve();
    expect(texts(await pending)).toEqual(['Q2', 'A2']);
  });

  it('P2-A: a delayed load never returns a transcript deleted while it waited', async () => {
    const values = new Map<string, unknown>();
    const gate = deferred<void>();
    let delayed = false;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => {
        const value = values.get(key) as T | undefined;
        if (key === shisoConversationStorageKey('global') && !delayed) {
          delayed = true;
          await gate.promise;
        }
        return value;
      },
      set: async <T,>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    };
    await settings.set(shisoConversationStorageKey('global'), rawStored('Q1', 'A1', 'global'));

    const pending = loadShisoConversation(settings, 'global');
    await Promise.resolve();
    await clearShisoConversation(settings, 'global');
    gate.resolve();
    expect(await pending).toBeNull();
  });

  it('P2-B: deletion through one browser adapter wins over a late alias flush', async () => {
    const storage = sharedStorage();
    const a = new BrowserSettingsAdapter(storage);
    const b = new BrowserSettingsAdapter(storage);
    await saveShisoConversation(a, 'global', exchange('Q1', 'A1'));
    await buildConversationIndex(a);
    await deleteConversation(b, 'global');

    await flushShisoConversation(a, 'global', exchange('Q1', 'A1'));

    const c = new BrowserSettingsAdapter(storage);
    expect(await loadShisoConversation(c, 'global')).toBeNull();
    const index = await buildConversationIndex(c);
    expect(index.conversations.some((meta) => meta.key === 'global')).toBe(false);
  });

  it('P2-C: a delayed old index publication cannot restore a deleted row', async () => {
    const values = new Map<string, unknown>();
    const oldIndexWrite = deferred<void>();
    let holdNextIndexWrite = false;
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        if (key === SHISO_CONVERSATION_INDEX_KEY && holdNextIndexWrite) {
          holdNextIndexWrite = false;
          await oldIndexWrite.promise;
        }
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
      keys: () => [...values.keys()],
    };
    await settings.set(shisoConversationStorageKey('global'), rawStored('Q1', 'A1', 'global'));
    await buildConversationIndex(settings); // establishes the row

    holdNextIndexWrite = true;
    const oldRefresh = buildConversationIndex(settings); // collects the row
    // Let the old refresh reach its publication attempt. On the audited
    // candidate this is the held physical write; the correction rejects it.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const deletion = deleteConversation(settings, 'global');
    await new Promise((resolve) => setTimeout(resolve, 0));
    oldIndexWrite.resolve();
    await Promise.all([oldRefresh, deletion]);

    const storedIndex = await settings.get<{ conversations: Array<{ key: string }> }>(SHISO_CONVERSATION_INDEX_KEY);
    expect(storedIndex?.conversations.some((meta) => meta.key === 'global')).toBe(false);
  });

  it('P3: asynchronous writes never overlap into stale final bytes or false success', async () => {
    const values = new Map<string, unknown>();
    const firstWriteGate = deferred<void>();
    let writes = 0;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        if (key === shisoConversationStorageKey('global')) {
          writes += 1;
          if (writes === 1) await firstWriteGate.promise;
          if (writes === 3) throw new Error('corrective write rejected');
        }
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const older = saveShisoConversation(settings, 'global', exchange('Q1', 'A1'));
    await Promise.resolve();
    const newerPending = flushShisoConversation(settings, 'global', exchange('Q2', 'A2'));
    // The ordered writer must not start the newer physical write until the
    // older one settles.
    await Promise.resolve();
    expect(writes).toBe(1);
    firstWriteGate.resolve();
    const [olderResult, newer] = await Promise.all([older, newerPending]);
    expect(olderResult).toMatchObject({ ok: true });
    expect(newer).toMatchObject({ ok: true });

    const fresh = new BrowserSettingsAdapter({
      getItem: (key) => (values.has(key) ? JSON.stringify(values.get(key)) : null),
      setItem: () => {},
      removeItem: () => {},
    });
    expect(texts(await loadShisoConversation(fresh, 'global'))).toEqual(['Q2', 'A2']);
    expect(writes).toBeLessThanOrEqual(2);
  });

  it('P2-C: a refresh cannot overwrite a newer legitimate rename', async () => {
    const values = new Map<string, unknown>();
    const mutationWriteStarted = deferred<void>();
    const mutationGate = deferred<void>();
    let writesAfterMarker = 0;
    let holdSecondWrite = false;
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        if (key === SHISO_CONVERSATION_INDEX_KEY && holdSecondWrite) {
          writesAfterMarker += 1;
          if (writesAfterMarker === 2) {
            mutationWriteStarted.resolve();
            await mutationGate.promise;
          }
        }
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
      keys: () => [...values.keys()],
    };
    await settings.set(shisoConversationStorageKey('global:a'), rawStored('Q1', 'A1', 'global:a'));
    await buildConversationIndex(settings);
    await renameConversation(settings, 'global:a', 'Old title');

    holdSecondWrite = true;
    const rename = renameConversation(settings, 'global:a', 'New title');
    await mutationWriteStarted.promise; // rename mutation write is held
    const refresh = buildConversationIndex(settings); // staged behind the held mutation
    await new Promise((resolve) => setTimeout(resolve, 0));
    mutationGate.resolve();
    await Promise.all([rename, refresh]);

    const storedIndex = await settings.get<{ conversations: Array<{ key: string; title: string }> }>(SHISO_CONVERSATION_INDEX_KEY);
    expect(storedIndex?.conversations.find((meta) => meta.key === 'global:a')?.title).toBe('New title');
  });
});
