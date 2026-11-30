/**
 * F1-A/F2-A — authoritative image-inventory evidence lifecycle.
 *
 * Inventory evidence is a Vault-session fact, not a conversation fact. It is
 * bound to the conversation, the Vault session/epoch, the exact inventory turn,
 * and the application-owned image-mutation revision. A Vault transition, an
 * image-affecting canonical mutation from ANY surface, or a later image save
 * invalidates actionable evidence. Conversation history remains intact; only
 * its authority does not.
 *
 * Resolve-time image references provide a second, synchronous fail-closed check
 * for external changes that have not yet produced a revision notification.
 */

export interface ImageInventoryTurn {
  readonly sessionId: string;
  /** Authority epoch: Vault session or image-state mutation. */
  readonly epoch: number;
  /** Per-user-turn epoch used only to reject delayed tool results. */
  readonly turn: number;
  /** Application-owned image-state revision at turn start. */
  readonly imageRevision: number;
}

export interface ImageInventoryEvidenceRecord {
  readonly sessionId: string;
  readonly epoch: number;
  readonly imageRevision: number;
  readonly ids: readonly string[];
  readonly titles: readonly string[];
  /** Canonical `recipe.image` value observed when the inventory was recorded. */
  readonly imageRefs: Readonly<Record<string, string>>;
}

export type ImageInventoryInvalidationReason =
  | 'vault_changed'
  | 'image_saved'
  | 'image_changed'
  | 'new_turn';

const INVALIDATION_MESSAGE: Readonly<Record<ImageInventoryInvalidationReason, string>> = Object.freeze({
  vault_changed: 'The active Vault changed after that image inventory, so the previous result is no longer current. Run the inventory again for this Vault before I generate an image.',
  image_saved: 'The image state changed after that inventory. Run the inventory again before using it as the current target.',
  image_changed: 'The image state changed after that inventory. Run the inventory again before using it as the current target.',
  new_turn: 'That image inventory belongs to an earlier turn. Run the inventory again before using it as the current target.',
});

function normalizeRevision(value: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export class ImageInventoryEvidenceStore {
  private sessionId = '';
  private epoch = 0;
  private turnCounter = 0;
  private imageRevision = 0;
  private readonly records = new Map<string, ImageInventoryEvidenceRecord>();
  private readonly invalidations = new Map<string, ImageInventoryInvalidationReason>();

  /** Notes the authoritative Vault session. A change invalidates every record. */
  noteSession(sessionId: string): void {
    const next = typeof sessionId === 'string' ? sessionId : '';
    if (next === this.sessionId) return;
    this.sessionId = next;
    this.invalidateAll('vault_changed');
  }

  /**
   * Notes an application-owned image-mutation revision. A change invalidates
   * every record, including evidence for other conversations in this Vault.
   */
  noteImageRevision(revision: number): boolean {
    const next = normalizeRevision(revision);
    if (next === this.imageRevision) return false;
    this.imageRevision = next;
    this.invalidateAll('image_changed');
    return true;
  }

  /**
   * Starts a new user turn. This invalidates earlier IN-FLIGHT results but does
   * not discard evidence that remains valid for the same Vault/image state.
   */
  beginTurn(sessionId: string, imageRevision = this.imageRevision): ImageInventoryTurn {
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
   * Records a successful inventory ONLY when it belongs to the current Vault
   * session, image revision, and exact turn that started it. Delayed results
   * fail closed. `imageRefs` is the canonical image value observed at record
   * time; missing-image ids must resolve to an empty reference.
   */
  record(
    conversationKey: string,
    turn: ImageInventoryTurn,
    ids: readonly string[],
    titles: readonly string[],
    imageRefs: Readonly<Record<string, string>> = {},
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
    const boundedIds = ids.slice(0, 50);
    const boundedTitles = titles.slice(0, 50);
    const refs: Record<string, string> = {};
    for (const id of boundedIds) {
      const value = imageRefs[id];
      refs[id] = typeof value === 'string' ? value : '';
    }
    // A missing-image inventory entry that already has a canonical image is
    // contradictory. Never bind it as an actionable generation target.
    if (Object.values(refs).some((value) => value.trim().length > 0)) {
      this.invalidateAll('image_changed');
      return false;
    }
    this.records.set(conversationKey, Object.freeze({
      sessionId: this.sessionId,
      epoch: this.epoch,
      imageRevision: this.imageRevision,
      ids: Object.freeze(boundedIds),
      titles: Object.freeze(boundedTitles),
      imageRefs: Object.freeze(refs),
    }));
    this.invalidations.delete(conversationKey);
    return true;
  }

  /**
   * Returns actionable evidence only for the current Vault session, image
   * revision, and canonical recipe image state. `currentImageRef` returns the
   * current canonical image value, or null when the recipe no longer exists.
   */
  resolve(
    conversationKey: string,
    currentImageRevision = this.imageRevision,
    currentImageRef?: (recipeId: string) => string | null,
  ): ImageInventoryEvidenceRecord | null {
    this.noteImageRevision(currentImageRevision);
    const record = this.records.get(conversationKey);
    if (!record) return null;
    if (
      record.sessionId !== this.sessionId ||
      record.epoch !== this.epoch ||
      record.imageRevision !== this.imageRevision
    ) return null;
    if (currentImageRef) {
      for (const id of record.ids) {
        const current = currentImageRef(id);
        if (current === null || current !== record.imageRefs[id]) {
          this.invalidateAll('image_changed');
          return null;
        }
      }
    }
    return record;
  }

  /** Invalidates all actionable evidence while preserving transcript history. */
  invalidateAll(reason: ImageInventoryInvalidationReason): void {
    for (const key of this.records.keys()) this.invalidations.set(key, reason);
    this.records.clear();
    this.epoch += 1;
  }

  /** A conversation-scoped, safe explanation for why evidence is not current. */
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
