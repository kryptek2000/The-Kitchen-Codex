/**
 * The Kitchen Codex — Recipe Image Health + Generated-Image Validation (v0.7 Phase 2B1).
 *
 * Platform-neutral foundation for Vault Intelligence Image Recovery.
 *
 * IMAGE-HEALTH TRUTH: the canonical `recipe.image` field is inspected DIRECTLY.
 * `getRecipeImage()` is deliberately NOT used as image truth — it always has an
 * Unsplash stock fallback, which would mask recipes that genuinely have no image.
 *
 * NO REMOTE PROBING: remote references are classified by SYNTAX only (http/https
 * present or malformed). This pass performs ZERO network I/O — no HEAD/GET probes,
 * no SSRF-proxy calls, no content-type checks against remote URLs. Remote health is
 * a future, explicit, user-triggered action (local-first, privacy, latency, rate
 * limits, false negatives).
 *
 * GENERATED-BYTE VALIDATION: provider output is treated as UNTRUSTED binary until it
 * passes `validateGeneratedImage` (MIME allowlist + container/signature agreement +
 * bounded size). SVG is rejected unconditionally; GIF is excluded from generation.
 */

import type { AssetAdapter } from '../application/adapters/AssetAdapter';
import { isApprovedStarterImagePath, isAppImagesNamespaceRef } from '../data/starterImageAssets';

// ---------------------------------------------------------------------------
// Image health
// ---------------------------------------------------------------------------

/** Deterministic local image-health states (Phase 2B1). */
export type RecipeImageHealthKind =
  | 'missing'
  | 'broken_local'
  | 'valid_local'
  | 'remote_present'
  | 'invalid_remote'
  | 'unverifiable_local';

export interface RecipeImageHealth {
  kind: RecipeImageHealthKind;
  /** The raw image reference that was assessed (when present). */
  imageRef?: string;
  reason?: string;
  /** Always true: this assessment never performs network I/O and never guesses. */
  deterministic: true;
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim().length === 0;
}

/** True for http/https URLs (syntactic scheme check only — no network). */
export function isHttpImageUrl(ref: string): boolean {
  return /^https?:\/\//i.test(ref);
}

/**
 * Syntactic remote-reference validation (NO network I/O). A remote URL is
 * `remote_present` only for a well-formed http(s) URL; anything else is
 * `invalid_remote`.
 */
export function classifyRemoteImageRef(ref: string): 'remote_present' | 'invalid_remote' {
  if (!isHttpImageUrl(ref)) return 'invalid_remote';
  try {
    const url = new URL(ref);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'invalid_remote';
    if (!url.hostname) return 'invalid_remote';
    return 'remote_present';
  } catch {
    return 'invalid_remote';
  }
}

export interface AssessRecipeImageHealthDeps {
  /**
   * Platform asset boundary used to verify LOCAL references (exists + optional
   * bytes signature check). When absent, a local reference cannot be verified
   * truthfully and is reported `unverifiable_local` (never guessed as broken).
   */
  asset?: AssetAdapter;
  /**
   * Optional local-asset validator (defaults to the shared generated-image
   * validator plus resource-bounded raster decoding). May be async so callers
   * can supply project-specific validation without weakening the default.
   */
  validateLocalBytes?: (bytes: Uint8Array) => boolean | Promise<boolean>;
}

/**
 * Assesses the deterministic image health of a recipe by inspecting the canonical
 * `recipe.image` field directly (never via `getRecipeImage`).
 */
