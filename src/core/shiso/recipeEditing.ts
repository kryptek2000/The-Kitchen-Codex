/**
 * The Kitchen Codex — SHISO H-2 authorized ingredient editing (core).
 *
 * PURE, OFFLINE, deterministic. This is the ONE general ingredient-editing
 * engine Shiso uses. It contains NO ingredient-specific logic: every recipe,
 * every unit, every food is handled by the same rules.
 *
 * WHAT IT DOES
 * ------------
 * Takes the CURRENT recipe and a bounded list of FIELD-SCOPED edits
 * (`new_name`, `new_amount`, `new_unit`, `new_preparation`) and returns a NEW
 * recipe whose ingredient lines are re-rendered deterministically. A field the
 * edit does not name is preserved from the authored line:
 *
 *   - an edit that only changes the NAME can never change the quantity;
 *   - "2 lb chicken thighs" stays "2 lb chicken thighs" — it is never
 *     converted into a USDA serving description;
 *   - an explicit `new_amount`/`new_unit` IS applied, because the user asked
 *     for that change.
 *
 * AUTHORITY BOUNDARY
 * ------------------
 * This module can ONLY produce a new immutable recipe value. It:
 *   - never writes to disk, the vault, or storage (no import can reach them);
 *   - never calls a model, the network, or the USDA session;
 *   - never computes or invents a gram weight or a nutrient value;
 *   - never mutates its inputs (the original recipe object is untouched).
 *
 * Line references are re-derived from the CURRENT recipe with the SAME
 * adaptation authority the nutrition engine uses (`adaptRecipe`), so a stale
 * reference (an ingredient that changed since it was read) fails closed as
 * `unknown_line_ref` rather than editing the wrong line.
 */

import { adaptRecipe, MAX_PHASE4_INGREDIENTS } from '../nutritionV2/phase4';
import { formatAmount, parseIngredientLine } from '../../utils/markdownParser';
import {
  normalizeUnit,
  parseAmount,
} from '../../utils/measurements';
import {
  COOKING_METHOD_TOKENS,
  projectQueryText,
  stateContradictionCount,
} from '../nutritionV2/matching/query';
import {
  SHISO_LIMITS,
  type ShisoIngredientEditArgs,
  type ShisoRecipeEditApplied,
  type ShisoRecipeEditRefused,
} from './protocol';

/** The minimal structural ingredient this module edits (a superset is fine). */
export interface ShisoEditableIngredient {
  readonly original?: string;
  readonly amount?: number | null;
  readonly unit?: string;
  readonly name?: string;
  readonly note?: string;
  readonly wikilink?: string;
  readonly wikilinkTarget?: string;
  readonly wikilinkAlias?: string;
  readonly isChecked?: boolean;
}

export interface ShisoEditableRecipe {
  readonly ingredients: ReadonlyArray<ShisoEditableIngredient>;
}

/** The internal per-edit ledger the application keeps for undo. Never model-facing. */
export interface ShisoRecipeEditLedgerEntry {
  readonly line_ref: string;
  /** Index of the ingredient in the recipe (stable across edits). */
  readonly index: number;
  /** The whole ingredient object as it was BEFORE this edit (undo snapshot). */
  readonly previous: ShisoEditableIngredient;
  /** Bounded display change list. */
  readonly changes: readonly string[];
}

export interface ShisoRecipeEditSuccess {
  readonly ok: true;
  /** A NEW recipe value. The input object is never mutated. */
  readonly recipe: Record<string, unknown>;
  readonly applied: readonly ShisoRecipeEditApplied[];
  readonly refused: readonly ShisoRecipeEditRefused[];
  /** Undo snapshots for every applied edit, in application order. */
  readonly ledger: readonly ShisoRecipeEditLedgerEntry[];
  readonly summary: string;
}

export interface ShisoRecipeEditFailure {
  readonly ok: false;
  readonly message: string;
}

export type ShisoRecipeEditResult = ShisoRecipeEditSuccess | ShisoRecipeEditFailure;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function refuse(lineRef: string, reason: string, message: string): ShisoRecipeEditRefused {
  return Object.freeze({ line_ref: lineRef, reason, message });
}

/**
 * Structurally validates ONE raw edit. Returns a bounded, normalized edit or a
 * refusal reason. This is re-run in the browser because the browser is the
 * authority boundary and never trusts that the server's closed schema check
 * happened.
 */
