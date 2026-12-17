/**
 * Bounded plain-text JSON object normalization for model adapters.
 *
 * Some supported plain-text providers (notably the native ChatGPT plan) do not
 * guarantee schema-constrained output. They may return a valid JSON object
 * bare, inside a markdown code fence, or surrounded by harmless explanatory
 * prose. This module extracts at most ONE unambiguous JSON object and parses
 * it. It never interprets prose as commands and never relaxes the caller's
 * schema/tool authority validation.
 */

export const MAX_PLAIN_TEXT_JSON_RESPONSE_CHARS = 256 * 1024;

export type PlainTextJsonObjectFailureReason =
  | 'empty'
  | 'too_large'
  | 'not_object'
  | 'malformed_json'
  | 'truncated'
  | 'ambiguous';

export type PlainTextJsonObjectResult =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly reason: PlainTextJsonObjectFailureReason };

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

/**
 * Extracts exactly one JSON object from raw plain text. Multiple complete
 * objects, any additional malformed object-looking payload, unchecked trailing
 * object starts, and truncated objects are all rejected.
 */
export function extractPlainTextJsonObject(
  raw: unknown,
  options: { readonly maxChars?: number } = {},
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
    return { ok: true, value: candidates[0]! };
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
