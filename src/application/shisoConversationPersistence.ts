/**
 * SHISO-C1 — local-first conversation persistence.
 *
 * The conversation is stored through the application's existing SettingsAdapter
 * (localStorage in the standalone/desktop shell). It is device-local, bounded,
 * and NEVER contains provider credentials, session tokens, save authorizations,
 * or reusable capabilities. Proposals are deliberately not persisted: an old
 * proposal must never become actionable merely because a transcript was
 * restored.
 *
 * AUTHORITY MODEL
 *
 * This module is the single owner of transcript durability for a supported
 * backing store + conversation key. State is scoped to the backing store, so
 * separate adapter wrappers over the same localStorage share ownership,
 * revision, deletion and ordering.
 *
 * - A mounted surface holds a non-revivable owner identity. Loading a
 *   conversation transfers ownership to the newest owner. An older owner may
 *   still read the newest transcript, but its saves/flushes are rejected.
 * - The newest authorized snapshot is staged synchronously and is what later
 *   loads observe, even while an adapter write is in flight.
 * - Synchronous adapters (localStorage) write immediately, preserving the B1
 *   immediate-remount durability fix.
 * - Asynchronous adapters are written through ONE ordered writer. Physical
 *   writes never overlap for a conversation, so a stale older write cannot
 *   land after a newer successful one.
 * - A failed write is NOT reported as durable. Callers receive a result; the
 *   staged snapshot remains readable in-session and a later valid attempt may
 *   persist it.
 * - Deleted keys are tombstoned for the scope lifetime. An in-flight write is
 *   allowed to settle before removal, and every later save/flush is rejected.
 * - A delayed read revalidates the scope after it resumes: a newer staged
 *   snapshot wins, and a deleted transcript is never returned.
 */

import type { SettingsAdapter } from './adapters/SettingsAdapter';
import {
  SHISO_LIMITS,
  isShisoToolName,
  type ShisoCollectedFinding,
  type ShisoConversationMessage,
} from '../core/shiso/protocol';
import {
  createShisoConversationOwner,
  noteShisoConversationDeletion,
  shisoConversationScope,
  type ShisoConversationOwner,
} from './shisoConversationScope';

export { createShisoConversationOwner, type ShisoConversationOwner } from './shisoConversationScope';

export const SHISO_CONVERSATION_STORAGE_VERSION = 1 as const;
export const SHISO_CONVERSATION_STORAGE_PREFIX = 'tkc_shiso_conversation_v1';
export const SHISO_ACTIVE_CONVERSATION_KEY = 'tkc_shiso_active_conversation_v1';
export const MAX_STORED_TRANSCRIPT_ENTRIES = 120;
export const MAX_STORED_CONVERSATION_BYTES = 256 * 1024;

export interface ShisoStoredTranscriptEntry {
  readonly key: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly tools: readonly string[];
}

export interface ShisoStoredConversation {
  readonly version: typeof SHISO_CONVERSATION_STORAGE_VERSION;
  readonly conversationKey: string;
  readonly messages: readonly ShisoConversationMessage[];
  readonly entries: readonly ShisoStoredTranscriptEntry[];
  readonly findings: readonly ShisoCollectedFinding[];
  readonly nextSeq: number;
  readonly updatedAt: string;
}

export interface ShisoConversationSaveInput {
  readonly messages: readonly ShisoConversationMessage[];
  readonly entries: readonly ShisoStoredTranscriptEntry[];
  readonly findings: readonly ShisoCollectedFinding[];
  readonly nextSeq: number;
}

export type ShisoConversationPersistenceFailure = 'deleted' | 'stale_owner' | 'write_failed';

export interface ShisoConversationPersistenceResult {
  readonly ok: boolean;
  readonly durable: boolean;
  readonly revision: number;
  readonly failure?: ShisoConversationPersistenceFailure;
  readonly error?: unknown;
}

export interface ShisoConversationRemovalResult {
  readonly ok: boolean;
  readonly removed: boolean;
  readonly error?: unknown;
}

