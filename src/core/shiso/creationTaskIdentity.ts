/**
 * SHISO creation task identity.
 *
 * The owner's requested dish is authoritative task evidence. A provider title is
 * not. This module distinguishes the culinary goal (principal food, dish form,
 * explicit ingredients/methods/dietary constraints) from descriptive wording so
 * legitimate variations survive while unrelated dishes fail closed.
 *
 * The vocabulary below is bounded culinary CATEGORY/SYNONYM knowledge (fish,
 * poultry, soup, taco, dairy, etc.), not a dish-name allowlist. There is no AI
 * request and no provider-controlled authority.
 */

import { isNutritionOperationRequest } from './creationIntent';

const GENERIC_TOKENS = new Set([
  'a', 'an', 'the', 'and', 'or', 'with', 'without', 'image', 'images', 'photo', 'photos',
  'picture', 'pictures', 'photograph', 'illustration', 'recipe', 'recipes', 'dish', 'dishes', 'imag',
  'meal', 'for', 'me', 'my', 'our', 'some', 'new', 'another', 'please', 'shiso', 'create', 'created',
  'make', 'making', 'generate', 'generated', 'write', 'build', 'that', 'this', 'which',
  'using', 'style', 'version', 'want', 'need', 'would', 'like', 'serve', 'serves', 'people',
  'person', 'portions', 'servings', 'easy', 'simple', 'quick', 'classic', 'authentic',
  'homemade', 'best', 'great', 'delicious', 'perfect', 'traditional', 'real', 'ultimate',
  'fresh', 'chopped', 'diced', 'sliced', 'minced', 'ground', 'dried', 'large', 'small',
  'medium', 'pinch', 'cup', 'cups', 'tbsp', 'tsp', 'ounce', 'ounces', 'pound', 'pounds',
  'clove', 'cloves', 'can', 'cans', 'bunch', 'bunches', 'sprig', 'sprigs',
  // ASA-04: image-operation pronouns/states are never a requested dish.
  'them', 'these', 'those', 'all', 'it', 'one', 'ones', 'missing', 'broken',
  'external', 'unknown', 'unverified', 'valid', 'existing', 'localize', 'localise',
  'download', 'replace', 'save', 'remove',
  // CKI-01-F3: nutrition operations/fields are application tasks, not dishes.
  'nutrition', 'nutritional', 'nutrient', 'nutrients', 'macro', 'macros',
  'calorie', 'calories', 'protein', 'proteins', 'carbohydrate', 'carbohydrates',
  'carb', 'carbs', 'fat', 'fats', 'fiber', 'fibre', 'sodium', 'cholesterol',
  'dietary', 'apply', 'saving', 'analyze', 'analyse', 'inspect', 'review',
  'update', 'fix', 'complete', 'finish', 'resolve', 'estimate', 'produce',
  'show', 'display',
]);

/** Bounded principal-food groups. Words are ingredients/categories, not dishes. */
const PRINCIPAL_GROUPS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  fish: ['fish', 'catfish', 'cod', 'salmon', 'tuna', 'tilapia', 'halibut', 'trout', 'bass', 'haddock', 'pollock', 'mackerel', 'sardine', 'anchovy'],
  shellfish: ['shrimp', 'prawn', 'crab', 'lobster', 'scallop', 'clam', 'mussel', 'oyster', 'shellfish'],
  poultry: ['chicken', 'turkey', 'duck', 'wing', 'wings', 'thigh', 'thighs', 'breast'],
  beef: ['beef', 'steak', 'brisket', 'shortrib', 'short ribs', 'veal'],
  pork: ['pork', 'bacon', 'ham', 'sausage', 'chorizo', 'prosciutto', 'pancetta'],
  lamb: ['lamb', 'mutton', 'goat'],
  plant_protein: ['tofu', 'tempeh', 'seitan', 'edamame'],
  legume: ['chickpea', 'chickpeas', 'garbanzo', 'bean', 'beans', 'lentil', 'lentils', 'pea', 'peas', 'split pea'],
  dairy: ['dairy', 'cream', 'milk', 'cheese', 'butter', 'yogurt', 'parmesan', 'parmigiana', 'pecorino', 'mozzarella', 'ricotta', 'feta', 'creme fraiche', 'crème fraîche'],
  egg: ['egg', 'eggs'],
  mushroom: ['mushroom', 'mushrooms', 'shiitake', 'cremini', 'portobello', 'oyster mushroom'],
  tomato: ['tomato', 'tomatoes', 'tomato paste', 'passata', 'marinara'],
  pepper: ['pepper', 'peppers', 'habanero', 'jalapeno', 'jalapeño', 'chili', 'chile', 'paprika', 'bell pepper', 'serrano'],
  potato: ['potato', 'potatoes', 'sweet potato'],
  rice: ['rice', 'arborio', 'jasmine rice', 'basmati'],
  pasta: ['pasta', 'spaghetti', 'noodle', 'noodles', 'penne', 'rigatoni', 'linguine', 'macaroni', 'lasagna', 'lasagne'],
  grain: ['quinoa', 'barley', 'farro', 'couscous', 'bulgur', 'oat', 'oats', 'cornmeal', 'polenta'],
  bread: ['bread', 'sourdough', 'toast', 'tortilla', 'tortillas', 'bun', 'buns', 'baguette', 'pita'],
  fruit: ['mango', 'apple', 'apples', 'banana', 'bananas', 'berry', 'berries', 'strawberry', 'blueberry', 'peach', 'pear', 'pineapple', 'orange'],
  citrus: ['lemon', 'lemons', 'lime', 'limes', 'orange', 'grapefruit'],
  chocolate: ['chocolate', 'cocoa', 'cacao'],
  vegetable: ['spinach', 'kale', 'broccoli', 'cauliflower', 'carrot', 'carrots', 'zucchini', 'squash', 'cabbage', 'onion', 'onions', 'garlic', 'celery', 'cucumber', 'avocado', 'corn'],
});

