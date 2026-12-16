/**
 * Application-controlled request/acceptance evidence capture for pending SHISO
 * culinary judgments. Never derived from model output.
 */

import {
  buildCookingEvidenceBinding,
  cookingLiveRowsRevision,
  cookingRecipeContentRevision,
  cookingTargetEvidenceFromLiveRow,
  cookingTargetEvidenceFromPreview,
  type ShisoCookingEvidenceBinding,
  type ShisoCookingTargetEvidence,
} from '../core/shiso/cookingEvidenceBinding';
import { shisoVaultScopeFingerprint } from './shisoVaultCapabilities';

export interface CookingEvidenceToolContextLike {
  readonly recipe: unknown;
  readonly nutrition: {
    readonly rows: ReadonlyArray<unknown>;
    readonly preview?: unknown;
    readonly recipeDigest?: string | null;
    readonly recipeKey?: string | null;
    readonly sessionIdentity?: string | null;
    readonly reviewIdentity?: string;
    readonly reviewRevision?: string | null;
  } | null;
  readonly vault?: {
    readonly getStatus: () => unknown;
  };
}

export function captureCookingEvidenceFromToolContext(
  ctx: CookingEvidenceToolContextLike,
  lineRefs: ReadonlyArray<string>,
): ShisoCookingEvidenceBinding | null {
  const nutrition = ctx.nutrition;
  if (nutrition === null || nutrition === undefined) return null;
  const preview = nutrition.preview ?? null;
  const targets: ShisoCookingTargetEvidence[] = [];
  for (const lineRef of lineRefs) {
    const fromPreview = cookingTargetEvidenceFromPreview(preview, lineRef);
    if (fromPreview !== null) {
      targets.push(fromPreview);
      continue;
    }
    const row = nutrition.rows.find((candidate) => {
      if (candidate === null || typeof candidate !== 'object') return false;
      return (candidate as Record<string, unknown>)['line_ref'] === lineRef;
    });
    const fromRow = cookingTargetEvidenceFromLiveRow(row, lineRef);
    if (fromRow === null) return null;
    targets.push(fromRow);
  }
  let vaultStatus: unknown = null;
  if (ctx.vault !== undefined) {
    try {
      vaultStatus = ctx.vault.getStatus();
    } catch {
      vaultStatus = null;
    }
  }
  const vaultRecord = vaultStatus !== null && typeof vaultStatus === 'object'
    ? vaultStatus as Record<string, unknown>
    : null;
  const vaultScope = vaultRecord !== null
    ? shisoVaultScopeFingerprint(vaultStatus as never)
    : '';
  const vaultLifecycle = vaultRecord !== null && typeof vaultRecord['lifecycle_id'] === 'string'
    ? vaultRecord['lifecycle_id']
    : '';
  const previewRecord = preview !== null && typeof preview === 'object'
    ? preview as Record<string, unknown>
    : null;
  const previewIngredientDigest = typeof previewRecord?.['ingredient_digest'] === 'string'
    ? previewRecord['ingredient_digest'] as string
    : (typeof nutrition.recipeDigest === 'string' ? nutrition.recipeDigest : '');
  const previewStatus = typeof previewRecord?.['status'] === 'string'
    ? previewRecord['status'] as string
    : '';
  return buildCookingEvidenceBinding({
    recipeKey: typeof nutrition.recipeKey === 'string' ? nutrition.recipeKey : '',
    recipeRevision: cookingRecipeContentRevision(ctx.recipe),
    sessionIdentity: typeof nutrition.sessionIdentity === 'string' ? nutrition.sessionIdentity : '',
    reviewIdentity: typeof nutrition.reviewIdentity === 'string' ? nutrition.reviewIdentity : '',
    reviewRevision: typeof nutrition.reviewRevision === 'string' ? nutrition.reviewRevision : '',
    previewIngredientDigest,
    previewStatus,
    rowsDigest: cookingLiveRowsRevision(nutrition.rows),
    vaultScope,
    vaultLifecycle,
    targets,
  });
}
