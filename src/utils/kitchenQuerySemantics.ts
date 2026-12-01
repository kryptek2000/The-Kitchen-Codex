/**
 * The Kitchen Codex — shared KitchenQuery semantics.
 *
 * Neutral, lower-level query primitives used by both the semantic intent
 * contract and the natural-language interpreter. This module deliberately sits
 * BELOW `kitchenIntent.ts`:
 *
 *   kitchenSearch <- kitchenQuerySemantics <- kitchenIntent <- kitchenQueryInterpreter
 *
 * It contains no AI adapter, no vault/recipe data, and no semantic-intent
 * authority. `sanitizeInterpretedQuery` and `isMeaningfulQuery` remain the
 * deterministic query contract used by the existing public interpreter API.
 */

import type { KitchenQuery } from './kitchenSearch';

export const MAX_ARRAY_ITEMS = 60;
export const MAX_STRING_LEN = 120;
const MAX_TEXT_FIELD_LEN = 200;

/** String-list fields that map to `KitchenQuery` arrays. */
const ARRAY_FIELDS = [
  'includeIngredients',
  'excludeIngredients',
  'tags',
  'cuisines',
  'courses',
  'difficulties',
] as const;

/** Non-negative integer minute-bounds that map to `KitchenQuery` numbers. */
const NUM_FIELDS = ['maxPrepMinutes', 'maxCookMinutes', 'maxTotalMinutes'] as const;

const QUERY_FIELD_KEYS = new Set<string>([
  ...ARRAY_FIELDS,
  ...NUM_FIELDS,
  'minRating',
  'favoritesOnly',
  'similarToRecipeId',
  'limit',
  'text',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasAnyQueryField(obj: Record<string, unknown>): boolean {
  return Object.keys(obj).some((key) => QUERY_FIELD_KEYS.has(key));
}

/** Trims, drops empties, dedupes (case-insensitive), and caps a string list. */
function toStringArray(value: unknown, maxItems: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (item === null || item === undefined) continue;
    let str: string;
    if (typeof item === 'string') str = item;
    else if (typeof item === 'number') str = String(item);
    else continue;
    const trimmed = str.trim().slice(0, MAX_STRING_LEN);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out.length ? out : undefined;
}

/** A whole non-negative minute number, or undefined for invalid/negative/NaN/Inf. */
export function toNonNegativeMinutes(value: unknown): number | undefined {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (typeof num !== 'number' || isNaN(num) || !isFinite(num)) return undefined;
  if (num < 0) return undefined;
  // Minutes are whole; a fractional bound is rounded deterministically.
  return Math.round(num);
}

/** A whole rating in 1..5, or undefined when invalid. No clamping. */
export function toMinRating(value: unknown): number | undefined {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (typeof num !== 'number' || isNaN(num) || !isFinite(num)) return undefined;
  // Rating scale is 0..5; a minimum must be a whole 1..5 (0 is a no-op, >5 invalid).
  if (!Number.isInteger(num) || num < 1 || num > 5) return undefined;
  return num;
}

/**
 * Deterministically validates/sanitizes a raw model (or any) object into a
 * `KitchenQuery`. Only known fields are copied; every value is coerced and
 * constrained; unknown fields are ignored; the raw input is never mutated.
 *
 * Sanitizer rules:
 *   - strings trimmed, empties removed, arrays deduped (case-insensitive) + capped
 *   - minute bounds: whole, finite, non-negative; NaN / Infinity / negative dropped
 *   - minRating: whole number 1..5; anything else dropped (no clamping)
 *   - favoritesOnly: only a literal `true` is honored
 *   - similarToRecipeId: a trimmed non-empty string is passed through
 *   - limit: whole non-negative number; negative / NaN -> omitted (Step 1 "no limit")
 *   - `text` is intentionally dropped (reserved for Step 1, not a filter here)
 */
export function sanitizeInterpretedQuery(rawInput: unknown): KitchenQuery {
  let raw = rawInput;

  // Very cheap unwrap for the single common wrapper shape ({ query: {...} } or
  // { kitchenQuery: {...} }) so a model that wraps despite a flat schema is fine.
  if (isPlainObject(raw) && isPlainObject(raw['query']) && !hasAnyQueryField(raw)) {
    raw = raw['query'];
  } else if (isPlainObject(raw) && isPlainObject(raw['kitchenQuery']) && !hasAnyQueryField(raw)) {
    raw = raw['kitchenQuery'];
  }

  if (!isPlainObject(raw)) return {};

  const query: KitchenQuery = {};

  for (const field of ARRAY_FIELDS) {
    const arr = toStringArray(raw[field], MAX_ARRAY_ITEMS);
    if (arr) (query as Record<string, unknown>)[field] = arr;
  }

  for (const field of NUM_FIELDS) {
    const minutes = toNonNegativeMinutes(raw[field]);
    if (minutes !== undefined) (query as Record<string, unknown>)[field] = minutes;
  }

  const minRating = toMinRating(raw['minRating']);
  if (minRating !== undefined) query.minRating = minRating;

  if (raw['favoritesOnly'] === true) query.favoritesOnly = true;

  if (typeof raw['similarToRecipeId'] === 'string') {
    const id = raw['similarToRecipeId'].trim().slice(0, MAX_TEXT_FIELD_LEN);
    if (id) query.similarToRecipeId = id;
  }

  const limit = toNonNegativeMinutes(raw['limit']);
  if (limit !== undefined) query.limit = limit;

  return query;
}

/** True when a query carries at least one actionable retrieval constraint. */
export function isMeaningfulQuery(query: KitchenQuery): boolean {
  // `limit` alone is bookkeeping, not a retrieval intent, so it is deliberately
  // NOT counted: a query with only a limit is not meaningful by itself.
  return Boolean(
    (query.includeIngredients && query.includeIngredients.length > 0) ||
      (query.excludeIngredients && query.excludeIngredients.length > 0) ||
      (query.tags && query.tags.length > 0) ||
      (query.cuisines && query.cuisines.length > 0) ||
      (query.courses && query.courses.length > 0) ||
      (query.difficulties && query.difficulties.length > 0) ||
      query.maxPrepMinutes !== undefined ||
      query.maxCookMinutes !== undefined ||
      query.maxTotalMinutes !== undefined ||
      query.minRating !== undefined ||
      query.favoritesOnly === true ||
      (typeof query.similarToRecipeId === 'string' && query.similarToRecipeId.length > 0)
  );
}

export function isEmptyInterpretedQuery(query: KitchenQuery): boolean {
  return !isMeaningfulQuery(query);
}
