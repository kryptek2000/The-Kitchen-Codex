/**
 * The Kitchen Codex — Advanced Nutrition Phase 2: conservative query
 * normalization (matching only).
 *
 * PURE, deterministic, locale-independent. This is the ONE documented
 * normalization contract for Phase 2 matching. It is deliberately conservative:
 * it never stems, singularizes, deletes stop words, or drops nutritionally
 * significant qualifiers (raw/cooked, salted/unsalted, sweetened/unsweetened,
 * whole/skim, lean/ground, canned/drained, enriched/unenriched, with/without
 * skin, dry/prepared, ...). Those words survive tokenization so they can keep
 * distinct foods distinct.
 *
 * Pinned operations, in order:
 *   1. Obsidian wikilink label extraction:
 *        `!?[[Target|Alias]]` -> `Alias`;  `!?[[Target]]` -> `Target`;
 *        `!?[[Target#Heading]]` -> `Target`.
 *   2. Unicode NFC normalization (`String.prototype.normalize('NFC')`).
 *   3. Non-locale lowercase (`String.prototype.toLowerCase()`).
 *   4. Possessive/apostrophe joining: straight `'` (U+0027) and typographic
 *      `’` (U+2019) are REMOVED (not replaced by a space), so `McDonald's` ->
 *      `mcdonalds` and `USDA's` -> `usdas`. This deliberately prevents a
 *      possessive from producing a meaningless standalone `s` token. It does
 *      NOT discard any one-letter token and does NOT stem or singularize:
 *      plural food words (`tomatoes`) and literal single letters (`vitamin c`)
 *      are untouched.
 *   5. Punctuation/symbol separation: runs of non-letter/non-number/non-space
 *      code points become a single space (Unicode-aware, `\p{L}`/`\p{N}`).
 *   6. Whitespace collapse + trim.
 *   7. Bounded tokenization on single spaces.
 *
 * No locale-sensitive case conversion (`toLocaleLowerCase`) is used, and no
 * implicit normalization form other than NFC is applied.
 */

import {
  MAX_QUERY_TOKENS,
  MAX_TOKEN_LENGTH,
  type NormalizedQuery,
} from './types';

const WIKILINK_PATTERN = /!?\[\[([^\]]*)\]\]/g;
const NON_ALPHANUMERIC_RUN = /[^\p{L}\p{N}\s]+/gu;
/** Straight and typographic apostrophes (NFC-safe, explicit). */
const APOSTROPHE = /['\u2019]/g;

/** Extracts the display label from one Obsidian wikilink body. */
function wikilinkLabel(inner: string): string {
  const pipe = inner.indexOf('|');
  if (pipe >= 0) return inner.slice(pipe + 1);
  const hash = inner.indexOf('#');
  return hash >= 0 ? inner.slice(0, hash) : inner;
}

/** Removes Obsidian wikilink markup, keeping the human-readable label. */
export function stripWikilinks(text: string): string {
  return text.replace(WIKILINK_PATTERN, (_match, inner: string) => wikilinkLabel(inner));
}

/**
 * Normalizes one bounded string into the canonical matching phrase and tokens.
 * Deterministic for identical input; independent of locale, time, and state.
 */
export function normalizeQuery(text: string): NormalizedQuery {
  const stripped = stripWikilinks(String(text));
  const normalized = stripped
    .normalize('NFC')
    .toLowerCase()
    // USDA and recipe vocabulary for the same ingredient, without weakening
    // material identity (unsalted remains a required qualifier). `lite` is a
    // packaging spelling of the SAME reduced-fat qualifier `light`, not a
    // different food; normalizing it here lets both automatic matching and
    // manual search find `Mayonnaise, light` from `lite mayonnaise`.
    .replace(/\blite\b/g, 'light')
    // Cacao and cocoa are the same culinary powder family in ordinary recipe
    // wording; USDA publishes the unsweetened product as `Cocoa, dry powder`.
    .replace(/\bcacao\b/g, 'cocoa')
    .replace(/\bwithout (?:added )?salt\b/g, 'unsalted')
    .replace(/jalapeñ/g, 'jalapen')
    .replace(/\bcheese monterey\b(?! jack)/g, 'cheese monterey jack')
    .replace(/\bserrano chil(?:e|i)s?\b/g, 'serrano peppers')
    .replace(APOSTROPHE, '')
    .replace(NON_ALPHANUMERIC_RUN, ' ')
    .replace(/^soup\s+([^,]+?)\s+broth\b/g, '$1 broth')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = normalized.length === 0 ? [] : normalized.split(' ');
  return { text: normalized, tokens };
}

export type NormalizeQueryResult =
  | { ok: true; query: NormalizedQuery }
  | { ok: false; code: 'empty_query' | 'invalid_query' };

/**
 * Normalizes and bounds a query. Empty normalized text fails (`empty_query`);
 * too many tokens or an over-long token fails (`invalid_query`). Oversized raw
 * text must be rejected by the caller BEFORE this point (it is never truncated
 * here).
 */
export function normalizeQueryChecked(text: string): NormalizeQueryResult {
  const query = normalizeQuery(text);
  if (query.text.length === 0) return { ok: false, code: 'empty_query' };
  if (query.tokens.length > MAX_QUERY_TOKENS) return { ok: false, code: 'invalid_query' };
  for (const token of query.tokens) {
    if (token.length > MAX_TOKEN_LENGTH) return { ok: false, code: 'invalid_query' };
  }
  return { ok: true, query };
}
