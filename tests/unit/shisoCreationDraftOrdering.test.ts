import { describe, expect, it } from 'vitest';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  clearShisoCreationDraft,
  loadShisoCreationDraft,
  saveShisoCreationDraft,
} from '../../src/application/shisoCreationDraftPersistence';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';

const VAULT = `vault:${'a'.repeat(64)}`;

const draft: GeneratedRecipeDraft = {
  title: 'Delayed Write Draft',
  servings: 4,
  ingredients: [
    { amount: 2, unit: 'lb', name: 'chicken' },
    { amount: 1, unit: 'cup', name: 'stock' },
  ],
  steps: [{ text: 'Brown the chicken.' }, { text: 'Simmer until tender.' }],
};
const provenance = { generated: true as const, providerId: 'fixture', model: 'fixture' };

function delayedAdapter() {
  const values = new Map<string, unknown>();
  const writes: Array<{
    readonly key: string;
    readonly value: unknown;
    readonly resolve: () => void;
  }> = [];
  let removeCalls = 0;
  const adapter: SettingsAdapter = {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    set: async (key, value) => new Promise<void>((resolve) => {
      writes.push({
        key,
        value,
        resolve: () => {
          values.set(key, value);
          resolve();
        },
      });
    }),
    remove: async (key) => {
      removeCalls += 1;
      values.delete(key);
    },
  };
  return {
    adapter,
    writes,
    values,
    removeCalls: () => removeCalls,
  };
}

function input(title: string, lifecycleId: string, isLifecycleCurrent?: () => boolean) {
  return {
    draft: { ...draft, title },
    provenance,
    taskRequestedDish: title,
    imageRequested: false,
    title,
    description: '',
    servings: '4',
    ingredients: '2 lb chicken\n1 cup stock',
    steps: 'Brown the chicken.\nSimmer until tender.',
    saveMessage: null,
    lifecycleId,
    ...(isLifecycleCurrent !== undefined ? { isLifecycleCurrent } : {}),
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for asynchronous write state');
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

describe('ACI-02C ordered creation-draft persistence', () => {
  it('does not let an already-started older write commit after a newer snapshot', async () => {
    const { adapter, writes } = delayedAdapter();
    const old = saveShisoCreationDraft(adapter, 'global', VAULT, input('Old snapshot', 'life:1'));
    await waitFor(() => writes.length === 1);
    expect(writes[0]?.value).toMatchObject({ title: 'Old snapshot' });

    // The newer save is queued; its physical write must not start until the
    // older in-flight write settles.
    const newer = saveShisoCreationDraft(adapter, 'global', VAULT, input('New snapshot', 'life:2'));
    await waitFor(() => writes.length === 1);
    expect(writes.length).toBe(1);

    writes[0]?.resolve();
    await expect(old).resolves.toBe(true);
    await waitFor(() => writes.length === 2);
    expect(writes[1]?.value).toMatchObject({ title: 'New snapshot' });
    writes[1]?.resolve();
    await expect(newer).resolves.toBe(true);

    const loaded = await loadShisoCreationDraft(adapter, 'global', VAULT);
    expect(loaded?.title).toBe('New snapshot');
  });

  it('does not let a delayed older write resurrect a discarded draft', async () => {
    const { adapter, writes, removeCalls } = delayedAdapter();
    const old = saveShisoCreationDraft(adapter, 'global', VAULT, input('Discarded snapshot', 'life:1'));
    await waitFor(() => writes.length === 1);

    const discarded = clearShisoCreationDraft(adapter, 'global', VAULT);
    await waitFor(() => writes.length === 1);
    expect(removeCalls()).toBe(0);

    writes[0]?.resolve();
    await expect(old).resolves.toBe(true);
    await discarded;
    expect(removeCalls()).toBe(1);
    expect(await loadShisoCreationDraft(adapter, 'global', VAULT)).toBeNull();
  });

  it('waits for the current write queue before reading', async () => {
    const { adapter, writes } = delayedAdapter();
    const old = saveShisoCreationDraft(adapter, 'global', VAULT, input('Queued old', 'life:1'));
    await waitFor(() => writes.length === 1);
    const newer = saveShisoCreationDraft(adapter, 'global', VAULT, input('Queued new', 'life:2'));

    let loaded: Awaited<ReturnType<typeof loadShisoCreationDraft>> = null;
    let loadSettled = false;
    void loadShisoCreationDraft(adapter, 'global', VAULT).then((value) => {
      loaded = value;
      loadSettled = true;
    });
    await waitFor(() => !loadSettled);

    writes[0]?.resolve();
    await old;
    await waitFor(() => writes.length === 2);
    writes[1]?.resolve();
    await newer;
    await waitFor(() => loadSettled);
    expect(loaded?.title).toBe('Queued new');
  });

  it('rejects a queued write whose lifecycle is no longer current at commit time', async () => {
    const { adapter, writes } = delayedAdapter();
    const old = saveShisoCreationDraft(adapter, 'global', VAULT, input('Old lifecycle', 'life:1'));
    await waitFor(() => writes.length === 1);
    let current = true;
    const newer = saveShisoCreationDraft(
      adapter,
      'global',
      VAULT,
      input('Fresh lifecycle', 'life:2', () => current),
    );
    current = false;
    writes[0]?.resolve();
    await old;
    await expect(newer).resolves.toBe(false);
    // The queued fresh write was rejected at the commit point, leaving the
    // older committed snapshot rather than a fabricated newer one.
    expect(writes.length).toBe(1);
    const loaded = await loadShisoCreationDraft(adapter, 'global', VAULT);
    expect(loaded?.title).toBe('Old lifecycle');
  });
});
