import { describe, expect, it } from 'vitest';
import { shisoDraftVaultScopeFor } from '../../src/application/shisoDraftVaultScope';

const base = {
  accessType: 'filesystem_api',
  isConnected: true,
};

describe('ACI-02C stable draft Vault scope', () => {
  it('keeps two disposable Vaults in different scopes', () => {
    const a = shisoDraftVaultScopeFor({ ...base, vaultPath: '/tmp/aci02-vault-a' });
    const b = shisoDraftVaultScopeFor({ ...base, vaultPath: '/tmp/aci02-vault-b' });
    expect(a).toMatch(/^vault:[0-9a-f]{64}$/);
    expect(b).toMatch(/^vault:[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it('keeps the same Vault stable across connection/restart-shaped status changes', () => {
    const connected = shisoDraftVaultScopeFor({ ...base, vaultPath: '/tmp/aci02-vault-a' });
    const remembered = shisoDraftVaultScopeFor({
      ...base,
      isConnected: false,
      vaultPath: '/tmp/aci02-vault-a',
      rememberedVaultName: 'ACI-02 Vault A',
    });
    // The locator is the stable Vault path; connection/lifecycle changes do not
    // create a new draft scope.
    expect(remembered).toBe(connected);
  });

  it('prefers the existing stable nutrition authority scope for filesystem Vaults', () => {
    const existing = `vault:${'a'.repeat(64)}`;
    expect(shisoDraftVaultScopeFor({
      ...base,
      nutritionAuthorityScope: existing,
      vaultPath: '/tmp/aci02-vault-a',
    })).toBe(existing);
  });

  it('gives the starter Vault its own fixed scope', () => {
    const starter = shisoDraftVaultScopeFor({
      accessType: 'starter_vault',
      isConnected: false,
    });
    const personal = shisoDraftVaultScopeFor({ ...base, vaultPath: '/tmp/aci02-vault-a' });
    expect(starter).toMatch(/^vault:[0-9a-f]{64}$/);
    expect(starter).not.toBe(personal);
  });
});
