import { describe, expect, it } from 'vitest';

import {
  SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY,
  readKitchenAuthoritySessionDenials,
  writeKitchenAuthoritySessionDenials,
} from '../../src/application/kitchenAuthoritySessionDenials';

const A = `vault:${'a'.repeat(64)}`;
const B = `vault:${'b'.repeat(64)}`;

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear: () => { values.clear(); },
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
}

describe('ACI-06-F1-R2 — per-Vault session denials', () => {
  it('round-trips denials per Vault and never leaks a denial across Vaults', () => {
    const storage = memoryStorage();
    writeKitchenAuthoritySessionDenials(new Map([
      [A, { plan: false, shopping: true, cooking: false, timers: false }],
      [B, { plan: true, shopping: false, cooking: false, timers: false }],
    ]), storage);
    const restored = readKitchenAuthoritySessionDenials(storage);
    expect(restored.get(A)?.shopping).toBe(true);
    expect(restored.get(A)?.plan).toBe(false);
    expect(restored.get(B)?.plan).toBe(true);
    expect(restored.get(B)?.shopping).toBe(false);
    expect(restored.has(`vault:${'c'.repeat(64)}`)).toBe(false);
  });

  it('prunes an entry whose denials were explicitly cleared', () => {
    const storage = memoryStorage();
    writeKitchenAuthoritySessionDenials(new Map([
      [A, { plan: false, shopping: true, cooking: false, timers: false }],
      [B, { plan: true, shopping: false, cooking: false, timers: false }],
    ]), storage);
    writeKitchenAuthoritySessionDenials(new Map([
      [A, { plan: false, shopping: false, cooking: false, timers: false }],
      [B, { plan: true, shopping: false, cooking: false, timers: false }],
    ]), storage);
    const restored = readKitchenAuthoritySessionDenials(storage);
    expect(restored.has(A)).toBe(false);
    expect(restored.get(B)?.plan).toBe(true);
  });

  it('removes the session key after all denials are cleared', () => {
    const storage = memoryStorage();
    writeKitchenAuthoritySessionDenials(new Map([
      [A, { plan: false, shopping: true, cooking: false, timers: false }],
    ]), storage);
    expect(storage.getItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY)).not.toBeNull();
    writeKitchenAuthoritySessionDenials(new Map([
      [A, { plan: false, shopping: false, cooking: false, timers: false }],
    ]), storage);
    expect(storage.getItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY)).toBeNull();
  });

  it('ignores malformed values and never trusts a non-Vault key', () => {
    const storage = memoryStorage();
    storage.setItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY, JSON.stringify({
      '/home/person/Recipes': { shopping: true },
      [A]: { shopping: 'yes' },
      [B]: { plan: true, shopping: false, cooking: false, timers: false },
    }));
    const restored = readKitchenAuthoritySessionDenials(storage);
    expect(restored.size).toBe(1);
    expect(restored.get(B)?.plan).toBe(true);
  });
});