export function normalizeShisoIngredientEdit(
  raw: unknown,
): { ok: true; edit: ShisoIngredientEditArgs } | { ok: false; reason: string; message: string; line_ref: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid_arguments', message: 'An edit must be an object.', line_ref: '' };
  }
  const record = raw as Record<string, unknown>;
  const lineRefRaw = record['line_ref'];
  const lineRef = typeof lineRefRaw === 'string' ? lineRefRaw.trim() : '';
  if (lineRef.length === 0 || lineRef.length > 200) {
    return { ok: false, reason: 'invalid_arguments', message: 'An edit is missing its ingredient reference.', line_ref: lineRef };
  }

  const edit: Record<string, unknown> = { line_ref: lineRef };
  const hasText = record['new_text'] !== undefined;
  const hasName = record['new_name'] !== undefined;
  const hasAmount = record['new_amount'] !== undefined;
  const hasUnit = record['new_unit'] !== undefined;
  const hasPreparation = record['new_preparation'] !== undefined;
  if (hasText && (hasName || hasAmount || hasUnit || hasPreparation)) {
    return {
      ok: false,
      reason: 'invalid_arguments',
      message: 'new_text is a complete-line formatting edit and cannot be combined with field-scoped fields.',
      line_ref: lineRef,
    };
  }
  if (!hasText && !hasName && !hasAmount && !hasUnit && !hasPreparation) {
    return {
      ok: false,
      reason: 'invalid_arguments',
      message: 'An edit must change at least one of: name, amount, unit, preparation.',
      line_ref: lineRef,
    };
  }

  if (hasText) {
    const value = record['new_text'];
    if (typeof value !== 'string') {
      return { ok: false, reason: 'invalid_text', message: 'The corrected line must be text.', line_ref: lineRef };
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return { ok: false, reason: 'invalid_text', message: 'The corrected line cannot be empty.', line_ref: lineRef };
    }
    if (trimmed.length > SHISO_LIMITS.maxIngredientEditTextChars) {
      return { ok: false, reason: 'invalid_text', message: 'The corrected line is too long.', line_ref: lineRef };
    }
    if (CONTROL_CHARS.test(trimmed)) {
      return { ok: false, reason: 'invalid_text', message: 'The corrected line contains control characters.', line_ref: lineRef };
    }
    edit['new_text'] = trimmed;
  }

  if (hasName) {
    const value = record['new_name'];
    if (typeof value !== 'string') {
      return { ok: false, reason: 'invalid_name', message: 'The new name must be text.', line_ref: lineRef };
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      return { ok: false, reason: 'invalid_name', message: 'The new name cannot be empty.', line_ref: lineRef };
    }
    if (trimmed.length > SHISO_LIMITS.maxIngredientEditNameChars) {
      return { ok: false, reason: 'invalid_name', message: 'The new name is too long.', line_ref: lineRef };
    }
    if (CONTROL_CHARS.test(trimmed)) {
      return { ok: false, reason: 'invalid_name', message: 'The new name contains control characters.', line_ref: lineRef };
    }
    edit['new_name'] = trimmed;
  }

  if (hasAmount) {
    const value = record['new_amount'];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100000) {
      return {
        ok: false,
        reason: 'invalid_amount',
        message: 'The new amount must be a positive, finite number.',
        line_ref: lineRef,
      };
    }
    edit['new_amount'] = value;
  }

  if (hasUnit) {
    const value = record['new_unit'];
    if (typeof value !== 'string') {
      return { ok: false, reason: 'invalid_unit', message: 'The new unit must be text.', line_ref: lineRef };
    }
    const trimmed = value.trim().toLowerCase();
    if (trimmed.length > SHISO_LIMITS.maxIngredientEditUnitChars) {
      return { ok: false, reason: 'invalid_unit', message: 'The new unit is too long.', line_ref: lineRef };
    }
    if (CONTROL_CHARS.test(trimmed)) {
      return { ok: false, reason: 'invalid_unit', message: 'The new unit contains control characters.', line_ref: lineRef };
    }
    // An empty string is how many structured providers encode "not provided".
    // Treating it as an intentional clear silently deleted authored units.
    if (trimmed.length > 0) edit['new_unit'] = trimmed;
  }

  if (hasPreparation) {
    const value = record['new_preparation'];
    if (typeof value !== 'string') {
      return { ok: false, reason: 'invalid_preparation', message: 'The new preparation must be text.', line_ref: lineRef };
    }
    const trimmed = value.trim();
    if (trimmed.length > SHISO_LIMITS.maxIngredientEditPreparationChars) {
      return { ok: false, reason: 'invalid_preparation', message: 'The new preparation is too long.', line_ref: lineRef };
    }
    if (CONTROL_CHARS.test(trimmed)) {
      return {
        ok: false,
        reason: 'invalid_preparation',
        message: 'The new preparation contains control characters.',
        line_ref: lineRef,
      };
    }
    // See new_unit: empty means "not provided" for structured providers.
    if (trimmed.length > 0) edit['new_preparation'] = trimmed;
  }

  return { ok: true, edit: Object.freeze(edit) as unknown as ShisoIngredientEditArgs };
}

