/**
 * The Kitchen Codex — ACI-05 application capability for agentic kitchen work.
 *
 * This is a THIN coordination layer over the existing owners:
 *   - App-owned Meal Plan / Shopping List state and canonical Vault writers;
 *   - the existing Cooking Mode state;
 *   - the one existing timer engine (`application/timers.ts`).
 *
 * It creates no second planner, shopping list, cooking mode or timer engine.
 */

import type { ActiveTimer, MealPlanDay, ObsidianRecipe, ShoppingCategoryGroup } from '../types';
import {
  aggregateShoppingFromMealPlan,
  applyMealPlanEdits,
  mealPlanRevision,
  readMealPlanView,
  resolveKitchenRecipe,
  shoppingListRevision,
  timerView,
} from '../core/shiso/kitchen';
import type {
  ShisoCookingOutcome,
  ShisoKitchenContextOutcome,
  ShisoKitchenRecipeView,
  ShisoKitchenShoppingItemView,
  ShisoKitchenSlotView,
  ShisoMealPlanEditArgs,
  ShisoMealPlanUpdateOutcome,
  ShisoShoppingExtraItem,
  ShisoShoppingOutcome,
  ShisoTimerOutcome,
  ShisoTimerView,
} from '../core/shiso/protocol';
import { SHISO_LIMITS } from '../core/shiso/protocol';
import { createTimer, pauseTimer, resumeTimer, upsertTimer } from './timers';

export interface ShisoKitchenHost {
  getRecipes(): ObsidianRecipe[];
  getMealPlan(): MealPlanDay[];
  getShopping(): ShoppingCategoryGroup[];
  getCookingRecipe(): { readonly recipe: ObsidianRecipe; readonly servings: number } | null;
  getTimers(): ActiveTimer[];
  now?(): number;
  getVaultState(): { readonly connected: boolean; readonly writable: boolean };
  setMealPlan(next: MealPlanDay[]): void;
  setShopping(next: ShoppingCategoryGroup[]): void;
  setCookingRecipe(next: { readonly recipe: ObsidianRecipe; readonly servings: number } | null): void;
  setTimers(next: ActiveTimer[]): void;
  persistMealPlan(next: MealPlanDay[]): Promise<{ readonly persisted: boolean; readonly reason?: string }>;
  persistShopping(next: ShoppingCategoryGroup[]): Promise<{ readonly persisted: boolean; readonly reason?: string }>;
}

export interface ShisoKitchenCapability {
  getContext(): ShisoKitchenContextOutcome;
  updateMealPlan(args: {
    readonly expectedRevision: string;
    readonly edits: readonly ShisoMealPlanEditArgs[];
  }, signal?: AbortSignal): Promise<ShisoMealPlanUpdateOutcome>;
  prepareShoppingList(args: {
    readonly expectedPlanRevision: string;
    readonly expectedShoppingRevision: string;
    readonly alreadyHave?: readonly string[];
    readonly extraItems?: readonly ShisoShoppingExtraItem[];
  }, signal?: AbortSignal): Promise<ShisoShoppingOutcome>;
  startCooking(args: {
    readonly recipeId?: string;
    readonly recipeTitle?: string;
    readonly servings?: number;
  }, signal?: AbortSignal): Promise<ShisoCookingOutcome>;
  manageTimer(args: {
    readonly action: 'list' | 'start' | 'pause' | 'resume' | 'cancel';
    readonly label?: string;
    readonly minutes?: number;
    readonly recipeTitle?: string;
    readonly semanticKey?: string;
    readonly timerId?: string;
  }, signal?: AbortSignal): Promise<ShisoTimerOutcome>;
}

function timerViews(timers: readonly ActiveTimer[], now: number): ShisoTimerView[] {
  return timers.slice(0, SHISO_LIMITS.maxKitchenTimers).map((timer) => timerView(timer, now));
}

function shoppingViews(groups: readonly ShoppingCategoryGroup[]): {
  readonly items: ShisoKitchenShoppingItemView[];
  readonly total: number;
} {
  const out: ShisoKitchenShoppingItemView[] = [];
  let total = 0;
  for (const group of groups) {
    for (const item of group.items) {
      total += 1;
      if (out.length < SHISO_LIMITS.maxKitchenShoppingItems) {
        out.push({ category: group.category, text: item.text, checked: item.isChecked === true });
      }
    }
  }
  return { items: out, total };
}

