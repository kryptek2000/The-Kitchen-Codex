/**
 * SCR-01-F1 — conversational recipe proposal binding.
 *
 * The application owns the exact recipe proposal discussed in conversation.
 * A model-led `create_recipe_draft` handoff is accepted only when it preserves
 * that proposal's culinary identity and ingredient content. Once accepted, the
 * approved proposal is the source of truth for conversion into the working
 * recipe; provider drafts may contribute supplemental metadata only. Material
 * differences between the provider draft and the approved proposal are
 * reported for review instead of replacing agreed quantities, units,
 * optionality, yield or instructions.
 *
 * This is deterministic evidence extraction and comparison, not a second recipe
 * engine: the parsed draft still comes from the one GeneratedRecipeDraft schema
 * and is saved only through the one canonical Vault authority.
 */

import type { GeneratedIngredient, GeneratedRecipeDraft, GeneratedStep } from '../schema/generatedRecipe';
import { normalizeGeneratedRecipeDraft } from '../schema/generatedRecipe';
import {
  extractServings,
  extractTimerMinutes,
  parseIngredientLine,
} from '../utils/markdownParser';
import { normalizeUnit } from '../utils/measurements';
import {
  classifyDraftAgainstTask,
  createTaskIdentityFromDish,
  dishTokens,
  type CreationTaskIdentity,
} from '../core/shiso/creationTaskIdentity';

/** One ingredient parsed from the agreed conversational recipe proposal. */
export interface ConversationalRecipeIngredient {
  /** Authored ingredient text after optional-marker removal. */
  readonly raw: string;
  /** Numeric exact quantity, or null for ranges/freeform lines. */
  readonly amount: number | null;
  /** Canonical draft unit (count units keep their authored spelling). */
  readonly unit: string | null;
  readonly name: string;
  readonly preparation: string | null;
  readonly optional: boolean;
}

export interface ConversationalRecipeProposal {
  readonly title: string;
  readonly task: CreationTaskIdentity;
  /** Authored yield clause without a `Yield:` label, when present. */
  readonly yieldText: string | null;
  /** Exact serving count only when the proposal states it unambiguously. */
  readonly servings: number | null;
  /** Authored prose description before Ingredients, when present. */
  readonly description: string | null;
  readonly ingredients: readonly ConversationalRecipeIngredient[];
  readonly instructions: readonly string[];
  readonly ingredientTokens: readonly (readonly string[])[];
  readonly stepTokens: readonly (readonly string[])[];
  readonly fingerprint: string;
}

export type ProposalDraftMatch =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'identity_conflict' | 'content_conflict'; readonly message: string };

export type ProposalDraftDifferenceKind =
  | 'yield'
  | 'ingredient_quantity'
  | 'ingredient_unit'
  | 'ingredient_optionality'
  | 'ingredient_preparation'
  | 'ingredient'
  | 'instructions';

export interface ProposalDraftDifference {
  readonly kind: ProposalDraftDifferenceKind;
  readonly summary: string;
}

export interface MaterializeConversationalProposalOptions {
  /** Validated provider draft supplying supplemental metadata only. */
  readonly supplemental?: GeneratedRecipeDraft | null;
  /** Owner-requested serving count authorized for deterministic scaling. */
  readonly targetServings?: number | null;
}

export interface ReconciledProposalConversion {
  readonly match: ProposalDraftMatch;
  readonly draft: GeneratedRecipeDraft | null;
  readonly differences: readonly ProposalDraftDifference[];
}

const OPTIONAL_OR_PARENTHETICAL = /\([^)]*\)/g;
const MAX_DIFFERENCES = 16;