/** Strips a checklist prefix, exactly like the shared line renderer. */
function stripChecklistPrefix(text: string): string {
  return text.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, '').trim();
}

/** Everything after the first comma is the authored PREPARATION text. */
function splitPreparation(name: string): { base: string; preparation: string | null } {
  const comma = name.indexOf(',');
  if (comma < 0) return { base: name.trim(), preparation: null };
  return { base: name.slice(0, comma).trim(), preparation: name.slice(comma + 1).trim() || null };
}

/** Tokens that reverse or cancel an authored instruction (message wording only). */
const NEGATION_TOKENS: ReadonlySet<string> = new Set([
  'not', 'no', 'never', 'without', 'omit', 'omitted', 'excluding', 'minus',
]);

/** Bounded optionality markers (message wording only). */
const OPTIONALITY_TOKENS: ReadonlySet<string> = new Set(['optional', 'optionally']);

/** Bounded serving-instruction phrasings (message wording only). */
const SERVING_INSTRUCTION_PATTERNS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /\bfor\s+serving\b/i, label: 'for serving' },
  { pattern: /\bto\s+serve\b/i, label: 'to serve' },
  { pattern: /\bserve\s+with\b/i, label: 'serve with' },
  { pattern: /\bfor\s+garnish\b/i, label: 'for garnish' },
  { pattern: /\bas\s+needed\b/i, label: 'as needed' },
  { pattern: /\bif\s+desired\b/i, label: 'if desired' },
  { pattern: /\bto\s+taste\b/i, label: 'to taste' },
  { pattern: /\bfor\s+the\s+table\b/i, label: 'for the table' },
];