export async function assessRecipeImageHealth(
  recipe: { image?: string },
  deps: AssessRecipeImageHealthDeps = {}
): Promise<RecipeImageHealth> {
  const raw = recipe.image;
  const imageRef = typeof raw === 'string' ? raw.trim() : '';

  // MISSING: absent / undefined / null / blank / whitespace.
  if (isBlank(raw)) {
    return { kind: 'missing', deterministic: true, reason: 'No image is assigned to this recipe.' };
  }

  // App-owned bundled Starter image: shipped with the application, requires no
  // Vault scope and no network access.
  if (isApprovedStarterImagePath(imageRef)) {
    return {
      kind: 'valid_local',
      imageRef,
      deterministic: true,
      reason: 'Bundled application image is present and does not require Vault access.',
    };
  }

  if (isAppImagesNamespaceRef(imageRef)) {
    return {
      kind: 'broken_local',
      imageRef,
      deterministic: true,
      reason: 'The app-image namespace reference is not an approved Starter image.',
    };
  }

  // Remote references: syntax-only classification (zero network I/O).
  if (isHttpImageUrl(imageRef)) {
    const remote = classifyRemoteImageRef(imageRef);
    return {
      kind: remote,
      imageRef,
      deterministic: true,
      reason:
        remote === 'remote_present'
          ? 'Remote image reference is present (not probed in this phase).'
          : 'Remote image reference is malformed or uses an unsupported scheme.',
    };
  }

  // data:/blob: refs are not canonical local vault assets; treat as invalid here.
  if (/^(data:|blob:)/i.test(imageRef)) {
    return { kind: 'invalid_remote', imageRef, deterministic: true, reason: 'Inline data/blob references are not canonical vault assets.' };
  }

  // Any other explicit scheme (ftp:, file:, javascript:, ...) is an invalid remote
  // reference; only scheme-less refs are treated as local vault paths.
  if (/^[a-z][a-z0-9+.-]*:/i.test(imageRef)) {
    return { kind: 'invalid_remote', imageRef, deterministic: true, reason: 'Unsupported image reference scheme.' };
  }

  // Local reference: verify through the platform asset boundary.
  const asset = deps.asset;
  if (!asset) {
    return {
      kind: 'unverifiable_local',
      imageRef,
      deterministic: true,
      reason: 'Local image reference present, but no vault asset access is available to verify it.',
    };
  }

  const exists = await asset.exists(imageRef);
  if (!exists) {
    return { kind: 'broken_local', imageRef, deterministic: true, reason: 'The referenced image file does not exist in the vault.' };
  }

  // Signature validation only when bytes are actually available through the
  // abstraction (read failures must not fabricate a "broken" verdict on their own).
  try {
    const bytes = await asset.read(imageRef);
    const validate = deps.validateLocalBytes ?? defaultLocalImageBytesValid;
    if (!(await validate(bytes))) {
      return { kind: 'broken_local', imageRef, deterministic: true, reason: 'The referenced image file is not a supported image.' };
    }
  } catch {
    return {
      kind: 'unverifiable_local',
      imageRef,
      deterministic: true,
      reason: 'The referenced image exists but could not be read for validation.',
    };
  }

  return { kind: 'valid_local', imageRef, deterministic: true, reason: 'Local image reference resolves to a supported image.' };
}

async function defaultLocalImageBytesValid(bytes: Uint8Array): Promise<boolean> {
  const contentType = sniffGeneratedImageMime(bytes) ?? '';
  return (await validateGeneratedImageDecodable({ bytes, contentType })).valid;
}

// ---------------------------------------------------------------------------
// Generated-image validation
// ---------------------------------------------------------------------------

/** MIME types accepted for NEW generated images (no SVG, no GIF in Phase 2B). */
export const GENERATED_IMAGE_MIME_ALLOWLIST = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'] as const;

export type GeneratedImageMime = (typeof GENERATED_IMAGE_MIME_ALLOWLIST)[number];

/** Hard cap for generated PREVIEW bytes in Phase 2B. */
export const MAX_GENERATED_IMAGE_BYTES = 4 * 1024 * 1024;
/** Minimum sensible non-empty image payload (smallest valid signature header). */
export const MIN_GENERATED_IMAGE_BYTES = 12;
/**
 * Hard bound on a single raster dimension (width/height), parsed from the
 * container metadata BEFORE any decoder allocates pixels.
 */
export const MAX_GENERATED_IMAGE_DIMENSION = 12000;
/**
 * Hard bound on total decoded pixels for any supported raster format. This is
 * the resource-consumption bound enforced by the decoder path (e.g. 5000×5000).
 */
