/**
 * ASA-04B — safe canonical localization of externally linked recipe images.
 *
 * Reuses the established platform boundaries:
 *   - the injected RemoteImageDownloader targets only the server SSRF proxy;
 *   - the existing AssetAdapter/VaultAdapter own all binary/Markdown writes;
 *   - the existing collision-safe allocator never overwrites an asset;
 *   - the existing generated-image validation boundary revalidates actual bytes.
 *
 * The operation is conditional on the exact expected recipe revision AND the
 * exact external image reference. The original Markdown/image relationship is
 * preserved on every failure. No generated image is ever substituted for a
 * failed download.
 */

import type { AssetAdapter, RemoteImageDownloader } from './adapters/AssetAdapter';
import type { VaultAdapter } from './adapters/VaultAdapter';
import {
  assessRecipeImageHealth,
  classifyRemoteImageRef,
  isValidRecipeContentHash,
  isValidVaultSessionId,
  validateGeneratedImage,
  validateGeneratedImageDecodable,
} from '../core/recipeImage';
import {
  hashCanonicalMarkdown,
} from './recipeImageSave';
import {
  parseObsidianRecipeMarkdown,
  serializeRecipePreservingContent,
} from '../utils/markdownParser';
import { withGeneratedSaveLock } from './createForMe';
import { AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE, commitImageMarkdownTransaction, hasConditionalMarkdownWrite } from './recipeImagePersistence';
import { validateRecipeAssetReferences } from '../utils/assetReferences';
import {
  createAssetAdapterAllocationStore,
  createCollisionSafeImageAsset,
  sanitizeImageAssetTitle,
} from '../core/imageAssetAllocation';

interface LocalizationAssetScope {
  isActive(): boolean;
  isAccepting(): boolean;
  ownsUrl(url?: string): boolean;
  registerAsset(path: string, file: Blob): { blobUrl?: string } | null;
}

export interface LocalizeRecipeImageInput {
  readonly recipePath: string;
  readonly recipeTitle: string;
  readonly expectedImageRef: string;
  readonly expectedRecipeContentHash: string;
  readonly activeVaultSessionId: string;
  readonly approved: boolean;
  readonly signal?: AbortSignal;
}

export interface LocalizeRecipeImageDeps {
  readonly vault: VaultAdapter;
  readonly asset: AssetAdapter;
  readonly downloadRemoteImage: RemoteImageDownloader;
  readonly assetScope?: LocalizationAssetScope;
  readonly now?: () => Date;
}

export interface LocalizedRecipeImageResult {
  readonly imagePath: string;
  readonly previousImageRef: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly localizedAt: string;
  readonly registration?: 'registered' | 'failed' | 'skipped-inactive' | 'unavailable';
  readonly blobUrl?: string;
}

export type RecipeImageLocalizationConflictReason =
  | 'NOT_APPROVED'
  | 'INVALID_EXPECTED_REFERENCE'
  | 'INVALID_REQUEST'
  | 'VAULT_CHANGED'
  | 'RECIPE_CHANGED'
  | 'IMAGE_CHANGED'
  | 'DOWNLOAD_FAILED'
  | 'INVALID_IMAGE'
  | 'ASSET_PATH_EXHAUSTED'
  | 'ASSET_WRITE_UNVERIFIED'
  | 'ASSET_REFERENCE_INVALID'
  | 'PERSISTENCE_FAILED'
  | 'PERSISTENCE_UNVERIFIED';

export class RecipeImageLocalizationConflictError extends Error {
  readonly reason: RecipeImageLocalizationConflictReason;
  constructor(reason: RecipeImageLocalizationConflictReason, message: string) {
    super(message);
    this.name = 'RecipeImageLocalizationConflictError';
    this.reason = reason;
  }
}

const MAX_COLLISION_ATTEMPTS = 100;

function normalizedContentType(raw: unknown): string {
  const media = String(raw ?? '').split(';')[0].trim().toLowerCase();
  return media === 'image/jpg' ? 'image/jpeg' : media;
}

function extensionFor(contentType: string): string {
  if (contentType === 'image/png') return 'png';
  if (contentType === 'image/webp') return 'webp';
  if (contentType === 'image/avif') return 'avif';
  if (contentType === 'image/jpeg') return 'jpg';
  return '';
}

