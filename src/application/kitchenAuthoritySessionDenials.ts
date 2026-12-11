/**
 * ACI-06-F1-R2 — browser-session denial barrier for kitchen authority.
 *
 * The persisted grant may still contain a scope whose removal failed to save.
 * A denial is scoped to the exact Vault and survives an App remount/reconnect
 * within the same browser session. It is intentionally not durable across a
 * full browser restart; the UI must say that previously persisted permissions
 * may return if the storage failure remains unresolved.
 *
 * Only opaque Vault hashes and scope booleans are stored. No paths, recipes,
 * credentials or capabilities are written.
 */

import {
  KITCHEN_AUTHORITY_SCOPE_KEYS,
  type ShisoKitchenAuthorityScopes,
} from '../core/shiso/kitchenAuthority';

export const SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY = 'tkc_shiso_kitchen_authority_denials_v1';

const VAULT_SCOPE_PATTERN = /^vault:[0-9a-f]{64}$/;

function parseDeniedScopes(value: unknown): ShisoKitchenAuthorityScopes | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!KITCHEN_AUTHORITY_SCOPE_KEYS.every((key) => typeof record[key] === 'boolean')) return null;
  const scopes: ShisoKitchenAuthorityScopes = {
    plan: record['plan'] === true,
    shopping: record['shopping'] === true,
    cooking: record['cooking'] === true,
    timers: record['timers'] === true,
  };
  return KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => scopes[key]) ? scopes : null;
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function readKitchenAuthoritySessionDenials(
  target: Storage | null = storage(),
): Map<string, ShisoKitchenAuthorityScopes> {
  const result = new Map<string, ShisoKitchenAuthorityScopes>();
  if (target === null) return result;
  try {
    const raw = target.getItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY);
    if (raw === null) return result;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
    for (const [vaultScope, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!VAULT_SCOPE_PATTERN.test(vaultScope)) continue;
      const scopes = parseDeniedScopes(value);
      if (scopes !== null) result.set(vaultScope, scopes);
    }
  } catch {
    // A malformed or unavailable session store fails closed to no denials.
  }
  return result;
}

export function writeKitchenAuthoritySessionDenials(
  denials: ReadonlyMap<string, ShisoKitchenAuthorityScopes>,
  target: Storage | null = storage(),
): void {
  if (target === null) return;
  try {
    const serialized: Record<string, ShisoKitchenAuthorityScopes> = {};
    let count = 0;
    for (const [vaultScope, scopes] of denials) {
      if (!VAULT_SCOPE_PATTERN.test(vaultScope)) continue;
      if (!KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => scopes[key])) continue;
      serialized[vaultScope] = {
        plan: scopes.plan,
        shopping: scopes.shopping,
        cooking: scopes.cooking,
        timers: scopes.timers,
      };
      count += 1;
    }
    if (count === 0) {
      target.removeItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY);
    } else {
      target.setItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY, JSON.stringify(serialized));
    }
  } catch {
    // Session storage failure keeps the in-memory barrier for this App instance.
  }
}