export const MAX_GENERATED_IMAGE_PIXELS = 25_000_000;

export interface GeneratedImageInput {
  bytes: Uint8Array;
  /** Provider-declared MIME type (untrusted). */
  contentType: string;
}

export interface GeneratedImageValidation {
  valid: boolean;
  /** Detected container/MIME from the actual bytes (when determinable). */
  detectedMime?: GeneratedImageMime;
  error?: string;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  return signature.every((b, i) => bytes[offset + i] === b);
}

const JPEG_SOI = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = offset; i < offset + length && i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

/**
 * Detects the container/MIME identity from the actual bytes (no trust in metadata).
 * AVIF uses a REAL ISO-BMFF `ftyp` box check with compatible brands — never a
 * fake "00 00 00 means AVIF" signature.
 */
export function sniffGeneratedImageMime(bytes: Uint8Array): GeneratedImageMime | undefined {
  if (startsWith(bytes, JPEG_SOI)) return 'image/jpeg';
  if (startsWith(bytes, PNG_SIGNATURE)) return 'image/png';
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return 'image/webp';

  // ISO BMFF: [size:4][ftyp:4][majorBrand:4][minorVersion:4][compatibleBrands...]
  if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
    const boxSize = readU32BE(bytes, 0);
    if (boxSize < 12 || boxSize > bytes.length) return undefined;
    const major = readAscii(bytes, 8, 4);
    const compatCount = Math.max(0, Math.floor((boxSize - 16) / 4));
    const brands = [major];
    for (let i = 0; i < compatCount; i++) {
      brands.push(readAscii(bytes, 16 + i * 4, 4));
    }
    if (brands.some((b) => b === 'avif' || b === 'avis')) return 'image/avif';
  }
  return undefined;
}

function normalizeMime(contentType: string): string {
  return String(contentType ?? '').split(';')[0].trim().toLowerCase();
}

/**
 * Validates UNTRUSTED generated image bytes:
 *   A. provider-declared MIME must be in the generated allowlist (jpeg/png/webp/avif)
 *   B. SVG rejected unconditionally; GIF rejected for generation
 *   C. bounded size (non-empty minimum, hard 4MB max)
 *   D. byte signature/container must AGREE with the declared MIME (no silent relabel)
 *   E. obviously truncated/malformed input rejected
 *   F. PNG raster dimensions (IHDR, fixed offsets — parsed WITHOUT decoding)
 *      are bounded. This is NOT decompression-bomb protection (no such claim):
 *      it only rejects absurd header dimensions before any decoder runs.
 */
export function validateGeneratedImage(input: GeneratedImageInput): GeneratedImageValidation {
  const declared = normalizeMime(input.contentType);
  const bytes = input.bytes;

  if (!GENERATED_IMAGE_MIME_ALLOWLIST.includes(declared as GeneratedImageMime)) {
    return {
      valid: false,
      error: declared.includes('svg')
        ? 'Generated SVG images are not supported.'
        : declared.includes('gif')
        ? 'Generated GIF images are not supported in this phase.'
        : `Unsupported generated image type "${declared || 'unknown'}".`,
    };
  }
  if (!bytes || bytes.length === 0) {
    return { valid: false, error: 'Generated image is empty.' };
  }
  if (bytes.length < MIN_GENERATED_IMAGE_BYTES) {
    return { valid: false, error: 'Generated image is too small to be a valid image.' };
  }
  if (bytes.length > MAX_GENERATED_IMAGE_BYTES) {
    return { valid: false, error: `Generated image exceeds the ${MAX_GENERATED_IMAGE_BYTES} byte limit.` };
  }

  const detected = sniffGeneratedImageMime(bytes);
  if (!detected) {
    return { valid: false, error: 'Generated image bytes are not a recognized supported image container.' };
  }
  if (detected !== declared) {
    return {
      valid: false,
      detectedMime: detected,
      error: `Generated image content does not match its declared type (declared ${declared}, bytes are ${detected}).`,
    };
  }
  // PNG IHDR dimensions live at fixed offsets (16-23) and are parsed WITHOUT
  // decoding the image. Absurd/zero dimensions fail closed before any decoder
  // runs. Other containers are not dimension-checked here.
  if (detected === 'image/png' && bytes.length >= 24 && readAscii(bytes, 12, 4) === 'IHDR') {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    if (
      width === 0 ||
      height === 0 ||
      width > MAX_GENERATED_IMAGE_DIMENSION ||
      height > MAX_GENERATED_IMAGE_DIMENSION
    ) {
      return { valid: false, error: 'Generated image dimensions are out of bounds.' };
    }
  }
  return { valid: true, detectedMime: detected };
}