function normalizeLine(value: string): string {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function stripMarkdownDecoration(value: string): string {
  return value
    .replace(/^#{1,6}\s*/, '')
    .replace(/\s+#+\s*$/, '')
    .replace(/^[*_`]+/, '')
    .replace(/[*_`]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function headingText(line: string): string {
  return stripMarkdownDecoration(line)
    .replace(/^[-*•+]\s*/, '')
    .replace(/[:：]\s*$/, '')
    .trim()
    .toLowerCase();
}

type SectionKind = 'ingredients' | 'instructions' | 'other' | null;

function sectionKind(line: string): SectionKind {
  const heading = headingText(line);
  if (/^(?:ingredients?|what you(?:'ll| will)? need)(?:\s*\(.*\))?$/.test(heading)) return 'ingredients';
  if (/^(?:instructions?|directions?|method|steps?|preparation|how to make(?: it)?)(?:\s*\(.*\))?$/.test(heading)) return 'instructions';
  if (/^(?:notes?|tips?|variations?|serving|to serve|storage|nutrition|equipment|why it works|make ahead)\b/.test(heading)) return 'other';
  return null;
}

function cleanTitle(value: string): string {
  return stripMarkdownDecoration(value)
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .replace(/[.!?:,;]+$/g, '')
    .trim()
    .slice(0, 120);
}

function cleanMetadataText(value: string): string {
  return value
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.;]+$/g, '')
    .trim();
}

function extractTitleMatch(
  lines: readonly string[],
  firstIngredientIndex: number,
): { readonly title: string; readonly index: number } | null {
  const candidates = lines.slice(0, firstIngredientIndex);
  for (let index = 0; index < candidates.length; index += 1) {
    const line = candidates[index]!.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      const heading = cleanTitle(line);
      if (heading) return { title: heading, index };
    }
    const colonRecipe = /^(?:recipe\s*(?:name)?|title)\s*[:：]\s*(.+)$/i.exec(line);
    if (colonRecipe?.[1]) {
      const title = cleanTitle(colonRecipe[1]);
      if (title) return { title, index };
    }
    const hereRecipe = /\bhere(?:'s| is)\s+(?:a|an|the|my|our)?\s*(?:(?:complete|delicious|classic|simple|easy|quick|great|favorite|new|traditional)\s+)*recipe\s+for\s+([^\n.!?]+)/i.exec(line);
    if (hereRecipe?.[1]) {
      const title = cleanTitle(hereRecipe[1]);
      if (title) return { title, index };
    }
    const hereDish = /\bhere(?:'s| is)\s+(?:a|an|the|my|our)?\s*(?:(?:complete|delicious|classic|simple|easy|quick|great|favorite|new|traditional)\s+)*(.+?)\s+recipe\b/i.exec(line);
    if (hereDish?.[1]) {
      const title = cleanTitle(hereDish[1]);
      if (title) return { title, index };
    }
    const namedRecipe = /^(.+?)\s+recipe\s*[:.!]?$/i.exec(line);
    if (namedRecipe?.[1] && !/^(?:here|this|that|the|a|an)\b/i.test(line)) {
      const title = cleanTitle(namedRecipe[1]);
      if (title) return { title, index };
    }
  }
  // A short heading-like first line before Ingredients is also valid evidence.
  for (let index = 0; index < candidates.length; index += 1) {
    const line = candidates[index]!.trim();
    if (!line) continue;
    const stripped = cleanTitle(line);
    if (stripped.length >= 2 && stripped.length <= 120 && !/[?]$/.test(stripped)
      && !/^(?:yield|serves?|prep|preparation|cook|total|time)\b/i.test(stripped)) {
      return { title: stripped, index };
    }
    break;
  }
  return null;
}

function extractYieldMatch(
  lines: readonly string[],
  ingredientHeading: number,
  titleIndex: number,
): { readonly text: string; readonly index: number } | null {
  for (let index = 0; index < ingredientHeading; index += 1) {
    if (index === titleIndex) continue;
    const raw = lines[index]?.trim();
    if (!raw) continue;
    const cleaned = raw
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+•]\s+/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const match = /^(yields?|makes|serves?|servings?)\s*[:：–—-]\s*(.+)$/i.exec(cleaned)
      ?? /^(serves?|servings?|yields?|makes)\s+(.+)$/i.exec(cleaned);
    if (!match?.[1] || !match[2]) continue;
    const label = match[1].toLowerCase();
    let content = match[2].trim();
    // "Serves 4" loses its serving word if only the value is captured.
    if (/^(?:serves?|servings?)$/.test(label) && !/\b(?:serves?|servings?)\b/i.test(content)) {
      content = cleaned;
    }
    const text = cleanMetadataText(content);
    if (text) return { text, index };
  }
  return null;
}

function extractProseDescription(
  lines: readonly string[],
  ingredientHeading: number,
  titleIndex: number,
  yieldIndex: number | null,
): string | null {
  const paragraphs: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length > 0) {
      paragraphs.push(current.join(' '));
      current = [];
    }
  };
  for (let index = 0; index < ingredientHeading; index += 1) {
    if (index === titleIndex || index === yieldIndex) {
      flush();
      continue;
    }
    const raw = lines[index]?.trim() ?? '';
    if (!raw) {
      flush();
      continue;
    }
    if (/^#{1,6}\s+/.test(raw)) {
      flush();
      continue;
    }
    if (decoratedLabel(raw) !== null) {
      flush();
      continue;
    }
    const plain = stripMarkdownDecoration(raw);
    if (/^(?:prep|cook|total|preparation|serves?|servings?|yield|yields|makes)\s*(?:time)?\s*[:：–—-]/i.test(plain)) {
      flush();
      continue;
    }
    if (/^(?:equipment|tools?|notes?|tips?)\s*[:：]/i.test(plain)) {
      flush();
      continue;
    }
    current.push(plain);
  }
  flush();
  if (paragraphs.length === 0) return null;
  const text = paragraphs.join(' ').replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text.slice(0, 450) : null;
}

function parseExactServingsFromText(text: string | null | undefined): number | null {
  if (typeof text !== 'string') return null;
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  const direct = extractServings({}, {}, normalized);
  if (typeof direct === 'number') return direct;
  const clauses: string[] = [];
  clauses.push(...(normalized.match(/\bserves?\b[^.;\n]*/gi) ?? []));
  clauses.push(...(normalized.match(/\b\d+(?:\.\d+)?\s*(?:servings?|people|persons?|portions?)\b/gi) ?? []));
  const label = /\bservings?\b\s*[:：-]?\s*(\d+(?:\.\d+)?)\b/i.exec(normalized);
  if (label?.[0]) clauses.push(label[0]);
  for (const clause of clauses) {
    const parsed = extractServings({ yield: clause.trim() }, {}, '');
    if (typeof parsed === 'number') return parsed;
  }
  return null;
}

function stripIngredientMarker(line: string): string {
  return line
    .replace(/^[-*+•]\s*(\[[ xX]\]\s*)?/, '')
    .replace(/^\d+[.)]\s+/, '')
    .trim();
}

function stripStepMarker(line: string): string {
  return line.replace(/^(?:[-*+•]|\d+[.)])\s+/, '').trim();
}

interface DecoratedLabel {
  readonly label: string;
  readonly rest: string;
  readonly markdownHeading: boolean;
}

function cleanLabel(value: string): string {
  return stripMarkdownDecoration(value).replace(/[:：]\s*$/, '').trim().toLowerCase();
}

function isNoteLikeLabel(label: string): boolean {
  return /^(?:equipment|tools?|gear|notes?|tips?|variations?|storage|make\s+ahead|yield|serves?|makes?|prep(?:\s*time)?|preparation|cook(?:\s*time)?|total(?:\s*time)?|nutrition|why\s+it\s+works|serving|to\s+serve)\b/i.test(label);
}

function isGroupLikeLabel(label: string): boolean {
  return /^(?:for\s+(?:the\s+|a\s+|an\s+)?|optional(?:\s+garnish|\s+ingredients?)?$|garnish$|toppings?|sauce|dressing|assembly|serving$|base$|filling|rice$|rolls?$)/i.test(label);
}

function decoratedLabel(raw: string): DecoratedLabel | null {
  const line = raw.trim();
  const markdown = /^#{1,6}\s+(.*)$/.exec(line);
  if (markdown) {
    const content = markdown[1]!.trim();
    const boldInside = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/.exec(content);
    if (boldInside) {
      const rest = boldInside[2]!.trim();
      return {
        label: cleanLabel(boldInside[1]!),
        rest: rest.replace(/^[:：]\s*/, ''),
        markdownHeading: true,
      };
    }
    return { label: cleanLabel(content), rest: '', markdownHeading: true };
  }
  const bold = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/.exec(line);
  if (bold) {
    const label = cleanLabel(bold[1]!);
    const rest = bold[2]!.trim().replace(/^[:：]\s*/, '');
    if (label.length > 0 && label.length <= 80 && !/^\d/.test(label)
      && (isNoteLikeLabel(label) || isGroupLikeLabel(label)
        || /^(?:ingredients?|instructions?|directions?|method|steps?)$/.test(label)
        || /[:：]\s*$/.test(bold[1]!.trim())
        || rest.length === 0)) {
      return { label, rest, markdownHeading: false };
    }
  }
  return null;
}

function isPlainGroupLabel(cleanLine: string): boolean {
  return cleanLine.length <= 80
    && /^(?:for\s+the\s+|for\s+\w+|optional(?:\s+garnish|\s+ingredients?)?|garnish|toppings?|to\s+serve|serving|sauce|dressing|assembly)\b/i.test(cleanLine);
}

function parseProposalStructure(text: string): {
  readonly title: string;
  readonly yieldText: string | null;
  readonly servings: number | null;
  readonly description: string | null;
  readonly ingredientLines: readonly string[];
  readonly steps: readonly string[];
} | null {
  if (typeof text !== 'string' || text.trim().length === 0) return null;
  const rawLines = text.replace(/\r\n/g, '\n').split('\n');
  const lines = rawLines.map((line) => normalizeLine(line));
  const ingredientHeading = lines.findIndex((line) => sectionKind(line) === 'ingredients');
  if (ingredientHeading < 0) return null;
  const instructionHeading = lines.findIndex((line, index) => index > ingredientHeading && sectionKind(line) === 'instructions');
  if (instructionHeading < 0) return null;
  const titleMatch = extractTitleMatch(lines, ingredientHeading);
  if (!titleMatch) return null;
  const title = titleMatch.title;
  const yieldMatch = extractYieldMatch(lines, ingredientHeading, titleMatch.index);
  const yieldText = yieldMatch?.text ?? null;
  const description = extractProseDescription(lines, ingredientHeading, titleMatch.index, yieldMatch?.index ?? null);
  const servings = parseExactServingsFromText(yieldText) ?? parseExactServingsFromText(description);

  const ingredientLines: string[] = [];
  let skipIngredientGroup = false;
  for (const raw of lines.slice(ingredientHeading + 1, instructionHeading)) {
    if (!raw) continue;

    // Standard Markdown headings and bold subsection labels are structural.
    // Never treat "For the sushi rice", "Optional garnish" or equipment notes
    // as ingredient identities.
    const decorated = decoratedLabel(raw);
    if (decorated !== null) {
      if (decorated.rest.length > 0 && /^optional(?:\s+(?:ingredients?|garnish))?$/i.test(decorated.label)) {
        const optionalLine = stripIngredientMarker(decorated.rest);
        if (optionalLine.length > 0 && optionalLine.length <= 300 && /\p{L}/u.test(optionalLine)) {
          ingredientLines.push(optionalLine);
        }
        continue;
      }
      if (isNoteLikeLabel(decorated.label)) {
        skipIngredientGroup = decorated.rest.length === 0
          && /^(?:equipment|tools?|gear|notes?|tips?|storage|variations?)\b/i.test(decorated.label);
      } else if (/^(?:ingredients?|instructions?|directions?|method|steps?)\b/i.test(decorated.label)) {
        skipIngredientGroup = false;
      } else {
        skipIngredientGroup = false;
      }
      continue;
    }

    const listed = /^(?:[-*+•]\s+|\d+[.)]\s+)/.test(raw);
    const plain = stripMarkdownDecoration(raw).trim();
    const plainLower = plain.toLowerCase();
    const metadata = /^(?:equipment|tools?|gear|notes?|tips?|storage|yield|serves?|makes?|prep(?:\s*time)?|cook(?:\s*time)?|total(?:\s*time)?|nutrition|serving|to\s+serve)\b/i.exec(plainLower);
    if (!listed && metadata !== null) {
      const rest = plainLower.slice(metadata[0].length).replace(/^[\s:：–—-]+/, '').trim();
      if (/^(?:equipment|tools?|gear|notes?|tips?|storage)\b/i.test(metadata[0]) && rest.length === 0) {
        skipIngredientGroup = true;
      }
      continue;
    }
    if (!listed && isPlainGroupLabel(plainLower)) {
      skipIngredientGroup = false;
      continue;
    }
    if (skipIngredientGroup) continue;

    const stripped = stripIngredientMarker(raw);
    if (!stripped || stripped.length > 300) continue;
    if (/^(?:for the|to serve|optional|garnish|yield|serves?|makes?)\b.*:$/i.test(stripped)) continue;
    if (!/\p{L}/u.test(stripped)) continue;
    ingredientLines.push(stripped);
  }
  if (ingredientLines.length === 0) return null;

  const steps: string[] = [];
  let current = '';
  let sawBlankAfterStep = false;
  const flush = () => {
    const value = current.trim();
    if (value.length > 0) steps.push(value);
    current = '';
  };
  for (const raw of lines.slice(instructionHeading + 1)) {
    if (!raw) {
      if (current.length > 0) {
        flush();
        sawBlankAfterStep = true;
      }
      continue;
    }
    if (sectionKind(raw) === 'other' || sectionKind(raw) === 'ingredients' || sectionKind(raw) === 'instructions') {
      flush();
      break;
    }
    const numberedOrBullet = /^(?:[-*+•]|\d+[.)])\s+/.test(raw);
    if (numberedOrBullet) {
      flush();
      current = stripStepMarker(raw);
      sawBlankAfterStep = false;
      continue;
    }
    if (sawBlankAfterStep) {
      // Trailing conversational prose after the instruction list is not a step.
      break;
    }
    if (current.length > 0) current = `${current} ${raw}`.trim();
    else current = raw;
  }
  flush();
  if (steps.length === 0) return null;
  return { title, yieldText, servings, description, ingredientLines, steps };
}

