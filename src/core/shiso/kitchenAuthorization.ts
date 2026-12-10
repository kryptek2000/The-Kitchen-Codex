/**
 * ACI-05-F2-R1. Application-owned kitchen mutation authority.
 *
 * The model decides WHEN a kitchen action is useful. A structurally valid tool
 * request is NOT an authorization. This module derives ONE turn's authority from
 * the raw user-authored objective and live kitchen state before the model runs.
 *
 * The model never sees, supplies or broadens this grant. Research findings,
 * recipe text, tool observations and assistant messages cannot grant authority.
 * The contract distinguishes:
 *   - exact operation (set vs remove, pause vs cancel, refresh vs add),
 *   - exact target (slot tuple, recipe ID, timer ID, extra item),
 *   - explicit user constraints (recipe selection, servings, exclusions),
 *   - delegated culinary choices (which recipe for a generic plan),
 *   - the active turn/session (the grant is local and re-derived per turn).
 *
 * It is intentionally an authority matcher, not a command router: it never
 * chooses the culinary answer. False negatives cost one scoped question; false
 * positives mutate user data.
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
const DAY_BY_LOWER = new Map(DAYS.map((day) => [day.toLowerCase(), day]));

const WILDCARD = '*';

export interface ShisoKitchenPlanSlotScope {
  readonly allowSet: boolean;
  readonly allowRemove: boolean;
  /** When present, a set must use one of these exact canonical recipe IDs. */
  readonly recipeIds?: ReadonlySet<string>;
  /** Title fallback only for legacy/title-only model targets. */
  readonly recipeTitles?: ReadonlySet<string>;
}

export interface ShisoKitchenAuthorization {
  /** Bounded diagnostics; never model-facing authority. */
  readonly reason: string;
  readonly plan?: {
    readonly slots: ReadonlyMap<string, ShisoKitchenPlanSlotScope>;
    /** Explicit user serving constraint, when stated. */
    readonly servings?: number;
  } | undefined;
  readonly shopping?: {
    readonly extras: ReadonlySet<string>;
    readonly alreadyHave: ReadonlySet<string>;
  } | undefined;
  readonly cooking?: {
    readonly anyRecipe: boolean;
    readonly recipeIds: ReadonlySet<string>;
    readonly recipeTitles: ReadonlySet<string>;
    readonly servings?: number;
  } | undefined;
  readonly timers?: {
    readonly start: boolean;
    readonly pause: ReadonlySet<string>;
    readonly resume: ReadonlySet<string>;
    readonly cancel: ReadonlySet<string>;
  } | undefined;
}

export interface ShisoKitchenAuthorizationOptions {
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

const PLAN_SET_ACTION =
  /\b(plan|schedule|build|create|make|prepare|update|change|swap|replace|remove|delete|clear|drop|empty|add|set)\b/;
const PLAN_REMOVE_ACTION = /\b(remove|delete|clear|drop|empty)\b/;
const PLAN_NOUN =
  /\b(meal plan|meal-plan|menu|dinner|dinners|lunch|lunches|breakfast|breakfasts|meal|meals|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/;

const SHOPPING_NOUN = /\b(shopping list|grocery list|groceries|shop for)\b/;
const SHOPPING_ACTION =
  /\b(prepare|make|build|create|refresh|regenerate|generate|update|change|add|remove|plan|fill|do)\b/;

function normalizeMessage(value: string): string {
  return typeof value === 'string'
    ? value.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
}

function normalizedTitle(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function slotKey(day: ShisoKitchenDay, meal: ShisoKitchenMeal): string {
  return `${day}|${meal}`;
}

function isNegated(text: string, action: string): boolean {
  return new RegExp(`\\b(?:do\\s+not|don't|never|without|not)\\b[^.!?]{0,60}\\b${action}\\b`, 'i').test(text);
}

function dayMealPairs(text: string): Array<{ day: ShisoKitchenDay; meal: ShisoKitchenMeal }> {
  const pairs: Array<{ day: ShisoKitchenDay; meal: ShisoKitchenMeal }> = [];
  const seen = new Set<string>();
  const day = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday)';
  const meal = '(breakfast|lunch|dinner)';
  const patterns = [
    new RegExp(`\\b${day}(?:'s)?\\s+${meal}\\b`, 'gi'),
    new RegExp(`\\b${meal}\\s+(?:for\\s+|on\\s+)?${day}\\b`, 'gi'),
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const first = (match[1] ?? '').toLowerCase();
      const second = (match[2] ?? '').toLowerCase();
      const dayValue = DAY_BY_LOWER.get(first) ?? DAY_BY_LOWER.get(second);
      const mealValue = (MEALS.includes(first as ShisoKitchenMeal) ? first : second) as ShisoKitchenMeal;
      if (!dayValue || !MEALS.includes(mealValue)) continue;
      const key = slotKey(dayValue, mealValue);
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ day: dayValue, meal: mealValue });
    }
  }
  return pairs;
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

