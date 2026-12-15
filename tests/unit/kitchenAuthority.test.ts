import { describe, expect, it } from 'vitest';

import {
  EMPTY_KITCHEN_AUTHORITY_SCOPES,
  autonomousScopesForTask,
  createKitchenAuthorityWriter,
  describeKitchenAuthorityPersistenceFailure,
  describeKitchenAuthorityScopes,
  grantKitchenAuthority,
  kitchenAuthorityCoversTask,
  kitchenAuthorityEnabled,
  kitchenAuthorityVaultScope,
  kitchenScopesCoverTask,
  mergeKitchenAuthorityScopes,
  parseKitchenAuthorityRecord,
} from '../../src/core/shiso/kitchenAuthority';
import type { ShisoKitchenTask } from '../../src/core/shiso/protocol';

const VAULT_SCOPE = `vault:${'a'.repeat(64)}`;
const OTHER_VAULT_SCOPE = `vault:${'b'.repeat(64)}`;

function task(overrides: Partial<ShisoKitchenTask> = {}): ShisoKitchenTask {
  return {
    plan_revision: 'plan-1',
    shopping_revision: 'shop-1',
    plan_edits: [],
    timers: [],
    ...overrides,
  } as ShisoKitchenTask;
}

describe('ACI-06 kitchen authority record', () => {
  it('round-trips a valid Vault-bound grant and freezes it', () => {
    const record = grantKitchenAuthority(VAULT_SCOPE, {
      plan: true,
      shopping: false,
      cooking: true,
      timers: false,
    }, new Date('2026-12-10T12:00:00.000Z'));
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record.scopes)).toBe(true);
    expect(parseKitchenAuthorityRecord(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(record.vault_scope).toBe(VAULT_SCOPE);
    expect(record.granted_at).toBe('2026-12-10T12:00:00.000Z');
  });

  it('rejects malformed records, empty grants and unbound Vaults', () => {
    expect(parseKitchenAuthorityRecord(null)).toBeNull();
    expect(parseKitchenAuthorityRecord({})).toBeNull();
    expect(parseKitchenAuthorityRecord({
      version: 1,
      enabled: true,
      vault_scope: 'not-a-vault',
      scopes: { plan: true, shopping: false, cooking: false, timers: false },
      granted_at: '2026-12-10T12:00:00.000Z',
    })).toBeNull();
    expect(parseKitchenAuthorityRecord({
      version: 1,
      enabled: true,
      vault_scope: VAULT_SCOPE,
      scopes: { plan: false, shopping: false, cooking: false, timers: false },
      granted_at: '2026-12-10T12:00:00.000Z',
    })).toBeNull();
    expect(parseKitchenAuthorityRecord({
      version: 1,
      enabled: true,
      vault_scope: VAULT_SCOPE,
      scopes: { plan: true, shopping: 'yes', cooking: false, timers: false },
      granted_at: '2026-12-10T12:00:00.000Z',
    })).toBeNull();
    expect(parseKitchenAuthorityRecord({
      version: 1,
      enabled: true,
      vault_scope: VAULT_SCOPE,
      scopes: { plan: true, shopping: false, cooking: false, timers: false },
      granted_at: 'not-a-date',
    })).toBeNull();
    expect(() => grantKitchenAuthority('', { ...EMPTY_KITCHEN_AUTHORITY_SCOPES, plan: true })).toThrow();
    expect(() => grantKitchenAuthority(VAULT_SCOPE, EMPTY_KITCHEN_AUTHORITY_SCOPES)).toThrow();
  });

  it('is active only for the exact Vault it was granted for', () => {
    const record = grantKitchenAuthority(VAULT_SCOPE, { ...EMPTY_KITCHEN_AUTHORITY_SCOPES, plan: true });
    expect(kitchenAuthorityEnabled(record, VAULT_SCOPE)).toBe(true);
    expect(kitchenAuthorityEnabled(record, OTHER_VAULT_SCOPE)).toBe(false);
    expect(kitchenAuthorityEnabled(record, '')).toBe(false);
    expect(kitchenAuthorityEnabled(null, VAULT_SCOPE)).toBe(false);
  });

  it('forms an opaque scope from Vault identity without storing the locator', () => {
    const scope = kitchenAuthorityVaultScope({ kind: 'filesystem', locator: '/home/person/Recipes' });
    expect(scope).toBe('vault:16e7a1504b8141a98974755b93a3dcba351c10a25328aa87bb96950a1acdc6f4');
    expect(scope).toMatch(/^vault:[0-9a-f]{64}$/);
    expect(scope).not.toContain('/home/person');
    expect(scope).toBe(kitchenAuthorityVaultScope({ kind: 'filesystem', locator: ' /home/person/Recipes ' }));
    expect(scope).not.toBe(kitchenAuthorityVaultScope({ kind: 'filesystem', locator: '/home/person/Other' }));
    expect(kitchenAuthorityVaultScope(null)).toBe('');
  });
});

