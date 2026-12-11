/**
 * SHISO-C1.7 S3 — metadata-only conversation index.
 *
 * Legacy SHISO conversations already live under `tkc_shiso_conversation_v1:*`
 * in the device-local SettingsAdapter. This module DISCOVERS those keys and
 * reads each bounded transcript through the existing loader. It NEVER rewrites
 * a transcript, never changes the conversation authority model, and stores
 * only bounded metadata in its own key.
 */
import type { SettingsAdapter } from './adapters/SettingsAdapter';
import {
  SHISO_CONVERSATION_STORAGE_PREFIX,
  isShisoConversationDeleted,
  loadShisoConversation,
  clearShisoConversation,
} from './shisoConversationPersistence';
import {
  shisoConversationDeletionRevision,
  shisoConversationScope,
} from './shisoConversationScope';

export const SHISO_CONVERSATION_INDEX_KEY = 'tkc_shiso_conversation_index_v1';
export const MAX_INDEXED_CONVERSATIONS = 50;
export const MAX_SEARCH_RESULTS = 12;
const MAX_PREVIEW_CHARS = 140;
const MAX_TITLE_CHARS = 80;
const MAX_SEARCH_SNIPPET = 160;
const MAX_CORPUS_ENTRIES = 40;

export type ShisoConversationSource = 'global' | 'recipe' | 'create' | 'named';

export interface ShisoConversationMeta {
  readonly key: string;
  readonly title: string;
  readonly source: ShisoConversationSource;
  readonly recipeIdentity: string | null;
  readonly updatedAt: string;
  readonly preview: string;
}

export interface ShisoConversationIndex {
  readonly version: 1;
  readonly conversations: readonly ShisoConversationMeta[];
  readonly indexedAt: string;
}