function matchedRecipes(text: string, context: ShisoKitchenContextOutcome): Array<{ id: string; title: string }> {
  const matches = context.recipes
    .filter((recipe) => recipe.title.trim() && text.includes(normalizedTitle(recipe.title)))
    .sort((a, b) => b.title.length - a.title.length);
  const chosen: typeof matches = [];
  for (const match of matches) {
    const title = normalizedTitle(match.title);
    if (chosen.some((entry) => normalizedTitle(entry.title).includes(title))) continue;
    chosen.push(match);
  }
  return chosen;
}

function cookingTargets(
  text: string,
  context: ShisoKitchenContextOutcome,
  selectedRecipeTitle?: string | null,
): { anyRecipe: boolean; recipeIds: Set<string>; recipeTitles: Set<string> } {
  const recipeIds = new Set<string>();
  const recipeTitles = new Set<string>();
  for (const recipe of matchedRecipes(text, context)) {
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

function normalizeShoppingTerm(value: string): string {
  return value
    .toLowerCase()
    .replace(/^[\s\d.,/½¼¾]+/, '')
    .replace(/^(cups?|tbsp|tablespoons?|tsp|teaspoons?|grams?|g|kg|lb|lbs|ounces?|oz|milliliters?|ml|liters?|l|cloves?|cans?|jars?|bunch(?:es)?|heads?|slices?|pieces?)\s+/, '')
    .replace(/^of\s+/, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function termMatches(term: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.has(WILDCARD)) return true;
  const normalized = normalizeShoppingTerm(term);
  return normalized.length > 0 && allowed.has(normalized);
}

function extractListAfter(text: string, anchor: RegExp): string[] {
  const match = anchor.exec(text);
  if (!match) return [];
  const before = text.slice(0, match.index);
  if (/\b(?:do\s+not|don't|never|without)\b[^.!?]{0,20}$/i.test(before)) return [];
  const tail = text.slice(match.index + match[0].length);
  const stop = tail.search(/[.!?]/);
  const phrase = (stop >= 0 ? tail.slice(0, stop) : tail)
    .replace(/\b(?:to|on|in)\s+(?:my|the)\s+(?:shopping|grocery)\s+list\b/gi, '')
    .replace(/\bfrom\s+(?:my|the)\s+(?:shopping|grocery)\s+list\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!phrase) return [];
  const negative = phrase.search(/\b(?:but\s+not|except(?:ing)?|excluding|not)\b/i);
  const positivePhrase = negative >= 0 ? phrase.slice(0, negative) : phrase;
  return positivePhrase
    .split(/\s*(?:,|;|&|\band\b|\bplus\b|\balso\b)\s*/i)
    .map((entry) => normalizeShoppingTerm(entry))
    .filter((entry) => entry.length > 0 && !['the', 'a', 'an', 'some'].includes(entry));
}

function extractShoppingExtras(text: string): Set<string> {
  return new Set(extractListAfter(text, /\b(?:add|also\s+add|include|pick\s+up|buy|throw\s+in)\b/i));
}

function extractAlreadyHave(text: string): Set<string> {
  return new Set(extractListAfter(text, /\b(?:already\s+have|i\s+have|we\s+have|on\s+hand|in\s+my\s+pantry|in\s+the\s+fridge|i've\s+got)\b/i));
}

function timerTargetIds(
  text: string,
  context: ShisoKitchenContextOutcome,
  action: 'pause' | 'resume' | 'cancel',
): Set<string> {
  const ids = new Set<string>();
  const verbs = action === 'cancel' ? '(?:cancel|stop|clear|kill)' : action;
  const withTarget = new RegExp(
    `\\b${verbs}\\b\\s+(?:the\\s+|my\\s+|that\\s+)?([a-z0-9][a-z0-9 '\\-]{0,60}?)\\s+timer\\b`,
    'i',
  );
  const generic = new RegExp(`\\b${verbs}\\b\\s+(?:the\\s+|my\\s+|that\\s+)?timer\\b`, 'i');
  const match = text.match(withTarget);
  if (match) {
    const token = match[1]!.trim().toLowerCase();
    if (token === 'all' || token === 'every') {
      for (const timer of context.timers) ids.add(timer.id);
      return ids;
    }
    for (const timer of context.timers) {
      if (
        timer.label.toLowerCase().includes(token)
        || timer.recipe_title.toLowerCase().includes(token)
      ) {
        ids.add(timer.id);
      }
    }
    return ids;
  }
  if (generic.test(text) && context.timers.length === 1) ids.add(context.timers[0]!.id);
  return ids;
}

function planSlots(
  text: string,
  pairs: Array<{ day: ShisoKitchenDay; meal: ShisoKitchenMeal }>,
): Array<{ day: ShisoKitchenDay; meal: ShisoKitchenMeal }> {
  if (pairs.length > 0) return pairs;
  const days = daysFor(text);
  const meals = mealsFor(text);
  const slots: Array<{ day: ShisoKitchenDay; meal: ShisoKitchenMeal }> = [];
  for (const day of days) for (const meal of meals) slots.push({ day, meal });
  return slots;
}

function explicitServings(text: string): number | undefined {
  const words: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12,
  };
  const numeric = text.match(/\b(?:for|serves|servings? of)\s+(\d{1,3})(?!\s+(?:dinners?|meals?|breakfasts?|lunches?))\s*(?:people|persons?|servings?|portions?)?\b/i);
  if (numeric) {
    const value = Number(numeric[1]);
    if (Number.isInteger(value) && value >= 1 && value <= 100) return value;
  }
  const word = text.match(/\b(?:for|serves)\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?!\s+(?:dinners?|meals?|breakfasts?|lunches?))\s*(?:people|persons?|servings?|portions?)?\b/i);
  if (word) return words[word[1]!.toLowerCase()];
  const trailing = text.match(/\b(\d{1,3})\s*(?:servings?|portions?)\b/i);
  if (trailing) {
    const value = Number(trailing[1]);
    if (Number.isInteger(value) && value >= 1 && value <= 100) return value;
  }
  return undefined;
}

/**
 * Derives ONE turn's kitchen mutation authority from the raw user objective and
 * live state. No model output participates.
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

  const lower = text.toLowerCase();
  const polite = POLITE_REQUEST.test(text);
  const question = /\?/.test(text) || QUESTION_START.test(text);
  const request = polite || IMPERATIVE_START.test(text) || REQUEST_PHRASE.test(text);
  if (question && !polite) return null;
  if (!request) return null;
  if (INFORMATION_REQUEST.test(text) && !polite && !IMPERATIVE_START.test(text)) return null;

  const planIntent = (PLAN_SET_ACTION.test(lower) || PLAN_REMOVE_ACTION.test(lower)) && PLAN_NOUN.test(lower);
  const shopping = SHOPPING_NOUN.test(lower) && SHOPPING_ACTION.test(lower);
  const cooking = /\b(cook|cooking mode|start cooking|open cooking|help me cook|make .{0,30} now)\b/.test(lower)
    && !isNegated(lower, 'cook');
  const timerActions = (['pause', 'resume', 'cancel'] as const)
    .filter((action) => {
      const verbs = action === 'cancel' ? '(?:cancel|stop|clear|kill)' : action;
      return new RegExp(`\\b${verbs}\\b`, 'i').test(lower) && !isNegated(lower, verbs);
    });
  const timerStart = /\b(start|set|begin|put on|add)\b.{0,60}\btimer\b/.test(lower)
    || /\btimer\b.{0,30}\b(for|on)\b/.test(lower);
  const timerStartPermitted = timerStart && !isNegated(lower, '(?:start|set|begin)');

  // Explicit recipe targets constrain plan SET operations. An explicit target
  // that is not a saved recipe must not silently become another recipe.
  const targetRecipes = matchedRecipes(lower, context);
  const unresolvedExplicitTarget = (() => {
    if (!/\b(swap|replace|change|set)\b/i.test(lower)) return false;
    const phrase = lower.match(/\b(?:to|with)\s+([a-z0-9][a-z0-9 '&-]{1,50})/i)?.[1]?.trim() ?? '';
    if (!phrase) return false;
    if (/\b(?:servings?|people|persons?|week|dinner|lunch|breakfast|recipe|recipes|plan)\b/i.test(phrase)) return false;
    if (targetRecipes.length > 0) return false;
    return /^[a-z][a-z '&-]{1,50}$/i.test(phrase);
  })();

  const requestedServings = explicitServings(lower);
  const planSlotsAuthorized = planIntent ? planSlots(lower, dayMealPairs(lower)) : [];
  const removeIntent = planIntent && PLAN_REMOVE_ACTION.test(lower) && !isNegated(lower, '(?:remove|delete|clear|drop|empty)');
  const planSetNegated = isNegated(lower, '(?:plan|schedule|swap|replace|change|set|add|update|make|prepare)');
  const setIntent = (planIntent && !removeIntent
    || planIntent && /\b(plan|schedule|swap|replace|change|set|add|update|make|prepare)\b/.test(lower))
    && !planSetNegated;
  if (!planIntent && !shopping && !cooking && !timerStartPermitted && timerActions.length === 0) return null;

  const slots = new Map<string, ShisoKitchenPlanSlotScope>();
  if (planIntent) {
    const setAllowed = setIntent;
    const clauses = lower.split(/\b(?:and|then)\b|[,;]/).map((clause) => clause.trim()).filter(Boolean);
    for (const { day, meal } of planSlotsAuthorized) {
      const key = slotKey(day, meal);
      if (slots.has(key)) continue;
      const dayLower = day.toLowerCase();
      const clause = clauses.find((entry) => entry.includes(dayLower) && entry.includes(meal))
        ?? clauses.find((entry) => entry.includes(dayLower));
      const clauseRecipes = clause ? matchedRecipes(clause, context) : [];
      const restricted = clauseRecipes.length > 0 ? clauseRecipes : targetRecipes;
      const restrictSet = setAllowed && (restricted.length > 0 || unresolvedExplicitTarget);
      const scopedIds = new Set(restricted.map((recipe) => recipe.id));
      const scopedTitles = new Set(restricted.map((recipe) => normalizedTitle(recipe.title)));
      const clauseRemoveVerb = clause !== undefined && PLAN_REMOVE_ACTION.test(clause);
      const clauseSetVerb = clause !== undefined && /\b(plan|schedule|swap|replace|change|set|add|update|make|prepare)\b/.test(clause);
      const clauseHasOperation = clauseRemoveVerb || clauseSetVerb;
      const clauseRemove = clauseRemoveVerb
        ? !isNegated(clause!, '(?:remove|delete|clear|drop|empty)')
        : clauseHasOperation ? false : removeIntent;
      const clauseSet = clauseSetVerb
        ? !isNegated(clause!, '(?:plan|swap|replace|change|set|add|update)')
        : clauseHasOperation ? false : setIntent;
      const allowRemove = clauseRemove;
      const allowSet = clauseSet;
      slots.set(key, Object.freeze({
        allowSet,
        allowRemove,
        ...(restrictSet && allowSet
          ? {
              recipeIds: scopedIds,
              recipeTitles: scopedTitles,
            }
          : {}),
      }));
    }
  }

  const shoppingGrant = shopping
    ? Object.freeze({
        extras: extractShoppingExtras(lower),
        alreadyHave: extractAlreadyHave(lower),
      })
    : undefined;

  const cookingGrant = cooking
    ? Object.freeze({
        ...cookingTargets(lower, context, options.selectedRecipeTitle ?? null),
        ...(requestedServings !== undefined ? { servings: requestedServings } : {}),
      })
    : undefined;

  const timerGrant = (timerStartPermitted || timerActions.length > 0)
    ? Object.freeze({
        start: timerStartPermitted,
        pause: timerTargetIds(lower, context, 'pause'),
        resume: timerTargetIds(lower, context, 'resume'),
        cancel: timerTargetIds(lower, context, 'cancel'),
      })
    : undefined;

  return Object.freeze({
    reason: [
      planIntent ? 'plan' : '',
      shopping ? 'shopping' : '',
      cooking ? 'cooking' : '',
      timerStartPermitted ? 'timer_start' : '',
      ...timerActions,
    ].filter(Boolean).join('+'),
    ...(planIntent ? { plan: Object.freeze({ slots, ...(requestedServings !== undefined ? { servings: requestedServings } : {}) }) } : {}),
    ...(shoppingGrant ? { shopping: shoppingGrant } : {}),
    ...(cookingGrant ? { cooking: cookingGrant } : {}),
    ...(timerGrant ? { timers: timerGrant } : {}),
  });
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
    const day = DAY_BY_LOWER.get(edit.day.trim().toLowerCase());
    const scope = day ? authorization.plan.slots.get(slotKey(day, edit.meal)) : undefined;
    if (!scope) {
      return 'The current request does not authorize that exact day and meal. No change was made. Ask the user to name the exact slot.';
    }
    if (edit.remove === true) {
      if (!scope.allowRemove) {
        return 'The current request does not authorize removing that planned meal. No change was made.';
      }
      continue;
    }
    if (!scope.allowSet) {
      return 'The current request only authorizes removing that planned meal, not replacing it. No change was made.';
    }
    if (authorization.plan.servings !== undefined && edit.servings !== authorization.plan.servings) {
      return 'The current request specified a different serving count. No change was made.';
    }
    if (scope.recipeIds !== undefined && scope.recipeTitles !== undefined) {
      const idMatch = typeof edit.recipe_id === 'string' && scope.recipeIds.has(edit.recipe_id);
      const titleMatch = typeof edit.recipe_title === 'string'
        && scope.recipeTitles.has(normalizedTitle(edit.recipe_title));
      if (edit.recipe_id !== undefined && !idMatch) {
        return 'The current request names a different recipe. No change was made.';
      }
      if (edit.recipe_id === undefined && !titleMatch) {
        return 'The current request names a different recipe. No change was made.';
      }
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
  for (const item of extraItems ?? []) {
    if (!termMatches(item.text, authorization.shopping.extras)) {
      return 'The current request did not authorize that extra shopping item. No change was made.';
    }
  }
  for (const term of alreadyHave ?? []) {
    if (!termMatches(term, authorization.shopping.alreadyHave)) {
      return 'The current request did not state that ingredient as already available. No change was made.';
    }
  }
  return null;
}

export function cookingAuthorizationError(
  authorization: ShisoKitchenAuthorization | null | undefined,
  args: { readonly recipeId?: string; readonly recipeTitle?: string; readonly servings?: number },
): string | null {
  if (!authorization?.cooking) {
    return 'The current request does not authorize opening Cooking Mode. No recipe was opened. Ask the user to cook first.';
  }
  if (authorization.cooking.servings !== undefined && args.servings !== authorization.cooking.servings) {
    return 'The current request specified a different serving count. No recipe was opened.';
  }
  if (authorization.cooking.anyRecipe) return null;
  if (typeof args.recipeId === 'string') {
    // Explicit canonical ID is authoritative. A conflicting title can never
    // override it.
    if (!authorization.cooking.recipeIds.has(args.recipeId)) {
      return 'The current request names a different recipe. No recipe was opened.';
    }
    return null;
  }
  if (typeof args.recipeTitle === 'string' && authorization.cooking.recipeTitles.has(normalizedTitle(args.recipeTitle))) {
    return null;
  }
  return 'The current request does not name the authorized recipe. No recipe was opened.';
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
  const ids = authorization?.timers?.[args.action];
  if (!ids || ids.size === 0 || typeof args.timerId !== 'string' || !ids.has(args.timerId)) {
    return 'The current request does not authorize that timer action. No timer was changed.';
  }
  return null;
}

/** Test/diagnostic helper only; never used by the conversation boundary. */
export function unrestrictedKitchenAuthorization(): ShisoKitchenAuthorization {
  const slots = new Map<string, ShisoKitchenPlanSlotScope>();
  for (const day of DAYS) {
    for (const meal of MEALS) {
      slots.set(slotKey(day, meal), Object.freeze({ allowSet: true, allowRemove: true }));
    }
  }
  return Object.freeze({
    reason: 'test_or_application_owned',
    plan: Object.freeze({ slots }),
    shopping: Object.freeze({ extras: new Set([WILDCARD]), alreadyHave: new Set([WILDCARD]) }),
    cooking: Object.freeze({ anyRecipe: true, recipeIds: new Set<string>(), recipeTitles: new Set<string>() }),
    timers: Object.freeze({
      start: true,
      pause: new Set([WILDCARD]),
      resume: new Set([WILDCARD]),
      cancel: new Set([WILDCARD]),
    }),
  });
}
