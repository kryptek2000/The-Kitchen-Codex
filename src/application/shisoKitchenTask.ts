/**
 * ACI-05-F2-R2. Kitchen task normalization and execution.
 *
 * The model proposes a task; this module validates/normalizes every exact
 * target against the live owners before the owner is asked to approve it. After
 * approval, the application executes THAT normalized task through the existing
 * capability. Model text, research, tool observations and assistant messages
 * never execute here.
 */

import type { ShisoKitchenCapability } from './shisoKitchen';
import { resolveKitchenRecipe } from '../core/shiso/kitchen';
import {
  shisoCanonicalPlanCommands,
  shisoNormalizePlanCommandText,
} from '../core/shiso/kitchenAuthority';
import { SHISO_LIMITS } from '../core/shiso/protocol';
import type {
  ShisoKitchenContextOutcome,
  ShisoKitchenTask,
  ShisoKitchenTaskTimer,
  ShisoMealPlanEditArgs,
  ShisoObservation,
  ShisoObservationOk,
  ShisoToolArgs,
} from '../core/shiso/protocol';

type ProposeArgs = Extract<ShisoToolArgs, { tool: 'propose_kitchen_task' }>;

export interface KitchenTaskBuildFailure {
  readonly ok: false;
  readonly code: 'stale_meal_plan' | 'stale_shopping_list' | 'invalid_request';
  readonly message: string;
}

export interface KitchenTaskBuildSuccess {
  readonly ok: true;
  readonly task: ShisoKitchenTask;
  readonly summary: string;
}

export type KitchenTaskBuildResult = KitchenTaskBuildSuccess | KitchenTaskBuildFailure;

function dayMealKey(day: string, meal: string): string {
  return `${day}|${meal}`;
}

function normalizePlanEdits(
  context: ShisoKitchenContextOutcome,
  edits: readonly ShisoMealPlanEditArgs[],
): { ok: true; edits: ShisoMealPlanEditArgs[] } | { ok: false; message: string } {
  const normalized: ShisoMealPlanEditArgs[] = [];
  const seen = new Set<string>();
  for (const edit of edits) {
    const key = dayMealKey(edit.day, edit.meal);
    if (seen.has(key)) return { ok: false, message: 'The task names the same planner slot more than once.' };
    seen.add(key);
    if (edit.remove === true) {
      if (edit.recipe_id || edit.recipe_title) return { ok: false, message: 'A removal cannot also carry a recipe target.' };
      normalized.push({ day: edit.day, meal: edit.meal, remove: true });
      continue;
    }
    if (edit.recipe_id && edit.recipe_title) return { ok: false, message: 'A task edit must use an ID or a title, not both.' };
    const resolved = edit.recipe_id
      ? resolveKitchenRecipe(context.recipes, edit.recipe_id)
      : resolveKitchenRecipe(context.recipes, undefined, edit.recipe_title);
    if (resolved.ok !== true) {
      return {
        ok: false,
        message: resolved.reason === 'recipe_ambiguous'
          ? 'The proposed recipe title is ambiguous in the current Vault.'
          : 'The proposed recipe does not exist in the current Vault.',
      };
    }
    const servings = edit.servings;
    if (servings !== undefined && (!Number.isInteger(servings) || servings < 1 || servings > 100)) {
      return { ok: false, message: 'The proposed serving count is outside the supported range.' };
    }
    normalized.push({
      day: edit.day,
      meal: edit.meal,
      recipe_id: resolved.recipe.id,
      recipe_title: resolved.recipe.title,
      ...(servings !== undefined ? { servings } : {}),
    });
  }
  return { ok: true, edits: normalized };
}