async function readExpectedMarkdown(deps: LocalizeRecipeImageDeps, input: LocalizeRecipeImageInput) {
  let markdown: string;
  try {
    markdown = await deps.vault.readText(input.recipePath);
  } catch {
    throw new RecipeImageLocalizationConflictError(
      'RECIPE_CHANGED',
      'The recipe is no longer available in the active Vault. Nothing was changed.',
    );
  }
  const currentHash = await hashCanonicalMarkdown(markdown);
  if (currentHash !== input.expectedRecipeContentHash) {
    throw new RecipeImageLocalizationConflictError(
      'RECIPE_CHANGED',
      'The recipe changed since this localization was prepared. Nothing was changed.',
    );
  }
  const fileName = input.recipePath.split('/').pop() || input.recipePath;
  const recipe = parseObsidianRecipeMarkdown(markdown, fileName, input.recipePath);
  if (String(recipe.image ?? '') !== input.expectedImageRef) {
    throw new RecipeImageLocalizationConflictError(
      'IMAGE_CHANGED',
      'The recipe image reference changed since this localization was prepared. Nothing was changed.',
    );
  }
  return { markdown, recipe, fileName };
}

export async function localizeRecipeImageToVault(
  deps: LocalizeRecipeImageDeps,
  input: LocalizeRecipeImageInput,
): Promise<LocalizedRecipeImageResult> {
  if (input.approved !== true) {
    throw new RecipeImageLocalizationConflictError('NOT_APPROVED', 'Image localization was not approved.');
  }
  if (!input.recipePath || !input.recipeTitle) {
    throw new RecipeImageLocalizationConflictError('INVALID_REQUEST', 'Image localization is missing its recipe target.');
  }
  if (!isValidVaultSessionId(input.activeVaultSessionId)) {
    throw new RecipeImageLocalizationConflictError('VAULT_CHANGED', 'The active Vault session is not valid. Nothing was downloaded.');
  }
  if (!isValidRecipeContentHash(input.expectedRecipeContentHash)) {
    throw new RecipeImageLocalizationConflictError('RECIPE_CHANGED', 'The expected recipe revision is invalid. Nothing was downloaded.');
  }
  if (classifyRemoteImageRef(input.expectedImageRef) !== 'remote_present') {
    throw new RecipeImageLocalizationConflictError(
      'INVALID_EXPECTED_REFERENCE',
      'The recipe image is not a supported external http(s) reference. Nothing was downloaded.',
    );
  }
  // Fail closed before contacting any host when this destination cannot
  // provide a conditional Markdown update.
  if (!hasConditionalMarkdownWrite(deps.vault)) {
    throw new RecipeImageLocalizationConflictError(
      'PERSISTENCE_FAILED',
      `${AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE} Nothing was downloaded or changed.`,
    );
  }

  // Pre-download exact-revision/reference check. No host is contacted for a
  // stale or changed recipe.
  await readExpectedMarkdown(deps, input);
  if (input.signal?.aborted) {
    throw new RecipeImageLocalizationConflictError('DOWNLOAD_FAILED', 'Image localization was cancelled. Nothing was changed.');
  }

  let downloaded;
  try {
    downloaded = await deps.downloadRemoteImage.downloadRemoteImage(input.expectedImageRef, {
      ...(input.signal ? { signal: input.signal } : {}),
    });
  } catch {
    throw new RecipeImageLocalizationConflictError(
      'DOWNLOAD_FAILED',
      'The external image could not be downloaded safely. This localization did not change the recipe.',
    );
  }
  if (input.signal?.aborted) {
    throw new RecipeImageLocalizationConflictError('DOWNLOAD_FAILED', 'Image localization was cancelled. Nothing was changed.');
  }
  const declared = normalizedContentType(downloaded.contentType);
  const ext = extensionFor(declared);
  if (!ext) {
    throw new RecipeImageLocalizationConflictError(
      'INVALID_IMAGE',
      'The downloaded content is not a supported raster image type. Nothing was written to the recipe.',
    );
  }
  const validation = validateGeneratedImage({ bytes: downloaded.bytes, contentType: declared });
  if (!validation.valid || validation.detectedMime !== declared) {
    throw new RecipeImageLocalizationConflictError(
      'INVALID_IMAGE',
      'The downloaded bytes are not a valid supported raster image. Nothing was written to the recipe.',
    );
  }
  const decodedValidation = await validateGeneratedImageDecodable({ bytes: downloaded.bytes, contentType: declared });
  if (!decodedValidation.valid || decodedValidation.detectedMime !== declared) {
    throw new RecipeImageLocalizationConflictError(
      'INVALID_IMAGE',
      'The downloaded bytes could not be decoded as a valid supported raster image. Nothing was written to the recipe.',
    );
  }

  return withGeneratedSaveLock(input.recipePath, async () => {
    const current = await readExpectedMarkdown(deps, input);
    const safeTitle = sanitizeImageAssetTitle(input.recipeTitle);
    let chosenAssetPath = '';
    try {
      chosenAssetPath = await createCollisionSafeImageAsset(
        createAssetAdapterAllocationStore(deps.asset),
        safeTitle,
        ext,
        downloaded.bytes,
        declared,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/free image file name/i.test(message)) {
        throw new RecipeImageLocalizationConflictError('ASSET_PATH_EXHAUSTED', 'Could not find a free image file name. Nothing was changed.');
      }
      throw new RecipeImageLocalizationConflictError('ASSET_WRITE_UNVERIFIED', 'The downloaded image could not be verified in the active Vault. Nothing was changed.');
    }

    const recipe = current.recipe;
    recipe.image = chosenAssetPath;
    const referenceValidation = await validateRecipeAssetReferences(
      { asset: deps.asset, assetScope: deps.assetScope },
      recipe,
    );
    if (!referenceValidation.ok) {
      throw new RecipeImageLocalizationConflictError(
        'ASSET_REFERENCE_INVALID',
        referenceValidation.reason || 'The localized image reference is not valid in the active Vault.',
      );
    }
    const updatedMarkdown = serializeRecipePreservingContent(recipe);
    // Conditional canonical commit + readback/health verification + rollback of
    // ONLY this transaction's own exact written content.
    const commit = await commitImageMarkdownTransaction(deps.vault, input.recipePath, {
      expectedMarkdown: current.markdown,
      transactionMarkdown: updatedMarkdown,
      verify: async (readBackMarkdown) => {
        const readBackRecipe = parseObsidianRecipeMarkdown(readBackMarkdown, current.fileName, input.recipePath);
        if (readBackRecipe.image !== chosenAssetPath) {
          return {
            ok: false as const,
            reason: 'ASSET_REFERENCE_INVALID',
            message: 'The recipe image reference could not be verified after writing.',
          };
        }
        const readBackHealth = await assessRecipeImageHealth({ image: readBackRecipe.image }, { asset: deps.asset });
        if (readBackHealth.kind !== 'valid_local') {
          return {
            ok: false as const,
            reason: 'ASSET_WRITE_UNVERIFIED',
            message: 'The localized image asset could not be verified from the canonical recipe.',
          };
        }
        return { ok: true as const };
      },
    });
    if ('status' in commit) {
      if (commit.status === 'unavailable' || commit.status === 'write_failed') {
        throw new RecipeImageLocalizationConflictError('PERSISTENCE_FAILED', commit.message);
      }
      if (
        commit.status === 'unverified_readback' ||
        commit.status === 'verification_failed_restore_unverified'
      ) {
        throw new RecipeImageLocalizationConflictError('PERSISTENCE_UNVERIFIED', commit.message);
      }
      if (
        commit.status === 'conflict_before_write' ||
        commit.status === 'verification_failed_conflict'
      ) {
        throw new RecipeImageLocalizationConflictError('PERSISTENCE_FAILED', commit.message);
      }
      if (
        commit.status === 'verification_failed_restored' ||
        commit.status === 'verification_failed_intact'
      ) {
        const reason: RecipeImageLocalizationConflictReason =
          commit.verificationReason === 'ASSET_WRITE_UNVERIFIED'
            ? 'ASSET_WRITE_UNVERIFIED'
            : 'ASSET_REFERENCE_INVALID';
        throw new RecipeImageLocalizationConflictError(reason, commit.message);
      }
      throw new RecipeImageLocalizationConflictError('PERSISTENCE_FAILED', commit.message);
    }

    let registration: LocalizedRecipeImageResult['registration'] = 'unavailable';
    let blobUrl: string | undefined;
    if (deps.assetScope) {
      if (!deps.assetScope.isActive() || !deps.assetScope.isAccepting()) {
        registration = 'skipped-inactive';
      } else {
        const registered = deps.assetScope.registerAsset(
          chosenAssetPath,
          new Blob([downloaded.bytes as unknown as BlobPart], { type: validation.detectedMime }),
        );
        if (registered) {
          registration = 'registered';
          blobUrl = registered.blobUrl;
        } else {
          registration = 'failed';
        }
      }
    }
    void MAX_COLLISION_ATTEMPTS;
    return {
      imagePath: chosenAssetPath,
      previousImageRef: input.expectedImageRef,
      contentType: validation.detectedMime,
      bytes: downloaded.bytes.length,
      localizedAt: (deps.now ?? (() => new Date()))().toISOString(),
      registration,
      ...(blobUrl ? { blobUrl } : {}),
    };
  });
}
