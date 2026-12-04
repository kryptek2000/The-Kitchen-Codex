/**
 * SHISO conversation persistence authority.
 *
 * These tests pin the durability properties the conversation surface depends
 * on: the newest submitted snapshot is readable immediately, a slow writer can
 * never publish an older snapshot last, a teardown flush is durable for the
 * next adapter, and a tombstone wins over every late write.
 *
 * Deterministic adapters only. No provider, Vault or personal data.
 */
import { describe, expect, it } from 'vitest';

import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  clearShisoConversation,
  flushShisoConversation,
  loadShisoConversation,
  saveShisoConversation,
  shisoConversationStorageKey,
  type ShisoConversationSaveInput,
  type ShisoStoredConversation,
} from '../../src/application/shisoConversationPersistence';
import {
  BrowserSettingsAdapter,
  type StorageLike,
} from '../../src/platform/browser/BrowserSettingsAdapter';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function transcript(answer: string): ShisoConversationSaveInput {
  return {
    messages: [
      { role: 'user', text: 'question' },
      { role: 'assistant', text: answer },
    ],
    entries: [
      { key: 'u1', role: 'user', text: 'question', tools: [] },
      { key: 'a2', role: 'assistant', text: answer, tools: [] },
    ],
    findings: [],
    nextSeq: 2,
  };
}

function texts(stored: ShisoStoredConversation | null): string[] {
  return stored === null ? [] : stored.entries.map((entry) => entry.text);
}