function stemSemanticToken(token: string): string {
  if (token.length > 4 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 3 && token.endsWith('ed')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s')) return token.slice(0, -1);
  return token;
}

/**
 * The ONLY punctuation proven cosmetic for a formatting-only rewrite.
 *
 * A period is a decimal point (handled inside the numeric atom) or an
 * abbreviation/terminal mark (`oz.` ↔ `oz`).
 *
 * Every OTHER punctuation mark is meaning-bearing by default and must survive
 * in place. A comma is an authored boundary between ingredient clauses, list
 * items or preparation text; removing or adding one is a substantive
 * punctuation change, not a formatting re-render. The dual-measure slash in
 * `1 cup/4 ounces` is likewise not cosmetic: the canonical parser projects it
 * into a secondary mass, and removing it changes both the mass and the food
 * query.
 */
const COSMETIC_PUNCTUATION: ReadonlySet<string> = new Set(['.']);

/**
 * Typographic variants of the SAME meaning-bearing mark. Normalizing these is
 * an explicit equivalences proof, not a general punctuation strip.
 */
function punctuationAtom(mark: string): string {
  if (mark === '⁄' || mark === '∕') return 'p:/';
  if (mark === '–' || mark === '—' || mark === '−') return 'p:-';
  return `p:${mark}`;
}

/**
 * A normalized ATOM SEQUENCE for an ingredient line.
 *
 * This is the construction behind formatting integrity: a formatting-only
 * rewrite must produce the SAME atoms in the SAME positions. Only these
 * equivalences are explicitly supported, and all are checked in place:
 *
 *   - a number may be re-rendered (`1/2` ↔ `0.5` ↔ `½`, `1 1/2` ↔ `1.5`);
 *   - a unit may be re-spelled (`tsp` ↔ `teaspoon` ↔ `teaspoons`);
 *   - whitespace, capitalization, accents and apostrophe typography may change;
 *   - a period may be added or removed as an abbreviation/terminal mark.
 *
 * Parentheses, commas and all other punctuation ARE atoms: parentheses are the
 * author's grouping instruction, commas are authored clause/list/preparation
 * boundaries, and a slash, dash, percent, degree or other mark can carry a
 * measurement or alternative relationship. Nothing is sorted and nothing is
 * counted, so an amount can never migrate to a different ingredient and a
 * negation can never migrate to a different instruction without changing the
 * sequence.
 */
function semanticAtoms(text: string): ReadonlyArray<string> | null {
  const atoms: string[] = [];
  const pattern = /(\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔⅛⅜⅝⅞])|([\p{L}]+(?:['’][\p{L}]+)?)|([()])|([^\p{L}\p{N}\s])/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match[1] !== undefined) {
      const value = parseAmount(match[1]);
      if (value === null || !Number.isFinite(value)) return null;
      atoms.push(`n:${value}`);
      continue;
    }
    if (match[2] !== undefined) {
      const raw = match[2];
      const word = raw
        .toLowerCase()
        .replace(/’/g, "'")
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      if (word.length <= 1) {
        // A single letter can be a case-sensitive unit abbreviation (T vs t).
        atoms.push(`w:${raw}`);
        continue;
      }
      const unit = normalizeUnit(word);
      atoms.push(unit !== undefined ? `u:${unit}` : `w:${word}`);
      continue;
    }
    if (match[4] !== undefined) {
      const mark = match[4];
      if (!COSMETIC_PUNCTUATION.has(mark)) atoms.push(punctuationAtom(mark));
      continue;
    }
    atoms.push(`p:${match[3]}`);
  }
  return atoms;
}

function isNegationAtom(atom: string): boolean {
  return atom.startsWith('w:') && NEGATION_TOKENS.has(atom.slice(2));
}

function isOptionalityAtom(atom: string): boolean {
  return atom.startsWith('w:') && OPTIONALITY_TOKENS.has(atom.slice(2));
}

function isConnectorAtom(atom: string): boolean {
  return atom === 'w:or' || atom === 'w:and';
}

function isParenAtom(atom: string): boolean {
  return atom === 'p:(' || atom === 'p:)';
}

function countAtoms(atoms: ReadonlyArray<string>, predicate: (atom: string) => boolean): number {
  return atoms.filter(predicate).length;
}

/** True when `needle` appears in `haystack` in order (not necessarily adjacent). */
function atomSubsequence(needle: ReadonlyArray<string>, haystack: ReadonlyArray<string>): boolean {
  let position = 0;
  for (const atom of haystack) {
    if (position < needle.length && atom === needle[position]) position += 1;
  }
  return position === needle.length;
}

function servingInstructions(text: string): ReadonlyArray<string> {
  return SERVING_INSTRUCTION_PATTERNS.filter((entry) => entry.pattern.test(text)).map((entry) => entry.label);
}

/** Wikilink targets/aliases in order: a formatting rewrite may not rebind them. */
function wikilinkSpans(text: string): ReadonlyArray<string> {
  const spans: string[] = [];
  const pattern = /\[\[([^\]]*)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) spans.push(match[1]!.trim());
  return spans;
}

function sameStringArray(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  if (left.length !== right.length) return false;
  return left.every((entry, index) => entry === right[index]);
}

/**
 * Conservative semantic preservation for formatting-only `new_text` rewrites.
 *
 * The proof is constructive: the normalized atom sequence must be IDENTICAL
 * position by position, with only in-place numeric and unit equivalences. That
 * single invariant preserves the association between every quantity and its
 * ingredient, every negation and its instruction, every alternative and its
 * grouping, and every optional marker and its scope. If the sequences differ
 * the rewrite is refused; no sorted inventory, word count or expanded lexicon
 * is ever treated as proof of equivalence.
 */
function formattingSemanticLoss(original: string, next: string): string | null {
  const before = semanticAtoms(original);
  const after = semanticAtoms(next);
  if (before === null || after === null) {
    return 'The corrected line contains a quantity this bounded comparison cannot interpret.';
  }
  // The checks below only refine the MESSAGE; the atom sequence at the end is
  // the authority for whether the rewrite is formatting-only.
  if (!sameStringArray(servingInstructions(original), servingInstructions(next))) {
    return 'The corrected line would add or drop the authored serving instruction.';
  }
  if (!sameStringArray(wikilinkSpans(original), wikilinkSpans(next))) {
    return 'The corrected line would rebind a wikilink target.';
  }
  const instructions: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
    { pattern: /\bany combination\b/i, label: 'any combination' },
    { pattern: /\ball optional\b/i, label: 'all optional' },
  ];
  for (const instruction of instructions) {
    if (instruction.pattern.test(original) && !instruction.pattern.test(next)) {
      return `The corrected line would drop the authored "${instruction.label}" instruction.`;
    }
  }
  const common = Math.min(before.length, after.length);
  for (let index = 0; index < common; index += 1) {
    const left = before[index]!;
    const right = after[index]!;
    if (left === right) continue;
    if (left.startsWith('n:') && right.startsWith('n:')) {
      return 'The corrected line would change a numeric quantity in place.';
    }
    if (left.startsWith('u:') && right.startsWith('u:')) {
      return 'The corrected line would change a measurement unit in place.';
    }
    if (isNegationAtom(left) || isNegationAtom(right)) {
      return 'The corrected line would move or change a negation.';
    }
    if (isOptionalityAtom(left) || isOptionalityAtom(right)) {
      return 'The corrected line would move or change an optional marker.';
    }
    if (isParenAtom(left) || isParenAtom(right)) {
      return 'The corrected line would change how items are grouped inside parentheses.';
    }
    if (isConnectorAtom(left) || isConnectorAtom(right)) {
      return 'The corrected line would change how alternatives ("or") or required items ("and") are grouped.';
    }
    if (left.startsWith('p:') || right.startsWith('p:')) {
      return 'The corrected line would add, remove or move meaning-bearing punctuation.';
    }
    return `The corrected line would reorder or replace authored words near "${left.replace(/^[a-z]:/, '')}".`;
  }
  if (before.length !== after.length) {
    return 'The corrected line would add or remove information; a formatting edit may only re-render existing content.';
  }
  return null;
}