// ---------------------------------------------------------------------------
// Resource-bounded raster decode validation
// ---------------------------------------------------------------------------

interface RasterDimensions {
  width: number;
  height: number;
}

function dimensionsWithinBounds(dimensions: RasterDimensions | null): boolean {
  if (!dimensions) return false;
  const { width, height } = dimensions;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width <= 0 || height <= 0) return false;
  if (width > MAX_GENERATED_IMAGE_DIMENSION || height > MAX_GENERATED_IMAGE_DIMENSION) return false;
  return width * height <= MAX_GENERATED_IMAGE_PIXELS;
}

function u16be(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function u16le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

function u24le(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) >>> 0;
}

/**
 * Reads bounded raster dimensions from the encoded container WITHOUT decoding.
 * Used to enforce matrix/pixel resource limits before a browser decoder allocates
 * the full bitmap. Returns null when the container metadata is absent/malformed.
 */
export function readSupportedRasterDimensions(
  bytes: Uint8Array,
  mime: GeneratedImageMime,
): RasterDimensions | null {
  if (!bytes || bytes.length < MIN_GENERATED_IMAGE_BYTES) return null;
  if (mime === 'image/png') {
    if (!startsWith(bytes, PNG_SIGNATURE) || bytes.length < 24) return null;
    if (readAscii(bytes, 12, 4) !== 'IHDR') return null;
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (mime === 'image/jpeg') {
    if (!startsWith(bytes, JPEG_SOI)) return null;
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      let marker = bytes[offset + 1];
      while (marker === 0xff && offset + 2 < bytes.length) {
        offset += 1;
        marker = bytes[offset + 1];
      }
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xda) break; // SOS: SOF must precede scan data
      if (offset + 2 > bytes.length) return null;
      const segmentLength = u16be(bytes, offset);
      if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        if (segmentLength < 7 || offset + 7 > bytes.length) return null;
        const height = u16be(bytes, offset + 3);
        const width = u16be(bytes, offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segmentLength;
    }
    return null;
  }
  if (mime === 'image/webp') {
    if (!startsWith(bytes, RIFF) || !startsWith(bytes, WEBP, 8) || bytes.length < 25) return null;
    const chunk = readAscii(bytes, 12, 4);
    if (chunk === 'VP8X') {
      if (bytes.length < 30) return null;
      return { width: u24le(bytes, 24) + 1, height: u24le(bytes, 27) + 1 };
    }
    if (chunk === 'VP8L') {
      if (bytes[20] !== 0x2f || bytes.length < 25) return null;
      const bits = (bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === 'VP8 ') {
      if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
      return { width: u16le(bytes, 26) & 0x3fff, height: u16le(bytes, 28) & 0x3fff };
    }
    return null;
  }
  if (mime === 'image/avif') {
    // ISO-BMFF: find the `ispe` (image spatial extents) property box.
    for (let index = 4; index + 16 <= bytes.length; index += 1) {
      if (bytes[index] !== 0x69 || bytes[index + 1] !== 0x73 || bytes[index + 2] !== 0x70 || bytes[index + 3] !== 0x65) continue;
      const boxStart = index - 4;
      const boxSize = readU32BE(bytes, boxStart);
      if (boxSize < 20 || boxStart + boxSize > bytes.length) continue;
      const width = readU32BE(bytes, index + 8);
      const height = readU32BE(bytes, index + 12);
      if (width === 0 || height === 0) continue;
      // Continue to ensure every declared extent is within bounds; reject if any
      // declared extent is out of bounds.
      if (!dimensionsWithinBounds({ width, height })) return { width, height };
      return { width, height };
    }
    return null;
  }
  return null;
}

function isNodeRuntime(): boolean {
  return typeof process !== 'undefined'
    && Boolean((process as unknown as { versions?: { node?: unknown } }).versions?.node);
}

interface NodeRasterDecoderSpec {
  readonly packageName: string;
  readonly wasmRelativePath: string;
  readonly emscriptenModule: boolean;
}

const NODE_RASTER_DECODER_SPECS: Record<GeneratedImageMime, NodeRasterDecoderSpec> = {
  'image/png': {
    packageName: '@jsquash/png',
    wasmRelativePath: 'codec/pkg/squoosh_png_bg.wasm',
    emscriptenModule: false,
  },
  'image/jpeg': {
    packageName: '@jsquash/jpeg',
    wasmRelativePath: 'codec/dec/mozjpeg_dec.wasm',
    emscriptenModule: true,
  },
  'image/webp': {
    packageName: '@jsquash/webp',
    wasmRelativePath: 'codec/dec/webp_dec.wasm',
    emscriptenModule: true,
  },
  'image/avif': {
    packageName: '@jsquash/avif',
    wasmRelativePath: 'codec/dec/avif_dec.wasm',
    emscriptenModule: true,
  },
};

interface DecodedRasterImageLike {
  readonly width?: number;
  readonly height?: number;
  readonly data?: ArrayLike<number>;
}

interface NodeRasterDecoderRuntime {
  decode(bytes: Uint8Array): Promise<DecodedRasterImageLike>;
}

const nodeRasterDecoderCache = new Map<GeneratedImageMime, Promise<NodeRasterDecoderRuntime | null>>();

async function runtimeImport(specifier: string): Promise<any> {
  return await import(/* @vite-ignore */ specifier);
}

function packagelessNodeRequireBases(pathApi: any): string[] {
  const bases: string[] = [];
  try {
    bases.push(pathApi.join(process.cwd(), 'package.json'));
  } catch {
    // cwd unavailable
  }
  const argv1 = typeof process !== 'undefined' && Array.isArray(process.argv)
    ? process.argv[1]
    : '';
  if (typeof argv1 === 'string' && argv1) bases.push(argv1);
  // Available in the bundled CommonJS production server; safe if absent in ESM/browser.
  const filename = typeof __filename === 'string' ? __filename : '';
  if (filename) bases.push(filename);
  // Packaged Electron desktop child: <bundle>/TheKitchenCodex -> <bundle>/resources/app.
  try {
    if (typeof process.execPath === 'string' && process.execPath) {
      bases.push(pathApi.join(pathApi.dirname(process.execPath), 'resources', 'app', 'package.json'));
    }
  } catch {
    // ignore
  }
  const resourcesPath = typeof process !== 'undefined'
    ? (process as unknown as { resourcesPath?: unknown }).resourcesPath
    : undefined;
  if (typeof resourcesPath === 'string' && resourcesPath) {
    try {
      bases.push(pathApi.join(resourcesPath, 'app', 'package.json'));
    } catch {
      // ignore
    }
  }
  return [...new Set(bases)];
}

async function loadNodeRasterDecoder(declared: GeneratedImageMime): Promise<NodeRasterDecoderRuntime | null> {
  const spec = NODE_RASTER_DECODER_SPECS[declared];
  if (!spec) return null;
  let fsApi: any;
  let pathApi: any;
  let moduleApi: any;
  let urlApi: any;
  try {
    [fsApi, pathApi, moduleApi, urlApi] = await Promise.all([
      runtimeImport('node:fs'),
      runtimeImport('node:path'),
      runtimeImport('node:module'),
      runtimeImport('node:url'),
    ]);
  } catch {
    return null;
  }
  let appRequire: any = null;
  for (const base of packagelessNodeRequireBases(pathApi)) {
    try {
      const candidate = moduleApi.createRequire(base);
      candidate.resolve(spec.packageName);
      appRequire = candidate;
      break;
    } catch {
      // try next resolution base
    }
  }
  if (!appRequire) return null;

  let decodeFileUrl = '';
  let wasmPath = '';
  try {
    const decodeFile = appRequire.resolve(`${spec.packageName}/decode.js`);
    const packageRoot = pathApi.dirname(appRequire.resolve(spec.packageName));
    decodeFileUrl = urlApi.pathToFileURL(decodeFile).href;
    wasmPath = pathApi.join(packageRoot, spec.wasmRelativePath);
  } catch {
    return null;
  }

  let decoderModule: any;
  let wasmBytes: Uint8Array;
  try {
    decoderModule = await runtimeImport(decodeFileUrl);
    wasmBytes = new Uint8Array(fsApi.readFileSync(wasmPath));
  } catch {
    return null;
  }
  const decodeFn = typeof decoderModule?.default === 'function'
    ? decoderModule.default
    : typeof decoderModule?.decode === 'function'
      ? decoderModule.decode
      : null;
  const initFn = typeof decoderModule?.init === 'function'
    ? decoderModule.init
    : typeof decoderModule?.default?.init === 'function'
      ? decoderModule.default.init
      : null;
  if (typeof decodeFn !== 'function' || typeof initFn !== 'function') return null;

  try {
    const wasmBuffer = wasmBytes.buffer.slice(
      wasmBytes.byteOffset,
      wasmBytes.byteOffset + wasmBytes.byteLength
    ) as ArrayBuffer;
    if (spec.emscriptenModule) {
      await initFn(new WebAssembly.Module(wasmBuffer));
    } else {
      await initFn(wasmBuffer);
    }
  } catch {
    return null;
  }

  return {
    decode: async (input: Uint8Array): Promise<DecodedRasterImageLike> => {
      const copy = new Uint8Array(input);
      const arrayBuffer = copy.buffer.slice(
        copy.byteOffset,
        copy.byteOffset + copy.byteLength
      );
      return await decodeFn(arrayBuffer);
    },
  };
}

async function getNodeRasterDecoder(declared: GeneratedImageMime): Promise<NodeRasterDecoderRuntime | null> {
  let cached = nodeRasterDecoderCache.get(declared);
  if (!cached) {
    cached = loadNodeRasterDecoder(declared).catch(() => null);
    nodeRasterDecoderCache.set(declared, cached);
  }
  return await cached;
}

async function decodeRasterInNode(bytes: Uint8Array, declared: GeneratedImageMime): Promise<{ valid: boolean; error?: string }> {
  // Enforce container dimensions/pixel/axis bounds from the encoded header
  // BEFORE the WASM decoder allocates any decoded RGBA buffer.
  const expectedDimensions = readSupportedRasterDimensions(bytes, declared);
  if (!expectedDimensions || !dimensionsWithinBounds(expectedDimensions)) {
    return { valid: false, error: 'Generated image dimensions are out of bounds or could not be verified.' };
  }
  let runtime: NodeRasterDecoderRuntime | null;
  try {
    runtime = await getNodeRasterDecoder(declared);
  } catch {
    runtime = null;
  }
  if (!runtime) {
    return { valid: false, error: 'No raster decoder is available in this runtime.' };
  }
  try {
    const decoded = await runtime.decode(bytes);
    const width = Number(decoded?.width ?? 0);
    const height = Number(decoded?.height ?? 0);
    const dataLength = Number(decoded?.data?.length ?? 0);
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      !dimensionsWithinBounds({ width, height }) ||
      width !== expectedDimensions.width ||
      height !== expectedDimensions.height ||
      dataLength <= 0 ||
      dataLength !== width * height * 4
    ) {
      return { valid: false, error: 'Generated image bytes could not be decoded.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'Generated image bytes could not be decoded as a supported raster image.' };
  }
}

async function decodeRasterInBrowser(bytes: Uint8Array, declared: GeneratedImageMime): Promise<{ valid: boolean; error?: string }> {
  const dimensions = readSupportedRasterDimensions(bytes, declared);
  if (!dimensionsWithinBounds(dimensions)) {
    return { valid: false, error: 'Generated image dimensions are out of bounds or could not be verified.' };
  }
  const createBitmap = (globalThis as { createImageBitmap?: (source: Blob, options?: unknown) => Promise<{ width: number; height: number; close?: () => void }> }).createImageBitmap;
  if (typeof createBitmap === 'function') {
    let bitmap: { width: number; height: number; close?: () => void } | null = null;
    try {
      const blob = new Blob([bytes.slice() as unknown as BlobPart], { type: declared });
      bitmap = await createBitmap(blob);
      const decodedDimensions = { width: Number(bitmap.width), height: Number(bitmap.height) };
      if (
        !dimensionsWithinBounds(decodedDimensions) ||
        dimensions === null ||
        decodedDimensions.width !== dimensions.width ||
        decodedDimensions.height !== dimensions.height
      ) {
        return { valid: false, error: 'Generated image bytes could not be decoded.' };
      }
      return { valid: true };
    } catch {
      return { valid: false, error: 'Generated image bytes could not be decoded as a supported raster image.' };
    } finally {
      try { bitmap?.close?.(); } catch { /* ignore */ }
    }
  }
  if (isNodeRuntime()) return decodeRasterInNode(bytes, declared);
  // HTMLImageElement fallback for browsers without createImageBitmap.
  const ImageCtor = (globalThis as unknown as { Image?: new () => { src: string; width: number; height: number; decode?: () => Promise<void>; onload?: () => void; onerror?: () => void } }).Image;
  const urlApi = (globalThis as unknown as { URL?: { createObjectURL?: (blob: Blob) => string; revokeObjectURL?: (url: string) => void } }).URL;
  if (typeof ImageCtor !== 'function' || typeof urlApi?.createObjectURL !== 'function' || typeof urlApi?.revokeObjectURL !== 'function') {
    return { valid: false, error: 'No raster decoder is available in this runtime.' };
  }
  const objectUrl = urlApi.createObjectURL(new Blob([bytes.slice() as unknown as BlobPart], { type: declared }));
  try {
    const img = new ImageCtor();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode failed'));
      img.src = objectUrl;
    });
    if (typeof img.decode === 'function') {
      try { await img.decode(); } catch { return { valid: false, error: 'Generated image bytes could not be decoded.' }; }
    }
    const decodedDimensions = { width: Number(img.width), height: Number(img.height) };
    if (dimensions === null || !dimensionsWithinBounds(decodedDimensions)
      || decodedDimensions.width !== dimensions.width || decodedDimensions.height !== dimensions.height) {
      return { valid: false, error: 'Generated image bytes could not be decoded.' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'Generated image bytes could not be decoded as a supported raster image.' };
  } finally {
    urlApi.revokeObjectURL(objectUrl);
  }
}

/**
 * Validates untrusted raster image bytes through the structural boundary AND a
 * real, resource-bounded decode before any asset allocation or persistence.
 *
 * - PNG/JPEG/WebP/AVIF only (SVG/GIF/unsupported remain rejected).
 * - Encoded bytes, per-axis dimensions and total decoded pixels are bounded.
 * - The bytes must actually decode, not merely carry a valid-looking header.
 * - Node/Electron server runtimes use the packaged Apache-2.0 `@jsquash/*`
 *   WebAssembly decoders (no native libvips/glib dependency); browser runtimes
 *   use the native `createImageBitmap` (or `Image`) decoder. Fail closed when
 *   no decoder is available.
 */
export async function validateGeneratedImageDecodable(input: GeneratedImageInput): Promise<GeneratedImageValidation> {
  const structural = validateGeneratedImage(input);
  if (!structural.valid || !structural.detectedMime) return structural;
  const decoded = typeof (globalThis as { createImageBitmap?: unknown }).createImageBitmap === 'function'
    ? await decodeRasterInBrowser(input.bytes, structural.detectedMime)
    : isNodeRuntime()
      ? await decodeRasterInNode(input.bytes, structural.detectedMime)
      : await decodeRasterInBrowser(input.bytes, structural.detectedMime);
  if (!decoded.valid) {
    return { valid: false, error: decoded.error ?? 'Generated image bytes could not be decoded.' };
  }
  return structural;
}

// ---------------------------------------------------------------------------
// Pre-decode base64 guard (shared by image providers)
// ---------------------------------------------------------------------------

/**
 * PRE-DECODE GUARD — encoded-length cap, derived mathematically (not arbitrary).
 *
 * Standard base64 encodes 3 bytes into 4 characters. For a string of n
 * SIGNIFICANT base64 characters (excluding '=' padding and ASCII whitespace —
 * neither adds decoded bytes), a decoder yields at most `3*floor(n/4) + 2` bytes.
 * Solving `3*floor(n/4) + 2 <= MAX_GENERATED_IMAGE_BYTES` gives
 * `n <= 4*floor(MAX/3) + 2`:
 *
 *   4 * floor(4194304 / 3) + 2 = 5592406
 *
 * Checking the boundary: n = 5592406 decodes to at most 4194304 bytes (== cap,
 * accepted); n = 5592407 decodes to at most 4194305 bytes (> cap, rejected).
 * A properly padded encoding of an exactly-cap-sized payload has 5592404
 * significant chars + "==" — padding is excluded from the count, so it is
 * accepted, never falsely rejected.
 *
 * The count treats EVERY other character as significant. Node's decoder leniently
 * skips some invalid characters, so counting them OVER-rejects — the safe
 * direction. The cap is enforced BEFORE any Buffer.from() allocation, so an
 * oversized/malicious payload is rejected without a single decoded byte being
 * allocated. The payload string itself is NEVER logged.
 */
export const MAX_GENERATED_IMAGE_BASE64_CHARS = 4 * Math.floor(MAX_GENERATED_IMAGE_BYTES / 3) + 2;

const BASE64_WHITESPACE = new Set([
  0x09, 0x0a, 0x0d, 0x20, 0x0b, 0x0c, // \t \n \r space \v \f
]);

/**
 * Counts significant base64 characters (everything except '=' padding and ASCII
 * whitespace) WITHOUT allocating or decoding anything. A single O(n) scan of the
 * already-in-memory response string; rejects before any decoded allocation.
 */
export function countSignificantBase64Chars(encoded: string): number {
  let significant = 0;
  for (let i = 0; i < encoded.length; i++) {
    const code = encoded.charCodeAt(i);
    if (code === 0x3d /* '=' */ || BASE64_WHITESPACE.has(code)) continue;
    significant++;
  }
  return significant;
}

// ---------------------------------------------------------------------------
// Conflict-detection foundation (for the later Save pass)
// ---------------------------------------------------------------------------

/** Algorithm used for the canonical recipe-content fingerprint. */
export const RECIPE_CONTENT_HASH_ALGORITHM = 'sha256';

/**
 * Opaque, canonical-content fingerprint captured at preview time so a later Save
 * can detect that the recipe's canonical Markdown changed underneath the preview.
 * The hash covers the FULL canonical Markdown (unknown frontmatter and freeform
 * content are canonical too) — never merely title/ingredients/instructions/image.
 * No absolute path is persisted.
 */
export interface RecipeVersionFingerprint {
  /** Hex SHA-256 of the recipe's canonical Markdown at preview time. */
  recipeContentHash: string;
}

/** Active canonical vault session identity (changes whenever the vault changes). */
export interface VaultSessionIdentity {
  /** Opaque session id; NOT a path, NOT a handle reference. */
  vaultSessionId: string;
}

/** Validates the opaque hex recipe-content hash shape (no semantics, no decode). */
export function isValidRecipeContentHash(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

/** Validates the opaque vault-session id shape (bounded, no path semantics). */
export function isValidVaultSessionId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !value.includes('/');
}
