import { describe, expect, it } from 'vitest';
import { ImageInventoryEvidenceStore } from '../../src/core/shiso/imageInventoryEvidence';

describe('SHISO image-inventory evidence lifecycle', () => {
  it('retains useful evidence across normal conversation turns in the same Vault', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session');
    expect(store.record('conversation-1', turn, ['recipe-a'], ['Catfish'])).toBe(true);
    expect(store.resolve('conversation-1')?.ids).toEqual(['recipe-a']);

    // A later non-mutating question opens a new turn but does not discard the
    // still-current Vault evidence.
    store.beginTurn('vault-a-session');
    expect(store.resolve('conversation-1')?.ids).toEqual(['recipe-a']);
  });

  it('rejects evidence across a Vault-session transition and explains why', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session');
    store.record('conversation-1', turn, ['shared-id'], ['Vault A Catfish']);
    store.noteSession('vault-b-session');
    expect(store.resolve('conversation-1')).toBeNull();
    expect(store.invalidationMessage('conversation-1')).toMatch(/active Vault changed/i);
    expect(store.resolve('conversation-2')).toBeNull();
  });

  it('rejects a delayed inventory result from a superseded turn or Vault', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const oldTurn = store.beginTurn('vault-a-session');
    store.beginTurn('vault-a-session');
    expect(store.record('conversation-1', oldTurn, ['late-a'], ['Late A'])).toBe(false);

    store.noteSession('vault-b-session');
    expect(store.record('conversation-1', oldTurn, ['late-b'], ['Late B'])).toBe(false);
    expect(store.resolve('conversation-1')).toBeNull();
  });

  it('invalidates inventory after an image save and requires a fresh inventory', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session');
    store.record('conversation-1', turn, ['recipe-a'], ['Catfish']);
    store.invalidateAll('image_saved');
    expect(store.resolve('conversation-1')).toBeNull();
    expect(store.invalidationMessage('conversation-1')).toMatch(/image state changed/i);

    const refreshed = store.beginTurn('vault-a-session');
    store.record('conversation-1', refreshed, [], []);
    expect(store.resolve('conversation-1')?.ids).toEqual([]);
    expect(store.invalidationMessage('conversation-1')).toBeNull();
  });

  it('keeps conversations isolated', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session');
    store.record('conversation-a', turn, ['recipe-a'], ['A']);
    expect(store.resolve('conversation-b')).toBeNull();
  });
});

describe('SHISO F2-A — application-wide image mutation invalidation', () => {
  it('invalidates evidence when any surface advances the image revision', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session', 7);
    expect(store.record('conversation-1', turn, ['recipe-a'], ['Catfish'], { 'recipe-a': '' }, 7)).toBe(true);
    expect(store.resolve('conversation-1', 7, () => '')?.ids).toEqual(['recipe-a']);

    store.noteImageRevision(8);
    expect(store.resolve('conversation-1', 8, () => '')).toBeNull();
    expect(store.invalidationMessage('conversation-1')).toMatch(/image state changed/i);
  });

  it('rejects a delayed inventory result produced before an image mutation', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session', 3);
    store.noteImageRevision(4);
    expect(store.record('conversation-1', turn, ['recipe-a'], ['Catfish'], { 'recipe-a': '' }, 4)).toBe(false);
    expect(store.resolve('conversation-1', 4, () => '')).toBeNull();
  });

  it('revalidates the canonical image reference even without a revision notification', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session', 1);
    store.record('conversation-1', turn, ['recipe-a'], ['Catfish'], { 'recipe-a': '' }, 1);

    expect(store.resolve('conversation-1', 1, () => 'Assets/Catfish.png')).toBeNull();
    expect(store.invalidationMessage('conversation-1')).toMatch(/image state changed/i);
  });

  it('requires fresh inventory when a target recipe was deleted or replaced', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session', 2);
    store.record('conversation-1', turn, ['recipe-a'], ['Catfish'], { 'recipe-a': '' }, 2);
    expect(store.resolve('conversation-1', 2, () => null)).toBeNull();
    expect(store.invalidationMessage('conversation-1')).toMatch(/image state changed/i);
  });

  it('keeps evidence while the canonical image state and revision are unchanged', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session', 5);
    store.record('conversation-1', turn, ['recipe-a', 'recipe-b'], ['A', 'B'], { 'recipe-a': '', 'recipe-b': '' }, 5);
    store.beginTurn('vault-a-session', 5);
    expect(store.resolve('conversation-1', 5, (id) => (id === 'recipe-a' ? '' : ''))?.ids).toEqual(['recipe-a', 'recipe-b']);
  });

  it('refuses to record contradictory evidence for a recipe that already has an image', () => {
    const store = new ImageInventoryEvidenceStore();
    store.noteSession('vault-a-session');
    const turn = store.beginTurn('vault-a-session', 9);
    expect(store.record('conversation-1', turn, ['recipe-a'], ['Catfish'], { 'recipe-a': 'Assets/Catfish.png' }, 9)).toBe(false);
    expect(store.resolve('conversation-1', 9, () => 'Assets/Catfish.png')).toBeNull();
  });
});
