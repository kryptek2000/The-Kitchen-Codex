import { describe, expect, it } from 'vitest';
import { canPublishSavedImage } from '../../src/application/imageSaveRefresh';

describe('image save immediate-refresh revision reconciliation', () => {
  it('publishes after the save’s OWN expected invalidation', () => {
    expect(canPublishSavedImage({
      startRevision: 5,
      committedRevision: 5,
      postMarkRevision: 6,
      currentRevision: 6,
    })).toBe(true);
  });

  it('refuses to publish when a concurrent write intervened during the save', () => {
    expect(canPublishSavedImage({
      startRevision: 5,
      committedRevision: 6,
      postMarkRevision: 7,
      currentRevision: 7,
    })).toBe(false);
  });

  it('refuses to publish when a concurrent write intervened after the save invalidation', () => {
    expect(canPublishSavedImage({
      startRevision: 5,
      committedRevision: 5,
      postMarkRevision: 6,
      currentRevision: 7,
    })).toBe(false);
  });

  it('fails closed when the Vault session or any revision is unavailable', () => {
    expect(canPublishSavedImage({
      startRevision: null,
      committedRevision: null,
      postMarkRevision: null,
      currentRevision: null,
    })).toBe(false);
  });
});

describe('image save immediate-refresh revision sequence', () => {
  it('publishes after the real authority advances for this save, and still blocks a later write', async () => {
    const { createVaultSessionAuthority } = await import('../../src/core/vaultSession');
    const authority = createVaultSessionAuthority();
    const session = (await authority.commitTransition(authority.beginTransition('filesystem'), () => {})).session!;
    const startRevision = authority.collectionRevision(session)!;
    // The save has committed both files; no concurrent writer.
    const committedRevision = authority.collectionRevision(session)!;
    // The save flow's own invalidation:
    authority.markCollectionChanged(session);
    const postMarkRevision = authority.collectionRevision(session)!;
    expect(canPublishSavedImage({
      startRevision,
      committedRevision,
      postMarkRevision,
      currentRevision: authority.collectionRevision(session),
    })).toBe(true);
    // A later genuine mutation must still block publication.
    authority.markCollectionChanged(session);
    expect(canPublishSavedImage({
      startRevision,
      committedRevision,
      postMarkRevision,
      currentRevision: authority.collectionRevision(session),
    })).toBe(false);
  });
});
