/**
 * ARC-1B-F2 reproduction fixtures A-C.
 *
 * Deterministic storage-boundary sequences from Luna's F1 closure audit. No
 * personal data, live provider or real Vault is used.
 */
import { describe, expect, it } from 'vitest';

import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  buildConversationIndex,
  deleteConversation,
  deleteConversationWithOutcome,
  renameConversation,
  SHISO_CONVERSATION_INDEX_KEY,
} from '../../src/application/shisoConversationIndex';
import {
  loadShisoConversation,
  resetShisoConversationPersistenceForTests,
  saveShisoConversation,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';
import {
  BrowserSettingsAdapter,
  type StorageLike,
} from '../../src/platform/browser/BrowserSettingsAdapter';
import {
  ObsidianSettingsAdapter,
  type SettingsStore,
} from '../../src/platform/obsidian/ObsidianSettingsAdapter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function transcript(question: string, answer: string) {
  return {
    messages: [
      { role: 'user' as const, text: question },
      { role: 'assistant' as const, text: answer },
    ],
    entries: [
      { key: 'u1', role: 'user' as const, text: question, tools: [] },
      { key: 'a2', role: 'assistant' as const, text: answer, tools: [] },
    ],
    findings: [],
    nextSeq: 2,
  };
}

function stored(question: string, answer: string, key: string) {
  return {
    version: 1,
    conversationKey: key,
    ...transcript(question, answer),
    updatedAt: '2026-12-03T00:00:00.000Z',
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

describe('ARC-1B-F2 storage reproduction', () => {
  it('A: a rejected physical transcript removal is not reported as successful deletion', async () => {
    const storage = sharedStorage();
    const adapter = new BrowserSettingsAdapter(storage);
    await saveShisoConversation(adapter, 'global', transcript('question A', 'answer A'));
    await buildConversationIndex(adapter);

    const transcriptKey = shisoConversationStorageKey('global');
    const originalRemove = storage.removeItem;
    storage.removeItem = (key: string) => {
      if (key === transcriptKey) throw new Error('physical removal denied');
      originalRemove(key);
    };

    const rejected = await deleteConversationWithOutcome(adapter, 'global');
    expect(rejected).toMatchObject({
      ok: false,
      transcriptRemoved: false,
      metadataRemoved: false,
      failure: 'transcript_removal_failed',
    });
    // The original bytes must remain when physical removal is denied.
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    const stillThere = await loadShisoConversation(new BrowserSettingsAdapter(storage), 'global');
    expect(stillThere?.entries.map((entry) => entry.text)).toEqual(['question A', 'answer A']);

    // Removing the denial and retrying must perform the actual removal.
    storage.removeItem = originalRemove;
    const retried = await deleteConversationWithOutcome(adapter, 'global');
    expect(retried).toMatchObject({ ok: true, transcriptRemoved: true, metadataRemoved: true });
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    expect(await loadShisoConversation(new BrowserSettingsAdapter(storage), 'global')).toBeNull();
  });

  it('B: an Obsidian whole-store write cannot restore a transcript removed by another wrapper', async () => {
    let raw: Record<string, unknown> = {};
    const writeStarted = deferred<void>();
    const writeGate = deferred<void>();
    let holdNextWrite = false;
    const store: SettingsStore = {
      loadData: async () => JSON.parse(JSON.stringify(raw)) as unknown,
      saveData: async (data) => {
        if (holdNextWrite) {
          holdNextWrite = false;
          writeStarted.resolve();
          await writeGate.promise;
        }
        raw = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
      },
    };
    const a = new ObsidianSettingsAdapter(store);
    const b = new ObsidianSettingsAdapter(store);
    const key = shisoConversationStorageKey('global');
    await a.set(key, stored('question B', 'answer B', 'global'));
    await buildConversationIndex(a);

    holdNextWrite = true;
    const oldIndexWrite = a.set(SHISO_CONVERSATION_INDEX_KEY, {
      version: 1,
      conversations: [],
      indexedAt: '2026-12-03T00:00:00.000Z',
    });
    await writeStarted.promise;

    const deletion = deleteConversation(b, 'global');
    await new Promise((resolve) => setTimeout(resolve, 20));
    writeGate.resolve();
    await Promise.all([oldIndexWrite, deletion]);

    const namespace = raw['kitchen_codex'] as Record<string, unknown> | undefined;
    expect(namespace?.[key]).toBeUndefined();

    // Unrelated same-namespace settings and a separate namespace survive.
    await b.set('unrelated_setting', { keep: true });
    const other = new ObsidianSettingsAdapter(store, 'other_namespace');
    await other.set('theme', 'nordic');
    await other.set('theme_two', 'parchment');
    const finalRaw = raw as Record<string, Record<string, unknown>>;
    expect(finalRaw['kitchen_codex']?.['unrelated_setting']).toEqual({ keep: true });
    expect(finalRaw['other_namespace']?.['theme']).toBe('nordic');
    expect(finalRaw['other_namespace']?.['theme_two']).toBe('parchment');

    // Fresh authority scope and direct readback see no deleted transcript.
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    const fresh = new ObsidianSettingsAdapter(store);
    expect(await loadShisoConversation(fresh, 'global')).toBeNull();
    const index = await b.get<{ conversations: Array<{ key: string }> }>(SHISO_CONVERSATION_INDEX_KEY);
    expect(index?.conversations.some((meta) => meta.key === 'global')).toBe(false);
  });

  it('C: two concurrent renames of distinct rows both survive in stored metadata', async () => {
    const data = new Map<string, unknown>();
    const bothRead = deferred<void>();
    const readGate = deferred<void>();
    let gateReads = false;
    let indexReads = 0;
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => {
        if (key === SHISO_CONVERSATION_INDEX_KEY && gateReads) {
          indexReads += 1;
          if (indexReads === 2) bothRead.resolve();
          await readGate.promise;
        }
        return data.get(key) as T | undefined;
      },
      set: async <T,>(key: string, value: T) => { data.set(key, value); },
      remove: async (key: string) => { data.delete(key); },
      keys: () => [...data.keys()],
    };
    await settings.set(shisoConversationStorageKey('global:a'), stored('question A', 'answer A', 'global:a'));
    await settings.set(shisoConversationStorageKey('global:b'), stored('question B', 'answer B', 'global:b'));
    await settings.set(shisoConversationStorageKey('global:c'), stored('question C', 'answer C', 'global:c'));
    await buildConversationIndex(settings);

    gateReads = true;
    const renames = Promise.all([
      renameConversation(settings, 'global:a', 'Renamed A'),
      renameConversation(settings, 'global:b', 'Renamed B'),
    ]);
    await bothRead.promise;
    readGate.resolve();
    await renames;

    const index = await settings.get<{ conversations: Array<{ key: string; title: string }> }>(SHISO_CONVERSATION_INDEX_KEY);
    expect(index?.conversations.find((meta) => meta.key === 'global:a')?.title).toBe('Renamed A');
    expect(index?.conversations.find((meta) => meta.key === 'global:b')?.title).toBe('Renamed B');
    expect(index?.conversations.find((meta) => meta.key === 'global:c')?.title).toBe('New conversation');
  });

  it('A: transcript removal succeeds but a rejected metadata write is reported as a partial failure', async () => {
    const storage = sharedStorage();
    const adapter = new BrowserSettingsAdapter(storage);
    await saveShisoConversation(adapter, 'global', transcript('question A', 'answer A'));
    await buildConversationIndex(adapter);

    const transcriptKey = shisoConversationStorageKey('global');
    const originalSet = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key === SHISO_CONVERSATION_INDEX_KEY) throw new Error('metadata write denied');
      originalSet(key, value);
    };

    const partial = await deleteConversationWithOutcome(adapter, 'global');
    expect(partial).toMatchObject({
      ok: false,
      transcriptRemoved: true,
      metadataRemoved: false,
      failure: 'metadata_removal_failed',
    });
    expect(storage.getItem(transcriptKey)).toBeNull();
    const storedIndex = JSON.parse(storage.getItem(SHISO_CONVERSATION_INDEX_KEY) ?? '{}') as {
      conversations?: Array<{ key?: string }>;
    };
    expect(storedIndex.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(true);

    storage.setItem = originalSet;
    const retried = await deleteConversationWithOutcome(adapter, 'global');
    expect(retried).toMatchObject({ ok: true, transcriptRemoved: true, metadataRemoved: true });
    const finalIndex = JSON.parse(storage.getItem(SHISO_CONVERSATION_INDEX_KEY) ?? '{}') as {
      conversations?: Array<{ key?: string }>;
    };
    expect(finalIndex.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(false);
  });
});