function persistenceOf(
  result: { readonly persisted: boolean; readonly reason?: string },
  vault: { readonly connected: boolean; readonly writable: boolean },
): 'vault' | 'local_only' | 'failed' {
  if (result.persisted) return 'vault';
  // No writable Vault existed for this operation, so the change is local-only,
  // even if a read-only Vault session is connected.
  if (result.reason === 'no_writable_vault') return 'local_only';
  // Any other reason means a write was attempted (or an expected writer was
  // unavailable after the operation began); that is a failure, not local-only.
  if (result.reason) return 'failed';
  return vault.connected || vault.writable ? 'failed' : 'local_only';
}

export function createShisoKitchenCapability(host: ShisoKitchenHost): ShisoKitchenCapability {
  const now = () => (host.now ? host.now() : Date.now());
  let mutationInFlight = false;
  const beginMutation = (): boolean => {
    if (mutationInFlight) return false;
    mutationInFlight = true;
    return true;
  };
  // A host persistence callback should resolve with a receipt, but a thrown or
  // malformed result must still become a truthful failed/partial receipt rather
  // than an unhandled rejection after in-memory state changed.
  const persistSafely = async (
    call: () => Promise<{ readonly persisted: boolean; readonly reason?: string }>,
  ): Promise<{ persisted: boolean; reason?: string }> => {
    try {
      const result = await call();
      if (!result || typeof result.persisted !== 'boolean') {
        return { persisted: false, reason: 'invalid_persistence_result' };
      }
      return result;
    } catch {
      return { persisted: false, reason: 'persistence_threw' };
    }
  };

  return {
    getContext(): ShisoKitchenContextOutcome {
      const recipes = host.getRecipes();
      const mealPlan = host.getMealPlan();
      const shopping = host.getShopping();
      const shoppingProjection = shoppingViews(shopping);
      const cooking = host.getCookingRecipe();
      const recipeViews: ShisoKitchenRecipeView[] = [...recipes]
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }))
        .slice(0, SHISO_LIMITS.maxKitchenRecipesInContext)
        .map((recipe) => ({
          id: recipe.id,
          title: recipe.title,
          ...(recipe.servings !== undefined ? { servings: recipe.servings } : {}),
          ...(recipe.category ? { category: recipe.category } : {}),
          tags: (recipe.tags ?? []).slice(0, 6),
        }));
      return {
        plan_revision: mealPlanRevision(mealPlan),
        shopping_revision: shoppingListRevision(shopping),
        meal_plan: readMealPlanView(mealPlan, recipes),
        recipes: recipeViews,
        recipe_count: recipes.length,
        shopping: shoppingProjection.items,
        shopping_total: shoppingProjection.total,
        shopping_returned: shoppingProjection.items.length,
        shopping_truncated: shoppingProjection.total > shoppingProjection.items.length,
        cooking: cooking
          ? { recipe_id: cooking.recipe.id, recipe_title: cooking.recipe.title, servings: cooking.servings }
          : null,
        timers: timerViews(host.getTimers(), now()),
        vault: host.getVaultState(),
      };
    },

    async updateMealPlan(args, signal): Promise<ShisoMealPlanUpdateOutcome> {
      if (!beginMutation()) {
        return {
          ok: false,
          code: 'meal_plan_rejected',
          message: 'Another kitchen update is already in progress. Nothing was changed; wait for that receipt and retry if needed.',
        };
      }
      try {
      const recipes = host.getRecipes();
      const current = host.getMealPlan();
      const currentRevision = mealPlanRevision(current);
      if (args.expectedRevision !== currentRevision) {
        return {
          ok: false,
          code: 'stale_meal_plan',
          message: 'The meal plan changed after it was read. Nothing was changed; read the kitchen context again and reapply the intended edits.',
          plan_revision: currentRevision,
        };
      }
      if (args.edits.length === 0 || args.edits.length > SHISO_LIMITS.maxMealPlanEditsPerCall) {
        return {
          ok: false,
          code: 'meal_plan_rejected',
          message: `A meal-plan update needs 1-${SHISO_LIMITS.maxMealPlanEditsPerCall} exact slot edits. Nothing was changed.`,
          plan_revision: currentRevision,
        };
      }
      const result = applyMealPlanEdits(current, args.edits, recipes, currentRevision);
      if (result.applied.length === 0) {
        return {
          ok: false,
          code: 'meal_plan_rejected',
          message: `No planner edit could be applied: ${result.failed.map((failure) => `${failure.day} ${failure.meal}: ${failure.reason}`).join('; ')}. Nothing was changed.`,
          plan_revision: currentRevision,
        };
      }
      if (signal?.aborted) {
        return {
          ok: false,
          code: 'meal_plan_rejected',
          message: 'The meal-plan update was cancelled before any change.',
          plan_revision: currentRevision,
        };
      }
      const timersBeforeSave = host.getTimers();
      const shoppingBeforeSave = host.getShopping();
      const cookingBeforeSave = host.getCookingRecipe();
      const shoppingNeedsRefresh = host.getShopping().some((group) => group.category.startsWith('Planned Meals · '));
      const nextPlanRevision = mealPlanRevision(result.plan);
      host.setMealPlan(result.plan);
      const persisted = await persistSafely(() => host.persistMealPlan(result.plan));
      const vault = host.getVaultState();
      const superseded = host.getMealPlan() !== result.plan
        || mealPlanRevision(host.getMealPlan()) !== nextPlanRevision
        || host.getTimers() !== timersBeforeSave
        || host.getShopping() !== shoppingBeforeSave
        || host.getCookingRecipe() !== cookingBeforeSave;
      const cancelledDuringSave = signal?.aborted === true;
      const persistence = persistenceOf(persisted, vault);
      return {
        ok: true,
        summary: `Applied ${result.applied.length} planner edit${result.applied.length === 1 ? '' : 's'}${result.failed.length > 0 ? `; ${result.failed.length} failed` : ''}. ${persisted.persisted ? 'Saved to the Meal Plan note.' : persisted.reason === 'vault_session_changed' ? 'The in-app plan changed, but the Vault changed during the save, so this receipt cannot confirm the note is current.' : persistence === 'failed' ? 'The in-app plan changed, but the Vault save did not complete.' : 'The in-app plan changed; no writable Vault is connected.'}${shoppingNeedsRefresh ? ' The saved shopping list still reflects the previous plan; offer a shopping refresh in the next kitchen task proposal using the new revisions, or tell the user it needs refreshing.' : ''}${superseded ? ' The live plan changed again before this save returned; this receipt describes the snapshot written, not the current plan. Re-read the kitchen context before acting.' : ''}${cancelledDuringSave ? ' The request was cancelled while the save was in flight; the in-memory plan change was applied.' : ''}`,
        applied: result.applied,
        failed: result.failed,
        meal_plan: readMealPlanView(result.plan, recipes),
        plan_revision: nextPlanRevision,
        shopping_revision: shoppingListRevision(host.getShopping()),
        partial: result.failed.length > 0 || shoppingNeedsRefresh || !persisted.persisted || superseded || cancelledDuringSave,
        shopping_needs_refresh: shoppingNeedsRefresh,
        superseded,
        persisted: persisted.persisted,
        persistence,
      };
      } finally {
        mutationInFlight = false;
      }
    },

    async prepareShoppingList(args, signal): Promise<ShisoShoppingOutcome> {
      if (!beginMutation()) {
        return {
          ok: false,
          code: 'shopping_rejected',
          message: 'Another kitchen update is already in progress. The shopping list was not changed; wait for that receipt and retry if needed.',
        };
      }
      try {
      const recipes = host.getRecipes();
      const plan = host.getMealPlan();
      const shopping = host.getShopping();
      const planRevision = mealPlanRevision(plan);
      const shoppingRevision = shoppingListRevision(shopping);
      if (args.expectedPlanRevision !== planRevision) {
        return {
          ok: false,
          code: 'stale_meal_plan',
          message: 'The meal plan changed after it was read. The shopping list was not changed; read the kitchen context again.',
          plan_revision: planRevision,
          shopping_revision: shoppingRevision,
        };
      }
      if (args.expectedShoppingRevision !== shoppingRevision) {
        return {
          ok: false,
          code: 'stale_shopping_list',
          message: 'The shopping list changed after it was read. The shopping list was not changed; read the kitchen context again.',
          plan_revision: planRevision,
          shopping_revision: shoppingRevision,
        };
      }
      const planView = readMealPlanView(plan, recipes);
      if (planView.length === 0) {
        return {
          ok: false,
          code: 'no_planned_meals',
          message: 'There are no planned meals to derive a shopping list from. Nothing was changed.',
          plan_revision: planRevision,
          shopping_revision: shoppingRevision,
        };
      }
      // If nothing on the plan resolves to a saved recipe, deriving a list would
      // silently erase the existing generated categories. Refuse instead.
      if (!planView.some((slot) => slot.resolved)) {
        return {
          ok: false,
          code: 'no_planned_meals',
          message: 'None of the planned meals matches a saved recipe, so the shopping list was not changed. Resolve the plan or add the missing recipes first.',
          plan_revision: planRevision,
          shopping_revision: shoppingRevision,
        };
      }
      const timersBeforeSave = host.getTimers();
      const cookingBeforeSave = host.getCookingRecipe();
      const aggregation = aggregateShoppingFromMealPlan(plan, recipes, {
        previous: shopping,
        alreadyHave: args.alreadyHave ?? [],
        extraItems: args.extraItems ?? [],
      });
      const unsafeScale = aggregation.ambiguous.find((entry) => entry.reason.startsWith('servings_scale_outside_safe_range'));
      if (unsafeScale) {
        return {
          ok: false,
          code: 'shopping_rejected',
          message: `The planned servings for "${unsafeScale.ingredient}" are outside the safe scaling range, so the shopping list was not changed. Adjust the planned servings and try again.`,
          plan_revision: planRevision,
          shopping_revision: shoppingRevision,
        };
      }
      if (signal?.aborted) {
        return {
          ok: false,
          code: 'shopping_rejected',
          message: 'The shopping-list preparation was cancelled before any change.',
          plan_revision: planRevision,
          shopping_revision: shoppingRevision,
        };
      }
      const nextShoppingRevision = shoppingListRevision(aggregation.categories);
      host.setShopping(aggregation.categories);
      const persisted = await persistSafely(() => host.persistShopping(aggregation.categories));
      const vault = host.getVaultState();
      const superseded = host.getMealPlan() !== plan
        || host.getShopping() !== aggregation.categories
        || mealPlanRevision(host.getMealPlan()) !== planRevision
        || shoppingListRevision(host.getShopping()) !== nextShoppingRevision
        || host.getTimers() !== timersBeforeSave
        || host.getCookingRecipe() !== cookingBeforeSave;
      const cancelledDuringSave = signal?.aborted === true;
      const persistence = persistenceOf(persisted, vault);
      const shoppingProjection = shoppingViews(aggregation.categories);
      const addedCount = aggregation.added.length;
      const combinedCount = aggregation.combined.length;
      return {
        ok: true,
        summary: `Prepared the shopping list: ${addedCount} new item${addedCount === 1 ? '' : 's'}, ${combinedCount} combined item${combinedCount === 1 ? '' : 's'}, ${aggregation.preservedCategories} unrelated categor${aggregation.preservedCategories === 1 ? 'y' : 'ies'} preserved${aggregation.skipped.length > 0 ? `, ${aggregation.skipped.length} skipped` : ''}${aggregation.ambiguous.length > 0 ? `, ${aggregation.ambiguous.length} needing review` : ''}. ${persisted.persisted ? 'Saved to the Shopping List note.' : persisted.reason === 'vault_session_changed' ? 'The in-app list changed, but the Vault changed during the save, so this receipt cannot confirm the note is current.' : persistence === 'failed' ? 'The in-app list changed, but the Vault save did not complete.' : 'The in-app list changed; no writable Vault is connected.'}${superseded ? ' The live plan or shopping list changed again before this save returned; this receipt describes the snapshot written, not the current state. Re-read the kitchen context before acting.' : ''}${cancelledDuringSave ? ' The request was cancelled while the save was in flight; the in-memory shopping list change was applied.' : ''}`,
        added: aggregation.added,
        combined: aggregation.combined,
        preserved_categories: aggregation.preservedCategories,
        skipped: aggregation.skipped,
        ambiguous: aggregation.ambiguous,
        shopping: shoppingProjection.items,
        shopping_total: shoppingProjection.total,
        shopping_returned: shoppingProjection.items.length,
        shopping_truncated: shoppingProjection.total > shoppingProjection.items.length,
        shopping_revision: nextShoppingRevision,
        plan_revision: planRevision,
        partial: aggregation.skipped.length > 0 || aggregation.ambiguous.length > 0 || !persisted.persisted || superseded || cancelledDuringSave,
        superseded,
        persisted: persisted.persisted,
        persistence,
      };
      } finally {
        mutationInFlight = false;
      }
    },

    async startCooking(args, signal): Promise<ShisoCookingOutcome> {
      const recipes = host.getRecipes();
      const resolved = resolveKitchenRecipe(recipes, args.recipeId, args.recipeTitle);
      if (resolved.ok !== true) {
        return {
          ok: false,
          code: resolved.reason === 'recipe_ambiguous' ? 'recipe_ambiguous' : 'recipe_not_found',
          message: resolved.reason === 'recipe_ambiguous'
            ? 'More than one saved recipe has that title. Use the exact recipe ID from the kitchen context.'
            : 'No saved recipe matches that target. Read the kitchen context and use an exact recipe ID or title.',
        };
      }
      const servings = args.servings ?? resolved.recipe.servings ?? 1;
      if (!Number.isInteger(servings) || servings < 1 || servings > 100) {
        return { ok: false, code: 'servings_invalid', message: 'Cooking servings must be a whole number from 1 to 100. Cooking Mode was not opened.' };
      }
      if (!beginMutation()) {
        return {
          ok: false,
          code: 'cooking_unavailable',
          message: 'Another kitchen update is already in progress. Cooking Mode was not opened; wait for that receipt and retry if needed.',
        };
      }
      try {
        if (signal?.aborted) {
          return { ok: false, code: 'cooking_unavailable', message: 'Opening Cooking Mode was cancelled before any change.' };
        }
        host.setCookingRecipe({ recipe: resolved.recipe, servings });
        return {
          ok: true,
          summary: `Opened Cooking Mode for "${resolved.recipe.title}" at ${servings} serving${servings === 1 ? '' : 's'}.`,
          opened: true,
          recipe_id: resolved.recipe.id,
          recipe_title: resolved.recipe.title,
          servings,
        };
      } finally {
        mutationInFlight = false;
      }
    },

    async manageTimer(args, signal): Promise<ShisoTimerOutcome> {
      const current = host.getTimers();
      const clock = now();
      if (args.action === 'list') {
        return {
          ok: true,
          summary: current.length === 0 ? 'No active kitchen timers.' : `${current.length} active kitchen timer${current.length === 1 ? '' : 's'}.`,
          action: 'list',
          timers: timerViews(current, clock),
        };
      }
      if (!beginMutation()) {
        return {
          ok: false,
          code: 'timer_unavailable',
          message: 'Another kitchen update is already in progress. No timer was changed; wait for that receipt and retry if needed.',
        };
      }
      try {
      if (signal?.aborted) {
        return { ok: false, code: 'timer_unavailable', message: 'The timer operation was cancelled before any change.' };
      }
      if (args.action === 'start') {
        const label = typeof args.label === 'string' ? args.label.trim().slice(0, SHISO_LIMITS.maxTimerLabelChars) : '';
        const minutes = args.minutes;
        if (!label || typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0.05 || minutes > SHISO_LIMITS.maxTimerMinutes) {
          return {
            ok: false,
            code: 'invalid_timer',
            message: `A timer needs a label and a duration from 0.05 to ${SHISO_LIMITS.maxTimerMinutes} minutes. No timer was started.`,
          };
        }
        const recipeTitle = args.recipeTitle?.trim().slice(0, SHISO_LIMITS.maxKitchenRecipeTitleChars)
          || host.getCookingRecipe()?.recipe.title
          || 'Kitchen Timer';
        const semanticKey = args.semanticKey?.trim().slice(0, 200) || undefined;
        const newTimer = createTimer({
          id: `${clock}-${Math.random().toString(36).slice(2, 10)}`,
          recipeTitle,
          label,
          totalSeconds: Math.round(minutes * 60),
          createdAt: clock,
          ...(semanticKey ? { semanticKey } : {}),
        }, clock);
        const next = upsertTimer(current, newTimer, semanticKey);
        host.setTimers(next);
        const stored = next.find((timer) => timer.id === newTimer.id || (semanticKey && timer.semanticKey === semanticKey)) ?? newTimer;
        return {
          ok: true,
          summary: `Started a ${minutes}-minute timer: "${label}".`,
          action: 'start',
          timer: timerView(stored, clock),
        };
      }
      const timerId = typeof args.timerId === 'string' ? args.timerId.trim() : '';
      const existing = current.find((timer) => timer.id === timerId);
      if (!existing) {
        return { ok: false, code: 'timer_not_found', message: 'That timer is no longer active. No timer was changed.' };
      }
      if (args.action === 'cancel') {
        const next = current.filter((timer) => timer.id !== timerId);
        host.setTimers(next);
        return {
          ok: true,
          summary: `Cancelled the timer "${existing.label}".`,
          action: 'cancel',
          cancelled_timer_id: timerId,
        };
      }
      const updated = args.action === 'pause' ? pauseTimer(existing, clock) : resumeTimer(existing, clock);
      const next = current.map((timer) => (timer.id === timerId ? updated : timer));
      host.setTimers(next);
      return {
        ok: true,
        summary: args.action === 'pause'
          ? `Paused the timer "${updated.label}" at ${timerView(updated, clock).remaining_seconds} seconds remaining.`
          : `Resumed the timer "${updated.label}".`,
        action: args.action,
        timer: timerView(updated, clock),
      };
      } finally {
        mutationInFlight = false;
      }
    },
  };
}