/** Dish-form words describe the culinary form, not a specific named recipe. */
const DISH_FORMS = new Set([
  'soup', 'stew', 'chowder', 'bisque', 'gumbo', 'curry', 'taco', 'tacos', 'burrito', 'burritos',
  'enchilada', 'enchiladas', 'quesadilla', 'fajita', 'fajitas', 'casserole', 'salad', 'bowl',
  'sandwich', 'burger', 'pizza', 'pasta', 'risotto', 'pilaf', 'bread', 'loaf', 'cake', 'cookie',
  'cookies', 'pie', 'tart', 'muffin', 'brownie', 'pancake', 'pancakes', 'waffle', 'waffles',
  'sauce', 'dressing', 'dip', 'smoothie', 'porridge', 'toast', 'wing', 'wings', 'stirfry',
  'roast', 'bake', 'grill', 'fry', 'fried', 'braise', 'steam', 'poach',
]);

const FORM_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  zuppa: 'soup', bisque: 'soup', chowder: 'soup', gumbo: 'stew',
  torte: 'cake', loaf: 'bread', fajita: 'taco', fajitas: 'taco',
  'stir-fry': 'stirfry', stirfry: 'stirfry', fry: 'fried', frying: 'fried',
  'pan-fried': 'fried', 'deep-fried': 'fried', 'air-fried': 'fried',
  grilling: 'grilled', roasting: 'roasted', baking: 'baked',
});

const METHOD_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  fried: ['fried', 'fry', 'frying', 'pan-fried', 'deep-fried', 'air-fried', 'pan fried', 'deep fried', 'air fried'],
  baked: ['baked', 'bake', 'baking'],
  grilled: ['grilled', 'grill', 'grilling'],
  roasted: ['roasted', 'roast', 'roasting'],
  steamed: ['steamed', 'steam', 'steaming'],
  poached: ['poached', 'poach', 'poaching'],
  braised: ['braised', 'braise', 'braising'],
  smoked: ['smoked', 'smoke', 'smoking'],
});

const DIETARY = Object.freeze({
  vegetarian: ['vegetarian', 'veggie', 'meatless'],
  vegan: ['vegan', 'plant-based', 'plant based'],
  gluten_free: ['gluten-free', 'gluten free', 'celiac'],
  dairy_free: ['dairy-free', 'dairy free', 'lactose-free', 'lactose free'],
});

function normalized(value: string): string {
  return String(value ?? '').normalize('NFKC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
}

function singular(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && token.endsWith('es')) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s')) return token.slice(0, -1);
  return token;
}

function tokenize(value: string): string[] {
  return normalized(value).toLowerCase().split(/[^a-z0-9]+/).map(singular).filter(Boolean);
}

/** Distinctive comparison tokens (hyphenated names split into words). */
export function dishTokens(value: string): string[] {
  return [...new Set(tokenize(value).filter((token) => token.length >= 2 && !GENERIC_TOKENS.has(token)))];
}

