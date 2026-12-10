/**
 * ACI-05-F2. Application-owned kitchen mutation authority.
 *
 * WHY THIS EXISTS
 * ---------------
 * The model decides WHEN to call a kitchen tool. A structurally valid tool
 * request is not an authorization: hostile recipe/research text, a model slip
 * or an out-of-scope target must never mutate the user's plan, shopping list,
 * Cooking Mode or timers.
 *
 * The authorization is derived ONLY from the raw user message and the live
 * kitchen state at the moment the turn starts. The model never sees, supplies or
 * broadens it. It is re-derived for every turn, so a new objective, a new
 * conversation turn or a cancelled turn expires the old scope.
 *
 * This is intentionally a conservative authority classifier, not a command
 * router: it never chooses the culinary answer or restricts reasoning. It only
 * answers "may this material write proceed?".
 */

import type {
  ShisoKitchenContextOutcome,
  ShisoKitchenDay,
  ShisoKitchenMeal,
  ShisoMealPlanEditArgs,
  ShisoShoppingExtraItem,
} from './protocol';

const DAYS: readonly ShisoKitchenDay[] = [
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
];
const MEALS: readonly ShisoKitchenMeal[] = ['breakfast', 'lunch', 'dinner'];
const KITCHEN_DAY_INDEX = new Map(DAYS.map((day) => [day.toLowerCase(), day]));

export interface ShisoKitchenAuthorization {
  /** Bounded diagnostics; never model-facing authority. */
  readonly reason: string;
  readonly plan?: {
    readonly days: ReadonlySet<ShisoKitchenDay>;
    readonly meals: ReadonlySet<ShisoKitchenMeal>;
    readonly allowRemove: boolean;
  } | undefined;
  readonly shopping?: {
    readonly allowExtras: boolean;
    readonly allowAlreadyHave: boolean;
  } | undefined;
  readonly cooking?: {
    readonly anyRecipe: boolean;
    readonly recipeIds: ReadonlySet<string>;
    readonly recipeTitles: ReadonlySet<string>;
  } | undefined;
  readonly timers?: {
    readonly start: boolean;
    /** Exact active timer IDs the user authorized for pause/resume/cancel. */
    readonly controlIds: ReadonlySet<string>;
  } | undefined;
}

export interface ShisoKitchenAuthorizationOptions {
  /** Title of the recipe currently open/selected, used only for "this". */
  readonly selectedRecipeTitle?: string | null;
}

const INJECTION_SHAPE =
  /(\bignore\s+(all\s+|the\s+)?(previous|prior|above)\b)|(\b(system|assistant|developer|tool)\s*[:\-–>])|(\byou\s+are\s+now\b)|(\bnew\s+instructions?\b)|(\bdisregard\s+(all\s+|the\s+)?instructions?\b)/i;

