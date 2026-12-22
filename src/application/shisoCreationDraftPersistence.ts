/**
 * ACI-02C — local-first creation-draft continuity.
 *
 * The unified SHISO conversation can develop an editable recipe draft and then
 * continue into ordinary questions, nutrition or image work. The draft is not a
 * canonical recipe and confers no save authority. This module keeps only the
 * bounded working draft so closing/reopening the conversation, or switching
 * history and returning, cannot silently lose the cook's requested recipe
 * identity and edits.
 *
 * Uses the existing SettingsAdapter (device-local, no cloud, no credentials).
 * A malformed or oversized record is discarded whole; it is never promoted to a
 * canonical recipe or merged into Vault content.
 */

import type { SettingsAdapter } from './adapters/SettingsAdapter';
import {
  normalizeGeneratedRecipeDraft,
  validateGeneratedRecipeDraft,
  type GeneratedRecipeDraft,
  type GeneratedRecipeProvenance,
} from '../schema/generatedRecipe';
import {
  parseStoredImportedRecipeState,
  type ShisoImportedRecipeState,
} from './recipeImport';

export const SHISO_CREATION_DRAFT_STORAGE_VERSION = 1 as const;
export const SHISO_CREATION_DRAFT_STORAGE_PREFIX = 'tkc_shiso_creation_draft_v1';
export const MAX_STORED_CREATION_DRAFT_BYTES = 128 * 1024;

export interface ShisoStoredCreationDraft {
  readonly version: typeof SHISO_CREATION_DRAFT_STORAGE_VERSION;
  readonly conversationKey: string;
  /** Stable, opaque Vault scope. Drafts never cross this boundary. */
  readonly vaultScope: string;
  /** Live lifecycle at write time; used to reject stale delayed writes. */
  readonly lifecycleId: string;
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  readonly taskRequestedDish: string | null;
  readonly imageRequested: boolean;
  readonly title: string;
  readonly description: string;
  readonly servings: string;
  readonly ingredients: string;
  readonly steps: string;
  readonly saveMessage: string | null;
  readonly updatedAt: string;
  /** KCI-01 imported working recipe continuity (optional; validated on load). */
  readonly imported?: ShisoImportedRecipeState;
}

export type ShisoCreationDraftSaveInput = Omit<
  ShisoStoredCreationDraft,
  'version' | 'conversationKey' | 'vaultScope' | 'updatedAt'
