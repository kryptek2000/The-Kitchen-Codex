/**
 * The Kitchen Codex — ACI-05 deterministic kitchen coordination core.
 *
 * PURE and application-owned. It reads the existing Meal Plan and Shopping List
 * shapes, resolves exact recipes, applies planner slot edits, and derives an
 * aggregated shopping list. It never calls a model, invents pantry inventory,
 * writes the Vault or creates a second planning/shopping subsystem.
 *
 * The application shell owns live state, persistence, Cooking Mode and timers.
 */

import type {
  ActiveTimer,
  MealPlanDay,
  MealPlanSlot,
  ObsidianRecipe,
  ShoppingCategoryGroup,
} from '../../types';
import { normalizeMealPlanDays } from '../mealPlan';
import { parseIngredientLine } from '../../utils/markdownParser';
import { normalizeIngredientMeasurement } from '../../utils/measurements';
import { SHISO_LIMITS } from './protocol';
import type {
  ShisoKitchenDay,
  ShisoKitchenMeal,
  ShisoKitchenSlotView,
  ShisoMealPlanEditArgs,
} from './protocol';

const KITCHEN_DAYS: readonly ShisoKitchenDay[] = [
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
];
const KITCHEN_MEALS: readonly ShisoKitchenMeal[] = ['breakfast', 'lunch', 'dinner'];
const GENERATED_CATEGORY_PREFIX = 'Planned Meals · ';
const GENERATED_SOURCE = 'SHISO meal plan';

export { GENERATED_CATEGORY_PREFIX, GENERATED_SOURCE };