function ingredientIdentityTokens(line: string): string[] {
  const parsed = parseIngredientLine(line).name
    .replace(OPTIONAL_OR_PARENTHETICAL, ' ')
    .replace(/^\s*optional\s*[:：]\s*/i, ' ')
    .replace(/\b(?:optional|for\s+garnish|for\s+serving|to\s+taste|plus\s+more(?:\s+for\s+serving)?|divided|as\s+needed)\b/gi, ' ');
  return dishTokens(parsed);
}

function ingredientContentTokens(ingredient: GeneratedIngredient): string[] {
  const combined = `${ingredient.name}${ingredient.preparation ? `, ${ingredient.preparation}` : ''}`;
  return dishTokens(combined);
}

function stripOptionalMarker(line: string): { readonly text: string; readonly optional: boolean } {
  let text = line.trim();
  let optional = false;
  if (/^optional\s*[:：]\s*/i.test(text)) {
    optional = true;
    text = text.replace(/^optional\s*[:：]\s*/i, '');
  }
  const paren = /\(\s*optional\b[^)]*\)/i;
  if (paren.test(text)) {
    optional = true;
    text = text.replace(new RegExp(paren.source, 'gi'), ' ');
  }
  const bracket = /\[\s*optional\b[^\]]*\]/i;
  if (bracket.test(text)) {
    optional = true;
    text = text.replace(new RegExp(bracket.source, 'gi'), ' ');
  }
  if (/,\s*optional\s*$/i.test(text)) {
    optional = true;
    text = text.replace(/,\s*optional\s*$/i, '');
  }
  text = text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim()
    .replace(/[,\s]+$/g, '')
    .trim();
  return { text, optional };
}

