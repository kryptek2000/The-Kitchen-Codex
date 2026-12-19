import { STARTER_IMAGE_PATH_LIST } from '../data/starterImageAssets';
import { classifyAssetReference } from './assetProvenance';
import type { VaultAssetScope } from './vaultAssets';

/**
 * Percent-encodes residual HTML metacharacters in an already validated URL.
 * WHATWG URL canonicalization handles most of these, but apostrophes can
 * remain in paths; encoding all four keeps React URL attributes inert and
 * preserves URL semantics.
 */
export function escapeUrlAttributeMetaCharacters(value: string): string {
  return value.replace(
    /[<>"']/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Validates and canonicalizes an untrusted outbound link or remote image URL.
 * Only canonical http(s) URLs survive; original untrusted strings never reach
 * an href/src attribute directly.
 */
export function canonicalHttpUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return escapeUrlAttributeMetaCharacters(parsed.href);
  } catch {
    return null;
  }
}

/**
 * Resolves a preview <img> source through an explicit allowlist:
 * - canonical http(s) remote URLs;
 * - exact approved bundled Starter image paths;
 * - active Vault-scope-owned or application temporary-preview blob URLs.
 * Local Vault references are only rendered after the active asset scope
 * resolves them to an owned object URL; raw local/data/foreign URLs are not
 * rendered and instead fall back to the truthful no-photograph state.
 */
export function resolveSafePreviewImageUrl(
  candidate: string | null | undefined,
  assetScope?: VaultAssetScope | null,
): string | null {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  const safeCandidate = escapeUrlAttributeMetaCharacters(trimmed);

  const remote = canonicalHttpUrl(safeCandidate);
  if (remote) return remote;

  const exactApproved = STARTER_IMAGE_PATH_LIST.find((entry) => entry === safeCandidate);
  if (exactApproved) return escapeUrlAttributeMetaCharacters(exactApproved);

  const kind = classifyAssetReference(safeCandidate, assetScope ?? null).kind;
  if (kind === 'scope-owned-blob' || kind === 'temporary-preview-blob') {
    return escapeUrlAttributeMetaCharacters(safeCandidate);
  }
  return null;
}

/**
 * Sanitizes an editable image reference before it enters the shared async
 * image resolver hook (or its Vault asset lookup). Remote URLs are
 * canonicalized; approved bundled paths and authorized scope/temporary blob
 * URLs are retained; local Vault references are normalized for the resolver;
 * everything else is withheld. The returned string is safe to pass onward and
 * still requires `resolveSafePreviewImageUrl` at the final src sink.
 */
export function resolveSafePreviewImageReference(
  imageRef: string | null | undefined,
  assetScope?: VaultAssetScope | null,
): string | undefined {
  if (typeof imageRef !== 'string') return undefined;
  const trimmed = imageRef.trim();
  if (!trimmed) return undefined;
  const safeInput = escapeUrlAttributeMetaCharacters(trimmed);

  const remote = canonicalHttpUrl(safeInput);
  if (remote) return remote;

  const exactApproved = STARTER_IMAGE_PATH_LIST.find((entry) => entry === safeInput);
  if (exactApproved) return escapeUrlAttributeMetaCharacters(exactApproved);

  const kind = classifyAssetReference(safeInput, assetScope ?? null).kind;
  if (
    kind === 'scope-owned-blob' ||
    kind === 'temporary-preview-blob' ||
    kind === 'vault-local'
  ) {
    return safeInput;
  }
  return undefined;
}