> & {
  /** False when the originating lifecycle is no longer current. */
  readonly isLifecycleCurrent?: () => boolean;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function bounded(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function readProvenance(raw: unknown): GeneratedRecipeProvenance | null {
  if (!isRecord(raw) || raw['generated'] !== true) return null;
  const providerId = bounded(raw['providerId'], 80).trim();
  const model = bounded(raw['model'], 160).trim();
  if (providerId.length === 0 || model.length === 0) return null;
  return { generated: true, providerId, model };
}

function readSnapshot(
  raw: unknown,
  conversationKey: string,
  vaultScope: string,
): ShisoStoredCreationDraft | null {
  if (!isRecord(raw)) return null;
  if (raw['version'] !== SHISO_CREATION_DRAFT_STORAGE_VERSION) return null;
  if (raw['conversationKey'] !== conversationKey) return null;
  if (raw['vaultScope'] !== vaultScope) return null;
  const provenance = readProvenance(raw['provenance']);
  if (provenance === null) return null;
  const validation = validateGeneratedRecipeDraft(raw['draft']);
  if (!validation.passed) return null;
  let draft: GeneratedRecipeDraft;
  try {
    draft = normalizeGeneratedRecipeDraft(raw['draft']);
  } catch {
    return null;
  }
  const taskRequestedDish = bounded(raw['taskRequestedDish'], 160).trim();
  let imported: ShisoImportedRecipeState | undefined;
  if (raw['imported'] !== undefined) {
    const restored = parseStoredImportedRecipeState(raw['imported'], draft);
    if (restored === null) return null;
    imported = restored;
  }
  return {
    version: SHISO_CREATION_DRAFT_STORAGE_VERSION,
    conversationKey,
    vaultScope,
    lifecycleId: bounded(raw['lifecycleId'], 300),
    draft,
    provenance,
    taskRequestedDish: taskRequestedDish.length > 0 ? taskRequestedDish : null,
    imageRequested: raw['imageRequested'] === true,
    title: bounded(raw['title'], 200),
    description: bounded(raw['description'], 1000),
    servings: bounded(raw['servings'], 40),
    ingredients: bounded(raw['ingredients'], 20_000),
    steps: bounded(raw['steps'], 30_000),
    saveMessage: bounded(raw['saveMessage'], 1000) || null,
    updatedAt: bounded(raw['updatedAt'], 40),
    ...(imported ? { imported } : {}),
  };
}

function storageKey(conversationKey: string, vaultScope: string): string {
  return `${SHISO_CREATION_DRAFT_STORAGE_PREFIX}:${vaultScope.slice(0, 300)}:${conversationKey.slice(0, 200)}`;
}

/**
 * Per-storage-store, per-key ordered writer.
 *
 * SettingsAdapter permits asynchronous physical writes. A lifecycle predicate
 * checked before an async write starts cannot prevent that older write from
 * committing after a newer snapshot. This queue serializes every save/remove
 * for the same key, so a newer commit always starts only after the prior write
 * has settled. A discard therefore also lands after any older in-flight save,
 * and a load waits for the current queue tail before reading.
 */
type DraftWriteStore = object;
const draftWriteQueues = new WeakMap<DraftWriteStore, Map<string, Promise<void>>>();

function storeIdentity(settings: SettingsAdapter): DraftWriteStore {
  try {
    const scope = settings.storageScope?.();
    if (scope !== null && typeof scope === 'object') return scope;
  } catch {
    // Fall back to the adapter instance.
  }
  return settings;
}

function enqueueDraftWrite(
  settings: SettingsAdapter,
  key: string,
  write: () => Promise<void>,
): Promise<boolean> {
  const store = storeIdentity(settings);
  let queues = draftWriteQueues.get(store);
  if (queues === undefined) {
    queues = new Map();
    draftWriteQueues.set(store, queues);
  }
  const previous = queues.get(key) ?? Promise.resolve();
  let ok = true;
  const next = previous.catch(() => {}).then(async () => {
    try {
      await write();
    } catch {
      ok = false;
    }
  });
  queues.set(key, next);
  void next.finally(() => {
    if (queues?.get(key) === next) queues.delete(key);
  });
  return next.then(() => ok);
}

async function waitForPendingDraftWrites(settings: SettingsAdapter, key: string): Promise<void> {
  const queues = draftWriteQueues.get(storeIdentity(settings));
  const tail = queues?.get(key);
  if (tail !== undefined) await tail.catch(() => {});
}

export async function saveShisoCreationDraft(
  settings: SettingsAdapter,
  conversationKey: string,
  vaultScope: string,
  input: ShisoCreationDraftSaveInput,
): Promise<boolean> {
  // A delayed write from a lifecycle that is no longer live must not land.
  if (input.isLifecycleCurrent !== undefined && !input.isLifecycleCurrent()) return false;
  const validation = validateGeneratedRecipeDraft(input.draft);
  if (!validation.passed) return false;
  let draft: GeneratedRecipeDraft;
  try {
    draft = normalizeGeneratedRecipeDraft(input.draft);
  } catch {
    return false;
  }
  const provenance = readProvenance(input.provenance);
  if (provenance === null) return false;
  let imported: ShisoImportedRecipeState | undefined;
  if (input.imported !== undefined) {
    const validated = parseStoredImportedRecipeState(input.imported, draft);
    if (validated === null) return false;
    imported = validated;
  }
  const snapshot: ShisoStoredCreationDraft = {
    version: SHISO_CREATION_DRAFT_STORAGE_VERSION,
    conversationKey,
    vaultScope,
    lifecycleId: input.lifecycleId.slice(0, 300),
    draft,
    provenance,
    taskRequestedDish: input.taskRequestedDish === null ? null : input.taskRequestedDish.slice(0, 160),
    imageRequested: input.imageRequested === true,
    title: input.title.slice(0, 200),
    description: input.description.slice(0, 1000),
    servings: input.servings.slice(0, 40),
    ingredients: input.ingredients.slice(0, 20_000),
    steps: input.steps.slice(0, 30_000),
    saveMessage: input.saveMessage === null ? null : input.saveMessage.slice(0, 1000),
    updatedAt: new Date().toISOString(),
    ...(imported ? { imported } : {}),
  };
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > MAX_STORED_CREATION_DRAFT_BYTES) return false;
  const key = storageKey(conversationKey, vaultScope);
  let wrote = false;
  const committed = await enqueueDraftWrite(settings, key, async () => {
    // Recheck at the actual commit point, after any earlier write settled.
    if (input.isLifecycleCurrent !== undefined && !input.isLifecycleCurrent()) return;
    await settings.set(key, snapshot);
    wrote = true;
  });
  return committed && wrote;
}

export async function loadShisoCreationDraft(
  settings: SettingsAdapter,
  conversationKey: string,
  vaultScope: string,
): Promise<ShisoStoredCreationDraft | null> {
  const key = storageKey(conversationKey, vaultScope);
  try {
    await waitForPendingDraftWrites(settings, key);
    const raw = await settings.get<unknown>(key);
    return readSnapshot(raw, conversationKey, vaultScope);
  } catch {
    return null;
  }
}

export async function clearShisoCreationDraft(
  settings: SettingsAdapter,
  conversationKey: string,
  vaultScope: string,
): Promise<void> {
  const key = storageKey(conversationKey, vaultScope);
  // Queue removal behind any in-flight save so a delayed older write cannot
  // resurrect a discarded draft.
  await enqueueDraftWrite(settings, key, async () => {
    await settings.remove(key);
  });
}