interface PersistenceWaiter {
  readonly revision: number;
  readonly resolve: (result: ShisoConversationPersistenceResult) => void;
}

interface ConversationPersistenceState {
  /** Newest authorized snapshot, readable without waiting for I/O. */
  latest: ShisoStoredConversation | null;
  /** Monotonic revision of the newest submitted snapshot. */
  latestRevision: number;
  /** Highest revision whose physical write succeeded. */
  durableRevision: number;
  /** Newest owner authorized to publish this conversation. */
  owner: ShisoConversationOwner | null;
  ownerSequence: number;
  tombstoned: boolean;
  /** A physical deletion has completed successfully for this key. */
  deletionCompleted: boolean;
  /** Deletion attempts currently in flight for this key. */
  pendingDeletions: number;
  writerActive: boolean;
  waiters: PersistenceWaiter[];
  readonly pendingWrites: Set<Promise<void>>;
  lastError: unknown;
}

// State is scoped to the supported backing store, not the adapter wrapper.
let persistenceScopes = new WeakMap<object, Map<string, ConversationPersistenceState>>();

function stateFor(settings: SettingsAdapter, conversationKey: string): ConversationPersistenceState {
  const scope = shisoConversationScope(settings);
  let states = persistenceScopes.get(scope);
  if (!states) {
    states = new Map<string, ConversationPersistenceState>();
    persistenceScopes.set(scope, states);
  }
  let state = states.get(conversationKey);
  if (!state) {
    state = {
      latest: null,
      latestRevision: 0,
      durableRevision: 0,
      owner: null,
      ownerSequence: 0,
      tombstoned: false,
      deletionCompleted: false,
      pendingDeletions: 0,
      writerActive: false,
      waiters: [],
      pendingWrites: new Set<Promise<void>>(),
      lastError: null,
    };
    states.set(conversationKey, state);
  }
  return state;
}

/**
 * TEST-ONLY isolation hook. Production authority state is intentionally scoped
 * to the backing store and outlives adapter wrappers. Tests that clear a shared
 * jsdom localStorage between cases must also clear this in-memory scope.
 */
export function resetShisoConversationPersistenceForTests(): void {
  persistenceScopes = new WeakMap<object, Map<string, ConversationPersistenceState>>();
}

/** True when this supported backing store has deleted the conversation key. */
export function isShisoConversationDeleted(settings: SettingsAdapter, conversationKey: string): boolean {
  return stateFor(settings, conversationKey).tombstoned;
}

function resultSuccess(revision: number): ShisoConversationPersistenceResult {
  return Object.freeze({ ok: true, durable: true, revision });
}

function resultFailure(
  revision: number,
  failure: ShisoConversationPersistenceFailure,
  error?: unknown,
): ShisoConversationPersistenceResult {
  return Object.freeze({
    ok: false,
    durable: false,
    revision,
    failure,
    ...(error !== undefined ? { error } : {}),
  });
}

function settleWaitersUpTo(
  state: ConversationPersistenceState,
  revision: number,
  ok: boolean,
  failure: ShisoConversationPersistenceFailure = 'write_failed',
  error?: unknown,
): void {
  if (state.waiters.length === 0) return;
  const remaining: PersistenceWaiter[] = [];
  for (const waiter of state.waiters) {
    if (waiter.revision <= revision) {
      waiter.resolve(ok ? resultSuccess(waiter.revision) : resultFailure(waiter.revision, failure, error));
    } else {
      remaining.push(waiter);
    }
  }
  state.waiters = remaining;
}

function failWaitersAtRevision(
  state: ConversationPersistenceState,
  revision: number,
  failure: ShisoConversationPersistenceFailure,
  error?: unknown,
): void {
  if (state.waiters.length === 0) return;
  const remaining: PersistenceWaiter[] = [];
  for (const waiter of state.waiters) {
    if (waiter.revision === revision) waiter.resolve(resultFailure(waiter.revision, failure, error));
    else remaining.push(waiter);
  }
  state.waiters = remaining;
}