function canonicalDraftUnit(rawUnit: string): string | null {
  const raw = rawUnit.trim().toLowerCase();
  if (!raw) return null;
  const canonical = normalizeUnit(raw);
  // Count/container/unknown measures keep the authored unit so a draft never
  // says "2 count chickpeas" or "1 unknown salt".
  if (canonical === undefined || canonical === 'unknown' || canonical === 'count') return raw;
  return canonical;
}

function parseConversationalIngredient(rawLine: string): ConversationalRecipeIngredient {
  const raw = normalizeLine(rawLine);
  const { text, optional } = stripOptionalMarker(raw);
  const parsed = parseIngredientLine(text);
  const parsedAmount = typeof parsed.amount === 'number' && Number.isFinite(parsed.amount) && parsed.amount > 0
    ? parsed.amount
    : null;
  const parsedName = (parsed.name || text).trim();
  if (parsedAmount === null) {
    // A range/freeform quantity cannot be represented by one numeric amount;
    // preserve the authored line verbatim rather than dropping its measurement.
    return Object.freeze({
      raw: text || raw,
      amount: null,
      unit: null,
      name: text || raw,
      preparation: null,
      optional,
    });
  }
  const comma = parsedName.indexOf(',');
  const name = (comma >= 0 ? parsedName.slice(0, comma) : parsedName).trim() || text;
  const preparation = comma >= 0 ? parsedName.slice(comma + 1).trim() : '';
  return Object.freeze({
    raw: text,
    amount: parsedAmount,
    unit: canonicalDraftUnit(parsed.unit ?? ''),
    name,
    preparation: preparation || null,
    optional,
  });
}

