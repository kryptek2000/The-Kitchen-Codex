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
import { parseObsidianRecipeMarkdown } from '../utils/markdownParser';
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
  | 'cancelled'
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
  readonly signal?: AbortSignal;
}

export interface LiveVaultAuthorityCheckInput {
  readonly support: RecipeImageRecoverySupport;
  readonly expectedVaultId?: string;
  readonly expectedVaultLifecycle?: string;
  readonly signal?: AbortSignal;
}

export type LiveVaultAuthorityFailure = {
  readonly ok: false;
  readonly code: 'vault_changed' | 'cancelled';
  readonly message: string;
};

/**
 * Shared Vault identity/lifecycle + cancellation check. Called before and after
 * every asynchronous read during pre-dispatch verification so a cancellation or
 * Vault transition can never be followed by a chargeable provider call.
 */
export function checkLiveVaultAuthority(
  input: LiveVaultAuthorityCheckInput,
): LiveVaultAuthorityFailure | null {
  if (input.signal?.aborted) {
    return {
      ok: false,
      code: 'cancelled',
      message: 'The image request was cancelled before provider dispatch. No provider call was made.',
    };
  }
  const { support } = input;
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
  return null;
}

export async function verifyLiveImageTarget(
  input: VerifyLiveImageTargetInput,
): Promise<LiveImageTargetVerification> {
  const { support, expected, operation } = input;
  const authorityInput: LiveVaultAuthorityCheckInput = {
    support,
    ...(input.expectedVaultId !== undefined ? { expectedVaultId: input.expectedVaultId } : {}),
    ...(input.expectedVaultLifecycle !== undefined ? { expectedVaultLifecycle: input.expectedVaultLifecycle } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  };
  const authorityFailure = (): LiveImageTargetVerification | null => {
    const failure = checkLiveVaultAuthority(authorityInput);
    return failure ?? null;
  };

  const initialFailure = authorityFailure();
  if (initialFailure) return initialFailure;

  let live: ObsidianRecipe | null;
  try {
    live = await resolveLiveImageRecipe(support, input.referenceRecipe);
  } catch {
    const afterReadFailure = authorityFailure();
    if (afterReadFailure) return afterReadFailure;
    return {
      ok: false,
      code: 'recipe_unavailable',
      message: 'The current recipe could not be resolved from the active Vault. No provider call was made.',
    };
  }
  const afterResolveFailure = authorityFailure();
  if (afterResolveFailure) return afterResolveFailure;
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

  let canonicalRecipe = live;
  // ASA-04-F2: existing-recipe generation must verify CURRENT canonical storage
  // Markdown at the pre-spend boundary, not only already-loaded app memory.
  // An unsaved recipe draft has no canonical file/path and keeps its existing
  // draft identity without attempting a nonexistent storage read.
  const hasCanonicalFilePath = Boolean(String(input.referenceRecipe.filePath ?? '').trim());
  if (typeof support.readCanonicalRecipeMarkdown === 'function' && hasCanonicalFilePath) {
    if (!expected.filePath) {
      return {
        ok: false,
        code: 'recipe_unavailable',
        message: 'The canonical recipe path is unavailable. No provider call was made.',
      };
    }
    let markdown: string;
    try {
      markdown = await support.readCanonicalRecipeMarkdown(expected.filePath);
      if (typeof markdown !== 'string') throw new Error('invalid markdown');
    } catch {
      const afterReadFailure = authorityFailure();
      if (afterReadFailure) return afterReadFailure;
      return {
        ok: false,
        code: 'recipe_unavailable',
        message: 'The recipe Markdown could not be read from canonical storage. No provider call was made.',
      };
    }
    const afterStorageReadFailure = authorityFailure();
    if (afterStorageReadFailure) return afterStorageReadFailure;
    const fileName = expected.filePath.split('/').pop() || expected.filePath;
    const storedRecipe = parseObsidianRecipeMarkdown(markdown, fileName, expected.filePath);
    if (
      canonicalIdOfRecipe(storedRecipe) !== expected.recipeId ||
      canonicalPathOfRecipe(storedRecipe) !== expected.filePath
    ) {
      return {
        ok: false,
        code: 'target_changed',
        message: 'The canonical recipe identity in storage does not match the authorized target. No provider call was made; quote again.',
      };
    }
    canonicalRecipe = storedRecipe;
  }

  const liveImageRef = imageRefOfRecipe(canonicalRecipe);
  if (liveImageRef !== expected.imageRef) {
    return {
      ok: false,
      code: 'image_changed',
      message: 'The recipe image reference changed after the image quote. No provider call was made; quote again.',
    };
  }

  let liveRevision: string;
  try {
    liveRevision = String(await support.computeContentHash(canonicalRecipe)).toLowerCase();
  } catch {
    const afterHashFailure = authorityFailure();
    if (afterHashFailure) return afterHashFailure;
    return {
      ok: false,
      code: 'revision_changed',
      message: 'The recipe revision could not be verified before generation. No provider call was made.',
    };
  }
  const afterHashFailure = authorityFailure();
  if (afterHashFailure) return afterHashFailure;
  if (liveRevision !== expected.recipeRevision.toLowerCase()) {
    return {
      ok: false,
      code: 'revision_changed',
      message: 'The recipe changed after the image quote. No provider call was made; quote again.',
    };
  }

  const health = await assessRecipeImageHealth({ image: canonicalRecipe.image }, { asset: support.asset });
  const afterHealthFailure = authorityFailure();
  if (afterHealthFailure) return afterHealthFailure;
  const status = shisoImageStatusOfHealth(health);
  if (!imageStatusEligibleForOperation(operation, status)) {
    return {
      ok: false,
      code: 'operation_ineligible',
      message: ineligibilityMessage(operation, status, boundedText(canonicalRecipe.title, 120) || expected.recipeId),
    };
  }
  const finalFailure = authorityFailure();
  if (finalFailure) return finalFailure;
  return {
    ok: true,
    recipe: canonicalRecipe,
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