function failAllWaiters(
  state: ConversationPersistenceState,
  failure: ShisoConversationPersistenceFailure,
  error?: unknown,
): void {
  const waiters = state.waiters.slice();
  state.waiters.length = 0;
  for (const waiter of waiters) waiter.resolve(resultFailure(waiter.revision, failure, error));
}

function claimOwner(state: ConversationPersistenceState, owner: ShisoConversationOwner | undefined): void {
  if (owner === undefined || state.tombstoned) return;
  if (owner.sequence < state.ownerSequence) return;
  if (owner.sequence === state.ownerSequence && state.owner !== null && state.owner.id !== owner.id) return;
  state.owner = owner;
  state.ownerSequence = owner.sequence;
}

function authorizeOwner(
  state: ConversationPersistenceState,
  owner: ShisoConversationOwner | undefined,
): ShisoConversationPersistenceFailure | null {
  if (state.tombstoned) return 'deleted';
  if (owner === undefined) {
    // Legacy/direct callers with no explicit owner may write only while no
    // mounted owner has claimed the conversation. This prevents an obsolete
    // ownerless teardown path from publishing over a live replacement.
    return state.owner === null ? null : 'stale_owner';
  }
  if (owner.sequence < state.ownerSequence) return 'stale_owner';
  if (owner.sequence === state.ownerSequence && state.owner !== null && state.owner.id !== owner.id) {
    return 'stale_owner';
  }
  state.owner = owner;
  state.ownerSequence = owner.sequence;
  return null;
}

/**
 * One ordered writer for genuinely asynchronous adapters. The physical set is
 * invoked immediately on the first iteration (before the function yields), but
 * a newer revision waits for the current physical write to settle. This
 * prevents overlapping writes and stale final bytes.
 */
function startAsynchronousWriter(
  settings: SettingsAdapter,
  conversationKey: string,
  state: ConversationPersistenceState,
): void {
  if (state.writerActive || state.tombstoned || state.latest === null) return;
  if (state.durableRevision >= state.latestRevision) return;
  state.writerActive = true;
  let failedRevision = 0;
  const loop = (async () => {
    try {
      while (
        !state.tombstoned
        && state.latest !== null
        && state.durableRevision < state.latestRevision
        && failedRevision < state.latestRevision
      ) {
        const revision = state.latestRevision;
        const snapshot = state.latest;
        let error: unknown = null;
        try {
          const write = settings.set(shisoConversationStorageKey(conversationKey), snapshot);
          state.pendingWrites.add(write);
          try {
            await write;
          } finally {
            state.pendingWrites.delete(write);
          }
        } catch (caught) {
          error = caught;
        }
        if (state.tombstoned) break;
        if (error === null) {
          state.durableRevision = Math.max(state.durableRevision, revision);
          state.lastError = null;
          settleWaitersUpTo(state, revision, true);
        } else {
          state.lastError = error;
          failedRevision = revision;
          settleWaitersUpTo(state, revision, false, 'write_failed', error);
        }
      }
    } finally {
      state.writerActive = false;
      if (!state.tombstoned && state.latestRevision > failedRevision && state.durableRevision < state.latestRevision) {
        // A newer explicit submission arrived during the failed attempt; give
        // that newer snapshot its own attempt instead of leaving its waiter
        // unresolved.
        startAsynchronousWriter(settings, conversationKey, state);
      } else if (!state.tombstoned && state.waiters.length > 0) {
        failAllWaiters(state, 'write_failed', state.lastError);
      }
    }
  })();
  void loop.catch(() => undefined);
}

/**
 * Synchronous adapters (localStorage) perform the physical write immediately
 * on every submission, including teardown flushes. Physical writes are ordered
 * by call order; promises settle later but can never reorder the bytes.
 */