export function extractConversationalRecipeProposal(text: string): ConversationalRecipeProposal | null {
  const structure = parseProposalStructure(text);
  if (!structure) return null;
  const task = createTaskIdentityFromDish(structure.title);
  if (task === null || task.tokens.length === 0) return null;
  const ingredients = structure.ingredientLines
    .map(parseConversationalIngredient)
    .filter((ingredient) => ingredient.name.length > 0);
  if (ingredients.length === 0) return null;
  const ingredientTokens = structure.ingredientLines
    .map(ingredientIdentityTokens)
    .filter((tokens) => tokens.length > 0);
  if (ingredientTokens.length === 0) return null;
  const stepTokens = structure.steps
    .map((step) => dishTokens(step))
    .filter((tokens) => tokens.length > 0);
  if (stepTokens.length === 0) return null;
  const fingerprint = JSON.stringify({
    title: structure.title,
    yieldText: structure.yieldText,
    servings: structure.servings,
    description: structure.description,
    ingredients: ingredients.map((ingredient) => [
      ingredient.amount,
      ingredient.unit,
      ingredient.name,
      ingredient.preparation,
      ingredient.optional,
    ]),
    instructions: structure.steps,
  });
  return Object.freeze({
    title: structure.title,
    task,
    yieldText: structure.yieldText,
    servings: structure.servings,
    description: structure.description,
    ingredients: Object.freeze(ingredients),
    instructions: Object.freeze([...structure.steps]),
    ingredientTokens: Object.freeze(ingredientTokens.map((tokens) => Object.freeze([...tokens]))),
    stepTokens: Object.freeze(stepTokens.map((tokens) => Object.freeze([...tokens]))),
    fingerprint,
  });
}

export interface ConversationalRecipeProposalEntry<T extends { readonly role: 'user' | 'assistant'; readonly text: string }> {
  readonly index: number;
  readonly entry: T;
  readonly proposal: ConversationalRecipeProposal;
}

/**
 * SCR-01-F3: the same proposal authority, with the source entry retained so
 * the server can preserve the complete relevant proposal in its bounded
 * history/context when the owner asks to draft, refine, image or save it.
 */
export function findLatestConversationalRecipeProposalEntry<T extends { readonly role: 'user' | 'assistant'; readonly text: string }>(
  entries: readonly T[],
): ConversationalRecipeProposalEntry<T> | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.role !== 'assistant') continue;
    const proposal = extractConversationalRecipeProposal(entry.text);
    if (proposal !== null) return { index, entry, proposal };
  }
  return null;
}

export function findLatestConversationalRecipeProposal(
  entries: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[],
): ConversationalRecipeProposal | null {
  return findLatestConversationalRecipeProposalEntry(entries)?.proposal ?? null;
}

function scaledAmount(amount: number, ratio: number): number {
  if (ratio === 1) return amount;
  const scaled = amount * ratio;
  if (!Number.isFinite(scaled) || scaled <= 0) return amount;
  return Number(scaled.toFixed(6));
}

function boundMaterializedDescription(value: string): string | undefined {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  if (text.length <= 500) return text;
  return text.slice(0, 499).replace(/\s+\S*$/, '').trimEnd() || text.slice(0, 500);
}

function materializedDescription(
  proposal: ConversationalRecipeProposal,
  effectiveServings: number | null,
): string | undefined {
  const parts: string[] = [];
  // Keep the authored yield phrasing in the description without a leading
  // `Yield:` label: the canonical Markdown parser treats a `Yield:`/`Makes:`
  // label as an authoritative descriptive yield and then intentionally drops a
  // numeric servings count on reload.
  if (proposal.yieldText) parts.push(`${proposal.yieldText}.`);
  else if (effectiveServings !== null) parts.push(`Serves ${effectiveServings}.`);
  if (proposal.description) parts.push(proposal.description);
  if (proposal.servings !== null && effectiveServings !== null && effectiveServings !== proposal.servings) {
    parts.push(`Scaled from ${proposal.servings} to ${effectiveServings} servings.`);
  }
  return boundMaterializedDescription(parts.join(' '));
}