describe('ACI-06 task scope coverage', () => {
  it('requires exactly the material operation classes', () => {
    expect(autonomousScopesForTask(task())).toBeNull();
    expect(autonomousScopesForTask(task({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'r1', recipe_title: 'One' }],
    }))).toEqual({ plan: true, shopping: false, cooking: false, timers: false });
    expect(autonomousScopesForTask(task({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'r1', recipe_title: 'One' }],
      shopping: {},
      cooking: { recipe_id: 'r1', recipe_title: 'One', servings: 2 },
      timers: [{ action: 'start', label: 'Sear', minutes: 5 }],
    }))).toEqual({ plan: true, shopping: true, cooking: true, timers: true });
  });

  it('never delegates a planned-meal removal', () => {
    expect(autonomousScopesForTask(task({
      plan_edits: [{ day: 'Monday', meal: 'dinner', remove: true }],
    }))).toBeNull();
    expect(kitchenScopesCoverTask(true, {
      plan: true,
      shopping: true,
      cooking: true,
      timers: true,
    }, task({
      plan_edits: [{ day: 'Monday', meal: 'dinner', remove: true }],
    }))).toBe(false);
  });

  it('requires every material scope for non-plan tasks and never covers plan mutations by standing grant', () => {
    const compound = task({
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'r1', recipe_title: 'One' }],
      shopping: {},
      timers: [{ action: 'start', label: 'Sear', minutes: 5 }],
    });
    expect(kitchenScopesCoverTask(true, {
      plan: true,
      shopping: true,
      cooking: true,
      timers: true,
    }, compound)).toBe(false);

    const nonPlan = task({
      shopping: {},
      timers: [{ action: 'start', label: 'Sear', minutes: 5 }],
    });
    expect(kitchenScopesCoverTask(true, {
      plan: false,
      shopping: false,
      cooking: false,
      timers: true,
    }, nonPlan)).toBe(false);
    expect(kitchenScopesCoverTask(true, {
      plan: false,
      shopping: true,
      cooking: false,
      timers: true,
    }, nonPlan)).toBe(true);
    expect(kitchenScopesCoverTask(false, {
      plan: true,
      shopping: true,
      cooking: true,
      timers: true,
    }, nonPlan)).toBe(false);
  });

  it('binds coverage to the persisted record and Vault', () => {
    const compound = task({ shopping: {} });
    const record = grantKitchenAuthority(VAULT_SCOPE, {
      plan: false,
      shopping: true,
      cooking: false,
      timers: false,
    });
    expect(kitchenAuthorityCoversTask(record, VAULT_SCOPE, compound)).toBe(true);
    expect(kitchenAuthorityCoversTask(record, OTHER_VAULT_SCOPE, compound)).toBe(false);
    expect(kitchenAuthorityCoversTask(null, VAULT_SCOPE, compound)).toBe(false);
  });

  it('merges only explicit scopes and never drops an existing grant', () => {
    const merged = mergeKitchenAuthorityScopes(
      { plan: true, shopping: false, cooking: false, timers: false },
      { plan: false, shopping: true, cooking: false, timers: true },
    );
    expect(merged).toEqual({ plan: true, shopping: true, cooking: false, timers: true });
    expect(describeKitchenAuthorityScopes(merged)).toBe('meal planning, shopping preparation, and kitchen timers');
  });

  it('serializes grant and revoke writes and never applies a stale grant completion', async () => {
    const pending: Array<{ record: unknown; resolve: () => void; reject: (error: Error) => void }> = [];
    const persisted: unknown[] = [];
    const writer = createKitchenAuthorityWriter(async (record) => {
      await new Promise<void>((resolve, reject) => { pending.push({ record, resolve, reject }); });
      persisted.push(record);
    });
    const grant = grantKitchenAuthority(VAULT_SCOPE, { ...EMPTY_KITCHEN_AUTHORITY_SCOPES, plan: true });
    const grantWrite = writer.write(grant);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const revokeWrite = writer.write(null);
    pending[0]!.resolve();
    const grantResult = await grantWrite;
    expect(grantResult.applied).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    pending[1]!.resolve();
    const revokeResult = await revokeWrite;
    expect(revokeResult.applied).toBe(true);
    expect(persisted).toEqual([grant, null]);
  });

  it('applies only the newest scope change and continues after a write failure', async () => {
    const pending: Array<{ record: unknown; resolve: () => void; reject: (error: Error) => void }> = [];
    const persisted: unknown[] = [];
    const writer = createKitchenAuthorityWriter(async (record) => {
      await new Promise<void>((resolve, reject) => { pending.push({ record, resolve, reject }); });
      persisted.push(record);
    });
    const first = writer.write(grantKitchenAuthority(VAULT_SCOPE, { ...EMPTY_KITCHEN_AUTHORITY_SCOPES, plan: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = writer.write(grantKitchenAuthority(VAULT_SCOPE, { ...EMPTY_KITCHEN_AUTHORITY_SCOPES, shopping: true }));
    pending[0]!.reject(new Error('write failed'));
    await expect(first).rejects.toThrow('write failed');
    await new Promise((resolve) => setTimeout(resolve, 0));
    pending[1]!.resolve();
    const secondResult = await second;
    expect(secondResult.applied).toBe(true);
    expect(persisted).toHaveLength(1);
    expect((persisted[0] as { scopes: { shopping: boolean } }).scopes.shopping).toBe(true);
  });

  it('reports failed revocations truthfully and distinguishes failed grants', () => {
    const removal = describeKitchenAuthorityPersistenceFailure(
      { plan: true, shopping: true, cooking: false, timers: false },
      { plan: true, shopping: false, cooking: false, timers: false },
    );
    expect(removal).toContain('Removed permissions are now disabled for this application session');
    expect(removal).toContain('could not be saved');
    expect(removal).toContain('may return after restarting');
    expect(removal).not.toContain('Nothing changed');

    const grant = describeKitchenAuthorityPersistenceFailure(
      { plan: true, shopping: false, cooking: false, timers: false },
      { plan: true, shopping: true, cooking: false, timers: false },
    );
    expect(grant).toContain('The new permission could not be saved, so it is not active');
    expect(grant).not.toContain('may return after restarting');

    const both = describeKitchenAuthorityPersistenceFailure(
      { plan: true, shopping: true, cooking: false, timers: false },
      { plan: true, shopping: false, cooking: true, timers: false },
    );
    expect(both).toContain('Removed permissions are now disabled for this application session');
    expect(both).toContain('new permission could not be saved and is not active');
  });
});