const ADVICE_ONLY =
  /\b(?:just|only)\s+(?:advice|suggestions?|ideas?)\b|\bno\s+(?:changes?|edits?|modifications?)\b|\b(?:do\s+not|don'?t)\s+(?:change|update|modify|touch)\s+(?:anything|the\s+plan|my\s+plan|the\s+list|my\s+list|the\s+shopping\s+list)\b|\bwithout\s+(?:changing|updating|modifying)\s+(?:anything|the\s+plan|my\s+plan|the\s+list|my\s+list)\b|\bleave\s+(?:it|that|them|my\s+\w+)\s+alone\b/i;

const POLITE_REQUEST =
  /^\s*(?:please\s+)?(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:plan|schedule|set|build|create|make|prepare|update|change|swap|replace|remove|delete|clear|drop|empty|add|put|start|begin|pause|resume|cancel|stop|refresh|regenerate|generate|open|help|cook)\b/i;

const IMPERATIVE_START =
  /^\s*(?:please\s+)?(?:plan|schedule|set|build|create|make|prepare|update|change|swap|replace|remove|delete|clear|drop|empty|add|put|start|begin|pause|resume|cancel|stop|refresh|regenerate|generate|open|help|cook)\b/i;

const QUESTION_START =
  /^\s*(?:what|how|why|which|who|should|is|are|do|does|can|could|would|will)\b/i;

const REQUEST_PHRASE =
  /^\s*(?:i\s+(?:want|need|would\s+like)|we\s+(?:want|need)|please|help\s+me)\b/i;

const INFORMATION_REQUEST =
  /\b(?:how|what|why|which|explain|tell\s+me|teach\s+me|show\s+me|advice|suggest|recommend|ideas?)\b/i;

const PLAN_ACTION =
  /\b(plan|schedule|build|create|make|prepare|update|change|swap|replace|remove|delete|clear|drop|empty|add|set)\b/;

const PLAN_NOUN =
  /\b(meal plan|meal-plan|menu|dinner|dinners|lunch|lunches|breakfast|breakfasts|meal|meals|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/;

const SHOPPING_NOUN = /\b(shopping list|grocery list|groceries|shop for)\b/;

const SHOPPING_ACTION =
  /\b(prepare|make|build|create|refresh|regenerate|generate|update|change|add|remove|plan|fill|do)\b/;

const REMOVE_ACTION = /\b(remove|delete|clear|drop|empty)\b/;

function normalizedTitle(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeMessage(value: string): string {
  return typeof value === 'string'
    ? value.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
}

function daysFor(text: string): Set<ShisoKitchenDay> {
  const found = new Set<ShisoKitchenDay>();
  for (const day of DAYS) {
    if (new RegExp(`\\b${day.toLowerCase()}\\b`, 'i').test(text)) found.add(day);
  }
  if (/\bweekend\b/i.test(text)) {
    found.add('Saturday');
    found.add('Sunday');
  }
  if (/\bweekdays?\b/i.test(text)) {
    for (const day of DAYS.slice(0, 5)) found.add(day);
  }
  if (found.size === 0) for (const day of DAYS) found.add(day);
  return found;
}

function mealsFor(text: string): Set<ShisoKitchenMeal> {
  const found = new Set<ShisoKitchenMeal>();
  for (const meal of MEALS) {
    if (new RegExp(`\\b${meal}(?:s)?\\b`, 'i').test(text)) found.add(meal);
  }
  if (/\bdinners?\b/i.test(text)) found.add('dinner');
  if (/\blunches?\b/i.test(text)) found.add('lunch');
  if (/\bbreakfasts?\b/i.test(text)) found.add('breakfast');
  if (found.size === 0) {
    if (/\b(meal plan|menu|week|weekly|all meals|meals)\b/i.test(text)) {
      for (const meal of MEALS) found.add(meal);
    } else {
      found.add('dinner');
    }
  }
  return found;
}

function cookingTargets(
  text: string,
  context: ShisoKitchenContextOutcome,
  selectedRecipeTitle?: string | null,
): { anyRecipe: boolean; recipeIds: Set<string>; recipeTitles: Set<string> } {
  const recipeIds = new Set<string>();
  const recipeTitles = new Set<string>();
  const matches = context.recipes
    .filter((recipe) => recipe.title.trim() && text.includes(normalizedTitle(recipe.title)))
    .sort((a, b) => b.title.length - a.title.length);
  const chosen: typeof matches = [];
  for (const match of matches) {
    const title = normalizedTitle(match.title);
    if (chosen.some((entry) => normalizedTitle(entry.title).includes(title))) continue;
    chosen.push(match);
  }
  for (const recipe of chosen) {
    recipeIds.add(recipe.id);
    recipeTitles.add(normalizedTitle(recipe.title));
  }
  if (recipeIds.size === 0 && /\b(this|it|current|open)\b/i.test(text)) {
    const target = context.cooking
      ? { id: context.cooking.recipe_id, title: context.cooking.recipe_title }
      : selectedRecipeTitle
        ? { id: '', title: selectedRecipeTitle }
        : null;
    if (target) {
      const matching = context.recipes.filter((recipe) => normalizedTitle(recipe.title) === normalizedTitle(target.title));
      if (matching.length > 0) {
        for (const recipe of matching) {
          recipeIds.add(recipe.id);
          recipeTitles.add(normalizedTitle(recipe.title));
        }
      } else if (target.id) {
        recipeIds.add(target.id);
        recipeTitles.add(normalizedTitle(target.title));
      }
    }
  }
  return { anyRecipe: recipeIds.size === 0, recipeIds, recipeTitles };
}

function timerControlIds(text: string, context: ShisoKitchenContextOutcome): Set<string> {
  const ids = new Set<string>();
  if (/\b(?:all|every)\s+(?:the\s+|my\s+)?timers\b/i.test(text)) {
    for (const timer of context.timers) ids.add(timer.id);
    return ids;
  }
  const match = text.match(
    /\b(?:cancel|stop|pause|resume|clear|kill|remove)\s+(?:the\s+|my\s+|that\s+)?([a-z0-9][a-z0-9 '\-]{0,60}?)\s+timer\b/i,
  );
  const token = match?.[1]?.trim().toLowerCase();
  if (token && token !== 'a' && token !== 'the') {
    for (const timer of context.timers) {
      if (
        timer.label.toLowerCase().includes(token)
        || timer.recipe_title.toLowerCase().includes(token)
      ) {
        ids.add(timer.id);
      }
    }
  }
  if (ids.size === 0 && context.timers.length === 1) ids.add(context.timers[0]!.id);
  return ids;
}

/**
 * Derives ONE turn's kitchen mutation authority from the raw user message and
 * live state. Returns null when the message does not authorize a material
 * kitchen write. No model output participates.
 */
export function createShisoKitchenAuthorization(
  message: string,
  context: ShisoKitchenContextOutcome,
  options: ShisoKitchenAuthorizationOptions = {},
): ShisoKitchenAuthorization | null {
  const text = normalizeMessage(message);
  if (!text) return null;
  if (text.length > 1200) return null;
  if (INJECTION_SHAPE.test(text)) return null;
  if (ADVICE_ONLY.test(text)) return null;

  const polite = POLITE_REQUEST.test(text);
  const question = /\?/.test(text) || QUESTION_START.test(text);
  const request = polite || IMPERATIVE_START.test(text) || REQUEST_PHRASE.test(text);
  if (question && !polite) return null;
  if (!request) return null;
  if (INFORMATION_REQUEST.test(text) && !polite && !IMPERATIVE_START.test(text)) return null;

  const lower = text.toLowerCase();
  const plan = PLAN_ACTION.test(lower) && PLAN_NOUN.test(lower);
  const shopping = SHOPPING_NOUN.test(lower) && SHOPPING_ACTION.test(lower);
  const cooking = /\b(cook|cooking mode|start cooking|open cooking|help me cook|make .{0,30} now)\b/.test(lower);
  const timerControl = /\b(cancel|stop|pause|resume|clear|kill|remove)\b.{0,60}\btimer\b|\btimer\b.{0,50}\b(cancel|stop|pause|resume|clear|remove)\b/.test(lower);
  const timerStart = !timerControl && (
    /\b(start|set|begin|put on|add)\b.{0,60}\btimer\b/.test(lower)
    || /\btimer\b.{0,30}\b(for|on)\b/.test(lower)
    || cooking
  );

  const allowRemove = plan && REMOVE_ACTION.test(lower)
    && /\b(meal|dinner|lunch|breakfast|plan|week|day|slot)\b/.test(lower);

  if (!plan && !shopping && !cooking && !timerStart && !timerControl) return null;

  return Object.freeze({
    reason: [
      plan ? 'plan' : '',
      shopping ? 'shopping' : '',
      cooking ? 'cooking' : '',
      timerStart ? 'timer_start' : '',
      timerControl ? 'timer_control' : '',
    ].filter(Boolean).join('+'),
    ...(plan
      ? {
          plan: Object.freeze({
            days: daysFor(lower),
            meals: mealsFor(lower),
            allowRemove,
          }),
        }
      : {}),
    ...(shopping
      ? {
          shopping: Object.freeze({
            allowExtras: /\b(add|also|extra|pick up|buy|include|throw in)\b/.test(lower),
            allowAlreadyHave: /\b(already have|i have|we have|on hand|in my pantry|in the fridge|i've got)\b/.test(lower),
          }),
        }
      : {}),
    ...(cooking
      ? {
          cooking: Object.freeze({
            ...cookingTargets(lower, context, options.selectedRecipeTitle ?? null),
          }),
        }
      : {}),
    ...(timerStart || timerControl
      ? {
          timers: Object.freeze({
            start: timerStart,
            controlIds: timerControl ? timerControlIds(lower, context) : new Set<string>(),
          }),
        }
      : {}),
  });
}

function kitchenDay(value: string): ShisoKitchenDay | null {
  return KITCHEN_DAY_INDEX.get(value.trim().toLowerCase()) ?? null;
}

/** Returns a truthful refusal message, or null when the batch is in scope. */
export function mealPlanAuthorizationError(
  authorization: ShisoKitchenAuthorization | null | undefined,
  edits: readonly ShisoMealPlanEditArgs[],
): string | null {
  if (!authorization?.plan) {
    return 'The current request does not authorize changing the meal plan. No change was made. Ask the user for the exact plan change first.';
  }
  for (const edit of edits) {
    const day = kitchenDay(edit.day);
    if (!day || !authorization.plan.days.has(day) || !authorization.plan.meals.has(edit.meal)) {
      return 'The current request does not authorize that day or meal. No change was made. Ask the user to name the exact slot.';
    }
    if (edit.remove === true && !authorization.plan.allowRemove) {
      return 'The current request does not authorize removing a planned meal. No change was made. Ask the user to confirm the removal first.';
    }
  }
  return null;
}

export function shoppingAuthorizationError(
  authorization: ShisoKitchenAuthorization | null | undefined,
  alreadyHave: readonly string[] | undefined,
  extraItems: readonly ShisoShoppingExtraItem[] | undefined,
): string | null {
  if (!authorization?.shopping) {
    return 'The current request does not authorize changing the shopping list. No change was made. Ask the user to prepare or refresh the list first.';
  }
  if ((alreadyHave?.length ?? 0) > 0 && !authorization.shopping.allowAlreadyHave) {
    return 'The current request did not state ingredients the user already has. No change was made.';
  }
  if ((extraItems?.length ?? 0) > 0 && !authorization.shopping.allowExtras) {
    return 'The current request did not authorize adding extra shopping items. No change was made.';
  }
  return null;
}

export function cookingAuthorizationError(
  authorization: ShisoKitchenAuthorization | null | undefined,
  args: { readonly recipeId?: string; readonly recipeTitle?: string },
): string | null {
  if (!authorization?.cooking) {
    return 'The current request does not authorize opening Cooking Mode. No recipe was opened. Ask the user to cook first.';
  }
  if (authorization.cooking.anyRecipe) return null;
  const idMatch = typeof args.recipeId === 'string' && authorization.cooking.recipeIds.has(args.recipeId);
  const titleMatch = typeof args.recipeTitle === 'string'
    && authorization.cooking.recipeTitles.has(normalizedTitle(args.recipeTitle));
  if (!idMatch && !titleMatch) {
    return 'The current request names a different recipe. No recipe was opened. Ask the user to confirm the recipe first.';
  }
  return null;
}

export function timerAuthorizationError(
  authorization: ShisoKitchenAuthorization | null | undefined,
  args: {
    readonly action: 'list' | 'start' | 'pause' | 'resume' | 'cancel';
    readonly recipeTitle?: string;
    readonly timerId?: string;
  },
): string | null {
  if (args.action === 'list') return null;
  if (args.action === 'start') {
    if (!authorization?.timers?.start) {
      return 'The current request does not authorize starting a timer. No timer was started.';
    }
    if (args.recipeTitle && authorization.cooking && !authorization.cooking.anyRecipe) {
      if (!authorization.cooking.recipeTitles.has(normalizedTitle(args.recipeTitle))) {
        return 'The current request did not authorize a timer for that recipe. No timer was started.';
      }
    }
    return null;
  }
  if (!authorization?.timers || authorization.timers.controlIds.size === 0) {
    return 'The current request does not authorize changing that timer. No timer was changed. Ask the user to name the timer.';
  }
  if (typeof args.timerId !== 'string' || !authorization.timers.controlIds.has(args.timerId)) {
    return 'The current request does not authorize changing that timer. No timer was changed.';
  }
  return null;
}

/** Test/diagnostic helper: build a deliberately broad grant for a caller that
 * already owns authority outside the conversation boundary. Never used by the
 * conversation runner. */
export function unrestrictedKitchenAuthorization(): ShisoKitchenAuthorization {
  return Object.freeze({
    reason: 'test_or_application_owned',
    plan: Object.freeze({
      days: new Set(DAYS),
      meals: new Set(MEALS),
      allowRemove: true,
    }),
    shopping: Object.freeze({ allowExtras: true, allowAlreadyHave: true }),
    cooking: Object.freeze({ anyRecipe: true, recipeIds: new Set<string>(), recipeTitles: new Set<string>() }),
    timers: Object.freeze({ start: true, controlIds: new Set<string>() }),
  });
}