function groupsFor(value: string): string[] {
  const tokens = new Set(tokenize(value));
  const groups: string[] = [];
  for (const [group, words] of Object.entries(PRINCIPAL_GROUPS)) {
    if (words.some((word) => word.split(/\s+/).every((part) => tokens.has(singular(part))))) groups.push(group);
  }
  return groups;
}

const PRIMARY_PRIORITY = [
  'fish', 'shellfish', 'poultry', 'beef', 'pork', 'lamb', 'plant_protein', 'legume',
  'mushroom', 'tomato', 'potato', 'rice', 'pasta', 'grain', 'bread', 'chocolate',
  'dairy', 'egg',
];

/** The primary culinary base; fruit/pepper/vegetable descriptors are secondary. */
function primaryGroupsFor(value: string): string[] {
  const groups = groupsFor(value);
  for (const group of PRIMARY_PRIORITY) {
    if (groups.includes(group)) return [group];
  }
  return [];
}

function formsFor(value: string): string[] {
  const tokens = tokenize(value).map((token) => FORM_ALIASES[token] ?? token);
  const forms = new Set<string>();
  for (const form of DISH_FORMS) {
    if (tokens.includes(singular(form.split(' ')[0]))) forms.add(FORM_ALIASES[form] ?? form);
  }
  return [...forms];
}

function dietaryFor(value: string): string[] {
  const text = ` ${normalized(value).toLowerCase()} `;
  return Object.entries(DIETARY)
    .filter(([, aliases]) => aliases.some((alias) => text.includes(` ${alias} `)))
    .map(([key]) => key);
}

