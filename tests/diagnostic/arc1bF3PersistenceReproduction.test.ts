/**
 * ARC-1B-F3 reproduction fixtures A1/A2/C.
 *
 * Deterministic physical-store sequences from Luna's F2 closure audit.
 */
import { describe, expect, it } from 'vitest';

import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  buildConversationIndex,
  deleteConversationWithOutcome,
  renameConversation,
  SHISO_CONVERSATION_INDEX_KEY,
} from '../../src/application/shisoConversationIndex';
import {
  createShisoConversationOwner,
  flushShisoConversation,
  loadShisoConversation,
  resetShisoConversationPersistenceForTests,
  saveShisoConversation,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';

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

describe('ARC-1B-F3 storage reproduction', () => {
  it('A1: an older rejected removal cannot roll back a newer successful deletion', async () => {
    const values = new Map<string, unknown>();
    const firstStarted = deferred<void>();
    const firstGate = deferred<void>();
    let removals = 0;
    const transcriptKey = shisoConversationStorageKey('global');
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => {
        if (key === transcriptKey) {
          removals += 1;
          if (removals === 1) {
            firstStarted.resolve();
            await firstGate.promise;
            throw new Error('first removal rejected');
          }
        }
        values.delete(key);
      },
      keys: () => [...values.keys()],
    };
    const owner = createShisoConversationOwner();
    await saveShisoConversation(settings, 'global', transcript('question A', 'answer A'), owner);
    await buildConversationIndex(settings);

    const first = deleteConversationWithOutcome(settings, 'global');
    await firstStarted.promise;
    const second = await deleteConversationWithOutcome(settings, 'global');
    expect(second).toMatchObject({ ok: true, transcriptRemoved: true, metadataRemoved: true });
    firstGate.resolve();
    const firstResult = await first;
    // The key is deleted by the winning attempt; the older failure must not
    // make it available to an obsolete writer again.
    expect(firstResult.transcriptRemoved).toBe(true);
    expect(values.has(transcriptKey)).toBe(false);

    const staleFlush = await flushShisoConversation(
      settings,
      'global',
      transcript('stale question', 'stale answer'),
      owner,
    );
    expect(staleFlush.ok).toBe(false);
    expect(values.has(transcriptKey)).toBe(false);

    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    expect(await loadShisoConversation(settings, 'global')).toBeNull();
  });

  it('A2: an unreadable residual index is not reported as removed metadata', async () => {
    const values = new Map<string, unknown>();
    let denyMetadata = false;
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => {
        if (denyMetadata && key === SHISO_CONVERSATION_INDEX_KEY) throw new Error('index read denied');
        return values.get(key) as T | undefined;
      },
      set: async <T,>(key: string, value: T) => {
        if (denyMetadata && key === SHISO_CONVERSATION_INDEX_KEY) throw new Error('index write denied');
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
      keys: () => [...values.keys()],
    };
    await saveShisoConversation(settings, 'global', transcript('question A', 'answer A'));
    await buildConversationIndex(settings);

    denyMetadata = true;
    const partial = await deleteConversationWithOutcome(settings, 'global');
    expect(partial).toMatchObject({
      ok: false,
      transcriptRemoved: true,
      metadataRemoved: false,
      failure: 'metadata_removal_failed',
    });
    expect(values.has(shisoConversationStorageKey('global'))).toBe(false);
    const rawIndex = values.get(SHISO_CONVERSATION_INDEX_KEY) as { conversations?: Array<{ key?: string }> } | undefined;
    expect(rawIndex?.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(true);

    denyMetadata = false;
    const retried = await deleteConversationWithOutcome(settings, 'global');
    expect(retried).toMatchObject({ ok: true, transcriptRemoved: true, metadataRemoved: true });
    const finalIndex = values.get(SHISO_CONVERSATION_INDEX_KEY) as { conversations?: Array<{ key?: string }> } | undefined;
    expect(finalIndex?.conversations?.some((meta) => meta.key === 'global') ?? false).toBe(false);
  });

  it('C: a held refresh cannot replace any of three pending renames', async () => {
    const values = new Map<string, unknown>();
    const refreshStarted = deferred<void>();
    const refreshGate = deferred<void>();
    let holdNextIndexWrite = false;
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        if (key === SHISO_CONVERSATION_INDEX_KEY && holdNextIndexWrite) {
          holdNextIndexWrite = false;
          refreshStarted.resolve();
          await refreshGate.promise;
        }
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
      keys: () => [...values.keys()],
    };
    await settings.set(shisoConversationStorageKey('global:a'), stored('question A', 'answer A', 'global:a'));
    await settings.set(shisoConversationStorageKey('global:b'), stored('question B', 'answer B', 'global:b'));
    await settings.set(shisoConversationStorageKey('global:c'), stored('question C', 'answer C', 'global:c'));
    await buildConversationIndex(settings);

    holdNextIndexWrite = true;
    const heldRefresh = buildConversationIndex(settings);
    await refreshStarted.promise;
    const renames = Promise.all([
      renameConversation(settings, 'global:a', 'Title 1'),
      renameConversation(settings, 'global:b', 'Title 2'),
      renameConversation(settings, 'global:c', 'Title 3'),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    refreshGate.resolve();
    await Promise.all([heldRefresh, renames]);

    const index = await settings.get<{ conversations: Array<{ key: string; title: string }> }>(SHISO_CONVERSATION_INDEX_KEY);
    expect(index?.conversations.find((meta) => meta.key === 'global:a')?.title).toBe('Title 1');
    expect(index?.conversations.find((meta) => meta.key === 'global:b')?.title).toBe('Title 2');
    expect(index?.conversations.find((meta) => meta.key === 'global:c')?.title).toBe('Title 3');
  });

  it('C: a concurrent rename and delete compose without restoring deleted metadata', async () => {
    const values = new Map<string, unknown>();
    const settings: SettingsAdapter & { keys: () => string[] } = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
      keys: () => [...values.keys()],
    };
    await settings.set(shisoConversationStorageKey('global:a'), stored('question A', 'answer A', 'global:a'));
    await settings.set(shisoConversationStorageKey('global:b'), stored('question B', 'answer B', 'global:b'));
    await buildConversationIndex(settings);

    await Promise.all([
      renameConversation(settings, 'global:a', 'Renamed A'),
      deleteConversationWithOutcome(settings, 'global:b'),
    ]);

    const index = await settings.get<{ conversations: Array<{ key: string; title: string }> }>(SHISO_CONVERSATION_INDEX_KEY);
    expect(index?.conversations.find((meta) => meta.key === 'global:a')?.title).toBe('Renamed A');
    expect(index?.conversations.some((meta) => meta.key === 'global:b') ?? false).toBe(false);
    expect(values.has(shisoConversationStorageKey('global:b'))).toBe(false);
  });
});
