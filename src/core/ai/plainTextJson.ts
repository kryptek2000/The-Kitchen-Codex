/**
 * Bounded plain-text JSON object normalization for model adapters.
 *
 * Some supported plain-text providers (notably the native ChatGPT plan) do not
 * guarantee schema-constrained output. They may return a valid JSON object bare
 * or inside one standalone markdown code fence. This module extracts at most
 * ONE unambiguous JSON object and parses it. It never interprets prose as
 * commands and never relaxes the caller's schema/tool authority validation.
 *
 * Execution boundary: by default the object must fill the entire response
 * (bare standalone object or exactly one standalone fenced block). Callers that
 * only classify benign non-executable content may explicitly opt into
 * `allowSurroundingText: true`; executable decisions must never use that mode.
 */

export const MAX_PLAIN_TEXT_JSON_RESPONSE_CHARS = 256 * 1024;

export type PlainTextJsonObjectFailureReason =
  | 'empty'
  | 'too_large'
  | 'not_object'
  | 'malformed_json'
  | 'truncated'
  | 'ambiguous'
  | 'surrounding_text';

export type PlainTextJsonObjectResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly reason: PlainTextJsonObjectFailureReason };

export interface ExtractPlainTextJsonOptions {
  readonly maxChars?: number;
  /**
   * When true (non-default), one unambiguous object may be extracted from
   * surrounding non-JSON text. Only for benign/non-executable classification;
   * executable tool or nutrition decisions must use the default standalone
   * envelope.
   */
  readonly allowSurroundingText?: boolean;
}

function findBalancedObjectEnd(text: string, start: number): number | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === '{') {
      depth += 1;
      continue;
    }
    if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
      if (depth < 0) return null;
    }
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseStandaloneBareObject(text: string): Record<string, unknown> | null {
  if (!text.startsWith('{')) return null;
  const end = findBalancedObjectEnd(text, 0);
  if (end !== text.length - 1) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseStandaloneFencedObject(text: string): Record<string, unknown> | null {
  const match = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  if (!match) return null;
  const inner = match[1]!.trim();
  if (!inner.startsWith('{') || !inner.endsWith('}')) return null;
  const end = findBalancedObjectEnd(inner, 0);
  if (end !== inner.length - 1) return null;
  try {
    const parsed = JSON.parse(inner) as unknown;
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Extracts exactly one JSON object from raw plain text. Multiple complete
 * objects, any additional malformed object-looking payload, unchecked trailing
 * object starts, and truncated objects are all rejected.
 *
 * In the default standalone mode, surrounding prose/examples/quotations are
 * rejected with reason `'surrounding_text'` after the object itself is found.
 */
export function extractPlainTextJsonObject(
  raw: unknown,
  options: ExtractPlainTextJsonOptions = {},
): PlainTextJsonObjectResult {
  const maxChars = options.maxChars ?? MAX_PLAIN_TEXT_JSON_RESPONSE_CHARS;
  if (typeof raw !== 'string') return { ok: false, reason: 'not_object' };
  if (raw.length > maxChars) return { ok: false, reason: 'too_large' };
  const text = String(raw ?? '').trim();
  if (text.length === 0) return { ok: false, reason: 'empty' };
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) return { ok: false, reason: 'not_object' };
    } catch {
      return { ok: false, reason: 'malformed_json' };
    }
  }

  const candidates: Array<Record<string, unknown>> = [];
  let malformedObjectLikeFragments = 0;
  let sawTruncated = false;
  let sawAnyBrace = false;

  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char !== '{') {
      index += 1;
      continue;
    }
    sawAnyBrace = true;
    const end = findBalancedObjectEnd(text, index);
    if (end === null) {
      sawTruncated = true;
      break;
    }
    const fragment = text.slice(index, end + 1);
    let parsed: unknown;
    let parsedOk = false;
    try {
      parsed = JSON.parse(fragment) as unknown;
      parsedOk = true;
    } catch {
      parsedOk = false;
    }
    if (parsedOk && isPlainObject(parsed)) {
      candidates.push(parsed);
    } else {
      malformedObjectLikeFragments += 1;
    }
    index = end + 1;
  }

  if (sawTruncated) return { ok: false, reason: 'truncated' };
  if (candidates.length > 1) return { ok: false, reason: 'ambiguous' };
  if (candidates.length === 1) {
    if (malformedObjectLikeFragments > 0) return { ok: false, reason: 'malformed_json' };
    if (options.allowSurroundingText === true) {
      return { ok: true, value: candidates[0]! };
    }
    const bare = parseStandaloneBareObject(text);
    if (bare !== null) return { ok: true, value: bare };
    const fenced = parseStandaloneFencedObject(text);
    if (fenced !== null) return { ok: true, value: fenced };
    return { ok: false, reason: 'surrounding_text' };
  }
  if (malformedObjectLikeFragments > 0) return { ok: false, reason: 'malformed_json' };

  // A bare JSON array/primitive is not an object decision envelope.
  const trimmedStart = text[0];
  if (trimmedStart !== '{' && !sawAnyBrace) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!isPlainObject(parsed)) return { ok: false, reason: 'not_object' };
    } catch {
      // Fall through to malformed below.
    }
  }
  return { ok: false, reason: 'malformed_json' };
}
