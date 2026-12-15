/**
 * ASA-04 — authoritative image-inventory survey context.
 *
 * A read-only inventory result remains usable across normal conversation turns
 * while the same Vault session, image revision and canonical image references
 * are current. Any Vault transition, image save/change or changed/removed recipe
 * invalidates the survey. The model never supplies these targets; the
 * application remembers the exact inventory entries it produced.
 */

import type { ShisoImageStatus } from './imageTask';

export interface ImageInventorySurveyTurn {
  readonly sessionId: string;
  readonly epoch: number;
  readonly turn: number;
  readonly imageRevision: number;
}

export interface ImageInventorySurveyEntry {
  readonly recipeId: string;
  readonly title: string;
  readonly status: ShisoImageStatus;
  /** Canonical recipe.image value observed for this recipe ('' when missing). */
  readonly imageRef: string;
}

export interface ImageInventorySurveyRecord {
  readonly sessionId: string;
  readonly epoch: number;
  readonly turn: number;
  readonly imageRevision: number;
  readonly statusFilter: 'all' | ShisoImageStatus;
  readonly entries: readonly ImageInventorySurveyEntry[];
  readonly totalMatches: number;
  readonly hasMore: boolean;
  readonly truncated: boolean;
  readonly scannedRecipes: number;
  readonly totalRecipes: number;
  readonly coverageComplete: boolean;
}

export type ImageInventorySurveyInvalidationReason =
  | 'vault_changed'
  | 'image_saved'
  | 'image_changed'
  | 'new_turn';

const INVALIDATION_MESSAGE: Readonly<Record<ImageInventorySurveyInvalidationReason, string>> = Object.freeze({
  vault_changed: 'The active Vault changed after that image inventory, so the previous result is no longer current. Run the inventory again before I use it.',
  image_saved: 'The image state changed after that inventory. Run the inventory again before using it as the current target.',
  image_changed: 'The image state changed after that inventory. Run the inventory again before using it as the current target.',
  new_turn: 'That image inventory belongs to an earlier turn. Run the inventory again before using it as the current target.',
});

function normalizeRevision(value: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export class ImageInventorySurveyStore {
  private sessionId = '';
  private epoch = 0;
  private turnCounter = 0;
  private imageRevision = 0;
  private readonly records = new Map<string, ImageInventorySurveyRecord>();
  private readonly invalidations = new Map<string, ImageInventorySurveyInvalidationReason>();

  noteSession(sessionId: string): void {
    const next = typeof sessionId === 'string' ? sessionId : '';
    if (next === this.sessionId) return;
    this.sessionId = next;
    this.invalidateAll('vault_changed');
  }

  noteImageRevision(revision: number): boolean {
    const next = normalizeRevision(revision);
    if (next === this.imageRevision) return false;
    this.imageRevision = next;
    this.invalidateAll('image_changed');
    return true;
  }

  beginTurn(sessionId: string, imageRevision = this.imageRevision): ImageInventorySurveyTurn {
    this.noteSession(sessionId);
    this.noteImageRevision(imageRevision);
    this.turnCounter += 1;
    return Object.freeze({
      sessionId: this.sessionId,
      epoch: this.epoch,
      turn: this.turnCounter,
      imageRevision: this.imageRevision,
    });
  }

  /**
   * Records one authoritative inventory page. Pages from the same exact turn
   * and status filter are accumulated (bounded) so paginated investigation can
   * become one exact contextual target set. Any delay/stale Vault-turn result is
   * refused.
   */
  recordPage(
    conversationKey: string,
    turn: ImageInventorySurveyTurn,
    page: {
      readonly statusFilter: 'all' | ShisoImageStatus;
      readonly entries: readonly ImageInventorySurveyEntry[];
      readonly totalMatches: number;
      readonly hasMore: boolean;
      readonly truncated: boolean;
      readonly scannedRecipes: number;
      readonly totalRecipes: number;
      readonly coverageComplete: boolean;
    },
    imageRevision = this.imageRevision,
  ): boolean {
    this.noteImageRevision(imageRevision);
    if (
      !conversationKey ||
      turn.sessionId !== this.sessionId ||
      turn.imageRevision !== this.imageRevision ||
      turn.epoch !== this.epoch ||
      turn.turn !== this.turnCounter
    ) return false;
    const bounded = page.entries.slice(0, 50).map((entry) => Object.freeze({
      recipeId: String(entry.recipeId ?? '').slice(0, 240),
      title: String(entry.title ?? '').slice(0, 200),
      status: entry.status,
      imageRef: typeof entry.imageRef === 'string' ? entry.imageRef.slice(0, 2048) : '',
    })).filter((entry) => entry.recipeId.length > 0);
    const existing = this.records.get(conversationKey);
    const sameTurnFilter = existing !== undefined
      && existing.statusFilter === page.statusFilter
      && existing.sessionId === this.sessionId
      && existing.epoch === this.epoch
      && existing.turn === turn.turn
      && existing.imageRevision === this.imageRevision;
    let entries = bounded;
    if (sameTurnFilter) {
      const byId = new Map(existing.entries.map((entry) => [entry.recipeId, entry] as const));
      for (const entry of bounded) byId.set(entry.recipeId, entry);
      entries = [...byId.values()].slice(0, 50);
    }
    this.records.set(conversationKey, Object.freeze({
      sessionId: this.sessionId,
      epoch: this.epoch,
      turn: turn.turn,
      imageRevision: this.imageRevision,
      statusFilter: page.statusFilter,
      entries: Object.freeze(entries),
      totalMatches: Math.max(0, Math.floor(page.totalMatches)),
      hasMore: page.hasMore === true,
      truncated: page.truncated === true,
      scannedRecipes: Math.max(0, Math.floor(page.scannedRecipes)),
      totalRecipes: Math.max(0, Math.floor(page.totalRecipes)),
      coverageComplete: page.coverageComplete === true,
    }));
    this.invalidations.delete(conversationKey);
    return true;
  }

  /**
   * Resolves the survey only while it still describes the current Vault
   * session/image revision and every recorded canonical image reference still
   * matches the live recipe. A missing recipe or changed image reference
   * invalidates all actionable survey records.
   */
  resolve(
    conversationKey: string,
    currentImageRevision = this.imageRevision,
    currentImageRef?: (recipeId: string) => string | null,
  ): ImageInventorySurveyRecord | null {
    this.noteImageRevision(currentImageRevision);
    const record = this.records.get(conversationKey);
    if (!record) return null;
    if (
      record.sessionId !== this.sessionId ||
      record.epoch !== this.epoch ||
      record.imageRevision !== this.imageRevision
    ) return null;
    if (currentImageRef) {
      for (const entry of record.entries) {
        const current = currentImageRef(entry.recipeId);
        if (current === null || current !== entry.imageRef) {
          this.invalidateAll('image_changed');
          return null;
        }
      }
    }
    return record;
  }

  invalidateAll(reason: ImageInventorySurveyInvalidationReason): void {
    for (const key of this.records.keys()) this.invalidations.set(key, reason);
    this.records.clear();
    this.epoch += 1;
  }

  invalidationMessage(conversationKey: string): string | null {
    const reason = this.invalidations.get(conversationKey);
    return reason ? INVALIDATION_MESSAGE[reason] : null;
  }

  currentSessionId(): string {
    return this.sessionId;
  }

  currentImageRevision(): number {
    return this.imageRevision;
  }
}
