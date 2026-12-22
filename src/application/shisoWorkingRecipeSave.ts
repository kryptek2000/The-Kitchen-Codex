/**
 * UI-04 — explicit canonical save of a working recipe + its staged image.
 *
 * The staged image was generated BEFORE any Vault write. This transaction is the
 * only place that turns it into persistent Vault state, and it reuses the
 * existing canonical mechanisms:
 *   - the same generated recipe -> ObsidianRecipe adaptation and serializer;
 *   - the same per-recipe-path async lock and collision refusal;
 *   - the same generated-image byte/MIME/decode validation before any write;
 *   - the same collision-free `Assets/` allocation (never overwrite);
 *   - exact readback verification of Markdown + image reference + asset bytes;
 *   - honest partial-failure reporting and asset cleanup only when the recipe
 *     was NOT written.
 *
 * Nothing is reported as saved until both canonical writes have been read back
 * and verified.
 */

import type { GeneratedRecipeDraft, GeneratedRecipeProvenance } from '../schema/generatedRecipe';
import type { ObsidianRecipe } from '../types';
import type { AssetAdapter } from './adapters/AssetAdapter';
import type { VaultAdapter } from './adapters/VaultAdapter';
import {
  validateGeneratedImage,
  validateGeneratedImageDecodable,
  isValidRecipeContentHash,
  isValidVaultSessionId,
} from '../core/recipeImage';
import {
  GeneratedRecipePathCollisionError,
  generatedDraftToObsidianRecipe,
  resolveGeneratedRecipeSavePath,
  withGeneratedSaveLock,
} from './createForMe';
import {
  RecipeImageSaveConflictError,
  type GeneratedImageSaveResult,
  type RecipeImagePreviewSource,
} from './recipeImageSave';
import { saveRecipeWithVaultAdapter } from './vaultRecipe';
import { parseObsidianRecipeMarkdown, serializeRecipePreservingContent } from '../utils/markdownParser';
import { validateRecipeAssetReferences } from '../utils/assetReferences';
import { hashWorkingRecipeDraft } from './shisoWorkingRecipe';

interface WorkingAssetScope {
  isActive(): boolean;
  isAccepting(): boolean;
  registerAsset(path: string, file: Blob): { blobUrl?: string } | null;
  ownsUrl(url?: string): boolean;
}

export interface SaveWorkingRecipeWithStagedImageInput {
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  /** SHA-256 of the exact draft revision the staged image was generated for. */
  readonly expectedRevisionHash: string;
  readonly token: string;
  readonly activeVaultSessionId: string;
  readonly approved: true;
  readonly now?: () => Date;
  /** Optional bounded visual direction was already bound into the server quote. */
  readonly stagedPreview?: {
    readonly contentType?: string;
    readonly provider?: string;
    readonly model?: string;
  };
  /**
   * Exact application-prepared recipe (for example a verified imported recipe
   * with source metadata/attribution). When present it is persisted instead of
   * re-adapting the draft through the generated-recipe path.
   */
  readonly preparedRecipe?: ObsidianRecipe;
}

export interface SaveWorkingRecipeWithStagedImageResult {
  readonly recipe: ObsidianRecipe;
  readonly image: GeneratedImageSaveResult;
}

export interface SaveWorkingRecipeImageDeps {
  readonly vault: VaultAdapter;
  readonly asset: AssetAdapter;
  readonly previewSource: RecipeImagePreviewSource;
  readonly assetScope?: WorkingAssetScope;
  readonly now?: () => Date;
}

const MAX_ASSET_COLLISION_ATTEMPTS = 100;

function assetExtension(contentType: string): string {
  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/avif') return 'avif';
  return 'jpg';
}