/**
 * Materializes the agreed proposal into a schema-validated working draft.
 * The provider draft may contribute supplemental metadata only; agreed title,
 * yield/servings, ingredients, quantities, units, optionality and instructions
 * come from the proposal itself. An explicit owner serving request is applied
 * deterministically to numeric amounts.
 */
export function materializeConversationalRecipeProposal(
  proposal: ConversationalRecipeProposal,
  options: MaterializeConversationalProposalOptions = {},
): GeneratedRecipeDraft {
  const requestedTarget = typeof options.targetServings === 'number'
    && Number.isInteger(options.targetServings)
    && options.targetServings >= 1
    && options.targetServings <= 100
    ? options.targetServings
    : null;
  const effectiveServings = requestedTarget ?? proposal.servings;
  const ratio = requestedTarget !== null
    && proposal.servings !== null
    && proposal.servings > 0
    && requestedTarget !== proposal.servings
    ? requestedTarget / proposal.servings
    : 1;
  const ingredients = proposal.ingredients.map((ingredient): GeneratedIngredient => {
    const amount = ingredient.amount !== null ? scaledAmount(ingredient.amount, ratio) : null;
    return {
      ...(amount !== null ? { amount } : {}),
      ...(ingredient.unit ? { unit: ingredient.unit } : {}),
      name: ingredient.name,
      ...(ingredient.preparation ? { preparation: ingredient.preparation } : {}),
      ...(ingredient.optional ? { optional: true } : {}),
    };
  });
  const steps = proposal.instructions.map((text): GeneratedStep => {
    const timerMinutes = extractTimerMinutes(text);
    return timerMinutes !== null && Number.isFinite(timerMinutes) && timerMinutes > 0
      ? { text, timerMinutes }
      : { text };
  });
  const supplemental = options.supplemental ?? null;
  const description = materializedDescription(proposal, effectiveServings);
  const draft: GeneratedRecipeDraft = {
    title: proposal.title,
    ...(description !== undefined ? { description } : {}),
    ...(effectiveServings !== null ? { servings: effectiveServings } : {}),
    ingredients,
    steps,
    ...(supplemental?.prepTime ? { prepTime: supplemental.prepTime } : {}),
    ...(supplemental?.cookTime ? { cookTime: supplemental.cookTime } : {}),
    ...(supplemental?.totalTime ? { totalTime: supplemental.totalTime } : {}),
    ...(supplemental?.tags && supplemental.tags.length > 0 ? { tags: [...supplemental.tags] } : {}),
    ...(supplemental?.cuisine ? { cuisine: supplemental.cuisine } : {}),
    ...(supplemental?.course ? { course: supplemental.course } : {}),
    ...(supplemental?.difficulty ? { difficulty: supplemental.difficulty } : {}),
  };
  return normalizeGeneratedRecipeDraft(draft);
}