function storedTexts(value: unknown): string[] {
  if (value === null || typeof value !== 'object') return [];
  const entries = (value as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => (
    entry !== null && typeof entry === 'object' && typeof (entry as { text?: unknown }).text === 'string'
      ? [(entry as { text: string }).text]
      : []
  ));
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

describe('SHISO conversation persistence authority', () => {
  it('stages the newest snapshot before the adapter write settles', async () => {
    const gate = deferred<void>();
    const values = new Map<string, unknown>();
    let writes = 0;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        writes += 1;
        await gate.promise;
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const saving = saveShisoConversation(settings, 'global', transcript('answer A'));
    // The first adapter write is invoked synchronously; the snapshot is staged
    // before any await, so the next load sees the newest transcript.
    expect(writes).toBe(1);
    expect(texts(await loadShisoConversation(settings, 'global'))).toEqual(['question', 'answer A']);

    gate.resolve();
    await saving;
    expect(texts(await loadShisoConversation(settings, 'global'))).toEqual(['question', 'answer A']);
  });

  it('coalesces a slow write onto the newest snapshot', async () => {
    const gate = deferred<void>();
    const values = new Map<string, unknown>();
    const writes: string[][] = [];
    let first = true;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        writes.push(storedTexts(value));
        if (first) {
          first = false;
          await gate.promise;
        }
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const older = saveShisoConversation(settings, 'global', transcript('answer A'));
    const newer = saveShisoConversation(settings, 'global', transcript('answer C'));
    expect(writes).toEqual([['question', 'answer A']]);
    // The newer snapshot is already authoritative in memory even though the
    // first adapter write is still blocked.
    expect(texts(await loadShisoConversation(settings, 'global'))).toEqual(['question', 'answer C']);

    gate.resolve();
    await Promise.all([older, newer]);
    expect(values.get(shisoConversationStorageKey('global'))).toMatchObject({
      entries: [
        { key: 'u1', role: 'user', text: 'question' },
        { key: 'a2', role: 'assistant', text: 'answer C' },
      ],
    });
  });

  it('orders a flush behind a blocked write without overlapping physical writes', async () => {
    const gate = deferred<void>();
    const values = new Map<string, unknown>();
    const writes: string[][] = [];
    let first = true;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        writes.push(storedTexts(value));
        if (first) {
          first = false;
          await gate.promise;
        }
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const blocked = saveShisoConversation(settings, 'global', transcript('answer A'));
    expect(writes).toEqual([['question', 'answer A']]);
    const flushPending = flushShisoConversation(settings, 'global', transcript('answer C'));
    // The asynchronous writer must not start a second physical write while the
    // first is still pending.
    await Promise.resolve();
    expect(writes).toEqual([['question', 'answer A']]);

    gate.resolve();
    const [saved, flushed] = await Promise.all([blocked, flushPending]);
    expect(saved).toMatchObject({ ok: true, durable: true });
    expect(flushed).toMatchObject({ ok: true, durable: true });
    expect(writes).toEqual([
      ['question', 'answer A'],
      ['question', 'answer C'],
    ]);
    expect(storedTexts(values.get(shisoConversationStorageKey('global')))).toEqual(['question', 'answer C']);
  });

  it('makes a teardown flush durable for a new adapter over the same storage', async () => {
    const storage = sharedStorage();
    const firstAdapter = new BrowserSettingsAdapter(storage);
    // Deliberately not awaited: this is the component-unmount path.
    void flushShisoConversation(firstAdapter, 'global', transcript('answer C'));

    const nextAdapter = new BrowserSettingsAdapter(storage);
    expect(texts(await loadShisoConversation(nextAdapter, 'global'))).toEqual(['question', 'answer C']);
  });

  it('tombstones a deleted key against in-flight and late writes', async () => {
    const gate = deferred<void>();
    const values = new Map<string, unknown>();
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        await gate.promise;
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const stale = saveShisoConversation(settings, 'global', transcript('stale answer'));
    const clearing = clearShisoConversation(settings, 'global');
    expect(await loadShisoConversation(settings, 'global')).toBeNull();

    gate.resolve();
    await Promise.all([stale, clearing]);
    expect(await loadShisoConversation(settings, 'global')).toBeNull();
    expect(values.has(shisoConversationStorageKey('global'))).toBe(false);

    await saveShisoConversation(settings, 'global', transcript('late answer'));
    expect(await loadShisoConversation(settings, 'global')).toBeNull();
  });

  it('reports an asynchronous write rejection and permits a later valid recovery', async () => {
    const values = new Map<string, unknown>();
    let writes = 0;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        writes += 1;
        if (writes === 1) throw new Error('initial write rejected');
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const rejected = await saveShisoConversation(settings, 'global', transcript('answer A'));
    expect(rejected).toMatchObject({ ok: false, durable: false, failure: 'write_failed' });
    // The failed attempt is staged for this adapter but is not durable.
    const fresh = new BrowserSettingsAdapter({
      getItem: (key) => (values.has(key) ? JSON.stringify(values.get(key)) : null),
      setItem: () => {},
      removeItem: () => {},
    });
    expect(await loadShisoConversation(fresh, 'global')).toBeNull();

    const recovered = await saveShisoConversation(settings, 'global', transcript('answer B'));
    expect(recovered).toMatchObject({ ok: true, durable: true });
    expect(texts(await loadShisoConversation(fresh, 'global'))).toEqual(['question', 'answer B']);
    // No stalled queue: the next write still runs.
    const next = await saveShisoConversation(settings, 'global', transcript('answer C'));
    expect(next).toMatchObject({ ok: true, durable: true });
    expect(texts(await loadShisoConversation(fresh, 'global'))).toEqual(['question', 'answer C']);
  });

  it('reports a rejected flush accurately instead of claiming stale durability', async () => {
    const values = new Map<string, unknown>();
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async () => { throw new Error('flush write rejected'); },
      remove: async (key: string) => { values.delete(key); },
    };

    const flushed = await flushShisoConversation(settings, 'global', transcript('answer C'));
    expect(flushed).toMatchObject({ ok: false, durable: false, failure: 'write_failed' });
    const fresh = new BrowserSettingsAdapter({
      getItem: (key) => (values.has(key) ? JSON.stringify(values.get(key)) : null),
      setItem: () => {},
      removeItem: () => {},
    });
    expect(await loadShisoConversation(fresh, 'global')).toBeNull();
  });

  it('deletion wins over a pending asynchronous write and never resurrects the key', async () => {
    const gate = deferred<void>();
    const values = new Map<string, unknown>();
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        await gate.promise;
        values.set(key, value);
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const pending = saveShisoConversation(settings, 'global', transcript('answer A'));
    const clearing = clearShisoConversation(settings, 'global');
    gate.resolve();
    const [saved] = await Promise.all([pending, clearing]);
    expect(saved).toMatchObject({ ok: false, durable: false, failure: 'deleted' });
    expect(values.has(shisoConversationStorageKey('global'))).toBe(false);
    expect(await loadShisoConversation(settings, 'global')).toBeNull();
  });

  it('reports a failed post-recovery flush truthfully instead of claiming the older bytes', async () => {
    const gate = deferred<void>();
    const values = new Map<string, unknown>();
    let writes = 0;
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => {
        writes += 1;
        if (writes === 1) {
          await gate.promise;
          values.set(key, value);
          return;
        }
        throw new Error('newer flush write rejected');
      },
      remove: async (key: string) => { values.delete(key); },
    };

    const older = saveShisoConversation(settings, 'global', transcript('answer A'));
    const newer = flushShisoConversation(settings, 'global', transcript('answer C'));
    gate.resolve();
    const [olderResult, newerResult] = await Promise.all([older, newer]);
    expect(olderResult).toMatchObject({ ok: true, durable: true });
    expect(newerResult).toMatchObject({ ok: false, durable: false, failure: 'write_failed' });
    // The older bytes remain physically present, but the flush result does not
    // claim they are the newer durability.
    expect(storedTexts(values.get(shisoConversationStorageKey('global')))).toEqual(['question', 'answer A']);
    expect(writes).toBe(2);
  });
});
