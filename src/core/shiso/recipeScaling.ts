/**
 * ACI-03 — deterministic saved-recipe scaling engine.
 *
 * PURE and application-owned. It takes the CURRENT recipe (saved or unsaved
 * working copy) and an explicit target serving count, scales only ingredient
 * quantities that carry one unambiguous numeric amount, applies explicit
 * absolute overrides for lines that must not scale linearly, and rewrites only
 * the instruction steps the caller explicitly supplies.
 *
 * It never writes, saves, calls a model, invents an amount or guesses a food.
 * Identity, title, names, preparation, optionality and all unnamed fields are
 * preserved. The application shell owns the working-copy and save boundaries.
 */

import { adaptRecipe } from '../nutritionV2/phase4';
import { extractTimerMinutes, parseIngredientLine } from '../../utils/markdownParser';
import {
  SHISO_LIMITS,
  type ShisoRecipeInstructionEditApplied,
  type ShisoRecipeInstructionEditArgs,
  type ShisoRecipeScaleAdjustmentArgs,
  type ShisoRecipeScaleApplied,
  type ShisoRecipeScaleOutcome,
  type ShisoRecipeScaleSkipped,
} from './protocol';
import { applyShisoIngredientEdits, normalizeShisoIngredientEdit } from './recipeEditing';

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const NUMERIC_TOKEN = /(?:\d+\s+\d+\s*\/\s*\d+|\d+\s*\/\s*\d+|\d+\.\d+|\.\d+|\d+|[½¼¾⅓⅔⅛⅜⅝⅞])/g;

function numericTokenCount(text: string): number {
  const matches = text.match(NUMERIC_TOKEN);
  return matches === null ? 0 : matches.length;
}

function measurementPrefix(original: string, parsedName: string): string | null {
  const trimmed = original.trim();
  if (parsedName.length === 0 || !trimmed.endsWith(parsedName)) return null;
  return trimmed.slice(0, trimmed.length - parsedName.length).trim();
}

function positiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (!Number.isInteger(value) || value < 1 || value > SHISO_LIMITS.maxScaleServings) return null;
  return value;
}

function fail(message: string): ShisoRecipeScaleOutcome {
  return {
    ok: false,
    summary: message,
    message,
    applied: [],
    skipped: [],
    instruction_changes: [],
    serving_change: null,
    working_unsaved: false,
    note: 'Nothing was changed.',
  };
}

function normalizeAdjustment(raw: unknown): {
  readonly ok: true;
  readonly edit: ShisoRecipeScaleAdjustmentArgs;
} | {
  readonly ok: false;
  readonly message: string;
} {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'A scaling adjustment must be an object.' };
  }
  const record = raw as Record<string, unknown>;
  const normalized = normalizeShisoIngredientEdit({
    line_ref: record['line_ref'],
    ...(record['new_amount'] !== undefined ? { new_amount: record['new_amount'] } : {}),
    ...(record['new_unit'] !== undefined ? { new_unit: record['new_unit'] } : {}),
    ...(record['new_preparation'] !== undefined ? { new_preparation: record['new_preparation'] } : {}),
  });
  if (normalized.ok !== true) return { ok: false, message: normalized.message };
  const edit = normalized.edit;
  return {
    ok: true,
    edit: Object.freeze({
      line_ref: edit.line_ref,
      ...(edit.new_amount !== undefined ? { new_amount: edit.new_amount } : {}),
      ...(edit.new_unit !== undefined ? { new_unit: edit.new_unit } : {}),
      ...(edit.new_preparation !== undefined ? { new_preparation: edit.new_preparation } : {}),
    }),
  };
}

function normalizeInstructionEdit(raw: unknown, totalSteps: number): {
  readonly ok: true;
  readonly edit: ShisoRecipeInstructionEditArgs;
} | {
  readonly ok: false;
  readonly message: string;
} {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'An instruction edit must be an object.' };
  }
  const record = raw as Record<string, unknown>;
  const index = record['step_index'];
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= totalSteps) {
    return { ok: false, message: `step_index must be an integer from 0 to ${Math.max(0, totalSteps - 1)}.` };
  }
  const text = record['new_text'];
  if (typeof text !== 'string') {
    return { ok: false, message: 'The corrected instruction must be text.' };
  }
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > SHISO_LIMITS.maxInstructionTextChars) {
    return { ok: false, message: 'The corrected instruction is empty or too long.' };
  }
  if (CONTROL_CHARS.test(trimmed)) {
    return { ok: false, message: 'The corrected instruction contains control characters.' };
  }
  return { ok: true, edit: Object.freeze({ step_index: index, new_text: trimmed }) };
}