function startSynchronousWriter(
  settings: SettingsAdapter,
  conversationKey: string,
  state: ConversationPersistenceState,
): void {
  if (state.tombstoned || state.latest === null || state.durableRevision >= state.latestRevision) return;
  const revision = state.latestRevision;
  const snapshot = state.latest;
  let write: Promise<void>;
  try {
    write = settings.set(shisoConversationStorageKey(conversationKey), snapshot);
  } catch (error) {
    state.lastError = error;
    failWaitersAtRevision(state, revision, 'write_failed', error);
    return;
  }
  state.pendingWrites.add(write);
  void write.then(() => {
    if (state.tombstoned) return;
    state.durableRevision = Math.max(state.durableRevision, revision);
    state.lastError = null;
    settleWaitersUpTo(state, revision, true);
  }, (error: unknown) => {
    if (state.tombstoned) return;
    state.lastError = error;
    failWaitersAtRevision(state, revision, 'write_failed', error);
  }).finally(() => {
    state.pendingWrites.delete(write);
  });
}

function startWriter(
  settings: SettingsAdapter,
  conversationKey: string,
  state: ConversationPersistenceState,
): void {
  if (settings.synchronousWrites === true) {
    startSynchronousWriter(settings, conversationKey, state);
    return;
  }
  startAsynchronousWriter(settings, conversationKey, state);
}

function stageSnapshot(
  state: ConversationPersistenceState,
  snapshot: ShisoStoredConversation,
): number {
  const revision = state.latestRevision + 1;
  state.latestRevision = revision;
  state.latest = snapshot;
  return revision;
}

function waitForRevision(state: ConversationPersistenceState, revision: number): Promise<ShisoConversationPersistenceResult> {
  return new Promise<ShisoConversationPersistenceResult>((resolve) => {
    state.waiters.push({ revision, resolve });
  });
}

