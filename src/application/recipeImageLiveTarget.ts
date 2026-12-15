/**
 * ASA-04-F1 — live application-authority verification before a chargeable image
 * generation dispatch.
 *
 * A quote/preview binds a target snapshot (canonical recipe id/path, canonical
 * Markdown revision, current image reference, Vault session/lifecycle and
 * operation). Immediately before each provider call the controller re-resolves
 * the live canonical recipe through the application authority and verifies the
 * snapshot again; stale, removed or changed targets fail closed with zero
 * provider calls and a truthful per-target result.
 */

import type { ObsidianRecipe } from '../types';
import { assessRecipeImageHealth } from '../core/recipeImage';
import { normalizeCanonicalPath } from '../core/recipeIdentity';
import {
  imageStatusEligibleForOperation,
  shisoImageStatusOfHealth,
  type ShisoImageOperation,
  type ShisoImageStatus,
} from '../core/shiso/imageTask';
import type { RecipeImageRecoverySupport } from './recipeImageRecovery';

export interface LiveImageTargetSnapshot {
  readonly recipeId: string;
  readonly filePath: string;
  readonly recipeRevision: string;
  readonly imageRef: string;
}

export type LiveImageTargetFailureCode =
  | 'vault_changed'
  | 'recipe_unavailable'
  | 'target_changed'
  | 'revision_changed'
  | 'image_changed'
  | 'operation_ineligible';

export type LiveImageTargetVerification =
  | {
      readonly ok: true;
      readonly recipe: ObsidianRecipe;
      readonly recipeRevision: string;
      readonly filePath: string;
      readonly imageRef: string;
      readonly imageStatus: ShisoImageStatus;
    }
  | {
      readonly ok: false;
      readonly code: LiveImageTargetFailureCode;
      readonly message: string;
    };

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function canonicalPathOfRecipe(recipe: ObsidianRecipe): string {
  return normalizeCanonicalPath(recipe.filePath || recipe.fileName || recipe.id);
}

export function canonicalIdOfRecipe(recipe: ObsidianRecipe): string {
  return boundedText(recipe.id, 240);
}

export function imageRefOfRecipe(recipe: ObsidianRecipe): string {
  return typeof recipe.image === 'string' ? recipe.image : '';
}

export async function resolveLiveImageRecipe(
  support: RecipeImageRecoverySupport,
  reference: ObsidianRecipe,
): Promise<ObsidianRecipe | null> {
  if (typeof support.resolveCurrentRecipe === 'function') {
    return await support.resolveCurrentRecipe(reference);
  }
  // Isolated/legacy controller tests without a live lookup preserve the
  // supplied canonical object; in-app surfaces inject the live authority.
  return reference;
}

export function ineligibilityMessage(operation: ShisoImageOperation, status: ShisoImageStatus, title: string): string {
  if (operation === 'replace') {
    if (status === 'missing') return `The recipe "${title}" has no existing image to replace. No provider call was made.`;
    return `The recipe "${title}" is not eligible for replacement (${status}). No provider call was made.`;
  }
  if (status === 'valid' || status === 'external') {
    return `The recipe "${title}" already has an image. No provider call was made; ask explicitly to replace it.`;
  }
  if (status === 'unknown') {
    return `The recipe "${title}" has an unverified image state. No provider call was made.`;
  }
  return `The recipe "${title}" is not eligible for generation (${status}). No provider call was made.`;
}

export interface VerifyLiveImageTargetInput {
  readonly support: RecipeImageRecoverySupport;
  readonly referenceRecipe: ObsidianRecipe;
  readonly expected: LiveImageTargetSnapshot;
  readonly operation: ShisoImageOperation;
  readonly expectedVaultId?: string;
  readonly expectedVaultLifecycle?: string;
}

export async function verifyLiveImageTarget(
  input: VerifyLiveImageTargetInput,
): Promise<LiveImageTargetVerification> {
  const { support, expected, operation } = input;

  if (input.expectedVaultId !== undefined && support.vaultSessionId !== input.expectedVaultId) {
    return {
      ok: false,
      code: 'vault_changed',
      message: 'The active Vault changed after the image quote. No provider call was made.',
    };
  }
  if (input.expectedVaultLifecycle !== undefined && typeof support.getVaultLifecycle === 'function') {
    let liveLifecycle: string | undefined;
    try {
      liveLifecycle = support.getVaultLifecycle();
    } catch {
      liveLifecycle = undefined;
    }
    if (liveLifecycle !== input.expectedVaultLifecycle) {
      return {
        ok: false,
        code: 'vault_changed',
        message: 'The active Vault changed after the image quote. No provider call was made.',
      };
    }
  }

  let live: ObsidianRecipe | null;
  try {
    live = await resolveLiveImageRecipe(support, input.referenceRecipe);
  } catch {
    return {
      ok: false,
      code: 'recipe_unavailable',
      message: 'The current recipe could not be resolved from the active Vault. No provider call was made.',
    };
  }
  if (live === null) {
    return {
      ok: false,
      code: 'recipe_unavailable',
      message: 'The recipe is no longer available in the active Vault. No provider call was made.',
    };
  }

  const liveId = canonicalIdOfRecipe(live);
  const livePath = canonicalPathOfRecipe(live);
  if (liveId !== expected.recipeId || livePath !== expected.filePath) {
    return {
      ok: false,
      code: 'target_changed',
      message: 'The canonical recipe target changed after the image quote. No provider call was made; quote again.',
    };
  }

  const liveImageRef = imageRefOfRecipe(live);
  if (liveImageRef !== expected.imageRef) {
    return {
      ok: false,
      code: 'image_changed',
      message: 'The recipe image reference changed after the image quote. No provider call was made; quote again.',
    };
  }

  let liveRevision: string;
  try {
    liveRevision = String(await support.computeContentHash(live)).toLowerCase();
  } catch {
    return {
      ok: false,
      code: 'revision_changed',
      message: 'The recipe revision could not be verified before generation. No provider call was made.',
    };
  }
  if (liveRevision !== expected.recipeRevision.toLowerCase()) {
    return {
      ok: false,
      code: 'revision_changed',
      message: 'The recipe changed after the image quote. No provider call was made; quote again.',
    };
  }

  const health = await assessRecipeImageHealth({ image: live.image }, { asset: support.asset });
  const status = shisoImageStatusOfHealth(health);
  if (!imageStatusEligibleForOperation(operation, status)) {
    return {
      ok: false,
      code: 'operation_ineligible',
      message: ineligibilityMessage(operation, status, boundedText(live.title, 120) || expected.recipeId),
    };
  }
  return {
    ok: true,
    recipe: live,
    recipeRevision: liveRevision,
    filePath: livePath,
    imageRef: liveImageRef,
    imageStatus: status,
  };
}

export function snapshotOfRecipe(recipe: ObsidianRecipe, revision: string): LiveImageTargetSnapshot {
  return {
    recipeId: canonicalIdOfRecipe(recipe),
    filePath: canonicalPathOfRecipe(recipe),
    recipeRevision: revision.toLowerCase(),
    imageRef: imageRefOfRecipe(recipe),
  };
}