function sanitizeAssetTitle(title: string): string {
  return String(title ?? '').replace(/[/\\?%*:|"<>]/g, '-').trim() || 'Recipe Photo';
}

function sanitizeProvenanceValue(value: unknown): string {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 100);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

async function cleanupUnreferencedAsset(
  vault: VaultAdapter,
  asset: AssetAdapter,
  recipePath: string,
  assetPath: string,
): Promise<boolean> {
  try {
    const recipeExists = await vault.exists(recipePath);
    if (recipeExists) return false;
    await asset.delete(assetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Saves the complete working recipe + staged image through existing canonical
 * persistence. `approved: true` is the explicit user save authorization.
 */
export async function saveWorkingRecipeWithStagedImageToVault(
  deps: SaveWorkingRecipeImageDeps,
  input: SaveWorkingRecipeWithStagedImageInput,
): Promise<SaveWorkingRecipeWithStagedImageResult> {
  if (input.approved !== true) {
    throw new RecipeImageSaveConflictError('NOT_APPROVED', 'Saving the staged image requires explicit approval.');
  }
  if (!input.token || !input.draft || !input.provenance) {
    throw new RecipeImageSaveConflictError('PREVIEW_INVALID', 'The staged image or working recipe is missing.');
  }
  if (
    !isValidRecipeContentHash(input.expectedRevisionHash)
    || !isValidVaultSessionId(input.activeVaultSessionId)
  ) {
    throw new RecipeImageSaveConflictError('RECIPE_CHANGED', 'The working recipe revision could not be verified before saving.');
  }
  const currentHash = await hashWorkingRecipeDraft(input.draft);
  if (currentHash !== input.expectedRevisionHash.toLowerCase()) {
    throw new RecipeImageSaveConflictError(
      'RECIPE_CHANGED',
      'The working recipe changed after this image was generated. Please generate the image again or save without it.',
    );
  }

  // Trusted preview resolution + explicit revision/session binding.
  let preview;
  try {
    preview = await deps.previewSource.resolvePreview(input.token);
  } catch {
    preview = undefined;
  }
  if (!preview || !preview.bytes || preview.bytes.length === 0) {
    throw new RecipeImageSaveConflictError('PREVIEW_UNAVAILABLE', 'The image preview has expired. Please generate it again.');
  }
  const byteValidation = validateGeneratedImage({ bytes: preview.bytes, contentType: preview.contentType });
  if (!byteValidation.valid || !byteValidation.detectedMime) {
    throw new RecipeImageSaveConflictError('PREVIEW_INVALID', 'The image preview is not a usable image. Please generate it again.');
  }
  const decoded = await validateGeneratedImageDecodable({ bytes: preview.bytes, contentType: preview.contentType });
  if (!decoded.valid || !decoded.detectedMime) {
    throw new RecipeImageSaveConflictError('PREVIEW_INVALID', 'The image preview could not be decoded as a valid raster image. Please generate it again.');
  }
  if (!isValidRecipeContentHash(preview.recipeContentHash)
    || preview.recipeContentHash.toLowerCase() !== input.expectedRevisionHash.toLowerCase()) {
    throw new RecipeImageSaveConflictError(
      'RECIPE_CHANGED',
      'The working recipe changed after this image was generated. Please generate the image again or save without it.',
    );
  }
  // Draft-scope previews carry no vaultSessionId (explicit no-vault server
  // scope). If a preview was generated with a Vault binding, it must match.
  if (preview.vaultSessionId && preview.vaultSessionId !== input.activeVaultSessionId) {
    throw new RecipeImageSaveConflictError('VAULT_CHANGED', 'The active Vault changed since this image was generated. Please generate it again.');
  }

  const now = input.now ?? deps.now ?? (() => new Date());
  const recipe = input.preparedRecipe ?? generatedDraftToObsidianRecipe({
    draft: input.draft,
    provenance: input.provenance,
    now,
  });
  const savedPath = resolveGeneratedRecipeSavePath(recipe);

  return withGeneratedSaveLock(savedPath, async () => {
    if (await deps.vault.exists(savedPath)) {
      throw new GeneratedRecipePathCollisionError(savedPath);
    }

    const safeTitle = sanitizeAssetTitle(input.draft.title);
    const ext = assetExtension(decoded.detectedMime ?? preview!.contentType);
    let chosenAssetPath: string | undefined;
    for (let attempt = 0; attempt <= MAX_ASSET_COLLISION_ATTEMPTS; attempt += 1) {
      const candidate = attempt === 0
        ? `Assets/${safeTitle}.${ext}`
        : `Assets/${safeTitle} (${attempt}).${ext}`;
      if (await deps.asset.exists(candidate)) continue;
      try {
        if (typeof deps.asset.writeExclusive === 'function') {
          await deps.asset.writeExclusive(candidate, preview!.bytes, decoded.detectedMime);
        } else {
          await deps.asset.write(candidate, preview!.bytes, decoded.detectedMime);
        }
        chosenAssetPath = candidate;
        break;
      } catch (error) {
        if ((error as { name?: unknown })?.name === 'AssetPathCollisionError'
          || (error as { code?: unknown })?.code === 'ASSET_PATH_COLLISION') {
          continue;
        }
        // Failed write: best-effort cleanup of this unallocated exact path.
        try {
          if (await deps.asset.exists(candidate)) {
            const recipeExistsBefore = await deps.vault.exists(savedPath).catch(() => false);
            if (!recipeExistsBefore) await deps.asset.delete(candidate);
          }
        } catch {
          // Preserve the primary write error below.
        }
        throw new RecipeImageSaveConflictError(
          'PERSISTENCE_FAILED',
          'The generated image could not be written to the Vault. Nothing was saved.',
        );
      }
    }
    if (!chosenAssetPath) {
      throw new RecipeImageSaveConflictError('ASSET_PATH_EXHAUSTED', 'Could not find a free image file name.');
    }

    try {
      const written = await deps.asset.read(chosenAssetPath);
      if (!written || !sameBytes(written, preview!.bytes)) {
        throw new RecipeImageSaveConflictError(
          'ASSET_WRITE_UNVERIFIED',
          'The generated image could not be verified in the active Vault. The recipe was not saved.',
        );
      }
    } catch (error) {
      if (error instanceof RecipeImageSaveConflictError) {
        await cleanupUnreferencedAsset(deps.vault, deps.asset, savedPath, chosenAssetPath);
        throw error;
      }
      await cleanupUnreferencedAsset(deps.vault, deps.asset, savedPath, chosenAssetPath);
      throw new RecipeImageSaveConflictError(
        'ASSET_WRITE_UNVERIFIED',
        'The generated image could not be verified in the active Vault. The recipe was not saved.',
      );
    }

    const generatedAt = now().toISOString();
    const provider = sanitizeProvenanceValue(preview.provider) || 'unknown';
    const model = sanitizeProvenanceValue(preview.model) || 'unknown';
    const nextFrontmatter: Record<string, unknown> = { ...(recipe.frontmatter || {}) };
    delete nextFrontmatter['codex_representative_image'];
    nextFrontmatter['codex_generated_image'] = {
      generated: true,
      provider,
      model,
      generated_at: generatedAt,
    };
    const recipeWithImage: ObsidianRecipe = {
      ...recipe,
      image: chosenAssetPath,
      frontmatter: nextFrontmatter,
    };
    const referenceValidation = await validateRecipeAssetReferences(
      { asset: deps.asset, assetScope: deps.assetScope },
      recipeWithImage,
    );
    if (!referenceValidation.ok) {
      await cleanupUnreferencedAsset(deps.vault, deps.asset, savedPath, chosenAssetPath);
      throw new RecipeImageSaveConflictError(
        'ASSET_REFERENCE_INVALID',
        referenceValidation.reason || 'The recipe contains an image reference that is not valid in the active Vault.',
      );
    }

    let expectedMarkdown: string;
    try {
      expectedMarkdown = serializeRecipePreservingContent(recipeWithImage);
    } catch {
      await cleanupUnreferencedAsset(deps.vault, deps.asset, savedPath, chosenAssetPath);
      throw new RecipeImageSaveConflictError('PERSISTENCE_FAILED', 'The recipe could not be prepared for saving. Nothing was saved.');
    }

    try {
      await saveRecipeWithVaultAdapter(deps.vault, recipeWithImage);
    } catch {
      const recipeExists = await deps.vault.exists(savedPath).catch(() => true);
      if (!recipeExists) {
        const cleaned = await cleanupUnreferencedAsset(deps.vault, deps.asset, savedPath, chosenAssetPath);
        throw new RecipeImageSaveConflictError(
          'PERSISTENCE_FAILED',
          cleaned
            ? 'The recipe Markdown could not be written. The staged image asset was removed; nothing was saved.'
            : 'The recipe Markdown could not be written and the staged image asset could not be removed. Refresh the Vault before retrying.',
        );
      }
      throw new RecipeImageSaveConflictError(
        'PERSISTENCE_UNVERIFIED',
        'The recipe write did not complete cleanly. The image asset was preserved so the Vault is not left with a broken image reference. Refresh the Vault before retrying.',
      );
    }

    let readback: string;
    try {
      readback = await deps.vault.readText(savedPath);
    } catch {
      throw new RecipeImageSaveConflictError(
        'PERSISTENCE_UNVERIFIED',
        'The recipe could not be read back from the Vault, so persistence was not confirmed. Refresh the Vault before retrying.',
      );
    }
    if (readback !== expectedMarkdown) {
      throw new RecipeImageSaveConflictError(
        'PERSISTENCE_UNVERIFIED',
        'The saved recipe did not match the verified Vault contents, so persistence was not confirmed. Refresh the Vault before retrying.',
      );
    }
    const fileName = savedPath.split('/').pop() || savedPath;
    let parsed: ObsidianRecipe;
    try {
      parsed = parseObsidianRecipeMarkdown(readback, fileName, savedPath);
    } catch {
      throw new RecipeImageSaveConflictError(
        'PERSISTENCE_UNVERIFIED',
        'The saved recipe could not be parsed back for verification. Refresh the Vault before retrying.',
      );
    }
    if (parsed.image !== chosenAssetPath) {
      throw new RecipeImageSaveConflictError(
        'PERSISTENCE_UNVERIFIED',
        'The saved recipe does not contain the expected image reference, so persistence was not confirmed.',
      );
    }
    try {
      const assetBytes = await deps.asset.read(chosenAssetPath);
      if (!assetBytes || !sameBytes(assetBytes, preview.bytes)) {
        throw new Error('asset mismatch');
      }
    } catch {
      throw new RecipeImageSaveConflictError(
        'PERSISTENCE_UNVERIFIED',
        'The saved image file could not be verified after writing, so persistence was not confirmed.',
      );
    }

    // Best-effort token invalidation after verified canonical success.
    if (deps.previewSource.invalidatePreview) {
      try {
        await deps.previewSource.invalidatePreview(input.token);
      } catch {
        // Non-fatal; token expires by TTL.
      }
    }

    let registration: GeneratedImageSaveResult['registration'] = 'unavailable';
    let blobUrl: string | undefined;
    if (deps.assetScope) {
      if (!deps.assetScope.isActive() || !deps.assetScope.isAccepting()) {
        registration = 'skipped-inactive';
      } else {
        const registered = deps.assetScope.registerAsset(
          chosenAssetPath,
          new Blob([preview.bytes as unknown as BlobPart], { type: decoded.detectedMime! }),
        );
        if (registered) {
          registration = 'registered';
          blobUrl = registered.blobUrl;
        } else {
          registration = 'failed';
        }
      }
    }

    return {
      recipe: {
        ...parsed,
        id: recipe.id,
        fileName,
        filePath: savedPath,
        rawMarkdown: readback,
      },
      image: {
        imagePath: chosenAssetPath,
        provider,
        model,
        generatedAt,
        registration,
        ...(blobUrl ? { blobUrl } : {}),
      },
    };
  });
}