/**
 * Preparation and cooking-state evidence for a name, in authored order, from
 * the EXISTING closed culinary query projection (plus its closed cooking-method
 * vocabulary).
 *
 * This module deliberately does not maintain its own preparation lexicon: the
 * projection is the product's one bounded identity model.
 */
function preparationEvidence(name: string): ReadonlyArray<string> {
  const projection = projectQueryText(name);
  const recognized = new Set<string>([
    ...projection.preparation_qualifiers,
    ...projection.state_tokens,
  ]);
  const ordered: string[] = [];
  const keep = (token: string): void => {
    if (!ordered.includes(token)) ordered.push(token);
  };
  for (const token of name.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (recognized.has(token) || COOKING_METHOD_TOKENS.has(token)) keep(token);
  }
  // A recognized token whose surface form the scan did not reproduce is
  // appended, so it can never be silently lost.
  for (const token of recognized) keep(token);
  return ordered;
}

/**
 * Checks authored preparation against a rename instead of guessing where the
 * food-identity boundary is.
 *
 * Every preparation token the existing projection recognizes in the authored
 * name must be restated by the replacement; a token that would be dropped, or
 * a replacement that introduces a CONTRADICTING state (raw vs cooked, whole vs
 * ground, ...), is refused. An explicitly scoped `new_preparation` bypasses
 * this reconciliation.
 */
function reconcilePreparation(
  original: string,
  replacement: string,
): { readonly name: string; readonly conflict: string | null } {
  const authored = preparationEvidence(original);
  const next = preparationEvidence(replacement);
  if (
    stateContradictionCount([...next], projectQueryText(original)) > 0 ||
    stateContradictionCount([...authored], projectQueryText(replacement)) > 0
  ) {
    return {
      name: replacement,
      conflict: 'The corrected name would introduce a preparation state that contradicts the authored one. Use new_preparation to change it explicitly.',
    };
  }
  const missing = authored.filter((token) => !next.includes(token));
  if (missing.length === 0) return { name: replacement, conflict: null };
  return {
    name: replacement,
    conflict: `The corrected name would drop authored preparation: ${missing.slice(0, 6).join(', ')}. Use new_preparation to change it explicitly.`,
  };
}

function structuralAtoms(atoms: ReadonlyArray<string>): ReadonlyArray<string> {
  return atoms.filter((atom) =>
    isParenAtom(atom) || isNegationAtom(atom) || isOptionalityAtom(atom) || isConnectorAtom(atom));
}

/**
 * Rename integrity for the protected STRUCTURE a preparation reconciliation
 * cannot see: negations, optionality markers, alternatives, and the order of
 * grouping/connector atoms. Moving "(optional)" from beans to rice keeps the
 * same tokens but changes what it qualifies, so the structural atom sequence
 * must survive in order.
 */
function semanticLoss(original: string, next: string): string | null {
  const before = semanticAtoms(original);
  const after = semanticAtoms(next);
  if (before === null || after === null) {
    return 'The corrected name could not be interpreted.';
  }
  // A rename may not change a numeric measurement embedded in the name (for
  // example a package mass such as "(15 oz)").
  const measurementAtoms = (atoms: ReadonlyArray<string>): ReadonlyArray<string> =>
    atoms.filter((atom) => atom.startsWith('n:') || atom.startsWith('u:'));
  if (!atomSubsequence(measurementAtoms(before), measurementAtoms(after))) {
    return 'The corrected name would change a numeric measurement.';
  }
  if (countAtoms(before, isNegationAtom) !== countAtoms(after, isNegationAtom)) {
    return 'The corrected name would add or remove a negation.';
  }
  if (countAtoms(before, isOptionalityAtom) !== countAtoms(after, isOptionalityAtom)) {
    return 'The corrected name would add or remove an optional marker.';
  }
  if (countAtoms(before, (atom) => atom === 'w:or') !== countAtoms(after, (atom) => atom === 'w:or')) {
    return 'The corrected name would add or remove an alternative ("or").';
  }
  if (!atomSubsequence(structuralAtoms(before), structuralAtoms(after))) {
    return 'The corrected name would move authored grouping or connectors.';
  }
  return null;
}

/** The exact authored measurement prefix, including ranges and package mass. */
function authoredMeasurementPrefix(baseText: string, parsedName: string): string | null {
  if (parsedName.length === 0) return null;
  const trimmedBase = baseText.trim();
  if (!trimmedBase.endsWith(parsedName)) return null;
  return trimmedBase.slice(0, trimmedBase.length - parsedName.length).trim();
}