function clipText(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function describeAmount(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'none';
  return String(Number(value.toFixed(4)));
}

function describeUnit(value: string | null | undefined): string {
  const text = String(value ?? '').trim().toLowerCase();
  return text || 'none';
}

function normalizedIngredientName(value: string): string {
  return value.toLowerCase().replace(/[.,;:()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizedPreparation(value: string | null | undefined): string {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizedInstruction(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function normalizedYieldDescriptor(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(?:servings?|serves?)\b/g, 'serves')
    .replace(/\b(?:yield|yields|makes|about|approximately|approx|roughly)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function comparableUnit(value: string | null | undefined): string {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return '';
  const normalized = normalizeUnit(raw);
  if (normalized === undefined || normalized === 'unknown') return raw;
  if (normalized === 'count') {
    return raw.length > 3 && raw.endsWith('s') ? raw.slice(0, -1) : raw;
  }
  return normalized;
}

function sameAmount(expected: number | null | undefined, actual: number | null | undefined): boolean {
  const left = typeof expected === 'number' && Number.isFinite(expected) ? expected : null;
  const right = typeof actual === 'number' && Number.isFinite(actual) ? actual : null;
  if (left === null || right === null) return left === right;
  return Math.abs(left - right) <= 1e-6;
}

function ingredientNameOverlap(expectedName: string, candidateName: string): number {
  const required = dishTokens(expectedName);
  if (required.length === 0) return 1;
  const candidate = new Set(dishTokens(candidateName));
  const shared = required.filter((token) => candidate.has(token)).length;
  return shared / required.length;
}

function pairDraftIngredients(
  expected: readonly GeneratedIngredient[],
  actual: readonly GeneratedIngredient[],
): readonly (number | null)[] {
  const used = new Set<number>();
  const pairs: Array<number | null> = [];
  for (let index = 0; index < expected.length; index += 1) {
    const expectedName = normalizedIngredientName(expected[index]!.name);
    let match = -1;
    if (index < actual.length && !used.has(index) && normalizedIngredientName(actual[index]!.name) === expectedName) {
      match = index;
    } else {
      match = actual.findIndex((candidate, candidateIndex) =>
        !used.has(candidateIndex) && normalizedIngredientName(candidate.name) === expectedName);
    }
    if (match < 0) {
      let bestScore = 0;
      for (let candidateIndex = 0; candidateIndex < actual.length; candidateIndex += 1) {
        if (used.has(candidateIndex)) continue;
        const candidate = actual[candidateIndex]!;
        const score = ingredientNameOverlap(
          expected[index]!.name,
          `${candidate.name}${candidate.preparation ? `, ${candidate.preparation}` : ''}`,
        );
        if (score >= 0.75 && score > bestScore) {
          bestScore = score;
          match = candidateIndex;
        }
      }
    }
    if (match >= 0) used.add(match);
    pairs.push(match >= 0 ? match : null);
  }
  return pairs;
}

/**
 * Bounded, human-readable material differences between a provider draft and
 * the agreed proposal converted into `expectedDraft`.
 */
export function diffDraftAgainstProposal(
  proposal: ConversationalRecipeProposal,
  draft: GeneratedRecipeDraft,
  expectedDraft?: GeneratedRecipeDraft,
): readonly ProposalDraftDifference[] {
  const expected = expectedDraft ?? materializeConversationalRecipeProposal(proposal);
  const differences: ProposalDraftDifference[] = [];
  const push = (kind: ProposalDraftDifferenceKind, summary: string) => {
    if (differences.length >= MAX_DIFFERENCES) return;
    differences.push(Object.freeze({ kind, summary: clipText(summary, 190) }));
  };

  const expectedServings = expected.servings;
  const draftServings = draft.servings;
  if (!sameAmount(expectedServings, draftServings)) {
    const agreed = expectedServings !== undefined
      ? `serves ${expectedServings}`
      : proposal.yieldText
        ? `yield "${clipText(proposal.yieldText, 70)}" with no single serving count`
        : 'no single serving count';
    const actual = draftServings !== undefined ? `${draftServings} servings` : 'no serving count';
    push('yield', `Yield/servings: draft gave ${actual}; agreed proposal has ${agreed}.`);
  }
  const draftDescriptionServings = parseExactServingsFromText(draft.description);
  if (draftDescriptionServings !== null && draftDescriptionServings !== (expectedServings ?? null)) {
    if (!differences.some((difference) => difference.kind === 'yield')) {
      const agreed = expectedServings !== undefined
        ? `serves ${expectedServings}`
        : proposal.yieldText
          ? `yield "${clipText(proposal.yieldText, 70)}" with no single serving count`
          : 'no single serving count';
      push('yield', `Yield/servings: draft described ${draftDescriptionServings} servings; agreed proposal has ${agreed}.`);
    }
  }
  const draftDescription = draft.description ?? '';
  if (
    proposal.yieldText
    && expectedServings === (proposal.servings ?? undefined)
    && !differences.some((difference) => difference.kind === 'yield')
    && /\d/.test(draftDescription)
    && /\b(?:serves?|servings?|makes|yields?|pieces?|rolls?|cookies?|portions?|people|bars?|loaves?|muffins?|pancakes?|waffles?|tacos?|dumplings?|skewers?)\b/i.test(draftDescription)
  ) {
    const agreedDescriptor = normalizedYieldDescriptor(proposal.yieldText);
    const draftDescriptor = normalizedYieldDescriptor(draftDescription);
    if (agreedDescriptor && draftDescriptor && agreedDescriptor !== draftDescriptor) {
      push(
        'yield',
        `Yield/servings: draft description "${clipText(draftDescription, 70)}" differs from agreed "${clipText(proposal.yieldText, 70)}".`,
      );
    }
  }

  const expectedIngredients = expected.ingredients;
  const draftIngredients = draft.ingredients;
  const pairs = pairDraftIngredients(expectedIngredients, draftIngredients);
  const usedDraft = new Set<number>();
  pairs.forEach((draftIndex, expectedIndex) => {
    const wanted = expectedIngredients[expectedIndex]!;
    const label = clipText(wanted.name, 60);
    if (draftIndex === null) {
      push('ingredient', `Agreed ingredient "${label}" was omitted from the provider draft.`);
      return;
    }
    usedDraft.add(draftIndex);
    const provided = draftIngredients[draftIndex]!;
    if (normalizedIngredientName(provided.name) !== normalizedIngredientName(wanted.name)) {
      push('ingredient', `${label}: draft named the ingredient "${clipText(provided.name, 60)}".`);
    }
    if (!sameAmount(wanted.amount, provided.amount)) {
      push(
        'ingredient_quantity',
        `${label}: quantity ${describeAmount(provided.amount)} instead of agreed ${describeAmount(wanted.amount)}.`,
      );
    }
    if (comparableUnit(wanted.unit) !== comparableUnit(provided.unit)) {
      push(
        'ingredient_unit',
        `${label}: unit ${describeUnit(provided.unit)} instead of agreed ${describeUnit(wanted.unit)}.`,
      );
    }
    const wantedOptional = wanted.optional === true;
    const providedOptional = provided.optional === true;
    if (wantedOptional !== providedOptional) {
      push(
        'ingredient_optionality',
        `${label}: optionality ${providedOptional ? 'optional' : 'required'} instead of agreed ${wantedOptional ? 'optional' : 'required'}.`,
      );
    }
    if (normalizedPreparation(wanted.preparation) !== normalizedPreparation(provided.preparation)) {
      push(
        'ingredient_preparation',
        `${label}: preparation "${clipText(provided.preparation ?? 'none', 60)}" instead of agreed "${clipText(wanted.preparation ?? 'none', 60)}".`,
      );
    }
  });
  draftIngredients.forEach((provided, index) => {
    if (usedDraft.has(index)) return;
    push('ingredient', `Provider draft included an extra ingredient not in the agreed recipe: "${clipText(provided.name, 60)}".`);
  });

  const expectedSteps = expected.steps;
  const draftSteps = draft.steps;
  const stepCount = Math.max(expectedSteps.length, draftSteps.length);
  for (let index = 0; index < stepCount; index += 1) {
    const wanted = expectedSteps[index]?.text;
    const provided = draftSteps[index]?.text;
    if (wanted !== undefined && provided !== undefined) {
      if (normalizedInstruction(wanted) !== normalizedInstruction(provided)) {
        push(
          'instructions',
          `Instruction ${index + 1}: draft text "${clipText(provided, 70)}" instead of agreed "${clipText(wanted, 70)}".`,
        );
      }
    } else if (wanted !== undefined) {
      push('instructions', `Instruction ${index + 1} was omitted from the provider draft.`);
    } else if (provided !== undefined) {
      push('instructions', `Provider draft added instruction ${index + 1}: "${clipText(provided, 70)}".`);
    }
  }

  return Object.freeze(differences);
}

const DIFFERENCE_CATEGORY_LABELS: Readonly<Record<ProposalDraftDifferenceKind, string>> = {
  yield: 'yield/servings',
  ingredient_quantity: 'quantities',
  ingredient_unit: 'units',
  ingredient_optionality: 'optionality',
  ingredient_preparation: 'ingredient preparation',
  ingredient: 'ingredients',
  instructions: 'instructions',
};

export function summarizeConversationalConversionReview(
  title: string,
  differences: readonly ProposalDraftDifference[],
): string {
  const categories: string[] = [];
  for (const difference of differences) {
    const label = DIFFERENCE_CATEGORY_LABELS[difference.kind];
    if (!categories.includes(label)) categories.push(label);
  }
  const list = categories.length === 0
    ? ''
    : categories.length === 1
      ? categories[0]!
      : `${categories.slice(0, -1).join(', ')} and ${categories[categories.length - 1]}`;
  return `Conversion review for "${clipText(title, 60)}": the provider draft differed${list ? ` in ${list}` : ''}; the approved proposal was kept. Review the working recipe before saving.`;
}

/**
 * Fatal mismatch check only: dish identity plus presence of every agreed
 * ingredient name. Quantity, unit, optionality, yield, preparation and
 * instruction differences are material review findings (see
 * `diffDraftAgainstProposal`) so the approved proposal can still be converted
 * without letting the provider's values replace it.
 */
export function draftMatchesProposal(
  proposal: ConversationalRecipeProposal,
  draft: GeneratedRecipeDraft,
): ProposalDraftMatch {
  const taskMatch = classifyDraftAgainstTask(proposal.task, draft);
  if (taskMatch.decision === 'reject') {
    return Object.freeze({
      ok: false,
      reason: 'identity_conflict',
      message: `This draft conflicts with the ${proposal.title} recipe agreed in this conversation. The conversation and any existing draft were kept unchanged; nothing was created or saved.`,
    });
  }
  const draftIngredientTokens = draft.ingredients.map(ingredientContentTokens);
  for (const ingredient of proposal.ingredients) {
    const required = ingredientIdentityTokens(ingredient.raw);
    if (required.length === 0) continue;
    let bestOverlap = 0;
    for (const candidate of draftIngredientTokens) {
      const candidateSet = new Set(candidate);
      const shared = required.filter((token) => candidateSet.has(token)).length;
      bestOverlap = Math.max(bestOverlap, shared / Math.max(1, required.length));
    }
    if (bestOverlap < 0.75) {
      return Object.freeze({
        ok: false,
        reason: 'content_conflict',
        message: `This draft does not preserve the ingredients of the ${proposal.title} recipe agreed in this conversation. The conversation and any existing draft were kept unchanged; nothing was created or saved.`,
      });
    }
  }
  return Object.freeze({ ok: true });
}

/**
 * One reconciliation boundary for a model-led handoff: validate identity and
 * ingredient names, materialize the approved proposal (optionally scaled only
 * for an explicit owner serving request), and report any material provider
 * drift for transparent review.
 */
export function reconcileProviderDraftWithProposal(
  proposal: ConversationalRecipeProposal,
  providerDraft: GeneratedRecipeDraft,
  options: { readonly targetServings?: number | null } = {},
): ReconciledProposalConversion {
  const match = draftMatchesProposal(proposal, providerDraft);
  if (!match.ok) {
    return Object.freeze({
      match,
      draft: null,
      differences: Object.freeze([]),
    });
  }
  const draft = materializeConversationalRecipeProposal(proposal, {
    supplemental: providerDraft,
    targetServings: options.targetServings ?? null,
  });
  const differences = diffDraftAgainstProposal(proposal, providerDraft, draft);
  return Object.freeze({ match, draft, differences });
}
