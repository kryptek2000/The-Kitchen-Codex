/**
 * SCR-01-F1 — conversational recipe proposal binding.
 *
 * The application owns the exact recipe proposal discussed in conversation.
 * A model-led `create_recipe_draft` handoff is accepted only when it preserves
 * that proposal's culinary identity and ingredient content. A provider draft
 * can never supply its own trusted task identity.
 *
 * This is deterministic evidence extraction and comparison, not a second recipe
 * engine: the parsed draft still comes from the one GeneratedRecipeDraft schema
 * and is saved only through the one canonical Vault authority.
 */

import type { GeneratedRecipeDraft } from '../schema/generatedRecipe';
import { parseIngredientLine } from '../utils/markdownParser';
import {
  classifyDraftAgainstTask,
  createTaskIdentityFromDish,
  dishTokens,
  type CreationTaskIdentity,
} from '../core/shiso/creationTaskIdentity';

export interface ConversationalRecipeProposal {
  readonly title: string;
  readonly task: CreationTaskIdentity;
  readonly ingredientTokens: readonly (readonly string[])[];
  readonly stepTokens: readonly (readonly string[])[];
  readonly fingerprint: string;
}

export type ProposalDraftMatch =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'identity_conflict' | 'content_conflict'; readonly message: string };

const OPTIONAL_OR_PARENTHETICAL = /\([^)]*\)/g;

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

function extractTitle(lines: readonly string[], firstIngredientIndex: number): string {
  const candidates = lines.slice(0, firstIngredientIndex);
  for (const raw of candidates) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      const heading = cleanTitle(line);
      if (heading) return heading;
    }
    const colonRecipe = /^(?:recipe\s*(?:name)?|title)\s*[:：]\s*(.+)$/i.exec(line);
    if (colonRecipe?.[1]) {
      const title = cleanTitle(colonRecipe[1]);
      if (title) return title;
    }
    const hereRecipe = /\bhere(?:'s| is)\s+(?:a|an|the|my|our)?\s*(?:(?:complete|delicious|classic|simple|easy|quick|great|favorite|new|traditional)\s+)*recipe\s+for\s+([^\n.!?]+)/i.exec(line);
    if (hereRecipe?.[1]) {
      const title = cleanTitle(hereRecipe[1]);
      if (title) return title;
    }
    const hereDish = /\bhere(?:'s| is)\s+(?:a|an|the|my|our)?\s*(?:(?:complete|delicious|classic|simple|easy|quick|great|favorite|new|traditional)\s+)*(.+?)\s+recipe\b/i.exec(line);
    if (hereDish?.[1]) {
      const title = cleanTitle(hereDish[1]);
      if (title) return title;
    }
    const namedRecipe = /^(.+?)\s+recipe\s*[:.!]?$/i.exec(line);
    if (namedRecipe?.[1] && !/^(?:here|this|that|the|a|an)\b/i.test(line)) {
      const title = cleanTitle(namedRecipe[1]);
      if (title) return title;
    }
  }
  // A short heading-like first line before Ingredients is also valid evidence.
  for (const raw of candidates) {
    const line = raw.trim();
    if (!line) continue;
    const stripped = cleanTitle(line);
    if (stripped.length >= 2 && stripped.length <= 120 && !/[?]$/.test(stripped)
      && !/^(?:yield|serves?|prep|preparation|cook|total|time)\b/i.test(stripped)) {
      return stripped;
    }
    break;
  }
  return '';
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
    const content = markdown[1].trim();
    const boldInside = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/.exec(content);
    if (boldInside) {
      const rest = boldInside[2].trim();
      return {
        label: cleanLabel(boldInside[1]),
        rest: rest.replace(/^[:：]\s*/, ''),
        markdownHeading: true,
      };
    }
    return { label: cleanLabel(content), rest: '', markdownHeading: true };
  }
  const bold = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/.exec(line);
  if (bold) {
    const label = cleanLabel(bold[1]);
    const rest = bold[2].trim().replace(/^[:：]\s*/, '');
    if (label.length > 0 && label.length <= 80 && !/^\d/.test(label)
      && (isNoteLikeLabel(label) || isGroupLikeLabel(label)
        || /^(?:ingredients?|instructions?|directions?|method|steps?)$/.test(label)
        || /[:：]\s*$/.test(bold[1].trim())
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
  const title = extractTitle(lines, ingredientHeading);
  if (!title) return null;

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
  return { title, ingredientLines, steps };
}

function ingredientIdentityTokens(line: string): string[] {
  const parsed = parseIngredientLine(line).name
    .replace(OPTIONAL_OR_PARENTHETICAL, ' ')
    .replace(/^\s*optional\s*[:：]\s*/i, ' ')
    .replace(/\b(?:optional|for\s+garnish|for\s+serving|to\s+taste|plus\s+more(?:\s+for\s+serving)?|divided|as\s+needed)\b/gi, ' ');
  return dishTokens(parsed);
}

function ingredientContentTokens(ingredient: GeneratedRecipeDraft['ingredients'][number]): string[] {
  const combined = `${ingredient.name}${ingredient.preparation ? `, ${ingredient.preparation}` : ''}`;
  return dishTokens(combined);
}

export function extractConversationalRecipeProposal(text: string): ConversationalRecipeProposal | null {
  const structure = parseProposalStructure(text);
  if (!structure) return null;
  const task = createTaskIdentityFromDish(structure.title);
  if (task === null || task.tokens.length === 0) return null;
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
    ingredients: ingredientTokens,
    steps: stepTokens,
  });
  return Object.freeze({
    title: structure.title,
    task,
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
    const entry = entries[index];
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
  for (const required of proposal.ingredientTokens) {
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
  const requiredSteps = new Set(proposal.stepTokens.flat());
  if (requiredSteps.size >= 5) {
    const draftSteps = new Set(draft.steps.flatMap((step) => dishTokens(step.text)));
    const shared = [...requiredSteps].filter((token) => draftSteps.has(token)).length;
    if (shared / requiredSteps.size < 0.5) {
      return Object.freeze({
        ok: false,
        reason: 'content_conflict',
        message: `This draft does not preserve the method of the ${proposal.title} recipe agreed in this conversation. The conversation and any existing draft were kept unchanged; nothing was created or saved.`,
      });
    }
  }
  return Object.freeze({ ok: true });
}