/** True when the parsed unit is actually a trailing count noun in the name. */
function trailingCountUnit(unit: string, name: string): boolean {
  const normalizedUnit = unit.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (normalizedUnit.length === 0) return false;
  if (!/^[a-z][a-z ]*$/i.test(normalizedUnit)) return false;
  const unitTokens = normalizedUnit.split(/\s+/);
  const lastUnit = unitTokens[unitTokens.length - 1] ?? '';
  const nameTokens = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const lastNames = nameTokens.slice(-2).map(stemSemanticToken);
  return lastNames.includes(stemSemanticToken(lastUnit));
}

/** True when a proposed new_name accidentally includes the measurement prefix. */
function startsWithMeasurement(text: string): boolean {
  const parsed = parseIngredientLine(text);
  if (parsed.amount === null) return false;
  return parsed.unit.length > 0 || /^\s*(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?|[½¼¾⅓⅔⅛⅜⅝⅞])/.test(text);
}

/**
 * Applies a bounded batch of structured edits to the current recipe.
 *
 * All-or-nothing at the RECIPE level is deliberately NOT used: each edit is
 * independent, so one unsupported line (stale reference, invalid value, no-op)
 * is refused and reported while the supported edits apply. The returned
 * `report` is the bounded, model-safe account; the `ledger` is the internal
 * undo record and never leaves the application.
 */
