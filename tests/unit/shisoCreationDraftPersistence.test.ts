import { describe, expect, it } from 'vitest';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  MAX_STORED_CREATION_DRAFT_BYTES,
  clearShisoCreationDraft,
  loadShisoCreationDraft,
  saveShisoCreationDraft,
} from '../../src/application/shisoCreationDraftPersistence';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';

function settingsStore(): SettingsAdapter & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
}

const draft: GeneratedRecipeDraft = {
  title: 'Spicy Mexican Chicken Casserole',
  servings: 6,
  ingredients: [
    { amount: 2, unit: 'lb', name: 'chicken', preparation: 'cubed' },
    { amount: 1, unit: 'cup', name: 'cheese' },
  ],
  steps: [{ text: 'Season and brown the chicken.' }, { text: 'Bake until cooked through.' }],
};

const provenance = { generated: true as const, providerId: 'openrouter', model: 'selected-model' };
const VAULT_A = 'vault:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const VAULT_B = 'vault:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

function input(overrides: Record<string, unknown> = {}) {
  return {
    draft,
    provenance,
    taskRequestedDish: 'Spicy Mexican Chicken Casserole',
    imageRequested: true,
    title: draft.title,
    description: 'A baked, spicy casserole.',
    servings: '6',
    ingredients: '2 lb chicken\n1 cup cheese',
    steps: 'Season and brown the chicken.\nBake until cooked through.',
    saveMessage: null,
    lifecycleId: 'vault-session:s1:transition:0',
    ...overrides,
  };
}

describe('ACI-02C creation draft continuity', () => {
  it('round-trips the bounded draft and records its Vault and lifecycle scope', async () => {
    const settings = settingsStore();
    const saved = await saveShisoCreationDraft(settings, 'global', VAULT_A, input());
    expect(saved).toBe(true);
    const loaded = await loadShisoCreationDraft(settings, 'global', VAULT_A);
    expect(loaded).toMatchObject({
      version: 1,
      conversationKey: 'global',
      vaultScope: VAULT_A,
      lifecycleId: 'vault-session:s1:transition:0',
      draft: { title: draft.title, servings: 6 },
      provenance,
      taskRequestedDish: 'Spicy Mexican Chicken Casserole',
      imageRequested: true,
      servings: '6',
    });
    expect(loaded?.ingredients).toContain('2 lb chicken');
  });

  it('never restores a draft for a different Vault scope', async () => {
    const settings = settingsStore();
    await saveShisoCreationDraft(settings, 'global', VAULT_A, input());
    expect(await loadShisoCreationDraft(settings, 'global', VAULT_B)).toBeNull();
    expect(await loadShisoCreationDraft(settings, 'global', VAULT_A)).not.toBeNull();
  });

  it('keeps same-Vault continuity across a lifecycle restart but rejects stale writes', async () => {
    const settings = settingsStore();
    await saveShisoCreationDraft(settings, 'global', VAULT_A, input({
      lifecycleId: 'vault-session:s1:transition:0',
    }));
    // A restart can produce a new lifecycle id; the stable Vault scope still
    // recovers the unsaved draft.
    const restarted = await loadShisoCreationDraft(settings, 'global', VAULT_A);
    expect(restarted?.lifecycleId).toBe('vault-session:s1:transition:0');

    const stale = await saveShisoCreationDraft(settings, 'global', VAULT_A, input({
      lifecycleId: 'vault-session:s1:transition:0',
      isLifecycleCurrent: () => false,
    }));
    expect(stale).toBe(false);
    const stillRestored = await loadShisoCreationDraft(settings, 'global', VAULT_A);
    expect(stillRestored?.title).toBe(draft.title);
  });

  it('never restores a draft for another conversation key', async () => {
    const settings = settingsStore();
    await saveShisoCreationDraft(settings, 'global', VAULT_A, input());
    expect(await loadShisoCreationDraft(settings, 'recipe:other', VAULT_A)).toBeNull();
  });

  it('rejects invalid records instead of promoting them', async () => {
    const settings = settingsStore();
    expect(await saveShisoCreationDraft(settings, 'global', VAULT_A, input({
      draft: { title: '', ingredients: [], steps: [] },
    }))).toBe(false);
    expect(await loadShisoCreationDraft(settings, 'global', VAULT_A)).toBeNull();
  });

  it('bounds oversized editable text instead of storing an unbounded record', async () => {
    const settings = settingsStore();
    const huge = 'x'.repeat(MAX_STORED_CREATION_DRAFT_BYTES);
    expect(await saveShisoCreationDraft(settings, 'global', VAULT_A, input({
      description: huge,
      ingredients: huge,
      steps: huge,
    }))).toBe(true);
    const bounded = await loadShisoCreationDraft(settings, 'global', VAULT_A);
    expect(bounded).not.toBeNull();
    expect((bounded?.description ?? '').length).toBeLessThanOrEqual(1000);
    expect((bounded?.ingredients ?? '').length).toBeLessThanOrEqual(20_000);
    expect((bounded?.steps ?? '').length).toBeLessThanOrEqual(30_000);
  });

  it('clears only the scoped draft explicitly', async () => {
    const settings = settingsStore();
    await saveShisoCreationDraft(settings, 'global', VAULT_A, input());
    await saveShisoCreationDraft(settings, 'global', VAULT_B, input());
    await clearShisoCreationDraft(settings, 'global', VAULT_A);
    expect(await loadShisoCreationDraft(settings, 'global', VAULT_A)).toBeNull();
    expect(await loadShisoCreationDraft(settings, 'global', VAULT_B)).not.toBeNull();
  });
});