export interface ShisoConversationCorpusEntry {
  readonly meta: ShisoConversationMeta;
  readonly texts: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bounded(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Placeholder titles that should be replaced once the subject is known. */
function isGenericConversationTitle(title: string): boolean {
  return /^(?:new conversation|general conversation|recipe conversation|recipe creation|conversation)$/i.test(title.trim());
}

/** A bounded, human subject derived from the first user-authored message. */
function derivedConversationTitle(firstUser: string): string {
  const cleaned = redact(firstUser)
    .replace(/^shiso[,:\s]+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length === 0) return '';
  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0] ?? cleaned;
  return firstSentence.slice(0, MAX_TITLE_CHARS).trim();
}

/** Removes obvious credential shapes from derived preview/snippet text. */
function redact(text: string): string {
  return text
    .replace(/\b(?:sk|gho|ghu|ghs|ghr)-[A-Za-z0-9_-]{8,}/gi, '[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:api[_-]?key|token)\s*[:=]\s*\S+/gi, '[redacted]')
    .trim();
}

export function conversationSource(key: string): ShisoConversationSource {
  if (key === 'global') return 'global';
  if (key === 'create' || key.startsWith('create:')) return 'create';
  if (key.startsWith('recipe:')) return 'recipe';
  if (key.startsWith('global:')) return 'named';
  return 'named';
}

/**
 * Returns the recipe identity encoded in a recipe conversation key.
 * Instance keys use `::` after the stable recipe context, so deleting one
 * instance never makes that context key permanently unusable.
 */
export function conversationRecipeIdentity(key: string): string | null {
  if (!key.startsWith('recipe:')) return null;
  const identity = key.slice('recipe:'.length).split('::', 1)[0]?.trim() ?? '';
  return identity.length > 0 ? identity : null;
}

export function decodeConversationStorageKey(storageKey: string): string | null {
  const prefix = `${SHISO_CONVERSATION_STORAGE_PREFIX}:`;
  if (!storageKey.startsWith(prefix)) return null;
  try {
    return decodeURIComponent(storageKey.slice(prefix.length));
  } catch {
    return null;
  }
}

/** Read-only discovery of legacy keys. Never reads or mutates their values. */
export async function discoverConversationKeys(settings: SettingsAdapter): Promise<string[]> {
  const withKeys = settings as SettingsAdapter & { keys?: () => string[] };
  if (typeof withKeys.keys !== 'function') return [];
  let keys: string[];
  try {
    keys = withKeys.keys();
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const storageKey of keys) {
    if (typeof storageKey !== 'string') continue;
    const decoded = decodeConversationStorageKey(storageKey);
    if (decoded !== null && !out.includes(decoded)) out.push(decoded);
  }
  return out;
}

function readStoredIndex(raw: unknown): Map<string, ShisoConversationMeta> {
  const map = new Map<string, ShisoConversationMeta>();
  if (!isRecord(raw) || raw['version'] !== 1 || !Array.isArray(raw['conversations'])) return map;
  for (const item of raw['conversations']) {
    if (!isRecord(item) || typeof item['key'] !== 'string' || item['key'].length === 0) continue;
    map.set(item['key'], Object.freeze({
      key: item['key'],
      title: bounded(item['title'], MAX_TITLE_CHARS) || 'Conversation',
      source: conversationSource(item['key']),
      recipeIdentity: typeof item['recipeIdentity'] === 'string' ? item['recipeIdentity'].slice(0, 160) : null,
      updatedAt: bounded(item['updatedAt'], 40),
      preview: bounded(item['preview'], MAX_PREVIEW_CHARS),
    }));
  }
  return map;
}

interface IndexReadResult {
  readonly ok: boolean;
  readonly rows: Map<string, ShisoConversationMeta>;
  readonly error?: unknown;
}

/**
 * Distinguishes a successful read that confirms absence from a read that could
 * not be performed. A rejected read is never interpreted as an empty index.
 */
async function readConversationIndex(settings: SettingsAdapter): Promise<IndexReadResult> {
  try {
    const raw = await settings.get<unknown>(SHISO_CONVERSATION_INDEX_KEY);
    return { ok: true, rows: readStoredIndex(raw) };
  } catch (error) {
    return { ok: false, rows: new Map(), error };
  }
}

interface IndexPublicationWaiter {
  readonly revision: number;
  readonly resolve: (index: ShisoConversationIndex) => void;
}

interface IndexPublication {
  readonly index: ShisoConversationIndex | null;
  readonly mutate?: (current: ShisoConversationIndex) => ShisoConversationIndex;
  readonly revision: number;
  readonly kind: 'refresh' | 'mutation';
  readonly mutationBase: number;
  readonly deletionBase: number;
}

const EMPTY_INDEX: ShisoConversationIndex = Object.freeze({
  version: 1,
  conversations: Object.freeze([]),
  indexedAt: '',
});

interface IndexAuthorityState {
  /** Monotonic metadata mutation revision (create/rename/delete). */
  mutationRevision: number;
  /** Monotonic requested publication revision. */
  publicationRevision: number;
  writerActive: boolean;
  pending: IndexPublication[];
  latestIndex: ShisoConversationIndex | null;
  /** Newest semantic create/rename publication, merged into later refreshes. */
  latestMutationIndex: ShisoConversationIndex | null;
  waiters: IndexPublicationWaiter[];
}

// Metadata publication shares the supported backing-store scope with the
// transcript authority. Separate BrowserSettingsAdapter wrappers over one
// localStorage therefore serialize index writes and share deletion revisions.
let indexScopes = new WeakMap<object, IndexAuthorityState>();

function indexStateFor(settings: SettingsAdapter): IndexAuthorityState {
  const scope = shisoConversationScope(settings);
  let state = indexScopes.get(scope);
  if (!state) {
    state = {
      mutationRevision: 0,
      publicationRevision: 0,
      writerActive: false,
      pending: [],
      latestIndex: null,
      latestMutationIndex: null,
      waiters: [],
    };
    indexScopes.set(scope, state);
  }
  return state;
}

/**
 * TEST-ONLY isolation hook paired with resetShisoConversationPersistenceForTests.
 */
export function resetShisoConversationIndexForTests(): void {
  indexScopes = new WeakMap<object, IndexAuthorityState>();
}

function beginIndexMutation(settings: SettingsAdapter): number {
  const state = indexStateFor(settings);
  state.mutationRevision += 1;
  return state.mutationRevision;
}

function settleIndexWaitersUpTo(
  state: IndexAuthorityState,
  revision: number,
  index: ShisoConversationIndex,
): void {
  if (state.waiters.length === 0) return;
  const remaining: IndexPublicationWaiter[] = [];
  for (const waiter of state.waiters) {
    if (waiter.revision <= revision) waiter.resolve(index);
    else remaining.push(waiter);
  }
  state.waiters = remaining;
}

function filterDeletedRows(settings: SettingsAdapter, index: ShisoConversationIndex): ShisoConversationIndex {
  const conversations = index.conversations.filter((meta) => !isShisoConversationDeleted(settings, meta.key));
  if (conversations.length === index.conversations.length) return index;
  return Object.freeze({
    ...index,
    conversations: Object.freeze(conversations),
  });
}

/**
 * A refresh may start after a create/rename mutation revision bump but before
 * that mutation is physically written. It must not publish a row set that loses
 * the newer semantic metadata. Merge the newest mutation rows (title/create)
 * over the refresh, keeping fresher transcript-derived previews where present.
 */
function mergeMutationMetadata(
  settings: SettingsAdapter,
  refresh: ShisoConversationIndex,
  mutation: ShisoConversationIndex | null,
): ShisoConversationIndex {
  const filtered = filterDeletedRows(settings, refresh);
  if (mutation === null) return filtered;
  const rows = new Map<string, ShisoConversationMeta>();
  for (const meta of filtered.conversations) rows.set(meta.key, meta);
  for (const meta of mutation.conversations) {
    if (isShisoConversationDeleted(settings, meta.key)) continue;
    const existing = rows.get(meta.key);
    rows.set(meta.key, existing === undefined
      ? meta
      : Object.freeze({
          ...existing,
          // A create-time placeholder must not pin the title forever. Keep the
          // transcript-derived/refresh title once the subject is known; a real
          // rename is non-generic and still wins.
          title: isGenericConversationTitle(meta.title) ? existing.title : meta.title,
        }));
  }
  const conversations = [...rows.values()]
    .filter((meta) => !isShisoConversationDeleted(settings, meta.key))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_INDEXED_CONVERSATIONS);
  return Object.freeze({
    ...filtered,
    conversations: Object.freeze(conversations),
  });
}

function storedIndexSnapshot(raw: unknown): ShisoConversationIndex {
  const rows = readStoredIndex(raw);
  return Object.freeze({
    version: 1,
    conversations: Object.freeze([...rows.values()]),
    indexedAt: '',
  });
}

function startIndexWriter(settings: SettingsAdapter, state: IndexAuthorityState): void {
  if (state.writerActive || state.pending.length === 0) return;
  state.writerActive = true;
  const loop = (async () => {
    try {
      while (state.pending.length > 0) {
        const publication = state.pending.shift()!;
        const currentDeletion = shisoConversationDeletionRevision(settings);
        const stale = publication.kind === 'refresh'
          && (publication.mutationBase !== state.mutationRevision
            || publication.deletionBase !== currentDeletion);
        if (stale) {
          // A deletion/rename/create superseded this refresh. Never publish the
          // old snapshot, even if it was collected before the mutation.
          settleIndexWaitersUpTo(
            state,
            publication.revision,
            mergeMutationMetadata(settings, state.latestIndex ?? publication.index, state.latestMutationIndex),
          );
          continue;
        }
        let next: ShisoConversationIndex;
        if (publication.kind === 'mutation') {
          // Apply the mutation to the latest authoritative rows at its ordered
          // boundary. Concurrent renames/creates therefore compose instead of
          // replacing one another with snapshots built from the same old index.
          const base = state.latestIndex
            ?? storedIndexSnapshot(await settings.get<unknown>(SHISO_CONVERSATION_INDEX_KEY).catch(() => undefined));
          const candidate = publication.mutate ? publication.mutate(base) : base;
          next = filterDeletedRows(settings, candidate);
          state.latestMutationIndex = next;
        } else {
          next = mergeMutationMetadata(
            settings,
            publication.index ?? state.latestIndex ?? EMPTY_INDEX,
            state.latestMutationIndex,
          );
        }
        // The logical index advances even if the physical write rejects; a
        // later ordered mutation/refresh composes on the latest intent.
        state.latestIndex = next;
        try {
          await settings.set(SHISO_CONVERSATION_INDEX_KEY, next);
        } catch {
          // Metadata remains best-effort. The immutable index object is still
          // returned to the caller; it is not represented as durable metadata.
        }
        settleIndexWaitersUpTo(
          state,
          publication.revision,
          mergeMutationMetadata(settings, state.latestIndex ?? next, state.latestMutationIndex),
        );
      }
    } finally {
      state.writerActive = false;
      if (state.pending.length > 0) startIndexWriter(settings, state);
    }
  })();
  void loop.catch(() => undefined);
}

async function publishIndex(
  settings: SettingsAdapter,
  index: ShisoConversationIndex,
  mutationBase: number,
  deletionBase: number,
): Promise<ShisoConversationIndex> {
  const state = indexStateFor(settings);
  const currentDeletion = shisoConversationDeletionRevision(settings);
  if (mutationBase !== state.mutationRevision || deletionBase !== currentDeletion) {
    // The refresh was superseded while it was reading. Return the newest
    // authoritative index instead of publishing a stale row set.
    return mergeMutationMetadata(settings, state.latestIndex ?? index, state.latestMutationIndex);
  }
  const revision = state.publicationRevision + 1;
  state.publicationRevision = revision;
  const publication: IndexPublication = {
    index: mergeMutationMetadata(settings, index, state.latestMutationIndex),
    revision,
    kind: 'refresh',
    mutationBase,
    deletionBase,
  };
  const last = state.pending[state.pending.length - 1];
  if (last !== undefined && last.kind === 'refresh') state.pending[state.pending.length - 1] = publication;
  else state.pending.push(publication);
  const settled = new Promise<ShisoConversationIndex>((resolve) => {
    state.waiters.push({ revision, resolve });
  });
  startIndexWriter(settings, state);
  return settled;
}

/**
 * Stages a semantic metadata mutation. The writer applies `mutate` to the
 * latest authoritative rows at execution time, so concurrent legitimate
 * mutations compose rather than replacing each other with stale snapshots.
 */
async function publishMutation(
  settings: SettingsAdapter,
  mutate: (current: ShisoConversationIndex) => ShisoConversationIndex,
): Promise<ShisoConversationIndex> {
  const state = indexStateFor(settings);
  const revision = state.publicationRevision + 1;
  state.publicationRevision = revision;
  state.pending.push({
    index: null,
    mutate,
    revision,
    kind: 'mutation',
    mutationBase: state.mutationRevision,
    deletionBase: shisoConversationDeletionRevision(settings),
  });
  const settled = new Promise<ShisoConversationIndex>((resolve) => {
    state.waiters.push({ revision, resolve });
  });
  startIndexWriter(settings, state);
  return settled;
}

/**
 * Builds (or refreshes) the metadata index. Existing titles are preserved so a
 * rename survives reindexing. Transcripts are only READ through the existing
 * bounded loader; this function never calls saveShisoConversation.
 */
export async function buildConversationIndex(settings: SettingsAdapter): Promise<ShisoConversationIndex> {
  const state = indexStateFor(settings);
  const mutationBase = state.mutationRevision;
  const deletionBase = shisoConversationDeletionRevision(settings);
  const existing = readStoredIndex(await settings.get<unknown>(SHISO_CONVERSATION_INDEX_KEY).catch(() => undefined));
  const discovered = await discoverConversationKeys(settings);
  const keys = [...new Set([...existing.keys(), ...discovered])].slice(0, MAX_INDEXED_CONVERSATIONS * 2);
  const conversations: ShisoConversationMeta[] = [];
  for (const key of keys) {
    const stored = await loadShisoConversation(settings, key);
    if (stored === null) continue;
    const firstUser = stored.entries.find((entry) => entry.role === 'user')?.text
      ?? stored.messages.find((message) => message.role === 'user')?.text
      ?? '';
    const previous = existing.get(key);
    const source = conversationSource(key);
    const fallbackTitle = source === 'global' ? 'General conversation'
      : source === 'create' ? 'Recipe creation'
      : source === 'recipe' ? bounded(conversationRecipeIdentity(key), MAX_TITLE_CHARS) || 'Recipe conversation'
      : 'New conversation';
    const previousTitle = previous?.title ?? '';
    const shouldDeriveTitle = previousTitle.length === 0 || isGenericConversationTitle(previousTitle);
    const derivedTitle = shouldDeriveTitle ? derivedConversationTitle(firstUser) : '';
    conversations.push(Object.freeze({
      key,
      title: shouldDeriveTitle && derivedTitle.length > 0
        ? derivedTitle
        : previousTitle || fallbackTitle,
      source,
      recipeIdentity: conversationRecipeIdentity(key),
      updatedAt: stored.updatedAt || previous?.updatedAt || '',
      preview: redact(firstUser).slice(0, MAX_PREVIEW_CHARS),
    }));
  }
  conversations.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const index: ShisoConversationIndex = Object.freeze({
    version: 1,
    conversations: Object.freeze(conversations.slice(0, MAX_INDEXED_CONVERSATIONS)),
    indexedAt: new Date().toISOString(),
  });
  return publishIndex(settings, index, mutationBase, deletionBase);
}

export function defaultNewConversationKey(contextKey = 'global'): string {
  const random = Math.random().toString(36).slice(2, 10);
  if (contextKey === 'create') return `create:${Date.now().toString(36)}-${random}`;
  if (contextKey.startsWith('recipe:')) {
    return `${contextKey}::${Date.now().toString(36)}-${random}`;
  }
  return `global:${Date.now().toString(36)}-${random}`;
}

/** Adds a named conversation record. No transcript is created or rewritten. */
export async function createConversationRecord(settings: SettingsAdapter, contextKey = 'global'): Promise<{ index: ShisoConversationIndex; key: string }> {
  // A new record is a metadata mutation. Any refresh that began earlier must
  // not publish a row set without it.
  beginIndexMutation(settings);
  const key = defaultNewConversationKey(contextKey);
  const source = conversationSource(key);
  const index = await buildConversationIndex(settings);
  const meta: ShisoConversationMeta = Object.freeze({
    key,
    title: source === 'create' ? 'Recipe creation' : source === 'recipe' ? 'Recipe conversation' : 'New conversation',
    source,
    recipeIdentity: conversationRecipeIdentity(key),
    updatedAt: new Date().toISOString(),
    preview: '',
  });
  void index;
  const published = await publishMutation(settings, (current) => Object.freeze({
    version: 1,
    conversations: Object.freeze([
      meta,
      ...current.conversations.filter((entry) => entry.key !== meta.key),
    ].slice(0, MAX_INDEXED_CONVERSATIONS)),
    indexedAt: new Date().toISOString(),
  }));
  return { index: published, key };
}

export async function renameConversation(settings: SettingsAdapter, key: string, rawTitle: string): Promise<ShisoConversationIndex> {
  beginIndexMutation(settings);
  const title = bounded(rawTitle, MAX_TITLE_CHARS) || 'Conversation';
  const index = await buildConversationIndex(settings);
  void index;
  return publishMutation(settings, (current) => Object.freeze({
    version: 1,
    conversations: Object.freeze(current.conversations.map((meta) => meta.key === key ? Object.freeze({ ...meta, title }) : meta)),
    indexedAt: new Date().toISOString(),
  }));
}

export interface ShisoConversationDeletionResult {
  readonly ok: boolean;
  readonly index: ShisoConversationIndex;
  readonly transcriptRemoved: boolean;
  readonly metadataRemoved: boolean;
  readonly failure?: 'transcript_removal_failed' | 'metadata_removal_failed';
  readonly error?: unknown;
}

/**
 * Deletes the transcript and its metadata, returning the ACTUAL physical
 * outcome. A rejected transcript removal is never reported as successful
 * deletion; the transcript remains readable and the operation can be retried.
 */
export async function deleteConversationWithOutcome(
  settings: SettingsAdapter,
  key: string,
): Promise<ShisoConversationDeletionResult> {
  // Invalidate every in-flight refresh BEFORE removing the transcript. A
  // refresh that already collected the row must not publish it back.
  beginIndexMutation(settings);
  const removal = await clearShisoConversation(settings, key);
  if (!removal.ok) {
    // Restore the history row from the still-present transcript bytes.
    const index = await buildConversationIndex(settings);
    return Object.freeze({
      ok: false,
      index,
      transcriptRemoved: false,
      metadataRemoved: false,
      failure: 'transcript_removal_failed' as const,
      ...(removal.error !== undefined ? { error: removal.error } : {}),
    });
  }
  await buildConversationIndex(settings);
  const published = await publishMutation(settings, (current) => Object.freeze({
    version: 1,
    conversations: Object.freeze(current.conversations.filter((meta) => meta.key !== key)),
    indexedAt: new Date().toISOString(),
  }));
  const read = await readConversationIndex(settings);
  const metadataRemoved = read.ok && !read.rows.has(key);
  return Object.freeze({
    ok: metadataRemoved,
    index: published,
    transcriptRemoved: true,
    metadataRemoved,
    ...(metadataRemoved ? {} : {
      failure: 'metadata_removal_failed' as const,
      ...(read.ok ? {} : { error: read.error }),
    }),
  });
}

export interface ShisoConversationCleanupResult {
  readonly ok: boolean;
  readonly index: ShisoConversationIndex;
  readonly metadataRemoved: boolean;
  readonly failure?: 'metadata_removal_failed';
  readonly error?: unknown;
}

/**
 * Retries ONLY the residual history-row cleanup for a key whose transcript was
 * already physically removed. It never touches the transcript, the active
 * pointer, or the newly selected conversation.
 */
export async function retryConversationMetadataCleanup(
  settings: SettingsAdapter,
  key: string,
): Promise<ShisoConversationCleanupResult> {
  beginIndexMutation(settings);
  await buildConversationIndex(settings);
  const published = await publishMutation(settings, (current) => Object.freeze({
    version: 1,
    conversations: Object.freeze(current.conversations.filter((meta) => meta.key !== key)),
    indexedAt: new Date().toISOString(),
  }));
  const read = await readConversationIndex(settings);
  const metadataRemoved = read.ok && !read.rows.has(key);
  return Object.freeze({
    ok: metadataRemoved,
    index: published,
    metadataRemoved,
    ...(metadataRemoved ? {} : {
      failure: 'metadata_removal_failed' as const,
      ...(read.ok ? {} : { error: read.error }),
    }),
  });
}

/** Backwards-compatible index-only deletion wrapper. */
export async function deleteConversation(settings: SettingsAdapter, key: string): Promise<ShisoConversationIndex> {
  const result = await deleteConversationWithOutcome(settings, key);
  return result.index;
}

/** Builds a bounded search corpus once; searching itself is pure and offline. */
export async function buildConversationCorpus(settings: SettingsAdapter, index: ShisoConversationIndex): Promise<readonly ShisoConversationCorpusEntry[]> {
  const entries: ShisoConversationCorpusEntry[] = [];
  for (const meta of index.conversations.slice(0, MAX_INDEXED_CONVERSATIONS)) {
    const stored = await loadShisoConversation(settings, meta.key);
    if (stored === null) continue;
    const texts = stored.entries
      .filter((entry) => entry.role === 'user' || entry.role === 'assistant')
      .slice(-MAX_CORPUS_ENTRIES)
      .map((entry) => entry.text);
    entries.push(Object.freeze({ meta, texts: Object.freeze(texts) }));
  }
  return entries;
}

export interface ShisoConversationSearchResult {
  readonly key: string;
  readonly title: string;
  readonly snippet: string;
  readonly matchedIn: 'title' | 'message';
}

export function searchConversations(
  corpus: readonly ShisoConversationCorpusEntry[],
  rawQuery: string,
  limit = MAX_SEARCH_RESULTS,
): readonly ShisoConversationSearchResult[] {
  const query = rawQuery.trim().toLowerCase();
  if (query.length === 0) return [];
  const results: ShisoConversationSearchResult[] = [];
  for (const entry of corpus) {
    if (entry.meta.title.toLowerCase().includes(query)) {
      results.push({ key: entry.meta.key, title: entry.meta.title, snippet: entry.meta.preview, matchedIn: 'title' });
      if (results.length >= limit) break;
      continue;
    }
    for (const text of entry.texts) {
      const at = text.toLowerCase().indexOf(query);
      if (at < 0) continue;
      const start = Math.max(0, at - 40);
      results.push({
        key: entry.meta.key,
        title: entry.meta.title,
        snippet: redact(text.slice(start, start + MAX_SEARCH_SNIPPET)),
        matchedIn: 'message',
      });
      break;
    }
    if (results.length >= limit) break;
  }
  return results;
}