function trimDishClause(value: string): string {
  return normalized(value)
    .replace(/^(?:a|an|the|some)\s+/i, '')
    .replace(/\s+recipe\b[\s\S]*$/i, '')
    .replace(/\s+(?:with|that|which|using)\b[\s\S]*$/i, '')
    .replace(/\s+(?:for|to serve)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a dozen)\b[\s\S]*$/i, '')
    .replace(/[,;:!?].*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Extract the dish from a creation request, or an empty string when absent. */
export function extractRequestedDish(message: string): string {
  const text = normalized(message);
  if (!text || /\?/.test(text)) return '';
  // A nutrition/application operation is never a dish name, even if a verb
  // such as "generate" appears at the start.
  if (isNutritionOperationRequest(text)) return '';
  const validDish = (candidate: string): string => {
    const trimmed = trimDishClause(candidate);
    return dishTokens(trimmed).length > 0 ? trimmed : '';
  };
  // Natural form: "Create a pork and cabbage mandu recipe for four people."
  // The dish precedes the word "recipe"; the trailing clause is a serving
  // constraint, not the requested dish.
  const dishBeforeRecipe = /^(?:please\s+)?(?:create|make|generate|write|build)\s+(?:me\s+)?(?:a\s+|an\s+|some\s+)?(?:new\s+)?(.+?)\s+recipe\s+(?:for|called|named)\s+[^.!?;]+/i.exec(text);
  if (dishBeforeRecipe?.[1]) {
    const candidate = validDish(dishBeforeRecipe[1]);
    if (candidate.length > 0) return candidate;
  }
  const afterRecipe = /\brecipe\s+(?:for|called|named)\s+([^.!?;]+)/i.exec(text);
  if (afterRecipe?.[1]) {
    const candidate = validDish(afterRecipe[1]);
    if (candidate.length > 0) return candidate;
  }
  const afterRecipeImage = /\brecipe\s+with\s+(?:an?\s+)?(?:image|photo|picture|photograph|illustration)\s*(?:of\s+)?[:\-]\s*([^.!?;]+)/i.exec(text);
  if (afterRecipeImage?.[1]) {
    const candidate = validDish(afterRecipeImage[1]);
    if (candidate.length > 0) return candidate;
  }
  const leading = text.replace(/^shiso\s*[,;:]\s*/i, '');
  const afterVerb = /^(?:please\s+)?(?:create|make|generate|write|build)\s+(?:me\s+)?(?:a\s+|an\s+|some\s+)?(?:new\s+)?(.+)$/i.exec(leading);
  if (!afterVerb?.[1]) return '';
  const candidate = afterVerb[1].replace(/^recipe\s+(?:for|called|named)\s+/i, '').replace(/^recipe\s+/i, '');
  return validDish(candidate);
}

/** Extract an explicit replacement dish ("change it to X", "use X instead"). */
export function extractReplacementDish(message: string): string {
  const text = normalized(message);
  const change = /\b(?:change|switch|turn)\s+(?:it|this|the recipe)\s+(?:to|into)\s+([^.!?;,]+)/i.exec(text)
    ?? /\b(?:use|make)\s+([^.!?,;]+?)\s+instead\b/i.exec(text);
  if (!change?.[1]) return '';
  const candidate = trimDishClause(change[1]);
  if (/\b(?:servings?|people|persons?|portions?|minutes?|hours?|degrees?|temperature|oven)\b/i.test(candidate)) return '';
  if (dishTokens(candidate).length === 0) return '';
  return candidate;
}

export interface CreationTaskIdentity {
  readonly request: string;
  readonly requestedDish: string;
  readonly tokens: readonly string[];
  readonly principalGroups: readonly string[];
  readonly primaryGroups: readonly string[];
  readonly forms: readonly string[];
  readonly dietary: readonly string[];
  /** Explicit "with/using" ingredient phrases retained as task evidence. */
  readonly explicitIngredients: readonly string[];
  /** Explicit methods such as fried, baked, grilled, roasted. */
  readonly methods: readonly string[];
  /** Explicit exclusions such as "no cheese" / "without dairy". */
  readonly exclusions: readonly string[];
}

function explicitRequirements(message: string): { ingredients: string[]; methods: string[]; exclusions: string[] } {
  // An image request is workflow metadata, not an ingredient. This also handles
  // the owner form "Create a recipe with image: Chicken and dumplings", where
  // the dish follows the colon and must not become a required ingredient.
  const text = normalized(message)
    .replace(/\bwith\s+(?:an?\s+)?(?:image|photo|picture|photograph|illustration)\b(?:\s*[:\-]\s*[^.;!?]*|\s+of\s+[^.;!?]*)?/gi, ' ')
    .replace(/\b(?:generate|create|make)\s+(?:an?\s+)?(?:image|photo|picture|photograph|illustration)\b(?:\s+for\s+[^.;!?]*)?/gi, ' ');
  const ingredients: string[] = [];
  const exclusions: string[] = [];
  for (const match of text.matchAll(/\b(?:with|using|made with|include|add)\s+([^.;!?]+)/gi)) {
    const value = String(match[1] ?? '').trim();
    if (value) ingredients.push(...value.split(/,| and /i).map((part) => part.trim()).filter(Boolean).slice(0, 8));
  }
  for (const match of text.matchAll(/\b(?:without|no|free of|avoid)\s+([^.;!?]+)/gi)) {
    const value = String(match[1] ?? '').trim();
    if (value) exclusions.push(...value.split(/,| and /i).map((part) => part.trim()).filter(Boolean).slice(0, 8));
  }
  const methodWords = ['fried', 'baked', 'grilled', 'roasted', 'steamed', 'poached', 'braised', 'smoked', 'air-fried', 'pan-fried', 'deep-fried'];
  const methods = methodWords.filter((method) => new RegExp(`\\b${method.replace('-', '[- ]')}\\b`, 'i').test(text));
  return { ingredients, methods, exclusions };
}

function buildTaskIdentity(
  requestedDish: string,
  request: string,
  requirements: { ingredients: string[]; methods: string[]; exclusions: string[] },
): CreationTaskIdentity | null {
  if (!requestedDish) return null;
  const tokens = dishTokens(requestedDish);
  if (tokens.length === 0) return null;
  return Object.freeze({
    request: normalized(request),
    requestedDish,
    tokens: Object.freeze(tokens),
    principalGroups: Object.freeze(groupsFor(requestedDish)),
    primaryGroups: Object.freeze(primaryGroupsFor(requestedDish)),
    forms: Object.freeze(formsFor(requestedDish)),
    dietary: Object.freeze(dietaryFor(request)),
    explicitIngredients: Object.freeze(requirements.ingredients),
    methods: Object.freeze(requirements.methods),
    exclusions: Object.freeze(requirements.exclusions),
  });
}

export function createTaskIdentity(message: string): CreationTaskIdentity | null {
  const requestedDish = extractRequestedDish(message);
  if (!requestedDish) return null;
  const requirements = explicitRequirements(message);
  return buildTaskIdentity(requestedDish, message, requirements);
}

/**
 * Builds the authoritative task identity for an already-extracted dish name
 * (for example the title of a recipe proposed in conversation). Unlike
 * `createTaskIdentity(message)`, this preserves commas and full title wording
 * instead of applying request-clause trimming to an owner request.
 */
export function createTaskIdentityFromDish(dish: string): CreationTaskIdentity | null {
  const requestedDish = normalized(dish).slice(0, 120);
  if (!requestedDish || /\?/.test(requestedDish) || isNutritionOperationRequest(requestedDish)) return null;
  return buildTaskIdentity(requestedDish, `Create a recipe for ${requestedDish}`, {
    ingredients: [],
    methods: [],
    exclusions: [],
  });
}

export interface TaskDraftEvidence {
  readonly title: string;
  readonly description?: string;
  readonly ingredients?: readonly { readonly name: string }[];
  readonly steps?: readonly { readonly text: string }[];
  readonly cuisine?: string;
  readonly category?: string;
}

export type TaskMatch = 'match' | 'review' | 'reject';

export type TaskConstraintKind =
  | 'missing_ingredient'
  | 'excluded_ingredient'
  | 'dietary'
  | 'missing_method';

export interface TaskMatchResult {
  readonly decision: TaskMatch;
  readonly reason: string;
  readonly requestedGroups: readonly string[];
  readonly draftGroups: readonly string[];
  readonly requestedForms: readonly string[];
  readonly draftForms: readonly string[];
  /** Set when a mandatory user constraint is not satisfied. */
  readonly constraint?: TaskConstraintKind;
  /** Required ingredient/method/dietary labels that were not satisfied. */
  readonly missingRequirements?: readonly string[];
}

export interface TaskRequirementChange {
  readonly add: readonly string[];
  readonly remove: readonly string[];
}

function clauseList(value: string): string[] {
  return normalized(value)
    .split(/,|\band\b/i)
    .map((part) => part.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function requirementTokens(value: string): string[] {
  return dishTokens(value).filter((token) => !GENERIC_TOKENS.has(token));
}

/**
 * Explicit ingredient requirements are evaluated against ONE structured
 * ingredient entry at a time. Every substantive token in a multi-word
 * requirement must belong to that same ingredient segment. This prevents
 * incidental modifier overlap ("red onions" for "red bell peppers") and
 * prevents words from separate ingredients from being combined into a match.
 * Singular/plural forms and preparation descriptors continue to work via the
 * shared normalization.
 */
export function ingredientRequirementSatisfied(
  requirement: string,
  ingredientNames: readonly string[],
): boolean {
  const requiredTokens = requirementTokens(requirement);
  if (requiredTokens.length === 0) return true;
  for (const ingredientName of ingredientNames) {
    // A single authored line may list two ingredients. Evaluate each segment
    // independently; never pool tokens across them.
    const segments = normalized(ingredientName).split(/,|;|\band\b/i);
    for (const segment of segments) {
      const presentTokens = new Set(tokenize(segment));
      if (requiredTokens.every((token) => presentTokens.has(token))) return true;
    }
  }
  return false;
}

function requirementIsRemoved(requirement: string, removeClause: string): boolean {
  const requiredGroups = groupsFor(requirement);
  const removedGroups = groupsFor(removeClause);
  if (requiredGroups.some((group) => removedGroups.includes(group))) return true;
  const requiredTokens = new Set(requirementTokens(requirement));
  const removedTokens = new Set(requirementTokens(removeClause));
  if (requiredTokens.size === 0 || removedTokens.size === 0) return false;
  return [...removedTokens].some((token) => requiredTokens.has(token))
    || [...requiredTokens].some((token) => removedTokens.has(token));
}

function withRequirementChange(
  identity: CreationTaskIdentity,
  change: TaskRequirementChange,
): CreationTaskIdentity {
  const additions = change.add
    .map((value) => value.trim())
    .filter((value) => value && requirementTokens(value).length > 0);
  const removals = change.remove
    .map((value) => value.trim())
    .filter((value) => value && requirementTokens(value).length > 0);
  const matchedRemovals = removals.filter((remove) =>
    identity.explicitIngredients.some((requirement) => requirementIsRemoved(requirement, remove)),
  );
  const explicitIngredients = identity.explicitIngredients.filter(
    (requirement) => !matchedRemovals.some((remove) => requirementIsRemoved(requirement, remove)),
  );
  for (const addition of additions) {
    if (!explicitIngredients.some((existing) => requirementIsRemoved(existing, addition))) {
      explicitIngredients.push(addition);
    }
  }
  const exclusions = [...identity.exclusions];
  for (const removal of matchedRemovals) {
    if (!exclusions.some((existing) => requirementIsRemoved(existing, removal))) exclusions.push(removal);
  }
  return Object.freeze({
    ...identity,
    explicitIngredients: Object.freeze(explicitIngredients.slice(0, 16)),
    exclusions: Object.freeze(exclusions.slice(0, 16)),
  });
}

/** Extracts an explicit ingredient replacement/removal/addition from a refinement turn. */
export function extractRequirementChange(message: string): TaskRequirementChange | null {
  const text = normalized(message);
  const added: string[] = [];
  const removed: string[] = [];
  // Replacement forms are unambiguous and may contain a second "and" list.
  const replace = /\breplace\s+(?:the\s+)?([^.;!?]+?)\s+with\s+([^.;!?]+)/i.exec(text)
    ?? /\bswap\s+([^.;!?]+?)\s+for\s+([^.;!?]+)/i.exec(text);
  if (replace?.[1] && replace?.[2]) {
    removed.push(...clauseList(replace[1]));
    added.push(...clauseList(replace[2]));
  } else {
    const instead = /\buse\s+([^.;!?]+?)\s+instead\s+of\s+([^.;!?]+)/i.exec(text);
    if (instead?.[1] && instead?.[2]) {
      removed.push(...clauseList(instead[2]));
      added.push(...clauseList(instead[1]));
    }
  }
  // Add/remove commands are evaluated per clause so a serving or dish change
  // later in the same sentence cannot become a phantom ingredient.
  const clauses = text.split(/[,;]+|\s+and\s+/i).map((part) => part.trim()).filter(Boolean);
  for (const clause of clauses) {
    const remove = /^(?:please\s+)?(?:remove|omit|drop|leave out|skip)\s+(?:the\s+)?(.+)$/i.exec(clause)
      ?? /^(?:please\s+)?(?:okay|fine|alright)\s+(?:to\s+)?(?:leave out|omit|skip|without)\s+(?:the\s+)?(.+)$/i.exec(clause)
      ?? /^(?:please\s+)?without\s+(?:the\s+)?(.+)$/i.exec(clause);
    if (remove?.[1]) {
      removed.push(...clauseList(remove[1]));
      continue;
    }
    const add = /^(?:please\s+)?(?:add|include)\s+(?:the\s+)?(.+)$/i.exec(clause);
    if (add?.[1]) added.push(...clauseList(add[1]));
  }
  const unique = (values: readonly string[]) => [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  const nextAdd = unique(added);
  const nextRemove = unique(removed);
  if (nextAdd.length === 0 && nextRemove.length === 0) return null;
  return Object.freeze({
    remove: Object.freeze(nextRemove.slice(0, 8)),
    add: Object.freeze(nextAdd.slice(0, 8)),
  });
}

/** Merges newly stated dietary requirements into the existing task. */
export function applyDietaryChange(
  identity: CreationTaskIdentity | null,
  message: string,
): CreationTaskIdentity | null {
  if (!identity) return identity;
  const next = dietaryFor(message);
  if (next.length === 0) return identity;
  const merged = new Set([...identity.dietary, ...next]);
  if (merged.size === identity.dietary.length) return identity;
  return Object.freeze({ ...identity, dietary: Object.freeze([...merged]) });
}

/** Applies an owner-authorized requirement change without changing the dish. */
export function applyRequirementChange(
  identity: CreationTaskIdentity | null,
  change: TaskRequirementChange | null,
): CreationTaskIdentity | null {
  if (!identity || !change) return identity;
  if (change.add.length === 0 && change.remove.length === 0) return identity;
  return withRequirementChange(identity, change);
}

function evidenceText(draft: TaskDraftEvidence | string): string {
  if (typeof draft === 'string') return draft;
  return [
    draft.title,
    draft.description ?? '',
    draft.cuisine ?? '',
    draft.category ?? '',
    ...(draft.ingredients ?? []).map((ingredient) => ingredient.name),
    ...(draft.steps ?? []).map((step) => step.text),
  ].join(' ');
}

function ingredientNamesText(draft: TaskDraftEvidence | string): string {
  if (typeof draft === 'string') return '';
  return (draft.ingredients ?? []).map((ingredient) => ingredient.name).join(' ');
}

function ingredientNamesForMatching(draft: TaskDraftEvidence | string): string[] {
  if (typeof draft === 'string') return [];
  return (draft.ingredients ?? []).map((ingredient) => ingredient.name);
}

function methodSatisfied(text: string, method: string): boolean {
  const aliases = METHOD_ALIASES[method] ?? [method];
  const lowered = text.toLowerCase();
  return aliases.some((alias) => lowered.includes(alias));
}

function hasConflictingMethod(text: string, requestedMethods: readonly string[]): boolean {
  const lowered = text.toLowerCase();
  for (const [method, aliases] of Object.entries(METHOD_ALIASES)) {
    if (requestedMethods.includes(method)) continue;
    if (aliases.some((alias) => lowered.includes(alias))) return true;
  }
  return false;
}

function titleOverlap(identity: CreationTaskIdentity, title: string): number {
  const generated = new Set(dishTokens(title));
  if (generated.size === 0) return 0;
  const shared = identity.tokens.filter((token) => generated.has(token)).length;
  return shared / Math.max(1, identity.tokens.length);
}

export function classifyDraftAgainstTask(
  identity: CreationTaskIdentity | null,
  draft: TaskDraftEvidence | string,
): TaskMatchResult {
  if (identity === null || identity.tokens.length === 0) {
    return { decision: 'match', reason: 'no_distinctive_task_identity', requestedGroups: [], draftGroups: [], requestedForms: [], draftForms: [] };
  }
  const title = typeof draft === 'string' ? draft : draft.title;
  const text = evidenceText(draft);
  const draftGroups = groupsFor(text);
  const draftForms = formsFor(`${title} ${typeof draft === 'string' ? '' : `${draft.category ?? ''} ${draft.description ?? ''} ${(draft.steps ?? []).map((step) => step.text).join(' ')}`}`);
  const titleScore = titleOverlap(identity, title);
  const phrase = identity.requestedDish.toLowerCase();
  const exactPhrase = title.toLowerCase().includes(phrase);

  // Explicit dietary requirements are hard constraints, not title wording.
  for (const diet of identity.dietary) {
    if (diet === 'vegetarian' && draftGroups.some((group) => ['fish', 'shellfish', 'poultry', 'beef', 'pork', 'lamb'].includes(group))) {
      return { decision: 'reject', reason: 'dietary_conflict', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
    }
    if (diet === 'vegan' && draftGroups.some((group) => ['fish', 'shellfish', 'poultry', 'beef', 'pork', 'lamb', 'dairy', 'egg'].includes(group))) {
      return { decision: 'reject', reason: 'dietary_conflict', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
    }
    if (diet === 'dairy_free' && draftGroups.includes('dairy')) {
      return { decision: 'reject', reason: 'dietary_conflict', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
    }
    if (diet === 'gluten_free') {
      const ingredientText = ingredientNamesText(draft);
      if (/\b(?:wheat|flour|barley|rye|breadcrumbs?|bread|pasta|noodle|couscous)\b/i.test(ingredientText) && !/\bgluten[- ]free\b/i.test(ingredientText)) {
        return { decision: 'reject', reason: 'dietary_conflict', constraint: 'dietary', missingRequirements: ['gluten-free'], requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
      }
    }
  }

  const excludedGroups = groupsFor(identity.exclusions.join(' '));
  if (excludedGroups.some((group) => draftGroups.includes(group))) {
    return { decision: 'reject', reason: 'explicit_exclusion_conflict', constraint: 'excluded_ingredient', missingRequirements: identity.exclusions, requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  // Positive explicit ingredients are hard requirements. They are evaluated
  // ONLY against structured ingredient names, never the provider title.
  const ingredientNames = ingredientNamesForMatching(draft);
  const unsatisfiedIngredients = identity.explicitIngredients.filter(
    (requirement) => !ingredientRequirementSatisfied(requirement, ingredientNames),
  );
  if (unsatisfiedIngredients.length > 0) {
    return { decision: 'reject', reason: 'explicit_ingredient_missing', constraint: 'missing_ingredient', missingRequirements: Object.freeze(unsatisfiedIngredients), requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  const draftPrimaryGroups = primaryGroupsFor(text);
  const titlePrimaryGroups = primaryGroupsFor(title);
  const titleConflictsWithRequest = identity.primaryGroups.length > 0 &&
    titlePrimaryGroups.length > 0 &&
    !titlePrimaryGroups.some((group) => identity.primaryGroups.includes(group)) &&
    titleScore < 0.35;
  if (titleConflictsWithRequest) {
    // A provider title that declares a different principal food cannot be
    // rescued by unrelated/mismatched structured content. This is the guard
    // against contradictory "chickpea title, catfish ingredients" output.
    return { decision: 'reject', reason: 'title_principal_conflict', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  const groupMatch = identity.primaryGroups.length === 0
    ? null
    : identity.primaryGroups.some((group) => draftPrimaryGroups.includes(group));
  const formMatch = identity.forms.length === 0
    ? null
    : identity.forms.some((form) => draftForms.includes(form));
  const missingMethods = identity.methods.filter((method) => !methodSatisfied(text, method));
  if (missingMethods.length > 0 && hasConflictingMethod(text, identity.methods)) {
    return { decision: 'reject', reason: 'explicit_method_conflict', constraint: 'missing_method', missingRequirements: Object.freeze(missingMethods), requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  const methodPresent = missingMethods.length === 0;

  if (exactPhrase || titleScore >= 0.75) {
    return { decision: methodPresent ? 'match' : 'review', reason: methodPresent ? (exactPhrase ? 'exact_dish_phrase' : 'strong_title_overlap') : 'explicit_method_unverified', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  if (groupMatch === true) {
    if (formMatch === false || !methodPresent) {
      return { decision: 'review', reason: 'principal_match_with_variation', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
    }
    return { decision: 'match', reason: 'principal_food_match', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  if (groupMatch === false) {
    const animalGroups = new Set(['fish', 'shellfish', 'poultry', 'beef', 'pork', 'lamb']);
    const requestedAnimal = identity.primaryGroups.some((group) => animalGroups.has(group));
    const draftAnimal = draftPrimaryGroups.some((group) => animalGroups.has(group));
    // A different animal protein is a genuinely unrelated dish even when the
    // cooking method or title word ("Fried ...") happens to match.
    if (requestedAnimal && draftAnimal) {
      return { decision: 'reject', reason: 'different_animal_protein', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
    }
    // A structurally plausible substitution (same form/title, plant substitution,
    // or principal replacement) is eligible for explicit review, never silently
    // equated with the requested food.
    if (formMatch === true || titleScore >= 0.5) {
      return { decision: 'review', reason: 'principal_substitution', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
    }
    return { decision: 'reject', reason: 'principal_food_absent', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
  }
  // No principal-food word in the request: rely on form + distinctive title
  // words, but keep explicit ingredient/method requirements as review gates.
  if (formMatch === true || titleScore >= 0.5) {
    return {
      decision: methodPresent ? 'match' : 'review',
      reason: methodPresent ? 'form_or_title_match' : 'explicit_method_unverified',
      requestedGroups: identity.principalGroups,
      draftGroups,
      requestedForms: identity.forms,
      draftForms,
    };
  }
  return { decision: 'reject', reason: 'no_culinary_identity_match', requestedGroups: identity.principalGroups, draftGroups, requestedForms: identity.forms, draftForms };
}

export class CreationTaskMismatchError extends Error {
  readonly requestedDish: string;
  readonly generatedTitle: string;
  constructor(requestedDish: string, generatedTitle: string) {
    super(`The provider returned "${generatedTitle}" instead of the requested "${requestedDish}". Your existing draft was kept unchanged.`);
    this.name = 'CreationTaskMismatchError';
    this.requestedDish = requestedDish;
    this.generatedTitle = generatedTitle;
  }
}

export class CreationTaskRequirementError extends Error {
  readonly constraint: TaskConstraintKind;
  readonly missingRequirements: readonly string[];
  constructor(identity: CreationTaskIdentity | null, result: TaskMatchResult) {
    const missing = (result.missingRequirements ?? []).join(', ');
    const dish = identity?.requestedDish ?? 'the requested recipe';
    const detail = result.constraint === 'missing_ingredient'
      ? `This draft leaves out explicitly required ingredient${missing.includes(',') ? 's' : ''}: ${missing}.`
      : result.constraint === 'excluded_ingredient'
        ? `This draft includes ingredient${missing.includes(',') ? 's' : ''} you explicitly excluded: ${missing}.`
        : result.constraint === 'dietary'
          ? `This draft conflicts with your required diet: ${missing}.`
          : result.constraint === 'missing_method'
            ? `This draft does not use the explicitly requested cooking method: ${missing}.`
            : 'This draft does not satisfy an explicit requirement.';
    super(`${detail} It cannot be saved as ${dish}. Ask Shiso to correct it, or explicitly replace or remove the requirement.`);
    this.name = 'CreationTaskRequirementError';
    this.constraint = result.constraint ?? 'missing_ingredient';
    this.missingRequirements = Object.freeze([...(result.missingRequirements ?? [])]);
  }
}

/** Backwards-compatible boolean: `review` is still eligible, `reject` is not. */
export function draftMatchesTask(identity: CreationTaskIdentity | null, draft: TaskDraftEvidence | string): boolean {
  return classifyDraftAgainstTask(identity, draft).decision !== 'reject';
}

export function assertDraftMatchesTask(identity: CreationTaskIdentity | null, draft: TaskDraftEvidence | string): void {
  if (draftMatchesTask(identity, draft)) return;
  throw new CreationTaskMismatchError(identity?.requestedDish ?? 'requested dish', typeof draft === 'string' ? draft : draft.title);
}