export function shisoConversationStorageKey(conversationKey: string): string {
  return `${SHISO_CONVERSATION_STORAGE_PREFIX}:${encodeURIComponent(conversationKey)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, max);
}

function readMessages(raw: unknown): ShisoConversationMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: ShisoConversationMessage[] = [];
  for (const entry of raw.slice(-SHISO_LIMITS.maxStoredMessages)) {
    if (!isRecord(entry)) continue;
    const role = entry['role'];
    if (role !== 'user' && role !== 'assistant') continue;
    const text = boundedText(entry['text'], role === 'user' ? SHISO_LIMITS.maxUserMessageChars : SHISO_LIMITS.maxAssistantMessageChars);
    if (text === undefined) continue;
    const proposalCount = typeof entry['proposalCount'] === 'number' && Number.isFinite(entry['proposalCount'])
      ? Math.max(0, Math.min(100, Math.floor(entry['proposalCount'])))
      : undefined;
    out.push({ role, text, ...(proposalCount !== undefined ? { proposalCount } : {}) });
  }
  return out;
}

function readEntries(raw: unknown): ShisoStoredTranscriptEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ShisoStoredTranscriptEntry[] = [];
  for (const entry of raw.slice(-MAX_STORED_TRANSCRIPT_ENTRIES)) {
    if (!isRecord(entry)) continue;
    const role = entry['role'];
    if (role !== 'user' && role !== 'assistant') continue;
    const text = boundedText(entry['text'], role === 'user' ? SHISO_LIMITS.maxUserMessageChars : SHISO_LIMITS.maxAssistantMessageChars);
    if (text === undefined) continue;
    const key = boundedText(entry['key'], 80) ?? `restored-${out.length}`;
    const tools = Array.isArray(entry['tools'])
      ? entry['tools'].slice(0, 12).flatMap((tool) => typeof tool === 'string' && tool.trim().length > 0 ? [tool.trim().slice(0, 120)] : [])
      : [];
    out.push({ key, role, text, tools });
  }
  return out;
}

function readFindings(raw: unknown): ShisoCollectedFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: ShisoCollectedFinding[] = [];
  for (const entry of raw.slice(-12)) {
    if (!isRecord(entry)) continue;
    const tool = entry['tool'];
    if (!isShisoToolName(tool)) continue;
    const summary = boundedText(entry['summary'], 400);
    if (summary === undefined) continue;
    out.push({ tool, ok: entry['ok'] === true, summary });
  }
  return out;
}

/**
 * Loads a bounded stored conversation. Ownership is claimed by the newest
 * caller. After an asynchronous read resumes, the scope is revalidated: a newer
 * staged snapshot wins, and a deleted key never returns its older transcript.
 */
export async function loadShisoConversation(
  settings: SettingsAdapter,
  conversationKey: string,
  owner?: ShisoConversationOwner,
): Promise<ShisoStoredConversation | null> {
  const state = stateFor(settings, conversationKey);
  if (state.tombstoned) return null;
  claimOwner(state, owner);
  if (state.latest !== null) return state.latest;
  try {
    const raw = await settings.get<unknown>(shisoConversationStorageKey(conversationKey));
    // POST-READ REVALIDATION: deletion wins; a newer staged snapshot supersedes
    // the value captured at the start of this read.
    if (state.tombstoned) return null;
    if (state.latest !== null) return state.latest;
    if (!isRecord(raw) || raw['version'] !== SHISO_CONVERSATION_STORAGE_VERSION || raw['conversationKey'] !== conversationKey) {
      return null;
    }
    const messages = readMessages(raw['messages']);
    const entries = readEntries(raw['entries']);
    if (messages.length === 0 && entries.length === 0) return null;
    const storedNextSeq = typeof raw['nextSeq'] === 'number' && Number.isFinite(raw['nextSeq'])
      ? Math.max(0, Math.min(1_000_000, Math.floor(raw['nextSeq'])))
      : 0;
    let keySeq = 0;
    for (const entry of entries) {
      const match = /(\d+)$/.exec(entry.key);
      if (match) keySeq = Math.max(keySeq, Number(match[1]));
    }
    const nextSeq = Math.max(storedNextSeq, keySeq);
    return Object.freeze({
      version: SHISO_CONVERSATION_STORAGE_VERSION,
      conversationKey,
      messages: Object.freeze(messages),
      entries: Object.freeze(entries),
      findings: Object.freeze(readFindings(raw['findings'])),
      nextSeq,
      updatedAt: typeof raw['updatedAt'] === 'string' ? raw['updatedAt'].slice(0, 40) : '',
    });
  } catch {
    return null;
  }
}

function serializedSize(value: ShisoStoredConversation): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** Builds the bounded snapshot, or null when there is nothing permissible to store. */
function buildSnapshot(
  conversationKey: string,
  input: ShisoConversationSaveInput,
): ShisoStoredConversation | null {
  if (input.messages.length === 0 && input.entries.length === 0) return null;
  let messages = input.messages.slice(-SHISO_LIMITS.maxStoredMessages);
  let entries = input.entries.slice(-MAX_STORED_TRANSCRIPT_ENTRIES);
  const findings = input.findings.slice(-12);
  let snapshot: ShisoStoredConversation = Object.freeze({
    version: SHISO_CONVERSATION_STORAGE_VERSION,
    conversationKey,
    messages: Object.freeze([...messages]),
    entries: Object.freeze([...entries]),
    findings: Object.freeze([...findings]),
    nextSeq: Math.max(0, Math.min(1_000_000, Math.floor(input.nextSeq))),
    updatedAt: new Date().toISOString(),
  });
  while (serializedSize(snapshot) > MAX_STORED_CONVERSATION_BYTES && (messages.length > 1 || entries.length > 1)) {
    if (messages.length >= entries.length && messages.length > 1) messages = messages.slice(-Math.max(1, messages.length - 10));
    else if (entries.length > 1) entries = entries.slice(-Math.max(1, entries.length - 10));
    snapshot = Object.freeze({
      ...snapshot,
      messages: Object.freeze([...messages]),
      entries: Object.freeze([...entries]),
    });
  }
  if (serializedSize(snapshot) > MAX_STORED_CONVERSATION_BYTES) return null;
  return snapshot;
}

/**
 * Saves a bounded snapshot under an explicit owner. The snapshot is staged
 * synchronously, the physical write starts immediately for synchronous
 * adapters, and asynchronous writes are ordered. The returned result is
 * truthful about durability; a rejected write is never reported as success.
 */
export async function saveShisoConversation(
  settings: SettingsAdapter,
  conversationKey: string,
  input: ShisoConversationSaveInput,
  owner?: ShisoConversationOwner,
): Promise<ShisoConversationPersistenceResult> {
  const state = stateFor(settings, conversationKey);
  const authorization = authorizeOwner(state, owner);
  if (authorization !== null) return resultFailure(state.durableRevision, authorization);
  const snapshot = buildSnapshot(conversationKey, input);
  if (snapshot === null) return resultSuccess(state.durableRevision);
  const revision = stageSnapshot(state, snapshot);
  const settled = waitForRevision(state, revision);
  startWriter(settings, conversationKey, state);
  return settled;
}

/**
 * Commits the newest snapshot at a conversation switch, surface close or
 * component teardown. For a synchronous adapter the physical write is invoked
 * before this function yields, preserving B1. For an asynchronous adapter the
 * flush is ordered behind any in-flight write and reports its actual result.
 */
export async function flushShisoConversation(
  settings: SettingsAdapter,
  conversationKey: string,
  input: ShisoConversationSaveInput,
  owner?: ShisoConversationOwner,
): Promise<ShisoConversationPersistenceResult> {
  const state = stateFor(settings, conversationKey);
  const authorization = authorizeOwner(state, owner);
  if (authorization !== null) return resultFailure(state.durableRevision, authorization);
  const snapshot = buildSnapshot(conversationKey, input);
  if (snapshot === null) return resultSuccess(state.durableRevision);
  const revision = stageSnapshot(state, snapshot);
  const settled = waitForRevision(state, revision);
  startWriter(settings, conversationKey, state);
  return settled;
}

/**
 * Removes a stored conversation and tombstones the key for the supported
 * backing store. The tombstone is installed synchronously (shared by every
 * adapter wrapper over that store), in-flight writes settle before removal, and
 * every later save/flush is rejected.
 */
export async function clearShisoConversation(
  settings: SettingsAdapter,
  conversationKey: string,
): Promise<ShisoConversationRemovalResult> {
  const state = stateFor(settings, conversationKey);
  // Every overlapping deletion attempt shares one per-key tombstone. A failed
  // older attempt may only roll it back when no newer attempt is pending and no
  // attempt has already completed the physical removal.
  state.tombstoned = true;
  state.latest = null;
  state.latestRevision += 1;
  state.pendingDeletions += 1;
  failAllWaiters(state, 'deleted');
  try {
    await Promise.allSettled([...state.pendingWrites]);
    try {
      await settings.remove(shisoConversationStorageKey(conversationKey));
      const firstSuccess = !state.deletionCompleted;
      state.deletionCompleted = true;
      if (firstSuccess) noteShisoConversationDeletion(settings);
      return Object.freeze({ ok: true, removed: true });
    } catch (error) {
      if (state.deletionCompleted) {
        // Another overlapping attempt physically removed the key. This attempt
        // did not undo the winning deletion.
        return Object.freeze({ ok: true, removed: true });
      }
      if (state.pendingDeletions === 1) {
        // No other attempt remains and none succeeded. Physical removal failed;
        // do not let the in-memory tombstone hide the still-present transcript
        // or permanently block a retry. Owner-sequence protection remains.
        state.tombstoned = false;
        state.latest = null;
        state.latestRevision += 1;
      }
      return Object.freeze({ ok: false, removed: false, error });
    }
  } finally {
    state.pendingDeletions = Math.max(0, state.pendingDeletions - 1);
  }
}