function normalizeTimers(
  context: ShisoKitchenContextOutcome,
  timers: ProposeArgs['timers'],
): { ok: true; timers: ShisoKitchenTaskTimer[] } | { ok: false; message: string } {
  if (timers === undefined) return { ok: true, timers: [] };
  if (timers.length > 6) return { ok: false, message: 'Too many timer changes in one task.' };
  const normalized: ShisoKitchenTaskTimer[] = [];
  for (const timer of timers) {
    if (timer.action === 'start') {
      const label = typeof timer.label === 'string' ? timer.label.trim().slice(0, SHISO_LIMITS.maxTimerLabelChars) : '';
      const minutes = timer.minutes;
      if (!label || typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0.05 || minutes > SHISO_LIMITS.maxTimerMinutes) {
        return { ok: false, message: 'A proposed timer needs a label and a supported duration.' };
      }
      normalized.push({
        action: 'start',
        label,
        minutes,
        ...(timer.recipe_title ? { recipe_title: timer.recipe_title.trim().slice(0, SHISO_LIMITS.maxKitchenRecipeTitleChars) } : {}),
        ...(timer.semantic_key ? { semantic_key: timer.semantic_key.trim().slice(0, 200) } : {}),
      });
      continue;
    }
    const existing = context.timers.find((entry) => entry.id === timer.timer_id);
    if (!existing) return { ok: false, message: 'The proposed timer is not active in the current kitchen.' };
    normalized.push({
      action: timer.action,
      timer_id: existing.id,
      timer_label: existing.label,
      timer_recipe_title: existing.recipe_title,
    });
  }
  return { ok: true, timers: normalized };
}

function planRecipeIdentityIsAmbiguous(
  context: ShisoKitchenContextOutcome,
  edit: ShisoMealPlanEditArgs,
  instruction: string | undefined,
): boolean {
  if (edit.remove === true) return false;
  if (
    typeof edit.recipe_id !== 'string'
    || edit.recipe_id.trim().length === 0
    || typeof edit.recipe_title !== 'string'
    || edit.recipe_title.trim().length === 0
    || !Number.isInteger(edit.servings)
    || (edit.servings as number) < 1
    || (edit.servings as number) > 100
  ) return true;
  // The bounded kitchen context includes every recipe only when its advertised
  // count matches the returned inventory. If completeness cannot be verified,
  // automatic identity uniqueness cannot be established safely.
  if (
    typeof context.recipe_count !== 'number'
    || !Number.isFinite(context.recipe_count)
    || context.recipe_count !== context.recipes.length
  ) return true;
  const commandsFor = (title: string) => shisoCanonicalPlanCommands({
    recipeTitle: title,
    day: edit.day,
    meal: edit.meal,
    servings: edit.servings as number,
  });
  const normalizedInstruction = instruction === undefined
    ? null
    : shisoNormalizePlanCommandText(instruction);
  if (normalizedInstruction !== null && normalizedInstruction.length === 0) return true;
  const proposedCommands = commandsFor(edit.recipe_title);
  if (proposedCommands.length === 0) return true;
  const matchingIds = new Set<string>();
  for (const recipe of context.recipes) {
    const commands = commandsFor(recipe.title);
    if (commands.length === 0) continue;
    const matchesInstruction = normalizedInstruction !== null
      ? commands.includes(normalizedInstruction)
      : commands.some((command) => proposedCommands.includes(command));
    if (matchesInstruction) matchingIds.add(recipe.id);
  }
  // Unambiguous means the current instruction has exactly one canonical
  // recipe-ID match, and that ID is the normalized proposed recipe identity.
  return matchingIds.size !== 1 || !matchingIds.has(edit.recipe_id);
}