function hashText(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function normalizedText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Conservative kitchen singularization used only for aggregation keys. */
function singularIngredient(value: string): string {
  const text = normalizedText(value);
  if (text.length <= 3) return text;
  if (text.endsWith('ies')) return `${text.slice(0, -3)}y`;
  if (text.endsWith('oes')) return `${text.slice(0, -2)}`;
  if (text.endsWith('ses') || text.endsWith('xes') || text.endsWith('ches') || text.endsWith('shes')) {
    return text.slice(0, -2);
  }
  if (text.endsWith('s') && !text.endsWith('ss')) return text.slice(0, -1);
  return text;
}

function normalizeRecipeTitle(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function formatAmount(value: number): string {
  const rounded = round2(value);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function formatMass(grams: number): string {
  if (grams >= 1000) return `${formatAmount(grams / 1000)} kg`;
  return `${formatAmount(grams)} g`;
}

function formatVolume(milliliters: number): string {
  if (milliliters >= 1000) return `${formatAmount(milliliters / 1000)} l`;
  if (milliliters >= 236.5882365) {
    const cups = round2(milliliters / 236.5882365);
    return `${formatAmount(cups)} ${cups <= 1 ? 'cup' : 'cups'}`;
  }
  if (milliliters >= 14.78676478125) {
    const tablespoons = round2(milliliters / 14.78676478125);
    return `${formatAmount(tablespoons)} tbsp`;
  }
  const teaspoons = round2(milliliters / 4.92892159375);
  return `${formatAmount(teaspoons)} tsp`;
}

/**
 * The food name without its trailing preparation clause. Shopping lines such as
 * "2 large eggs, lightly beaten" must pluralize "eggs", never "beaten".
 */
function foodHead(name: string): string {
  const trimmed = name.trim();
  const comma = trimmed.indexOf(',');
  return comma < 0 ? trimmed : trimmed.slice(0, comma).trim();
}

function pluralizeFoodName(name: string, amount: number): string {
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  const comma = trimmed.indexOf(',');
  const head = comma < 0 ? trimmed : trimmed.slice(0, comma).trim();
  const preparation = comma < 0 ? '' : trimmed.slice(comma);
  // "bunches of kale" already names a plural unit; do not append an "s" to the
  // food after "of".
  if (/\bof\b/i.test(head)) return `${head}${preparation}`;
  const pluralized = (() => {
    if (amount > 1) {
      if (head.endsWith('s')) return head;
      if (/[^aeiou]y$/i.test(head)) return `${head.slice(0, -1)}ies`;
      if (head.endsWith('o')) return `${head}es`;
      return `${head}s`;
    }
    if (head.endsWith('ies')) return `${head.slice(0, -3)}y`;
    if (head.endsWith('oes')) return head.slice(0, -2);
    if (head.endsWith('s') && !head.endsWith('ss')) return head.slice(0, -1);
    return head;
  })();
  return `${pluralized}${preparation}`;
}

function formatCountUnit(unit: string, amount: number): string {
  if (!unit) return '';
  return amount <= 1 ? singularIngredient(unit) : `${singularIngredient(unit)}s`;
}

const INGREDIENT_CATEGORY_RULES: ReadonlyArray<{ category: string; pattern: RegExp }> = [
  {
    category: 'Meat & Seafood',
    pattern: /\b(?:chicken|beef|pork|lamb|turkey|duck|bacon|sausage|ham|fish|salmon|tuna|cod|shrimp|prawn|scallop|clam|mussel|oyster|squid|anchov|sardine|tofu|tempeh)\b/i,
  },
  {
    category: 'Dairy & Eggs',
    pattern: /\b(?:milk|cream|butter|cheese|yogurt|yoghurt|egg|eggs|parmesan|mozzarella|feta|ricotta|mascarpone|cr[eè]me)\b/i,
  },
  {
    category: 'Produce & Fresh Herbs',
    pattern: /\b(?:onion|garlic|ginger|carrot|potato|tomato|pepper|cabbage|spinach|kale|lettuce|herb|basil|cilantro|coriander|parsley|mint|thyme|rosemary|sage|dill|scallion|shallot|leek|celery|cucumber|zucchini|courgette|eggplant|aubergine|mushroom|lemon|lime|orange|apple|pear|berry|bean|peas?|corn|broccoli|cauliflower|squash|pumpkin|avocado|chilli|chili)\b/i,
  },
  {
    category: 'Spices & Baking',
    pattern: /\b(?:salt|pepper|paprika|cumin|coriander seed|turmeric|curry|chilli powder|chili powder|cinnamon|nutmeg|clove|cardamom|star anise|bay leaf|oregano|saffron|vanilla|baking powder|baking soda|yeast|flour|cocoa|chocolate|sugar|honey|syrup)\b/i,
  },
  {
    category: 'Pantry & Grains',
    pattern: /\b(?:rice|pasta|noodle|lentil|chickpea|bean|stock|broth|sauce|oil|vinegar|soy|miso|tahini|nut|seed|oat|barley|quinoa|couscous|bread|tortilla|can|canned|tomato paste|paste|coconut milk)\b/i,
  },
];

export function categorizeShoppingIngredient(name: string): string {
  // Categorize the FOOD, not its preparation clause, and use the singular form
  // so "English cucumbers" matches the cucumber rule.
  const food = singularIngredient(foodHead(name));
  // "Salt and black pepper" is a seasoning line even though the broad Produce
  // rule also matches the word "pepper". Keep specific seasonings ahead of the
  // produce rules; bell/chilli peppers still fall through to Produce.
  if (/\b(?:salt|black pepper|white pepper|ground pepper|peppercorn|pepper flakes|red pepper flakes|cayenne pepper|paprika|cumin|coriander seed|turmeric|curry powder|chilli powder|chili powder|cinnamon|nutmeg|ground clove|whole clove|cardamom|star anise|bay leaf|oregano|saffron|vanilla|baking powder|baking soda|yeast)\b/i.test(food)) {
    return 'Spices & Baking';
  }
  for (const rule of INGREDIENT_CATEGORY_RULES) {
    if (rule.pattern.test(food)) return rule.category;
  }
  return 'Other';
}

/** Exact recipe resolution by ID first, then unique case-insensitive title. */
export function resolveKitchenRecipe<T extends { readonly id: string; readonly title: string }>(
  recipes: readonly T[],
  recipeId?: string,
  recipeTitle?: string,
): { ok: true; recipe: T } | { ok: false; reason: 'recipe_not_found' | 'recipe_ambiguous' | 'recipe_target_mismatch' } {
  const id = typeof recipeId === 'string' ? recipeId.trim() : '';
  const title = typeof recipeTitle === 'string' ? recipeTitle.trim() : '';
  if (id) {
    const byId = recipes.find((recipe) => recipe.id === id);
    if (!byId) return { ok: false, reason: 'recipe_not_found' };
    if (title && normalizeRecipeTitle(byId.title) !== normalizeRecipeTitle(title)) {
      return { ok: false, reason: 'recipe_target_mismatch' };
    }
    return { ok: true, recipe: byId };
  }
  if (!title) return { ok: false, reason: 'recipe_not_found' };
  const wanted = normalizeRecipeTitle(title);
  const matches = recipes.filter((recipe) => normalizeRecipeTitle(recipe.title) === wanted);
  if (matches.length === 0) return { ok: false, reason: 'recipe_not_found' };
  if (matches.length > 1) return { ok: false, reason: 'recipe_ambiguous' };
  return { ok: true, recipe: matches[0]! };
}

function slotView(
  day: ShisoKitchenDay,
  meal: ShisoKitchenMeal,
  slot: MealPlanSlot | undefined,
  recipes: readonly ObsidianRecipe[],
): ShisoKitchenSlotView | null {
  const explicitTitle = slot?.recipeTitle?.trim() || slot?.customText?.trim() || '';
  // A persisted canonical ID is authoritative. Do not fail a saved slot merely
  // because the recipe's title was edited after the plan was written.
  const resolved = slot?.recipeId
    ? resolveKitchenRecipe(recipes, slot.recipeId)
    : resolveKitchenRecipe(recipes, undefined, explicitTitle || undefined);
  const recipeTitle = explicitTitle || (resolved.ok ? resolved.recipe.title : '');
  if (!recipeTitle && !slot?.recipeId) return null;
  return {
    day,
    meal,
    ...(slot?.recipeId ? { recipe_id: slot.recipeId } : {}),
    recipe_title: recipeTitle || slot?.recipeId || '',
    ...(slot?.servings !== undefined ? { servings: slot.servings } : {}),
    resolved: resolved.ok,
  };
}

/**
 * The ONE ordinary-planner/SHISO recipe resolution contract for a meal slot.
 * An explicit canonical ID is authoritative and never falls back to a title.
 * Title-only legacy slots resolve only when the title is unique. Unresolved or
 * ambiguous targets return null and remain visible as unresolved.
 */
export function resolveMealPlanSlotRecipe(
  recipes: readonly ObsidianRecipe[],
  slot: MealPlanSlot | undefined,
): ObsidianRecipe | null {
  if (!slot) return null;
  const recipeId = typeof slot.recipeId === 'string' ? slot.recipeId.trim() : '';
  const recipeTitle = typeof slot.recipeTitle === 'string' ? slot.recipeTitle.trim() : '';
  if (!recipeId && !recipeTitle) return null;
  const resolved = recipeId
    ? resolveKitchenRecipe(recipes, recipeId)
    : resolveKitchenRecipe(recipes, undefined, recipeTitle);
  return resolved.ok ? resolved.recipe : null;
}

/** Flattens the canonical week into bounded resolved slot views. */
export function readMealPlanView(
  plan: readonly MealPlanDay[],
  recipes: readonly ObsidianRecipe[],
): ShisoKitchenSlotView[] {
  const normalized = normalizeMealPlanDays(plan);
  const out: ShisoKitchenSlotView[] = [];
  for (const day of normalized) {
    const dayName = day.dayName as ShisoKitchenDay;
    for (const meal of KITCHEN_MEALS) {
      const view = slotView(dayName, meal, day[meal], recipes);
      if (view) out.push(view);
    }
  }
  return out;
}

/** Deterministic revision of the exact planner content. */
export function mealPlanRevision(plan: readonly MealPlanDay[]): string {
  const normalized = normalizeMealPlanDays(plan);
  const content = normalized.map((day) => ({
    day: day.dayName,
    breakfast: day.breakfast ? [day.breakfast.recipeId ?? '', day.breakfast.recipeTitle ?? '', day.breakfast.customText ?? '', day.breakfast.servings ?? null] : null,
    lunch: day.lunch ? [day.lunch.recipeId ?? '', day.lunch.recipeTitle ?? '', day.lunch.customText ?? '', day.lunch.servings ?? null] : null,
    dinner: day.dinner ? [day.dinner.recipeId ?? '', day.dinner.recipeTitle ?? '', day.dinner.customText ?? '', day.dinner.servings ?? null] : null,
  }));
  return hashText(JSON.stringify(content));
}

/** Deterministic revision of the exact shopping list content. */
export function shoppingListRevision(groups: readonly ShoppingCategoryGroup[]): string {
  const content = groups.map((group) => ({
    category: group.category,
    items: group.items.map((item) => [item.text, item.isChecked === true]),
  }));
  return hashText(JSON.stringify(content));
}

export interface KitchenMealPlanEditResult {
  readonly plan: MealPlanDay[];
  readonly applied: Array<{
    day: ShisoKitchenDay;
    meal: ShisoKitchenMeal;
    action: 'set' | 'removed';
    recipe_id?: string;
    recipe_title?: string;
    servings?: number;
  }>;
  readonly failed: Array<{
    day: ShisoKitchenDay;
    meal: ShisoKitchenMeal;
    reason: string;
  }>;
}

/**
 * Applies exact slot edits. Unmentioned slots are preserved; invalid targets
 * fail individually. The function never mutates the input.
 */
export function applyMealPlanEdits(
  current: readonly MealPlanDay[],
  edits: readonly ShisoMealPlanEditArgs[],
  recipes: readonly ObsidianRecipe[],
  expectedRevision?: string,
): KitchenMealPlanEditResult {
  if (expectedRevision !== undefined && expectedRevision !== mealPlanRevision(current)) {
    return {
      plan: normalizeMealPlanDays(current),
      applied: [],
      failed: edits.map((edit) => ({ day: edit.day, meal: edit.meal, reason: 'stale_meal_plan' })),
    };
  }
  const plan = normalizeMealPlanDays(current);
  const applied: KitchenMealPlanEditResult['applied'] = [];
  const failed: KitchenMealPlanEditResult['failed'] = [];
  const dayIndex = new Map<string, number>(KITCHEN_DAYS.map((day, index) => [day.toLowerCase(), index]));
  // A batch must address each slot at most once. Duplicate targets are
  // ambiguous (last-write-wins would silently discard an authored instruction),
  // so the whole batch is refused before any slot changes.
  const seenTargets = new Set<string>();
  const duplicateTargets = new Set<string>();
  for (const edit of edits) {
    const key = `${String(edit.day).trim().toLowerCase()}|${edit.meal}`;
    if (seenTargets.has(key)) duplicateTargets.add(key);
    seenTargets.add(key);
  }
  if (duplicateTargets.size > 0) {
    return {
      plan: normalizeMealPlanDays(current),
      applied: [],
      failed: edits
        .filter((edit) => duplicateTargets.has(`${String(edit.day).trim().toLowerCase()}|${edit.meal}`))
        .map((edit) => ({ day: edit.day, meal: edit.meal, reason: 'duplicate_planner_target' })),
    };
  }
  for (const edit of edits) {
    const index = dayIndex.get(String(edit.day).trim().toLowerCase());
    if (index === undefined || !KITCHEN_MEALS.includes(edit.meal)) {
      failed.push({ day: edit.day, meal: edit.meal, reason: 'invalid_planner_target' });
      continue;
    }
    const day = plan[index]!;
    if (edit.remove === true) {
      if (!day[edit.meal]) {
        failed.push({ day: edit.day, meal: edit.meal, reason: 'slot_already_empty' });
        continue;
      }
      const nextDay = { ...day };
      delete nextDay[edit.meal];
      plan[index] = nextDay;
      applied.push({ day: edit.day, meal: edit.meal, action: 'removed' });
      continue;
    }
    const resolved = resolveKitchenRecipe(recipes, edit.recipe_id, edit.recipe_title);
    if (resolved.ok !== true) {
      failed.push({
        day: edit.day,
        meal: edit.meal,
        reason: resolved.reason === 'recipe_target_mismatch'
          ? 'recipe_id_title_mismatch'
          : resolved.reason === 'recipe_ambiguous'
            ? 'recipe_title_ambiguous'
            : 'recipe_not_found',
      });
      continue;
    }
    const recipe = resolved.recipe;
    const servings = edit.servings;
    if (servings !== undefined && (!Number.isInteger(servings) || servings < 1 || servings > 100)) {
      failed.push({ day: edit.day, meal: edit.meal, reason: 'servings_must_be_integer_1_to_100' });
      continue;
    }
    plan[index] = {
      ...day,
      [edit.meal]: {
        recipeId: recipe.id,
        recipeTitle: recipe.title,
        ...(servings !== undefined
          ? { servings }
          : typeof recipe.servings === 'number' && Number.isInteger(recipe.servings) && recipe.servings >= 1 && recipe.servings <= 100
            ? { servings: recipe.servings }
            : {}),
      },
    };
    applied.push({
      day: edit.day,
      meal: edit.meal,
      action: 'set',
      recipe_id: recipe.id,
      recipe_title: recipe.title,
      ...(servings !== undefined
        ? { servings }
        : typeof recipe.servings === 'number' && Number.isInteger(recipe.servings) && recipe.servings >= 1 && recipe.servings <= 100
          ? { servings: recipe.servings }
          : {}),
    });
  }
  return { plan, applied, failed };
}

export interface KitchenShoppingAggregation {
  readonly categories: ShoppingCategoryGroup[];
  readonly added: Array<{ text: string; category: string }>;
  readonly combined: Array<{ text: string; category: string; from: string[] }>;
  readonly preservedCategories: number;
  readonly skipped: Array<{ text: string; reason: string }>;
  readonly ambiguous: Array<{ ingredient: string; reason: string }>;
}

interface AggregatedItem {
  key: string;
  kind: 'mass' | 'volume' | 'count' | 'unmeasured';
  name: string;
  original: string;
  baseAmount: number;
  countUnit?: string;
  sources: string[];
  checked: boolean;
}

interface StoredShoppingMeasure {
  readonly identity: string;
  readonly name: string;
  readonly amount: number | null;
}

/** Canonical identity + quantity for one preserved (non-generated) line. */
function storedShoppingMeasure(value: string): StoredShoppingMeasure {
  const parsed = parseIngredientLine(value);
  const name = singularIngredient(parsed.name || value);
  if (!name) return { identity: `text|${normalizedText(value)}`, name: '', amount: null };
  const measurement = normalizeIngredientMeasurement({
    amount: parsed.amount ?? null,
    unit: parsed.unit ?? null,
    name,
    original: value,
  });
  let kind = measurement.kind;
  if (kind === 'unknown' && !measurement.rawUnit && typeof measurement.amount === 'number' && measurement.amount > 0) {
    kind = 'count';
  }
  if (kind === 'mass') return { identity: `mass|${name}`, name, amount: measurement.grams ?? null };
  if (kind === 'volume') return { identity: `volume|${name}`, name, amount: measurement.milliliters ?? null };
  if (kind === 'count') {
    return { identity: `count|${name}|${singularIngredient(measurement.rawUnit ?? '')}`, name, amount: measurement.amount ?? null };
  }
  return { identity: `text|${normalizedText(value)}`, name, amount: null };
}

function storedShoppingIdentity(value: string): string {
  return storedShoppingMeasure(value).identity;
}

function aggregatedItemIdentity(item: AggregatedItem): string {
  if (item.kind === 'mass') return `mass|${singularIngredient(item.name)}`;
  if (item.kind === 'volume') return `volume|${singularIngredient(item.name)}`;
  if (item.kind === 'count') return `count|${singularIngredient(item.name)}|${item.countUnit ?? ''}`;
  return `text|${normalizedText(item.original)}`;
}

function preservedIngredientNames(preserved: readonly ShoppingCategoryGroup[]): Set<string> {
  const names = new Set<string>();
  for (const group of preserved) {
    for (const item of group.items) {
      const parsed = parseIngredientLine(item.text);
      const name = singularIngredient(parsed.name || item.text);
      if (name) names.add(name);
    }
  }
  return names;
}

/** Quantities already on preserved lines, summed by canonical requirement identity. */
function preservedRequirementTotals(preserved: readonly ShoppingCategoryGroup[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const group of preserved) {
    for (const item of group.items) {
      const measure = storedShoppingMeasure(item.text);
      if (measure.amount === null || measure.amount <= 0 || measure.identity.startsWith('text|')) continue;
      totals.set(measure.identity, (totals.get(measure.identity) ?? 0) + measure.amount);
    }
  }
  return totals;
}

/**
 * Derives an aggregated shopping list from planned meals. It scales each recipe
 * by the slot's planned servings, combines compatible mass/volume/count units,
 * preserves unrelated existing categories, and never invents inventory.
 */
export function aggregateShoppingFromMealPlan(
  plan: readonly MealPlanDay[],
  recipes: readonly ObsidianRecipe[],
  options: {
    readonly previous?: readonly ShoppingCategoryGroup[];
    readonly alreadyHave?: readonly string[];
    readonly extraItems?: readonly { readonly text: string; readonly category?: string }[];
  } = {},
): KitchenShoppingAggregation {
  const previous = options.previous ?? [];
  const isGeneratedItem = (item: ShoppingCategoryGroup['items'][number]) => item.recipeSources.some((source) => source === GENERATED_SOURCE);
  const preserved: ShoppingCategoryGroup[] = [];
  for (const group of previous) {
    // Generated categories are identified by their application-produced item
    // provenance, never by the category name alone, so a user category that
    // happens to share the prefix is not discarded.
    const items = group.items.filter((item) => !isGeneratedItem(item));
    if (items.length > 0) preserved.push({ ...group, items });
  }
  const preservedTexts = new Set(
    preserved.flatMap((group) => group.items.map((item) => normalizedText(item.text))),
  );
  const preservedNames = preservedIngredientNames(preserved);
  const preservedTotals = preservedRequirementTotals(preserved);
  const rawAlreadyHave = options.alreadyHave ?? [];
  const boundedAlreadyHave = rawAlreadyHave
    .slice(0, SHISO_LIMITS.maxAlreadyHaveTerms)
    .map((term) => term.trim());
  const alreadyHaveTruncated = boundedAlreadyHave.some((term) => term.length > SHISO_LIMITS.maxShoppingTermChars);
  const alreadyHave = boundedAlreadyHave
    .map((term) => term.slice(0, SHISO_LIMITS.maxShoppingTermChars))
    .map(singularIngredient)
    .filter(Boolean);
  const rawExtraItems = options.extraItems ?? [];
  const extraTextTruncated = rawExtraItems.some((item) => item.text.trim().length > 240);
  const extraCategoryTruncated = rawExtraItems.some((item) => (item.category ?? '').trim().length > 80);
  const extraItems = rawExtraItems.slice(0, SHISO_LIMITS.maxShoppingExtraItems).map((item) => ({
    text: item.text.trim().slice(0, 240),
    ...(item.category ? { category: item.category.trim().slice(0, 80) } : {}),
  }));
  const checkedByIdentity = new Map<string, boolean>();
  const checkedByText = new Map<string, boolean>();
  for (const group of previous) {
    for (const item of group.items) {
      if (!isGeneratedItem(item)) continue;
      checkedByText.set(normalizedText(item.text), item.isChecked === true);
      checkedByIdentity.set(storedShoppingIdentity(item.text), item.isChecked === true);
    }
  }

  const aggregated = new Map<string, AggregatedItem>();
  const skipped: Array<{ text: string; reason: string }> = [];
  if (rawAlreadyHave.length > SHISO_LIMITS.maxAlreadyHaveTerms) {
    skipped.push({ text: '', reason: 'excess_already_have_terms' });
  }
  if (rawExtraItems.length > SHISO_LIMITS.maxShoppingExtraItems) {
    skipped.push({ text: '', reason: 'excess_extra_items' });
  }
  if (alreadyHaveTruncated) {
    skipped.push({ text: '', reason: 'already_have_term_truncated' });
  }
  if (extraTextTruncated) {
    skipped.push({ text: '', reason: 'extra_item_text_truncated' });
  }
  if (extraCategoryTruncated) {
    skipped.push({ text: '', reason: 'extra_item_category_truncated' });
  }
  const ambiguous: Array<{ ingredient: string; reason: string }> = [];
  const kindsByName = new Map<string, Set<string>>();
  const normalized = normalizeMealPlanDays(plan);

  for (const day of normalized) {
    for (const meal of KITCHEN_MEALS) {
      const slot = day[meal];
      if (!slot?.recipeTitle && !slot?.recipeId) continue;
      const resolved = slot.recipeId
        ? resolveKitchenRecipe(recipes, slot.recipeId)
        : resolveKitchenRecipe(recipes, undefined, slot.recipeTitle);
      const displayTitle = slot.recipeTitle?.trim() || (resolved.ok ? resolved.recipe.title : slot.recipeId || '');
      if (resolved.ok !== true) {
        ambiguous.push({ ingredient: displayTitle, reason: 'planned_recipe_not_found_in_current_vault' });
        continue;
      }
      const recipe = resolved.recipe;
      const plannedServings = slot.servings;
      const baseServings = recipe.servings;
      if (plannedServings !== undefined && (!Number.isInteger(plannedServings) || plannedServings < 1 || plannedServings > 100)) {
        ambiguous.push({ ingredient: recipe.title, reason: 'invalid_planned_servings; ingredients omitted' });
        continue;
      }
      let ratio = 1;
      if (plannedServings !== undefined) {
        if (baseServings === undefined || !Number.isFinite(baseServings) || baseServings <= 0) {
          ambiguous.push({ ingredient: recipe.title, reason: 'recipe_servings_unavailable; ingredients omitted' });
          continue;
        }
        ratio = plannedServings / baseServings;
      }
      if (!Number.isFinite(ratio) || ratio < 0.05 || ratio > 20) {
        ambiguous.push({ ingredient: recipe.title, reason: 'servings_scale_outside_safe_range; ingredients omitted' });
        continue;
      }
      const sourceLabel = `${day.dayName} ${meal}`;
      for (const ingredient of recipe.ingredients) {
        const line = ingredient.original || ingredient.name;
        const parsed = parseIngredientLine(line);
        const name = (ingredient.name || parsed.name || line).trim();
        const normalizedName = singularIngredient(name);
        if (!normalizedName) {
          skipped.push({ text: line, reason: 'empty_ingredient' });
          continue;
        }
        if (alreadyHave.some((term) => normalizedName === term)) {
          skipped.push({ text: line, reason: 'already_have' });
          continue;
        }
        const measurement = normalizeIngredientMeasurement({
          amount: ingredient.amount ?? parsed.amount ?? null,
          unit: ingredient.unit ?? parsed.unit ?? null,
          name,
          original: line,
        });
        const amount = measurement.amount;
        if (amount === null || amount <= 0) {
          const key = `unmeasured|${normalizedText(line)}`;
          const existing = aggregated.get(key);
          if (existing) {
            if (!existing.sources.includes(sourceLabel)) existing.sources.push(sourceLabel);
          } else {
            aggregated.set(key, {
              key,
              kind: 'unmeasured',
              name,
              original: line,
              baseAmount: 0,
              sources: [sourceLabel],
              checked: false,
            });
          }
          continue;
        }
        let kind = measurement.kind;
        const rawCountUnit = singularIngredient(measurement.rawUnit ?? '');
        if (kind === 'unknown' && !measurement.rawUnit && Number.isInteger(amount) && amount > 0) {
          // A bare count such as `1 lemon` / `2 lemons` is a countable food even
          // when the shared measurement layer does not list that noun.
          kind = 'count';
        }
        const kindSet = kindsByName.get(normalizedName) ?? new Set<string>();
        kindSet.add(kind === 'count' ? `count:${rawCountUnit}` : kind);
        kindsByName.set(normalizedName, kindSet);
        if (kind === 'mass' && measurement.grams !== undefined) {
          const key = `mass|${normalizedName}`;
          const existing = aggregated.get(key);
          const scaled = measurement.grams * ratio;
          if (existing) {
            existing.baseAmount += scaled;
            if (!existing.sources.includes(sourceLabel)) existing.sources.push(sourceLabel);
          } else {
            aggregated.set(key, {
              key,
              kind: 'mass',
              name,
              original: line,
              baseAmount: scaled,
              sources: [sourceLabel],
              checked: false,
            });
          }
          continue;
        }
        if (kind === 'volume' && measurement.milliliters !== undefined) {
          const key = `volume|${normalizedName}`;
          const existing = aggregated.get(key);
          const scaled = measurement.milliliters * ratio;
          if (existing) {
            existing.baseAmount += scaled;
            if (!existing.sources.includes(sourceLabel)) existing.sources.push(sourceLabel);
          } else {
            aggregated.set(key, {
              key,
              kind: 'volume',
              name,
              original: line,
              baseAmount: scaled,
              sources: [sourceLabel],
              checked: false,
            });
          }
          continue;
        }
        if (kind === 'count') {
          const countUnit = rawCountUnit;
          const key = `count|${normalizedName}|${countUnit}`;
          const existing = aggregated.get(key);
          if (existing) {
            existing.baseAmount += amount * ratio;
            if (!existing.sources.includes(sourceLabel)) existing.sources.push(sourceLabel);
          } else {
            aggregated.set(key, {
              key,
              kind: 'count',
              name,
              original: line,
              baseAmount: amount * ratio,
              countUnit,
              sources: [sourceLabel],
              checked: false,
            });
          }
          continue;
        }
        // A numeric amount with an unrecognized/culinary unit cannot be scaled
        // or combined safely. Keep the authored line.
        const key = `unmeasured|${normalizedText(line)}`;
        const existing = aggregated.get(key);
        if (existing) {
          if (!existing.sources.includes(sourceLabel)) existing.sources.push(sourceLabel);
        } else {
          aggregated.set(key, {
            key,
            kind: 'unmeasured',
            name,
            original: line,
            baseAmount: 0,
            sources: [sourceLabel],
            checked: false,
          });
        }
        if (ratio !== 1) {
          ambiguous.push({ ingredient: name, reason: 'unmeasured_unit_cannot_scale_safely; authored line preserved' });
        }
      }
    }
  }

  for (const item of aggregated.values()) {
    item.checked = checkedByIdentity.get(aggregatedItemIdentity(item))
      ?? checkedByText.get(normalizedText(item.original))
      ?? false;
  }

  for (const [name, kinds] of kindsByName) {
    if (kinds.size > 1) {
      const dimensions = new Set([...kinds].map((entry) => entry.split(':')[0]));
      const reason = dimensions.size === 1 && dimensions.has('count')
        ? 'incompatible_count_units; kept as separate lines'
        : 'incompatible_measurement_dimensions; kept as separate lines';
      ambiguous.push({ ingredient: name, reason });
    }
  }

  const categoryItems = new Map<string, ShoppingCategoryGroup['items']>();
  const added: Array<{ text: string; category: string }> = [];
  const combined: Array<{ text: string; category: string; from: string[] }> = [];
  const addItem = (text: string, category: string, sources: string[], checked: boolean) => {
    const group = categoryItems.get(category) ?? [];
    const id = `planned-${hashText(`${category}|${normalizedText(text)}`)}`;
    if (group.some((item) => item.id === id || normalizedText(item.text) === normalizedText(text))) return false;
    group.push({
      id,
      text,
      recipeSources: [...new Set([GENERATED_SOURCE, ...sources])],
      isChecked: checked,
    });
    categoryItems.set(category, group);
    return true;
  };

  for (const item of aggregated.values()) {
    const category = `${GENERATED_CATEGORY_PREFIX}${categorizeShoppingIngredient(item.name)}`;
    if (item.kind === 'unmeasured' && preservedTexts.has(normalizedText(item.original))) {
      skipped.push({ text: item.original, reason: 'already_present_in_shopping_list' });
      continue;
    }
    // A preserved line covers this requirement only up to its parsed quantity.
    // Subtract what is already on the list; add only the outstanding remainder.
    const preservedAmount = preservedTotals.get(aggregatedItemIdentity(item));
    if (preservedAmount !== undefined) {
      if (preservedAmount >= item.baseAmount) {
        skipped.push({ text: item.name, reason: 'already_present_in_shopping_list' });
        continue;
      }
      item.baseAmount -= preservedAmount;
      ambiguous.push({ ingredient: item.name, reason: 'partially_on_shopping_list; added remaining requirement' });
    } else if (preservedNames.has(singularIngredient(item.name))) {
      // Same ingredient name but a different measurement dimension or count
      // unit. The preserved line cannot stand in for this requirement, so keep
      // both and disclose the conflict instead of assuming pantry coverage.
      ambiguous.push({ ingredient: item.name, reason: 'already_present_with_incompatible_measurement; kept as separate line' });
    }
    let text: string;
    if (item.kind === 'mass') text = `${formatMass(item.baseAmount)} ${item.name}`;
    else if (item.kind === 'volume') text = `${formatVolume(item.baseAmount)} ${item.name}`;
    else if (item.kind === 'count') {
      const countName = singularIngredient(item.name);
      const nameIncludesUnit = Boolean(item.countUnit) && countName.includes(item.countUnit);
      const unit = item.countUnit && !nameIncludesUnit ? `${formatCountUnit(item.countUnit, item.baseAmount)} ` : '';
      const displayName = item.countUnit
        ? nameIncludesUnit
          ? pluralizeFoodName(item.name, item.baseAmount)
          : item.name
        : pluralizeFoodName(item.name, item.baseAmount);
      text = `${formatAmount(item.baseAmount)} ${unit}${displayName}`;
    } else text = item.original;
    if (!addItem(text, category, item.sources, item.checked)) continue;
    if (item.sources.length > 1) combined.push({ text, category, from: [...item.sources] });
    else added.push({ text, category });
  }

  for (const extra of extraItems) {
    const text = extra.text.trim();
    if (!text) {
      skipped.push({ text: '', reason: 'empty_extra_item' });
      continue;
    }
    if (preservedTexts.has(normalizedText(text))) {
      skipped.push({ text, reason: 'already_present_in_shopping_list' });
      continue;
    }
    const extraMeasure = storedShoppingMeasure(text);
    const coveredAmount = preservedTotals.get(extraMeasure.identity);
    if (coveredAmount !== undefined && extraMeasure.amount !== null && coveredAmount >= extraMeasure.amount) {
      skipped.push({ text, reason: 'already_present_in_shopping_list' });
      continue;
    }
    if (coveredAmount === undefined && extraMeasure.name && preservedNames.has(extraMeasure.name)) {
      ambiguous.push({ ingredient: extraMeasure.name, reason: 'already_present_with_incompatible_measurement; kept as separate line' });
    }
    const category = `${GENERATED_CATEGORY_PREFIX}${extra.category?.trim() || 'Other'}`;
    if (!addItem(text, category, ['User supplied'], false)) {
      skipped.push({ text, reason: 'duplicate_extra_item' });
    } else {
      added.push({ text, category });
    }
  }

  const generated: ShoppingCategoryGroup[] = [...categoryItems.entries()]
    .filter(([, items]) => items.length > 0)
    .map(([category, items]) => ({ category, items }));
  generated.sort((a, b) => a.category.localeCompare(b.category));

  // Preserved items win their category slot; generated items are appended to a
  // shared category name instead of creating a duplicate heading.
  const mergedCategories = new Map<string, ShoppingCategoryGroup['items']>(
    preserved.map((group) => [group.category, [...group.items]]),
  );
  for (const group of generated) {
    const existing = mergedCategories.get(group.category) ?? [];
    for (const item of group.items) {
      if (!existing.some((entry) => entry.id === item.id || normalizedText(entry.text) === normalizedText(item.text))) existing.push(item);
    }
    mergedCategories.set(group.category, existing);
  }

  return {
    categories: [...mergedCategories.entries()].map(([category, items]) => ({ category, items })),
    added,
    combined,
    preservedCategories: preserved.length,
    skipped,
    ambiguous,
  };
}

/** Bounded timer projection; the application owns reconciliation. */
export function timerView(timer: ActiveTimer, now: number) {
  const remaining = timer.isRunning && typeof timer.endsAt === 'number'
    ? Math.max(0, Math.ceil((timer.endsAt - now) / 1000))
    : Math.max(0, Math.floor(timer.remainingSeconds));
  return {
    id: timer.id,
    label: timer.label,
    recipe_title: timer.recipeTitle,
    total_seconds: timer.totalSeconds,
    remaining_seconds: remaining,
    running: timer.isRunning && remaining > 0,
    ...(timer.endsAt !== undefined ? { ends_at: timer.endsAt } : {}),
    ...(timer.semanticKey ? { semantic_key: timer.semanticKey } : {}),
  };
}
