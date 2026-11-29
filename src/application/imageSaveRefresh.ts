/**
 * Revision reconciliation for the image-save success handler.
 *
 * The save flow holds a Vault write lease, commits the asset + canonical
 * Markdown, captures the revision BEFORE its own scan invalidation, then
 * advances the revision and releases the lease. The success handler must:
 *
 *   - ignore that expected self-invalidation, and
 *   - still reject a genuine concurrent write during or after the save.
 *
 * Keeping the comparison pure makes the sequence testable and prevents the
 * save's own +1 from being mistaken for a conflict.
 */
export interface ImageSaveRevisionSnapshot {
  /** Revision captured when the save began. */
  readonly startRevision: number | null;
  /** Revision after the committed save, before this save's invalidation. */
  readonly committedRevision: number | null;
  /** Revision after this save's own invalidation. */
  readonly postMarkRevision: number | null;
  /** Revision observed by the success handler. */
  readonly currentRevision: number | null;
}

export function canPublishSavedImage(snapshot: ImageSaveRevisionSnapshot): boolean {
  const { startRevision, committedRevision, postMarkRevision, currentRevision } = snapshot;
  if (
    startRevision === null ||
    committedRevision === null ||
    postMarkRevision === null ||
    currentRevision === null
  ) {
    return false;
  }
  // A write during the save changed the revision before our invalidation.
  if (committedRevision !== startRevision) return false;
  // The expected self-invalidation produced postMarkRevision; anything later
  // means a genuine concurrent write intervenes before the handler publishes.
  return currentRevision === postMarkRevision;
}