export function buildKitchenTask(
  context: ShisoKitchenContextOutcome,
  args: ProposeArgs,
  instruction?: string,
): KitchenTaskBuildResult {
  if (args.expected_plan_revision !== context.plan_revision) {
    return { ok: false, code: 'stale_meal_plan', message: 'The meal plan changed before approval. Read the kitchen context again and propose the task once more.' };
  }
  if (args.expected_shopping_revision !== context.shopping_revision) {
    return { ok: false, code: 'stale_shopping_list', message: 'The shopping list changed before approval. Read the kitchen context again and propose the task once more.' };
  }

  const plan = normalizePlanEdits(context, args.plan_edits ?? []);
  if (plan.ok !== true) return { ok: false, code: 'invalid_request', message: plan.message };
  const planRecipeTitleAmbiguous = plan.edits.some((edit) =>
    planRecipeIdentityIsAmbiguous(context, edit, instruction)
  );

  let cooking: ShisoKitchenTask['cooking'];
  if (args.cooking !== undefined) {
    if (args.cooking.recipe_id && args.cooking.recipe_title) {
      return { ok: false, code: 'invalid_request', message: 'Cooking must use an ID or a title, not both.' };
    }
    const resolved = args.cooking.recipe_id
      ? resolveKitchenRecipe(context.recipes, args.cooking.recipe_id)
      : resolveKitchenRecipe(context.recipes, undefined, args.cooking.recipe_title);
    if (resolved.ok !== true) {
      return {
        ok: false,
        code: 'invalid_request',
        message: resolved.reason === 'recipe_ambiguous'
          ? 'The proposed cooking recipe title is ambiguous.'
          : 'The proposed cooking recipe does not exist in the current Vault.',
      };
    }
    const servings = args.cooking.servings ?? resolved.recipe.servings ?? 1;
    if (!Number.isInteger(servings) || servings < 1 || servings > 100) {
      return { ok: false, code: 'invalid_request', message: 'The proposed cooking serving count is outside the supported range.' };
    }
    cooking = { recipe_id: resolved.recipe.id, recipe_title: resolved.recipe.title, servings };
  }

  const timers = normalizeTimers(context, args.timers);
  if (timers.ok !== true) return { ok: false, code: 'invalid_request', message: timers.message };

  const shopping = args.shopping === undefined
    ? undefined
    : {
        ...(args.shopping.already_have && args.shopping.already_have.length > 0
          ? { already_have: args.shopping.already_have.slice(0, SHISO_LIMITS.maxAlreadyHaveTerms) }
          : {}),
        ...(args.shopping.extra_items && args.shopping.extra_items.length > 0
          ? {
              extra_items: args.shopping.extra_items
                .slice(0, SHISO_LIMITS.maxShoppingExtraItems)
                .map((item) => ({
                  text: item.text.trim().slice(0, 240),
                  ...(item.category ? { category: item.category.trim().slice(0, 80) } : {}),
                })),
            }
          : {}),
      };

  if (plan.edits.length === 0 && shopping === undefined && cooking === undefined && timers.timers.length === 0) {
    return { ok: false, code: 'invalid_request', message: 'The proposed kitchen task is empty.' };
  }

  const task = deepFreeze<ShisoKitchenTask>({
    plan_revision: context.plan_revision,
    shopping_revision: context.shopping_revision,
    plan_edits: plan.edits.map((edit) => ({ ...edit })),
    ...(plan.edits.length > 0 ? { plan_recipe_title_ambiguous: planRecipeTitleAmbiguous } : {}),
    ...(shopping !== undefined
      ? {
          shopping: {
            ...(shopping.already_have !== undefined ? { already_have: [...shopping.already_have] } : {}),
            ...(shopping.extra_items !== undefined ? { extra_items: shopping.extra_items.map((item) => ({ ...item })) } : {}),
          },
        }
      : {}),
    ...(cooking !== undefined ? { cooking: { ...cooking } } : {}),
    timers: timers.timers.map((timer) => ({ ...timer })),
  });

  return { ok: true, task, summary: summarizeKitchenTask(task) };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value as Record<string, unknown>)) deepFreeze(entry);
  }
  return value;
}