export function applyShisoIngredientEdits(
  recipe: unknown,
  rawEdits: readonly unknown[],
): ShisoRecipeEditResult {
  if (recipe === null || typeof recipe !== 'object' || Array.isArray(recipe)) {
    return { ok: false, message: 'No recipe is open to edit.' };
  }
  const source = recipe as Record<string, unknown>;
  const ingredientsRaw = source['ingredients'];
  if (!Array.isArray(ingredientsRaw) || ingredientsRaw.length === 0) {
    return { ok: false, message: 'This recipe has no ingredients to edit.' };
  }
  if (ingredientsRaw.length > MAX_PHASE4_INGREDIENTS) {
    return { ok: false, message: 'This recipe is too large to edit safely.' };
  }

  const edits = Array.isArray(rawEdits) ? rawEdits : [];
  if (edits.length === 0) {
    return { ok: false, message: 'No edits were requested.' };
  }
  if (edits.length > SHISO_LIMITS.maxIngredientEditsPerCall) {
    return { ok: false, message: 'Too many edits were requested in one operation.' };
  }

  // The SAME adaptation authority the nutrition engine uses derives the line
  // references this batch is addressed by. A recipe that cannot be adapted is
  // never edited.
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) {
    return { ok: false, message: "This recipe's ingredients could not be read safely." };
  }
  const adapted = adaptation.recipe.adapted;

  const ingredients: ShisoEditableIngredient[] = ingredientsRaw.map(
    (entry) => entry as ShisoEditableIngredient,
  );
  const applied: ShisoRecipeEditApplied[] = [];
  const refused: ShisoRecipeEditRefused[] = [];
  const ledger: ShisoRecipeEditLedgerEntry[] = [];
  const alreadyEdited = new Set<string>();

  for (const raw of edits) {
    const normalized = normalizeShisoIngredientEdit(raw);
    if (normalized.ok !== true) {
      refused.push(refuse(normalized.line_ref, normalized.reason, normalized.message));
      continue;
    }
    const edit = normalized.edit;
    const adaptedIndex = adapted.findIndex((entry) => entry.line_ref === edit.line_ref);
    if (adaptedIndex < 0) {
      refused.push(
        refuse(
          edit.line_ref,
          'unknown_line_ref',
          'That ingredient is no longer part of this recipe (it may have changed since it was read).',
        ),
      );
      continue;
    }
    if (alreadyEdited.has(edit.line_ref)) {
      refused.push(
        refuse(edit.line_ref, 'duplicate_edit', 'This ingredient was already edited in this operation.'),
      );
      continue;
    }
    const index = adaptedIndex;
    const current = ingredients[index];
    if (current === undefined) {
      refused.push(refuse(edit.line_ref, 'unknown_line_ref', 'That ingredient is unavailable.'));
      continue;
    }

    const authored = (typeof current.original === 'string' ? current.original : '').trim();
    const fallbackBase = [current.amount != null ? String(current.amount) : '', current.unit ?? '', current.name ?? '']
      .filter((part) => part.length > 0)
      .join(' ');
    const baseText = stripChecklistPrefix(authored.length > 0 ? authored : fallbackBase);
    if (baseText.length === 0) {
      refused.push(refuse(edit.line_ref, 'unreadable_line', 'That ingredient line could not be read.'));
      continue;
    }

    const parsed = parseIngredientLine(baseText);
    const changes: string[] = [];

    // ---- complete-line formatting-only replacement ---------------------------
    if (edit.new_text !== undefined) {
      const nextText = stripChecklistPrefix(edit.new_text);
      const nextParsed = parseIngredientLine(nextText);
      if (nextParsed.name.trim().length === 0 || nextParsed.amount !== null && nextParsed.amount <= 0) {
        refused.push(refuse(edit.line_ref, 'invalid_text', 'That corrected line could not be parsed as an ingredient.'));
        continue;
      }
      const loss = formattingSemanticLoss(baseText, nextText);
      if (loss !== null) {
        refused.push(refuse(edit.line_ref, 'semantic_information_loss', loss));
        continue;
      }
      if (nextText === baseText) {
        refused.push(refuse(edit.line_ref, 'no_change', 'That edit would not change the ingredient line.'));
        continue;
      }
      const nextIngredient: ShisoEditableIngredient = Object.freeze({
        original: nextText,
        amount: nextParsed.amount,
        ...(nextParsed.unit.length > 0 ? { unit: nextParsed.unit } : {}),
        name: nextParsed.name,
        ...(nextParsed.wikilinkTarget !== undefined ? { wikilinkTarget: nextParsed.wikilinkTarget } : {}),
        ...(nextParsed.wikilink !== undefined ? { wikilink: nextParsed.wikilink } : {}),
        ...(current.isChecked === true ? { isChecked: true } : {}),
      });
      applied.push({
        line_ref: edit.line_ref,
        before: baseText,
        after: nextText,
        changes: Object.freeze([`formatting: "${baseText}" → "${nextText}"`]),
      });
      ledger.push({ line_ref: edit.line_ref, index, previous: current, changes: Object.freeze([`formatting: "${baseText}" → "${nextText}"`]) });
      alreadyEdited.add(edit.line_ref);
      ingredients[index] = nextIngredient;
      continue;
    }

    // ---- name -----------------------------------------------------------------
    let name = parsed.name;
    let wikilink: string | undefined = parsed.wikilink;
    let wikilinkTarget: string | undefined = parsed.wikilinkTarget;
    let wikilinkAlias: string | undefined = parsed.wikilinkAlias;
    if (edit.new_name !== undefined) {
      if (startsWithMeasurement(edit.new_name)) {
        refused.push(refuse(
          edit.line_ref,
          'invalid_name',
          'new_name must contain only the food name. Use new_text for a complete formatted line, or omit the quantity/unit.',
        ));
        continue;
      }
      if (edit.new_name.includes(',')) {
        // A comma in new_name is preparation text. Allowing it here silently
        // replaced the authored preparation (for example "4 eggs, separated"
        // → "4 whole eggs, beaten") with no new_preparation decision.
        refused.push(refuse(
          edit.line_ref,
          'invalid_name',
          'new_name must contain only the food name. Use new_preparation to change preparation text.',
        ));
        continue;
      }
      const authored = splitPreparation(parsed.name);
      // A name-only rename may restate the food identity, but it may not
      // silently discard authored preparation or other protected structure.
      // No food-identity boundary is guessed here: the existing closed query
      // projection supplies the preparation evidence, which is carried through
      // verbatim (or the conflicting rename is refused). An explicitly scoped
      // new_preparation bypasses the reconciliation.
      let replacement = edit.new_name.trim();
      if (authored.preparation !== null && edit.new_preparation === undefined) {
        // Keep the authored comma preparation when only the food name is
        // replaced. The old engine silently deleted everything after the comma.
        replacement = `${replacement}, ${authored.preparation}`;
      }
      if (edit.new_preparation === undefined) {
        const reconciled = reconcilePreparation(parsed.name, replacement);
        if (reconciled.conflict !== null) {
          refused.push(refuse(edit.line_ref, 'invalid_name', reconciled.conflict));
          continue;
        }
        replacement = reconciled.name;
      }
      const loss = semanticLoss(parsed.name, replacement);
      if (loss !== null) {
        refused.push(refuse(edit.line_ref, 'invalid_name', loss));
        continue;
      }
      if (replacement !== parsed.name) {
        changes.push(`name: "${parsed.name}" → "${replacement}"`);
      }
      name = replacement;
      // A replacement name breaks the old wikilink binding unless the new name
      // carries its own wikilink. A stale `[[Chicken]]` link must not survive a
      // rename to turkey.
      if (!name.includes('[[')) {
        wikilink = undefined;
        wikilinkTarget = undefined;
        wikilinkAlias = undefined;
      }
    }

    // ---- preparation (the part after the first comma) -------------------------
    let preparation = splitPreparation(name).preparation;
    if (edit.new_preparation !== undefined) {
      const base = splitPreparation(name).base;
      const next = edit.new_preparation.length > 0 ? edit.new_preparation : null;
      if (next !== preparation) {
        changes.push(
          `preparation: ${preparation === null ? '(none)' : `"${preparation}"`} → ` +
            `${next === null ? '(none)' : `"${next}"`}`,
        );
      }
      name = next === null ? base : `${base}, ${next}`;
      preparation = next;
    }

    // ---- amount / unit --------------------------------------------------------
    const amount = edit.new_amount !== undefined ? edit.new_amount : (parsed.amount ?? null);
    if (edit.new_amount !== undefined && edit.new_amount !== (parsed.amount ?? null)) {
      changes.push(`amount: ${parsed.amount ?? '(none)'} → ${edit.new_amount}`);
    }
    const unit = edit.new_unit !== undefined ? edit.new_unit : parsed.unit ?? '';
    if (edit.new_unit !== undefined && edit.new_unit !== (parsed.unit ?? '')) {
      changes.push(`unit: ${parsed.unit ? `"${parsed.unit}"` : '(none)'} → ${edit.new_unit ? `"${edit.new_unit}"` : '(none)'}`);
    }

    // ---- deterministic re-render ---------------------------------------------
    const amountText = amount !== null && amount > 0 ? formatAmount(amount) : '';
    const renderedName = name.includes('[[')
      ? name
      : wikilinkTarget !== undefined
        ? wikilinkAlias !== undefined && wikilinkAlias !== wikilinkTarget
          ? `[[${wikilinkTarget}|${wikilinkAlias}]]`
          : `[[${wikilinkTarget}]]`
        : wikilink !== undefined
          ? wikilink.startsWith('[[')
            ? wikilink
            : `[[${wikilink}]]`
          : name;
    // When the caller did not change the amount/unit, preserve the authored
    // measurement prefix verbatim. This keeps ranges, package net mass, unit
    // case and trailing count nouns exactly as written.
    const prefix = edit.new_amount === undefined && edit.new_unit === undefined
      ? authoredMeasurementPrefix(baseText, parsed.name)
      : null;
    const nextText = prefix !== null
      ? [prefix, renderedName].filter((part) => part.length > 0).join(' ').trim()
      : [
          amountText,
          trailingCountUnit(unit, name) ? '' : unit,
          renderedName,
        ].filter((part) => part.length > 0).join(' ').trim();

    if (nextText.length === 0) {
      refused.push(refuse(edit.line_ref, 'empty_result', 'That edit would produce an empty ingredient line.'));
      continue;
    }
    if (nextText === baseText) {
      refused.push(refuse(edit.line_ref, 'no_change', 'That edit would not change the ingredient line.'));
      continue;
    }

    const nextIngredient: ShisoEditableIngredient = Object.freeze({
      original: nextText,
      amount,
      ...(unit.length > 0 ? { unit } : {}),
      name,
      ...(preparation !== null ? { note: preparation } : {}),
      ...(wikilinkTarget !== undefined && !name.includes('[[') ? { wikilinkTarget } : {}),
      ...(wikilink !== undefined && !name.includes('[[') ? { wikilink } : {}),
      ...(wikilinkAlias !== undefined && !name.includes('[[') ? { wikilinkAlias } : {}),
      ...(current.isChecked === true ? { isChecked: true } : {}),
    });

    ledger.push(
      Object.freeze({
        line_ref: edit.line_ref,
        index,
        previous: current,
        changes: Object.freeze([...changes]),
      }),
    );
    ingredients[index] = nextIngredient;
    alreadyEdited.add(edit.line_ref);
    applied.push(
      Object.freeze({
        line_ref: edit.line_ref,
        before: baseText,
        after: nextText,
        changes: Object.freeze([...changes]),
      }),
    );
  }

  const nextRecipe: Record<string, unknown> = {
    ...source,
    ingredients: Object.freeze([...ingredients]),
    // The authored Markdown is a CACHED rendering of the previous ingredient
    // list; it must never shadow the edited fields. The existing serializer
    // rebuilds it on save.
    rawMarkdown: '',
  };

  const appliedCount = applied.length;
  const refusedCount = refused.length;
  const summary =
    appliedCount === 0
      ? refusedCount === 1
        ? `No change was made: ${refused[0]?.message ?? 'the edit was refused.'}`
        : `No changes were made (${refusedCount} edit(s) were refused).`
      : `Applied ${appliedCount} ingredient change(s) to the UNSAVED working copy` +
        (refusedCount > 0 ? `; ${refusedCount} edit(s) were refused.` : '.');

  return {
    ok: true,
    recipe: nextRecipe,
    applied: Object.freeze(applied),
    refused: Object.freeze(refused),
    ledger: Object.freeze(ledger),
    summary,
  };
}