/**
 * Scale one recipe to an exact serving count.
 *
 * Returns a NEW recipe value. The input is never mutated.
 */
export function scaleShisoRecipe(recipe: unknown, rawArgs: unknown): ShisoRecipeScaleOutcome {
  if (recipe === null || typeof recipe !== 'object' || Array.isArray(recipe)) {
    return fail('No recipe is open to scale.');
  }
  if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return fail('The scaling request is invalid.');
  }
  const args = rawArgs as Record<string, unknown>;
  if (Object.keys(args).some((key) => !['target_servings', 'adjustments', 'instruction_edits'].includes(key))) {
    return fail('The scaling request contains an unsupported field.');
  }
  const targetServings = positiveInteger(args['target_servings']);
  if (targetServings === null) {
    return fail(`Target servings must be a whole number from 1 to ${SHISO_LIMITS.maxScaleServings}.`);
  }
  const source = recipe as Record<string, unknown>;
  const currentServings = typeof source['servings'] === 'number'
    && Number.isInteger(source['servings'])
    && source['servings'] > 0
    && source['servings'] <= SHISO_LIMITS.maxScaleServings
    ? source['servings']
    : null;
  if (currentServings === null) {
    return fail('This recipe does not have a whole-number serving count, so it cannot be scaled proportionally.');
  }
  const ratio = targetServings / currentServings;
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > SHISO_LIMITS.maxScaleRatio || ratio < 1 / SHISO_LIMITS.maxScaleRatio) {
    return fail(`The requested change from ${currentServings} to ${targetServings} servings is outside the safe scaling range.`);
  }

  const rawAdjustments = args['adjustments'];
  const adjustmentsRaw = rawAdjustments === undefined ? [] : rawAdjustments;
  if (!Array.isArray(adjustmentsRaw) || adjustmentsRaw.length > SHISO_LIMITS.maxScaleAdjustments) {
    return fail(`At most ${SHISO_LIMITS.maxScaleAdjustments} explicit adjustments are allowed.`);
  }
  const adjustments: ShisoRecipeScaleAdjustmentArgs[] = [];
  const adjustmentRefs = new Set<string>();
  for (const raw of adjustmentsRaw) {
    const normalized = normalizeAdjustment(raw);
    if (normalized.ok !== true) return fail(normalized.message);
    if (adjustmentRefs.has(normalized.edit.line_ref)) {
      return fail('The same ingredient line was adjusted more than once.');
    }
    adjustmentRefs.add(normalized.edit.line_ref);
    adjustments.push(normalized.edit);
  }

  const steps = Array.isArray(source['instructions']) ? source['instructions'] : [];
  const rawInstructionEdits = args['instruction_edits'];
  const instructionEditsRaw = rawInstructionEdits === undefined ? [] : rawInstructionEdits;
  if (!Array.isArray(instructionEditsRaw) || instructionEditsRaw.length > SHISO_LIMITS.maxScaleInstructionEdits) {
    return fail(`At most ${SHISO_LIMITS.maxScaleInstructionEdits} instruction edits are allowed.`);
  }
  const instructionEdits: ShisoRecipeInstructionEditArgs[] = [];
  const instructionIndices = new Set<number>();
  for (const raw of instructionEditsRaw) {
    const normalized = normalizeInstructionEdit(raw, steps.length);
    if (normalized.ok !== true) return fail(normalized.message);
    if (instructionIndices.has(normalized.edit.step_index)) {
      return fail('The same instruction step was edited more than once.');
    }
    instructionIndices.add(normalized.edit.step_index);
    instructionEdits.push(normalized.edit);
  }
  if (targetServings === currentServings && adjustments.length === 0 && instructionEdits.length === 0) {
    return fail(`This recipe already serves ${currentServings}; nothing would change.`);
  }

  const sourceAdaptation = adaptRecipe(source);
  if (!sourceAdaptation.ok) return fail("This recipe's ingredients could not be read safely for scaling.");
  const adjustmentByIndex = new Map<number, ShisoRecipeScaleAdjustmentArgs>();
  for (const edit of adjustments) {
    const index = sourceAdaptation.recipe.adapted.findIndex((entry) => entry.line_ref === edit.line_ref);
    if (index < 0) return fail('An adjusted ingredient is no longer part of this recipe.');
    if (adjustmentByIndex.has(index)) return fail('The same ingredient line was adjusted more than once.');
    adjustmentByIndex.set(index, edit);
  }

  const skipped: ShisoRecipeScaleSkipped[] = [];
  const applied: ShisoRecipeScaleApplied[] = [];
  let adjustedRecipe: Record<string, unknown> = source;

  // --- proportional scaling FIRST, excluding explicit override lines --------
  if (ratio !== 1) {
    const scalingEdits: Array<{ line_ref: string; new_amount: number }> = [];
    for (let index = 0; index < sourceAdaptation.recipe.adapted.length; index += 1) {
      const entry = sourceAdaptation.recipe.adapted[index]!;
      if (adjustmentByIndex.has(index)) continue;
      const lineRef = entry.line_ref;
      const amount = entry.ingredient.amount;
      const original = entry.ingredient.original;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        skipped.push(Object.freeze({
          line_ref: lineRef,
          text: original,
          reason: 'No numeric amount; left at the authored quantity for manual review.',
        }));
        continue;
      }
      const parsed = parseIngredientLine(original);
      const prefix = measurementPrefix(original, parsed.name);
      if (prefix === null) {
        skipped.push(Object.freeze({
          line_ref: lineRef,
          text: original,
          reason: 'The authored measurement could not be isolated from the food name; left unchanged for manual review.',
        }));
        continue;
      }
      if (/\d+\s*[-–—]\s*\d+/.test(prefix)
        || /\b(?:or|to)\b/i.test(prefix)
        || /[x×]/i.test(prefix)
        || (/^\s*(?:or|to|x|×)\b/i.test(parsed.name) && /\d/.test(parsed.name))
        || numericTokenCount(parsed.name) > 0
        || numericTokenCount(prefix) !== 1) {
        skipped.push(Object.freeze({
          line_ref: lineRef,
          text: original,
          reason: 'The authored line contains a range, alternative or second measurement in its quantity; left unchanged for manual review.',
        }));
        continue;
      }
      const scaled = amount * ratio;
      if (!Number.isFinite(scaled) || scaled <= 0) {
        skipped.push(Object.freeze({
          line_ref: lineRef,
          text: original,
          reason: 'The scaled amount was not a usable positive quantity.',
        }));
        continue;
      }
      scalingEdits.push({ line_ref: lineRef, new_amount: scaled });
    }
    if (scalingEdits.length > 0) {
      const scalingResult = applyShisoIngredientEdits(source, scalingEdits);
      if (scalingResult.ok !== true) return fail(scalingResult.message);
      if (scalingResult.applied.length > 0) adjustedRecipe = scalingResult.recipe;
      for (const entry of scalingResult.applied) {
        applied.push(Object.freeze({
          line_ref: entry.line_ref,
          before: entry.before,
          after: entry.after,
          kind: 'scaled' as const,
        }));
      }
      for (const entry of scalingResult.refused) {
        skipped.push(Object.freeze({
          line_ref: entry.line_ref,
          text: entry.message,
          reason: entry.message,
        }));
      }
    }
  }

  // --- explicit absolute overrides AFTER scaling ----------------------------
  // The override is addressed by the PRE-SCALE line_ref, but applied to the
  // scaled recipe's CURRENT line_ref at the same adapted position. That avoids
  // assuming a content-derived reference survives a quantity change and prevents
  // an override from exempting the wrong line if adaptation changes.
  if (adjustmentByIndex.size > 0) {
    const scaledAdaptation = adaptRecipe(adjustedRecipe);
    if (!scaledAdaptation.ok) return fail("This recipe's ingredients could not be read safely after scaling.");
    if (scaledAdaptation.recipe.adapted.length !== sourceAdaptation.recipe.adapted.length) {
      return fail('The ingredient list changed while scaling, so explicit overrides could not be applied safely.');
    }
    const overrideEdits: Array<{ line_ref: string; new_amount?: number; new_unit?: string; new_preparation?: string }> = [];
    for (const [index, edit] of adjustmentByIndex) {
      const sourceEntry = sourceAdaptation.recipe.adapted[index]!;
      const scaledEntry = scaledAdaptation.recipe.adapted[index]!;
      if (sourceEntry.ingredient.name !== scaledEntry.ingredient.name) {
        return fail('An adjusted ingredient changed identity while scaling, so the override was not applied.');
      }
      const amountSame = edit.new_amount === undefined || edit.new_amount === scaledEntry.ingredient.amount;
      const unitSame = edit.new_unit === undefined || edit.new_unit === (scaledEntry.ingredient.unit ?? '').toLowerCase();
      const preparationSame = edit.new_preparation === undefined || edit.new_preparation === (scaledEntry.ingredient.note ?? '');
      if (amountSame && unitSame && preparationSame) {
        skipped.push(Object.freeze({
          line_ref: scaledEntry.line_ref,
          text: scaledEntry.ingredient.original,
          reason: 'Explicit override kept this line at its authored amount; it was not scaled.',
        }));
      } else {
        overrideEdits.push({
          line_ref: scaledEntry.line_ref,
          ...(edit.new_amount !== undefined ? { new_amount: edit.new_amount } : {}),
          ...(edit.new_unit !== undefined ? { new_unit: edit.new_unit } : {}),
          ...(edit.new_preparation !== undefined ? { new_preparation: edit.new_preparation } : {}),
        });
      }
    }
    if (overrideEdits.length > 0) {
      const overrideResult = applyShisoIngredientEdits(adjustedRecipe, overrideEdits);
      if (overrideResult.ok !== true) return fail(overrideResult.message);
      if (overrideResult.refused.length > 0) {
        return fail(overrideResult.refused.map((entry) => entry.message).join(' '));
      }
      adjustedRecipe = overrideResult.recipe;
      for (const entry of overrideResult.applied) {
        applied.push(Object.freeze({
          line_ref: entry.line_ref,
          before: entry.before,
          after: entry.after,
          kind: 'override' as const,
        }));
      }
    }
  } else if (ratio === 1) {
    // A same-servings request with no overrides/instructions is rejected above.
    // No extra skip ledger is needed here.
  }

  // --- explicit instruction edits ------------------------------------------
  const instructionChanges: ShisoRecipeInstructionEditApplied[] = [];
  if (instructionEdits.length > 0) {
    const nextSteps = Array.isArray(adjustedRecipe['instructions'])
      ? [...(adjustedRecipe['instructions'] as Array<Record<string, unknown>>)]
      : [];
    for (const edit of instructionEdits) {
      const previous = nextSteps[edit.step_index];
      if (previous === undefined) return fail('An instruction step no longer exists.');
      const before = typeof previous['text'] === 'string' ? previous['text'] : '';
      const timerMinutes = extractTimerMinutes(edit.new_text);
      nextSteps[edit.step_index] = {
        ...previous,
        text: edit.new_text,
        timerMinutes: timerMinutes ?? null,
      };
      instructionChanges.push(
        Object.freeze({
          step_index: edit.step_index,
          before,
          after: edit.new_text,
        }),
      );
    }
    adjustedRecipe = { ...adjustedRecipe, instructions: nextSteps };
  }

  const nextRecipe: Record<string, unknown> = {
    ...adjustedRecipe,
    servings: targetServings,
    rawMarkdown: '',
  };

  if (targetServings === currentServings && applied.length === 0 && instructionChanges.length === 0) {
    return fail('No ingredient, instruction or serving change was needed.');
  }
  const overrideCount = applied.filter((entry) => entry.kind === 'override').length;
  const scaledCount = applied.filter((entry) => entry.kind === 'scaled').length;
  const summary =
    `Scaled from ${currentServings} to ${targetServings} servings: ` +
    `${scaledCount} ingredient line${scaledCount === 1 ? '' : 's'} scaled` +
    `${overrideCount > 0 ? `, ${overrideCount} explicit override${overrideCount === 1 ? '' : 's'}` : ''}` +
    `${skipped.length > 0 ? `, ${skipped.length} left for manual review` : ''}` +
    `${instructionChanges.length > 0 ? `, ${instructionChanges.length} instruction step${instructionChanges.length === 1 ? '' : 's'} updated` : ''}.`;

  return {
    ok: true,
    summary,
    recipe: nextRecipe,
    applied: Object.freeze(applied),
    skipped: Object.freeze(skipped),
    instruction_changes: Object.freeze(instructionChanges),
    serving_change: targetServings === currentServings ? null : Object.freeze({ from: currentServings, to: targetServings }),
    working_unsaved: true,
    note:
      'This scaled recipe exists only in the UNSAVED working copy. Save it explicitly through the normal Vault path; ' +
      'the saved recipe is unchanged until that succeeds.',
  };
}