/** Concise but distinguishable canonical recipe label for the approval card. */
function recipeApprovalLabel(title: string, recipeId: string): string {
  const id = recipeId.trim().replace(/^Recipes\//i, '');
  if (!id) return title;
  return `${title} [${id}]`;
}

/** Application-produced description of the exact proposed task. Never model prose. */
export function summarizeKitchenTask(task: ShisoKitchenTask): string {
  const lines: string[] = [];
  if (task.plan_edits.length > 0) {
    lines.push(`Meal plan (${task.plan_edits.length} change${task.plan_edits.length === 1 ? '' : 's'}):`);
    for (const edit of task.plan_edits) {
      if (edit.remove) lines.push(`• Remove ${edit.day} ${edit.meal}`);
      else lines.push(`• ${edit.day} ${edit.meal}: ${recipeApprovalLabel(edit.recipe_title ?? '', edit.recipe_id ?? '')}${edit.servings !== undefined ? ` (${edit.servings} servings)` : ''}`);
    }
  }
  if (task.shopping !== undefined) {
    const extras = task.shopping.extra_items?.map((item) => item.text).filter(Boolean) ?? [];
    const have = task.shopping.already_have ?? [];
    lines.push(`• Refresh the shopping list${extras.length > 0 ? `; add ${extras.join(', ')}` : ''}${have.length > 0 ? `; already have ${have.join(', ')}` : ''}`);
  }
  if (task.cooking !== undefined) {
    lines.push(`• Open Cooking Mode: ${recipeApprovalLabel(task.cooking.recipe_title, task.cooking.recipe_id)} (${task.cooking.servings} servings)`);
  }
  for (const timer of task.timers) {
    if (timer.action === 'start') {
      lines.push(`• Start a ${timer.minutes}-minute timer: ${timer.label}${timer.recipe_title ? ` for ${timer.recipe_title}` : ''}`);
    } else {
      const action = timer.action === 'pause' ? 'Pause' : timer.action === 'resume' ? 'Resume' : 'Cancel';
      const context = timer.timer_recipe_title ? ` for ${timer.timer_recipe_title}` : '';
      lines.push(`• ${action} timer: ${timer.timer_label ?? 'unnamed'}${context} [id: ${timer.timer_id ?? 'unknown'}]`);
    }
  }
  return lines.join('\n');
}

export interface KitchenTaskExecution {
  readonly ok: boolean;
  readonly summary: string;
  readonly receipts: readonly ShisoObservationOk[];
}

/**
 * UI-facing receipt for one exact task. The authorization source is produced by
 * the application boundary, never by the model.
 */
export interface ShisoKitchenTaskReceipt {
  readonly ok: boolean;
  readonly authorization: 'standing_kitchen_authority' | 'owner_approval';
  readonly summary: string;
  readonly receipts: readonly {
    readonly tool: string;
    readonly operation: 'meal_plan' | 'shopping' | 'cooking' | 'timer' | 'other';
    readonly persisted?: boolean;
    readonly partial?: boolean;
    readonly summary: string;
  }[];
}

/** Executes the EXACT normalized task through the existing application owners. */
export async function executeKitchenTask(
  kitchen: ShisoKitchenCapability,
  task: ShisoKitchenTask,
  signal?: AbortSignal,
  /**
   * ACI-06-F1: optional live recheck for a task executed under a standing
   * grant. It is called before each not-yet-started operation group. A revoked
   * or reduced grant stops the remainder; completed receipts stay truthful.
   */
  authorizationStillCurrent?: () => boolean,
  /**
   * ASA-03-R1-F1: final turn-authority boundary. Even an approved or standing
   * task may not cross into a mutation adapter when the current objective has
   * narrowed mutation authority (for example an explicit read-only request).
   */
  turnAllowsMutation?: () => boolean,
): Promise<KitchenTaskExecution> {
  const receipts: ShisoObservationOk[] = [];
  const failure = (message: string): KitchenTaskExecution => ({
    ok: false,
    summary: receipts.length > 0
      ? `${message} Earlier receipts remain applied (no cross-owner rollback): ${receipts.map((entry) => entry.summary).join(' ')}`
      : message,
    receipts,
  });
  const add = (summary: string, data: Record<string, unknown> = {}): void => {
    receipts.push({ ok: true, tool: 'propose_kitchen_task', summary, data: Object.freeze(data) });
  };
  const authorizationFailure = (step: string): KitchenTaskExecution | null => {
    if (turnAllowsMutation !== undefined) {
      let permitted = false;
      try {
        permitted = turnAllowsMutation() === true;
      } catch {
        permitted = false;
      }
      if (!permitted) {
        return failure(`The current user instruction restricts kitchen changes before the ${step} step. Nothing further was executed.`);
      }
    }
    if (authorizationStillCurrent === undefined || authorizationStillCurrent()) return null;
    return failure(`The kitchen grant changed before the ${step} step. Nothing further was executed.`);
  };

  if (signal?.aborted) return failure('The approved kitchen task was cancelled before it began.');
  let planReceipt: { readonly plan_revision: string; readonly shopping_revision: string; readonly superseded: boolean } | undefined;
  if (task.plan_edits.length > 0) {
    const blocked = authorizationFailure('meal-plan');
    if (blocked !== null) return blocked;
    const plan = await kitchen.updateMealPlan({ expectedRevision: task.plan_revision, edits: task.plan_edits }, signal);
    if (plan.ok !== true) {
      return failure(plan.message);
    }
    planReceipt = plan;
    add(plan.summary, { operation: 'meal_plan', plan_revision: plan.plan_revision, shopping_revision: plan.shopping_revision, persisted: plan.persisted, persistence: plan.persistence, partial: plan.partial });
  }

  if (signal?.aborted) return failure('The approved kitchen task was cancelled before the shopping step.');
  if (task.shopping !== undefined) {
    const blocked = authorizationFailure('shopping');
    if (blocked !== null) return blocked;
    // Bind shopping to the authoritative plan receipt (or the proposal's own
    // captured revisions when there was no plan step). Never re-read unrelated
    // intervening context and silently adopt a different revision.
    const planRevision = planReceipt !== undefined ? planReceipt.plan_revision : task.plan_revision;
    const shoppingRevision = planReceipt !== undefined ? planReceipt.shopping_revision : task.shopping_revision;
    const shopping = await kitchen.prepareShoppingList({
      expectedPlanRevision: planRevision,
      expectedShoppingRevision: shoppingRevision,
      ...(task.shopping.already_have !== undefined ? { alreadyHave: task.shopping.already_have } : {}),
      ...(task.shopping.extra_items !== undefined ? { extraItems: task.shopping.extra_items } : {}),
    }, signal);
    if (shopping.ok !== true) {
      return failure(shopping.message);
    }
    add(shopping.summary, { operation: 'shopping', shopping_revision: shopping.shopping_revision, plan_revision: shopping.plan_revision, persisted: shopping.persisted, persistence: shopping.persistence, partial: shopping.partial });
  }

  if (signal?.aborted) return failure('The approved kitchen task was cancelled before Cooking Mode.');
  if (task.cooking !== undefined) {
    const blocked = authorizationFailure('Cooking Mode');
    if (blocked !== null) return blocked;
    const cooking = await kitchen.startCooking({
      recipeId: task.cooking.recipe_id,
      servings: task.cooking.servings,
    }, signal);
    if (cooking.ok !== true) {
      return failure(cooking.message);
    }
    add(cooking.summary, { operation: 'cooking', opened: true, recipe_id: cooking.recipe_id, recipe_title: cooking.recipe_title, servings: cooking.servings });
  }

  for (const timer of task.timers) {
    if (signal?.aborted) return failure('The approved kitchen task was cancelled before a timer change.');
    const blocked = authorizationFailure('timer');
    if (blocked !== null) return blocked;
    const result = timer.action === 'start'
      ? await kitchen.manageTimer({
          action: 'start',
          label: timer.label ?? 'Timer',
          minutes: timer.minutes ?? 1,
          ...(timer.recipe_title !== undefined ? { recipeTitle: timer.recipe_title } : {}),
          ...(timer.semantic_key !== undefined ? { semanticKey: timer.semantic_key } : {}),
        }, signal)
      : await kitchen.manageTimer({
          action: timer.action,
          timerId: timer.timer_id ?? '',
        }, signal);
    if (result.ok !== true) {
      return failure(result.message);
    }
    add(result.summary, {
      operation: 'timer',
      action: result.action,
      ...(result.timer !== undefined ? { timer: result.timer } : {}),
      ...(result.timers !== undefined ? { timers: result.timers } : {}),
      ...(result.cancelled_timer_id !== undefined ? { cancelled_timer_id: result.cancelled_timer_id } : {}),
    });
  }

  return { ok: true, summary: receipts.map((entry) => entry.summary).join(' '), receipts };
}
