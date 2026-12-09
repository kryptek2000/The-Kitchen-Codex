/**
 * ACI-02C — stable, opaque Vault scope for device-local draft continuity.
 *
 * The live Vault lifecycle changes during transitions and may change across a
 * restart; it is a write guard, not the durable draft identity. This scope is
 * derived from the stable Vault locator (hashed, never exposed) so a draft can
 * survive close/reopen and restart for the SAME Vault while never crossing to a
 * different Vault. The starter Vault has its own fixed scope.
 */

import { nutritionAuthorityVaultScope } from '../core/shiso/nutritionAuthority';

export interface ShisoDraftVaultScopeInput {
  /** Stable filesystem nutrition authority scope, when already available. */
  readonly nutritionAuthorityScope?: string;
  readonly accessType: string;
  readonly isConnected: boolean;
  readonly vaultPath?: string;
  readonly rememberedVaultName?: string;
}

export function shisoDraftVaultScopeFor(input: ShisoDraftVaultScopeInput): string {
  if (input.nutritionAuthorityScope !== undefined && input.nutritionAuthorityScope.length > 0) {
    return input.nutritionAuthorityScope;
  }
  const locator = input.vaultPath ?? input.rememberedVaultName ?? '';
  if (input.accessType === 'uploaded_folder') {
    return nutritionAuthorityVaultScope({ kind: 'uploaded', locator: locator || 'uploaded-folder' });
  }
  if (input.accessType !== 'starter_vault' && locator.length > 0) {
    return nutritionAuthorityVaultScope({ kind: 'vault', locator });
  }
  return nutritionAuthorityVaultScope({ kind: 'starter', locator: 'signature-nine' });
}
