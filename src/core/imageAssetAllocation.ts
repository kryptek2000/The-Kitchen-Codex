/**
 * The Kitchen Codex — Platform-neutral image asset allocation.
 *
 * Shared capability for collision-safe assignment of Vault-relative image asset
 * paths through the application-facing `AssetAdapter` boundary. Contains NO
 * browser globals, platform adapters, object URLs, Blob/File APIs or network
 * access; concrete shells remain behind `AssetAdapter` / `VaultAssetScope`.
 *
 * The module-level reservation set is shared by every caller in this realm
 * (generated-image save, localization, recipe editor and legacy folder path)
 * so concurrent allocations cannot claim the same free filename. It is not a
 * cross-process/cross-tab lock; adapters with an exclusive-create primitive
 * additionally close that gap where supported.
 */

import {
  isAssetPathCollisionError,
  type AssetAdapter,
} from '../application/adapters/AssetAdapter';

/** Hard bound on collision-suffix attempts (mirrors the canonical save flow). */
export const MAX_IMAGE_ASSET_COLLISION_ATTEMPTS = 100;

/** Sanitizes a recipe title into a safe asset basename (single authority). */
export function sanitizeImageAssetTitle(recipeTitle: string): string {
  return recipeTitle.replace(/[\/\\?%*:|"<>]/g, '-').trim() || 'Recipe Photo';
}

/** Deterministic collision candidate: `Foo.ext`, then `Foo (n).ext`. */
export function imageAssetCollisionCandidate(safeTitle: string, ext: string, attempt: number): string {
  return attempt === 0 ? `Assets/${safeTitle}.${ext}` : `Assets/${safeTitle} (${attempt}).${ext}`;
}

/**
 * Shared, module-level collision-safe allocation reservations. A path is
 * claimed SYNCHRONOUSLY before its existence is rechecked and before bytes are
 * written, and released in a `finally` on success, failure, cancellation and
 * thrown exception, so the set never grows unbounded.
 */
const reservedAssetPaths = new Set<string>();

/** Synchronous claim; false when another in-flight transaction owns the path. */
export function reserveImageAssetPath(path: string): boolean {
  if (reservedAssetPaths.has(path)) return false;
  reservedAssetPaths.add(path);
  return true;
}

/** Releases a claim (idempotent) on every terminal path. */
export function releaseImageAssetPath(path: string): void {
  reservedAssetPaths.delete(path);
}

/** Test-only: clears shared reservations between tests (never used in prod). */
export function resetImageAssetAllocationForTests(): void {
  reservedAssetPaths.clear();
}

/** Test-only: whether a path is currently reserved (never used in prod). */
export function isImageAssetPathReservedForTests(path: string): boolean {
  return reservedAssetPaths.has(path);
}

/** Minimal platform-neutral storage operations used by the allocator. */
export interface ImageAssetAllocationStore {
  exists(path: string): Promise<boolean>;
  write(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  read?(path: string): Promise<Uint8Array>;
  delete?(path: string): Promise<void>;
}

/**
 * Adapts the application-facing AssetAdapter contract into the allocator store.
 * Prefers a genuinely exclusive create when the adapter provides one.
 */
export function createAssetAdapterAllocationStore(asset: AssetAdapter): ImageAssetAllocationStore {
  return {
    exists: (path) => asset.exists(path),
    write: async (path, bytes, contentType) => {
      if (typeof asset.writeExclusive === 'function') {
        await asset.writeExclusive(path, bytes, contentType);
        return;
      }
      // No exclusive primitive: the shared reservation + immediate existence
      // recheck provides the strongest in-realm guarantee. Cross-process
      // atomicity is not claimed by the AssetAdapter contract.
      await asset.write(path, bytes, contentType);
    },
    ...(typeof asset.read === 'function' ? { read: (path: string) => asset.read(path) } : {}),
    ...(typeof asset.delete === 'function' ? { delete: (path: string) => asset.delete(path) } : {}),
  };
}

/**
 * Collision-safe create: claims a deterministic free path SYNCHRONOUSLY (the
 * shared reservation), rechecks existence INSIDE the claim, then creates the
 * asset while the claim is held, releasing it on every exit. A waiting
 * transaction sees the claim (or the now-existing file) and selects the next
 * deterministic ` (n)` suffix. An existing asset is NEVER overwritten.
 */
export async function createCollisionSafeImageAsset(
  store: ImageAssetAllocationStore,
  safeTitle: string,
  ext: string,
  bytes: Uint8Array,
  contentType: string
): Promise<string> {
  for (let attempt = 0; attempt <= MAX_IMAGE_ASSET_COLLISION_ATTEMPTS; attempt += 1) {
    const candidate = imageAssetCollisionCandidate(safeTitle, ext, attempt);
    // Synchronous claim: another in-flight transaction cannot claim this path.
    if (!reserveImageAssetPath(candidate)) continue;
    try {
      // Recheck existence INSIDE the claim, immediately before writing.
      if (await store.exists(candidate)) continue;
      let wrote = false;
      try {
        await store.write(candidate, bytes, contentType);
        wrote = true;
        // Verify the exact bytes for stores that can read back. A partially
        // written/mismatched asset must fail the transaction, not be published.
        if (typeof store.read === 'function') {
          const written = await store.read(candidate);
          if (
            !written ||
            written.length !== bytes.length ||
            !written.every((byte, index) => byte === bytes[index])
          ) {
            throw new Error('The image could not be verified after writing to the active Vault.');
          }
        }
      } catch (error) {
        if (wrote && typeof store.delete === 'function') {
          try {
            await store.delete(candidate);
          } catch {
            // Preserve the primary verification/write error.
          }
        }
        throw error;
      }
      return candidate;
    } catch (error) {
      // A genuine exclusive create reports a benign collision: try next suffix.
      if (isAssetPathCollisionError(error)) continue;
      throw error;
    } finally {
      releaseImageAssetPath(candidate);
    }
  }
  throw new Error('Could not find a free image file name.');
}
