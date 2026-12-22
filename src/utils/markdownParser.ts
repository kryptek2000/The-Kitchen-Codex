import { load as yamlLoad, dump as yamlDump } from 'js-yaml';
import {
  ObsidianRecipe,
  ParsedIngredient,
  RecipeStep,
  ObsidianCallout,
  MealPlanDay,
  ShoppingCategoryGroup,
  RecipeNutrition,
  VaultNote,
} from '../types';
import { obsidianToCanonicalRecipe, canonicalToObsidianRecipe } from '../schema/legacyAdapter';
import { parseFraction } from '../schema/recipeValidator';
import { parseRawIngredientMeasurementParts } from './measurements';
import type { NutritionSource, NutritionConfidence } from '../schema/recipeSchema';
import {
  CODEX_NUTRITION_FRONTMATTER_KEY,
  MARKDOWN_UNSAFE_MESSAGE,
  decodeCodexNutrition,
  encodeCodexNutrition,
  toInertValue,
  type AdvancedNutritionBlock,
} from '../core/nutritionV2';

/** Valid nutrition provenance authorities; used to gate parsing (never invented). */
const NUTRITION_SOURCE_VALUES: ReadonlyArray<string> = [
  'ai_estimate',
  'offline_heuristic',
  'user_defined',
  'source_metadata',
  'database',
];
/** Valid confidence levels; used to gate parsing (never invented). */
const NUTRITION_CONFIDENCE_VALUES: ReadonlyArray<string> = ['high', 'medium', 'low', 'unknown'];

/**
 * Parses fraction strings (e.g., "1 1/2", "3/4", "0.5", "½", "1 ½") into decimal numbers.
 *
 * This is a shared, single implementation of fraction parsing. The real parser
 * lives in `schema/recipeValidator.ts` (`parseFraction`), which already handles
 * unicode fractions, mixed numbers, hyphenated mixed numbers ("1-1/2"), and
 * finite-number guards. It is a strict superset of the historical local logic,
 * so delegating here removes a duplicated parser without changing behavior for
 * any already-correct input (and fixes "1-1/2", which previously degraded to 1).
 */
export function parseFractionToDecimal(str: string): number | null {
  return parseFraction(str);
}

/**
 * Converts decimal number into nice fraction or rounded decimal for display
 */
export function formatAmount(val: number): string {
  if (val <= 0) return '';
  
  const whole = Math.floor(val);
  const frac = val - whole;
  
  // Test common cooking fractions with tolerance
  const fractions: [number, string][] = [
    [1 / 8, '1/8'],
    [1 / 4, '1/4'],
    [1 / 3, '1/3'],
    [3 / 8, '3/8'],
    [1 / 2, '1/2'],
    [5 / 8, '5/8'],
    [2 / 3, '2/3'],
    [3 / 4, '3/4'],
    [7 / 8, '7/8'],
  ];

  // Close to integer
  if (Math.abs(frac) < 0.025) {
    return whole.toString();
  }
  if (Math.abs(frac - 1) < 0.025) {
    return (whole + 1).toString();
  }

  for (const [fracVal, str] of fractions) {
    if (Math.abs(frac - fracVal) < 0.035) {
      return whole > 0 ? `${whole} ${str}` : str;
    }
  }

  const rounded = Math.round(val * 100) / 100;
  return rounded.toString();
}

/**
 * Strips any hyperlinks, wikilinks [[...]], markdown tags, or URL formatting
 * so that only the clean recipe title name is returned.
 */
export function cleanRecipeTitle(raw: any, fileName?: string): string {
  let title = typeof raw === 'string' ? raw.trim() : '';
  if (!title && fileName) {
    title = fileName.replace(/\.md$/i, '').trim();
  }
  if (!title) {
    return 'Untitled Recipe';
  }

  // 1. Strip Markdown links: [Recipe Name](https://...) -> Recipe Name
  title = title.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // 2. Strip Wikilinks: [[Recipe Name|Alias]] -> Alias or [[Recipe Name]] -> Recipe Name
  title = title.replace(/\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => (alias || target).trim());

  // 3. Strip standalone brackets if any remain
  title = title.replace(/[\[\]]/g, '');

  // 4. Strip HTML tags
  title = title.replace(/<[^>]+>/g, '');

  // 5. Strip raw URLs if title is just a URL
  title = title.replace(/^https?:\/\/[^\s]+$/i, (url) => {
    try {
      const parsed = new URL(url);
      const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
      return lastSeg ? decodeURIComponent(lastSeg).replace(/[-_]/g, ' ') : 'Recipe';
    } catch {
      return 'Recipe';
    }
  });

  // 6. Strip markdown headings (# Title -> Title) or formatting (*Title* -> Title)
  title = title.replace(/^#+\s*/, '');
  title = title.replace(/[*_~`]/g, '');

  // 7. Strip trailing .md
  title = title.replace(/\.md$/i, '');

  return title.trim() || 'Untitled Recipe';
}

/**
 * Coerces a loosely-typed frontmatter value into a strict boolean favorite flag.
 * Absence / null / empty / unrecognized values are treated as `false`.
 */
function parseBooleanLike(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === 'yes' || normalized === '1' || normalized === 'on';
  }
  return value !== null && value !== undefined && value !== '';
}

/**
 * Helper to find field value across multiple potential keys in an object (case-insensitive, ignoring underscores and hyphens)
 */
function findFlexibleKey(obj: Record<string, any>, candidateKeys: string[]): any {
  if (!obj || typeof obj !== 'object') return undefined;
  
  const normalizedCandidateKeys = candidateKeys.map((k) => k.toLowerCase().replace(/[-_\s]/g, ''));
  
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined && value !== null && value !== '') {
      const normalizedKey = key.toLowerCase().replace(/[-_\s]/g, '');
      if (normalizedCandidateKeys.includes(normalizedKey)) {
        return value;
      }
    }
  }
  return undefined;
}

/**
 * Deletes alternate/redundant frontmatter keys that match alias variants of a canonical key,
 * preventing duplicate frontmatter fields (e.g. `prepTime:` and `prep_time:`).
 */
function cleanAlternateFrontmatterKeys(obj: Record<string, any>, canonicalKey: string, aliasKeys: string[]): void {
  if (!obj || typeof obj !== 'object') return;
  const normalizedAliases = aliasKeys.map((k) => k.toLowerCase().replace(/[-_\s]/g, ''));
  for (const key of Object.keys(obj)) {
    const normalizedKey = key.toLowerCase().replace(/[-_\s]/g, '');
    if (normalizedAliases.includes(normalizedKey) && key !== canonicalKey) {
      delete obj[key];
    }
  }
}

/**
 * Extracts a metadata string or number from Markdown body lines like:
 * - **Prep time:** 15 mins
 * - Cook: 30 minutes
 * - Yield: 4 servings
 */
function extractFromBodyRegex(content: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = content.match(pattern);
    if (match && match[1]) {
      const val = match[1].trim().replace(/^[:\-–]\s*/, '').trim();
      if (val) return val;
    }
  }
  return undefined;
}

/**
 * Generates regexes that match Markdown-formatted timing lines with optional
 * markdown emphasis (bold/italic), optional list markers, optional colon inside/outside
 * emphasis, and optional spacing before/after colon.
 */
function buildTimingRegex(labelPattern: string): RegExp[] {
  return [
    // Variant 1: Colon inside bold/italic e.g. `**Prep:** 15 mins` or `- **Prep time:** 15 mins`
    new RegExp(
      `(?:^|\\n)\\s*(?:[-*•+]\\s+)?(?:\\*{1,2}|_{1,2})\\s*(?:${labelPattern})\\s*[:\\-–]\\s*(?:\\*{1,2}|_{1,2})\\s*([0-9]+[^\\n\\r,;|]+)`,
      'i'
    ),
    // Variant 2: Colon outside bold/italic or plain e.g. `Prep: 15 mins`, `**Prep**: 15 mins`, `**Prep** : 15 mins`, `- **Prep time** : 15 mins`
    new RegExp(
      `(?:^|\\n)\\s*(?:[-*•+]\\s+)?(?:\\*{1,2}|_{1,2})?\\s*(?:${labelPattern})\\s*(?:\\*{1,2}|_{1,2})?\\s*[:\\-–]\\s*([0-9]+[^\\n\\r,;|]+)`,
      'i'
    ),
  ];
}

/**
 * Extracts prep time accurately from frontmatter, dataview fields, or body text
 */
export function extractPrepTime(
  frontmatter: Record<string, any>,
  dataview: Record<string, string>,
  content: string
): string | undefined {
  const fmVal = findFlexibleKey(frontmatter, [
    'prep_time', 'prepTime', 'prep-time', 'prep', 'preptime',
    'preparation_time', 'preparation', 'prep_duration', 'preparationTime'
  ]);
  if (fmVal !== undefined) return String(fmVal).trim();

  const dvVal = findFlexibleKey(dataview, [
    'prep_time', 'prepTime', 'prep-time', 'prep', 'preptime',
    'preparation_time', 'preparation', 'prep_duration'
  ]);
  if (dvVal !== undefined) return String(dvVal).trim();

  const bodyVal = extractFromBodyRegex(
    content,
    buildTimingRegex('prep(?:\\s*time|\\s*duration)?|preparation(?:\\s*time)?')
  );
  if (bodyVal) return bodyVal;

  return undefined;
}

/**
 * Extracts cook time accurately from frontmatter, dataview fields, or body text
 */
export function extractCookTime(
  frontmatter: Record<string, any>,
  dataview: Record<string, string>,
  content: string
): string | undefined {
  const fmVal = findFlexibleKey(frontmatter, [
    'cook_time', 'cookTime', 'cook-time', 'cook', 'cooktime',
    'cooking_time', 'cooking', 'bake_time', 'bakeTime', 'bake-time', 'bake', 'cookingTime'
  ]);
  if (fmVal !== undefined) return String(fmVal).trim();

  const dvVal = findFlexibleKey(dataview, [
    'cook_time', 'cookTime', 'cook-time', 'cook', 'cooktime',
    'cooking_time', 'cooking', 'bake_time', 'bakeTime', 'bake'
  ]);
  if (dvVal !== undefined) return String(dvVal).trim();

  const bodyVal = extractFromBodyRegex(
    content,
    buildTimingRegex('cook(?:\\s*time|\\s*duration)?|cooking(?:\\s*time)?|bake(?:\\s*time)?')
  );
  if (bodyVal) return bodyVal;

  return undefined;
}

/**
 * Extracts total time accurately
 */
export function extractTotalTime(
  frontmatter: Record<string, any>,
  dataview: Record<string, string>,
  content: string
): string | undefined {
  const fmVal = findFlexibleKey(frontmatter, [
    'total_time', 'totalTime', 'total-time', 'total', 'time', 'ready_in', 'readyIn'
  ]);
  if (fmVal !== undefined) return String(fmVal).trim();

  const dvVal = findFlexibleKey(dataview, [
    'total_time', 'totalTime', 'total-time', 'total', 'time', 'ready_in'
  ]);
  if (dvVal !== undefined) return String(dvVal).trim();

  const bodyVal = extractFromBodyRegex(
    content,
    buildTimingRegex('total(?:\\s*time)?|ready\\s*in')
  );
  if (bodyVal) return bodyVal;

  return undefined;
}

/**
 * Parses an explicit person-serving count (integer/number, "4 servings",
 * "Serves 4", "6 people"). Ranges and descriptive item yields ("12 cheese
 * balls", "3 to 6 servings", "about 30 cookies") intentionally return undefined.
 */
function parsePersonServingCount(rawVal: unknown): number | undefined {
  if (rawVal === undefined || rawVal === null || rawVal === '') return undefined;
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) && rawVal > 0 ? Math.round(rawVal) : undefined;
  }
  const str = String(rawVal).trim();
  if (!str) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const num = Number(str);
    return Number.isFinite(num) && num > 0 ? Math.round(num) : undefined;
  }
  if (/(?:^|\D)\d+(?:\.\d+)?\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?(?=\s|$|[^\d])/i.test(str)) {
    return undefined;
  }
  const patterns = [
    /^\s*serves\s+(\d+(?:\.\d+)?)\b/i,
    /\b(\d+(?:\.\d+)?)\s*(?:servings?|portions?|people|persons?)\b/i,
    /\b(?:servings?|portions?)\s*[:\-]?\s*(\d+(?:\.\d+)?)\b/i,
  ];
  for (const pattern of patterns) {
    const match = str.match(pattern);
    if (match?.[1]) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
    }
  }
  return undefined;
}

function cleanYieldLabelText(rawVal: unknown): string | undefined {
  if (rawVal === undefined || rawVal === null || rawVal === '') return undefined;
  if (typeof rawVal !== 'string') return undefined;
  const str = rawVal.trim();
  if (!str || /^\d+(?:\.\d+)?$/.test(str)) return undefined;
  return str;
}

/**
 * Extracts authored descriptive or ranged yield labels. Simple person-serving
 * yields stay numeric via extractServings and are not duplicated as labels.
 */
export function extractYieldLabel(
  frontmatter: Record<string, any>,
  dataview: Record<string, string>,
  content: string
): string | undefined {
  const rawVal =
    findFlexibleKey(frontmatter, ['yield', 'yield_label', 'yieldLabel', 'yield_text', 'yieldText']) ??
    findFlexibleKey(dataview, ['yield', 'yield_label', 'yieldLabel', 'yield_text', 'yieldText']) ??
    extractFromBodyRegex(content, [
      /(?:^|\n)\s*[-*•]?\s*(?:\*{1,2}|_{1,2})?(?:yield|yields|makes)\s*(?:\*{1,2}|_{1,2})?[:\-–]\s*([^\n\r,;|]+)/i
    ]);
  const label = cleanYieldLabelText(rawVal);
  if (!label) return undefined;
  if (parsePersonServingCount(label) !== undefined) return undefined;
  return label;
}

/**
 * Extracts servings accurately as a parsed person-serving count.
 * Descriptive item yields and ranges never become a numeric serving count.
 */
export function extractServings(
  frontmatter: Record<string, any>,
  dataview: Record<string, string>,
  content: string
): number | undefined {
  const yieldRaw =
    findFlexibleKey(frontmatter, ['yield', 'yields', 'makes']) ??
    findFlexibleKey(dataview, ['yield', 'yields', 'makes']);

  if (yieldRaw !== undefined && yieldRaw !== null && yieldRaw !== '') {
    const yieldLabel = cleanYieldLabelText(yieldRaw);
    if (yieldLabel) {
      // An authored descriptive/range yield is authoritative and never turns
      // into an invented person-serving count, even if an older save also has
      // a numeric `servings` key.
      return parsePersonServingCount(yieldLabel);
    }
    const direct = parsePersonServingCount(yieldRaw);
    if (direct !== undefined) return direct;
  }

  const explicitServings =
    findFlexibleKey(frontmatter, ['servings', 'serving', 'serves', 'portion', 'portions']) ??
    findFlexibleKey(dataview, ['servings', 'serving', 'serves', 'portions']);
  if (explicitServings !== undefined && explicitServings !== null && explicitServings !== '') {
    return parsePersonServingCount(explicitServings);
  }

  const bodyVal = extractFromBodyRegex(content, [
    /(?:^|\n)\s*[-*•]?\s*(?:\*{1,2}|_{1,2})?(?:servings?|yields?|serves|makes|portions?)\s*(?:\*{1,2}|_{1,2})?[:\-–]\s*([^\n\r,;|]+)/i
  ]);
  return parsePersonServingCount(bodyVal);
}

/**
 * Extracts calories accurately (number or string) without inventing values
 */
export function extractCalories(
  frontmatter: Record<string, any>,
  dataview: Record<string, string>,
  content: string
): string | number | undefined {
  const rawVal =
    findFlexibleKey(frontmatter, [
      'calories', 'calorie', 'kcal', 'energy', 'nutrition_calories', 'cal', 'calories_per_serving'
    ]) ??
    findFlexibleKey(dataview, [
      'calories', 'calorie', 'kcal', 'energy', 'cal'
    ]) ??
    extractFromBodyRegex(content, [
      /(?:^|\n)\s*[-*•]?\s*(?:\*{1,2}|_{1,2})?(?:calories?|kcal|energy)\s*(?:\*{1,2}|_{1,2})?[:\-–]\s*([^\n\r,;|]+)/i
    ]);

  if (rawVal !== undefined && rawVal !== null && rawVal !== '') {
    if (typeof rawVal === 'number' && !isNaN(rawVal)) {
      return rawVal;
    }
    const cleanStr = String(rawVal).replace(/kcal|cal/gi, '').trim();
    const num = parseInt(cleanStr, 10);
    if (!isNaN(num) && num > 0) {
      return num;
    }
    return String(rawVal).trim();
  }

  return undefined;
}

/**
 * Detects and parses an ingredient line
 */
export function parseIngredientLine(line: string): ParsedIngredient {
  const isChecked = /^[-*+]\s*\[[xX]\]/.test(line);
  const cleanLine = line.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, '').trim();

  // Wikilink extraction: [[Ingredient Name]] or [[Ingredient/Path|Alias]]
  const wikilinkMatch = cleanLine.match(/\[\[(.*?)\]\]/);
  const wikilink = wikilinkMatch ? wikilinkMatch[1].trim() : undefined;
  let wikilinkTarget: string | undefined = undefined;
  let wikilinkAlias: string | undefined = undefined;

  if (wikilink) {
    if (wikilink.includes('|')) {
      const parts = wikilink.split('|');
      wikilinkTarget = parts[0].trim();
      const alias = parts.slice(1).join('|').trim();
      wikilinkAlias = alias && alias !== wikilinkTarget ? alias : undefined;
    } else {
      wikilinkTarget = wikilink;
      wikilinkAlias = undefined;
    }
  }

  // ONE shared leading-unit recognizer (never a prefix match: `slice` never
  // consumes `slices`, `g` never consumes `garlic`, `can` never consumes
  // `candy`). Count / culinary measures are consumed so the food name is clean.
  const parts = parseRawIngredientMeasurementParts(cleanLine, { includeCount: true });
  const name = parts.name.trim();

  return {
    original: cleanLine,
    amount: parts.amount,
    unit: (parts.unit ?? '').toLowerCase(),
    name: name || cleanLine,
    wikilink,
    wikilinkTarget,
    wikilinkAlias,
    isChecked,
  };
}

/**
 * Conservative singularization for KNOWN cooking units only. This is applied
 * only when the scaled amount is exactly 1 and the token is a recognized unit,
 * so it can never alter the meaning of an ingredient noun (e.g. we deliberately
 * do not touch "eggs", "oats", "greens", etc.).
 */
const SINGULAR_UNIT: Record<string, string> = {
  tablespoons: 'tablespoon',
  teaspoons: 'teaspoon',
  cups: 'cup',
  ounces: 'ounce',
  pounds: 'pound',
  grams: 'gram',
  kilograms: 'kilogram',
  milliliters: 'milliliter',
  liters: 'liter',
  cloves: 'clove',
  pinches: 'pinch',
  dashes: 'dash',
  slices: 'slice',
  cans: 'can',
  stalks: 'stalk',
  bunches: 'bunch',
  sprigs: 'sprig',
  pieces: 'piece',
  heads: 'head',
  handfuls: 'handful',
};

/**
 * Rescales an ingredient string by ratio (targetServings / currentServings)
 */
export function scaleIngredientText(
  originalText: string,
  currentServings: number,
  targetServings: number
): string {
  if (!currentServings || !targetServings || currentServings === targetServings) {
    return originalText;
  }

  const ratio = targetServings / currentServings;

  // Replace quantities in the beginning or middle.
  // The unit is matched with a REQUIRED leading whitespace so that when there is
  // no unit (e.g. "2 eggs", "4 chicken breasts") the trailing space is left in
  // the remaining text, preserving correct spacing. Previously this consumed the
  // space and produced "1eggs" / "2chicken breasts".
  const units = '(?:tbsp|tablespoon|tablespoons|tsp|teaspoon|teaspoons|cup|cups|oz|ounce|ounces|lb|lbs|pound|pounds|g|gram|grams|kg|kilogram|kilograms|ml|milliliter|milliliters|l|liter|liters|clove|cloves|pinch|pinches|dash|dashes|slice|slices|can|cans|stalk|stalks|bunch|bunches|sprig|sprigs|piece|pieces|head|heads|handful|handfuls)';
  // A trailing \b after the unit prevents the alternation from matching only a
  // singular prefix of a plural unit (e.g. "cup" inside "cups"), which would
  // otherwise leave a stray "s" and defeat singularization.
  const regex = new RegExp(`(\\b\\d+\\s+\\d+\\/\\d+|\\b\\d+\\/\\d+|\\b\\d+\\s*[½⅓⅔¼¾⅛⅜⅝⅞]|[½⅓⅔¼¾⅛⅜⅝⅞]|\\b\\d+(?:\\.\\d+)?)(?:\\s+(${units})\\b)?`, 'gi');

  const scaled = originalText.replace(regex, (match, amountStr, unitStr) => {
    const dec = parseFractionToDecimal(amountStr);
    if (dec !== null && dec > 0) {
      const newAmount = dec * ratio;
      const formatted = formatAmount(newAmount);
      // Singularize a known unit only when the result is exactly "1".
      const unit =
        unitStr && formatted === '1' && SINGULAR_UNIT[unitStr.toLowerCase()]
          ? SINGULAR_UNIT[unitStr.toLowerCase()]
          : unitStr;
      return unit ? `${formatted} ${unit}` : formatted;
    }
    return match;
  });

  return scaled;
}

/**
 * Extracts cooking timer minutes from instruction text
 * E.g., "Simmer for 20 minutes", "Bake for 1 hour", "Rest for 10-15 mins"
 */
export function extractTimerMinutes(text: string): number | null {
  // Matches "20 minutes", "1.5 hours", "45 mins", "1 hour 30 minutes", "15-20 min"
  const hourMinMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:hour|hours|hr|hrs)\s*(?:and\s*)?(\d+)?\s*(?:minutes|minute|mins|min)?/i);
  if (hourMinMatch) {
    const hrs = parseFloat(hourMinMatch[1]) || 0;
    const mins = hourMinMatch[2] ? parseInt(hourMinMatch[2], 10) : 0;
    const total = Math.round(hrs * 60 + mins);
    if (total > 0 && total <= 600) return total;
  }

  const rangeMatch = text.match(/(?:for|about|approx\.?|cook|bake|simmer|roast|fry|rest|boil|chill)\s*(?:about\s*)?(\d+)\s*(?:-|to)\s*(\d+)\s*(?:minutes|minute|mins|min)/i);
  if (rangeMatch) {
    return parseInt(rangeMatch[2], 10); // pick the upper range or average
  }

  const minMatch = text.match(/(\d+)\s*(?:minutes|minute|mins|min)\b/i);
  if (minMatch) {
    const mins = parseInt(minMatch[1], 10);
    if (mins > 0 && mins <= 480) return mins;
  }

  return null;
}

/**
 * Parses full Obsidian Markdown Recipe note into structured ObsidianRecipe
 */
export function parseObsidianRecipeMarkdown(
  rawMarkdown: string,
  fileName: string = 'Untitled Recipe.md',
  filePath: string = 'Untitled Recipe.md',
  fileHandle?: any
): ObsidianRecipe {
  let frontmatter: Record<string, any> = {};
  let content = rawMarkdown;

  // 1. Extract YAML Frontmatter
  const fmMatch = rawMarkdown.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (fmMatch) {
    try {
      const parsedYaml = yamlLoad(fmMatch[1]);
      if (typeof parsedYaml === 'object' && parsedYaml !== null) {
        frontmatter = parsedYaml as Record<string, any>;
      }
    } catch (e) {
      console.warn('YAML parsing error in recipe note:', e);
    }
    content = rawMarkdown.slice(fmMatch[0].length);
  }

  // 2. Extract Dataview inline fields like `[prep_time:: 15m]` or `cook_time:: 20 mins`
  const dataviewFields: Record<string, string> = {};
  const dvRegex = /\[?([a-zA-Z0-9_-]+)::\s*([^\]\n]+)\]?/g;
  let dvMatch;
  while ((dvMatch = dvRegex.exec(content)) !== null) {
    const key = dvMatch[1].trim();
    const val = dvMatch[2].trim();
    dataviewFields[key] = val;
  }

  // 3. Extract Wikilinks
  const wikilinks: string[] = [];
  const wlRegex = /\[\[(.*?)\]\]/g;
  let wlMatch;
  while ((wlMatch = wlRegex.exec(rawMarkdown)) !== null) {
    const link = wlMatch[1].split('|')[0].trim();
    if (link && !wikilinks.includes(link)) {
      wikilinks.push(link);
    }
  }

  // 4. Extract Callouts `> [!tip] Title\n> Content`
  const callouts: ObsidianCallout[] = [];
  const calloutRegex = /^>\s*\[!([a-zA-Z]+)\]\s*([^\n]*)\n((?:>[^\n]*\n?)*)/gm;
  let coMatch;
  while ((coMatch = calloutRegex.exec(content)) !== null) {
    const type = (coMatch[1].toLowerCase() as any) || 'note';
    const title = coMatch[2].trim();
    const body = coMatch[3]
      .split('\n')
      .map((l) => l.replace(/^>\s?/, ''))
      .join('\n')
      .trim();
    callouts.push({
      type: ['tip', 'warning', 'info', 'note', 'quote', 'important'].includes(type) ? type : 'tip',
      title: title || undefined,
      content: body,
    });
  }

  // 5. Title Extraction (Show strictly the clean recipe name, no hyperlinks or wikilinks)
  let rawTitle = frontmatter.title || frontmatter.name;
  if (!rawTitle) {
    const h1Match = content.match(/^#\s+(.+)$/m);
    if (h1Match) {
      rawTitle = h1Match[1].trim();
    } else {
      rawTitle = fileName;
    }
  }
  const title = cleanRecipeTitle(rawTitle, fileName);

  // 6. Tags Extraction
  let rawTags: any[] = [];
  if (Array.isArray(frontmatter.tags)) {
    rawTags = frontmatter.tags;
  } else if (typeof frontmatter.tags === 'string') {
    rawTags = frontmatter.tags.split(',').map((t) => t.trim());
  } else if (frontmatter.tag) {
    rawTags = Array.isArray(frontmatter.tag) ? frontmatter.tag : [frontmatter.tag];
  }
  // Also find inline hashtags `#food/recipes` or `#italian`
  const hashtagRegex = /(?:^|\s)#([a-zA-Z0-9_\-\/]+)/g;
  let htMatch;
  while ((htMatch = hashtagRegex.exec(content)) !== null) {
    const tag = htMatch[1];
    if (tag && !rawTags.includes(tag)) {
      rawTags.push(tag);
    }
  }
  const tags = Array.from(new Set(rawTags.map((t) => String(t).replace(/^#/, '').trim()))).filter(Boolean);

  // 7. Cuisine & Category (Case-insensitive lookup across frontmatter and dataview inline fields)
  // Imported recipes with a source URL preserve genuine absence of source
  // metadata rather than materializing display defaults. Other legacy/generated
  // paths keep their established compatibility defaults.
  const importedSourceMarker =
    typeof frontmatter?.source_url === 'string' && frontmatter.source_url.trim().length > 0;
  const rawCuisineValue =
    findFlexibleKey(frontmatter, ['cuisine']) ?? findFlexibleKey(dataviewFields, ['cuisine']);
  const cuisine = rawCuisineValue !== undefined
    ? rawCuisineValue
    : importedSourceMarker
      ? undefined
      : 'General';
  // Missing metadata is genuinely unknown. Defaulting every recipe to Main
  // Course mislabels generated desserts and baked goods after a save/reopen.
  const rawCategoryValue =
    findFlexibleKey(frontmatter, ['category', 'course']) ?? findFlexibleKey(dataviewFields, ['category', 'course']);
  const category = rawCategoryValue !== undefined
    ? rawCategoryValue
    : importedSourceMarker
      ? undefined
      : 'General';

  // 8. Timings, Servings & Calories (Strict extraction without fake fallback values)
  const prepTime = extractPrepTime(frontmatter, dataviewFields, content);
  const cookTime = extractCookTime(frontmatter, dataviewFields, content);
  const totalTime = extractTotalTime(frontmatter, dataviewFields, content);
  const servings = extractServings(frontmatter, dataviewFields, content);
  const yieldLabel = extractYieldLabel(frontmatter, dataviewFields, content);
  const calories = extractCalories(frontmatter, dataviewFields, content);

  // Nutrition parsing (frontmatter.nutrition or top-level macro fields)
  let nutrition: RecipeNutrition | undefined = undefined;
  if (frontmatter.nutrition && typeof frontmatter.nutrition === 'object') {
    const fn = frontmatter.nutrition;
    const numCal = typeof fn.calories === 'number' ? fn.calories : typeof fn.calories === 'string' ? parseFloat(fn.calories) : undefined;
    const numProt = typeof fn.protein === 'number' ? fn.protein : typeof fn.protein === 'string' ? parseFloat(fn.protein) : undefined;
    const numCarb = typeof fn.carbohydrates === 'number' ? fn.carbohydrates : typeof fn.carbs === 'number' ? fn.carbs : typeof fn.carbohydrates === 'string' ? parseFloat(fn.carbohydrates) : typeof fn.carbs === 'string' ? parseFloat(fn.carbs) : undefined;
    const numFat = typeof fn.fat === 'number' ? fn.fat : typeof fn.fat === 'string' ? parseFloat(fn.fat) : undefined;
    const numFiber = typeof fn.fiber === 'number' ? fn.fiber : typeof fn.fiber === 'string' ? parseFloat(fn.fiber) : undefined;
    const numSodium = typeof fn.sodium === 'number' ? fn.sodium : typeof fn.sodium === 'string' ? parseFloat(fn.sodium) : undefined;
    const numServings = typeof fn.servings === 'number' ? fn.servings : typeof fn.servings === 'string' ? parseFloat(fn.servings) : undefined;
    const confNote = typeof fn.confidenceNote === 'string' ? fn.confidenceNote : undefined;
    // Provenance is only accepted when it is a known enum value; otherwise
    // remain undefined (absence), never inferred.
    const numSource =
      typeof fn.source === 'string' && NUTRITION_SOURCE_VALUES.includes(fn.source)
        ? (fn.source as NutritionSource)
        : undefined;
    const numConfidence =
      typeof fn.confidence === 'string' && NUTRITION_CONFIDENCE_VALUES.includes(fn.confidence)
        ? (fn.confidence as NutritionConfidence)
        : undefined;

    if (numCal !== undefined || numProt !== undefined || numCarb !== undefined || numFat !== undefined || numFiber !== undefined || numSodium !== undefined) {
      nutrition = {
        calories: numCal ?? (typeof calories === 'number' ? calories : typeof calories === 'string' ? parseFloat(calories) : undefined),
        protein: numProt,
        carbohydrates: numCarb,
        fat: numFat,
        fiber: numFiber,
        sodium: numSodium,
        servings: numServings,
        confidenceNote: confNote,
        source: numSource,
        confidence: numConfidence,
      };
    }
  } else if (frontmatter.protein || frontmatter.carbs || frontmatter.carbohydrates || frontmatter.fat || frontmatter.fiber || frontmatter.sodium) {
    nutrition = {
      calories: typeof calories === 'number' ? calories : typeof calories === 'string' ? parseFloat(calories) : undefined,
      protein: typeof frontmatter.protein === 'number' ? frontmatter.protein : typeof frontmatter.protein === 'string' ? parseFloat(frontmatter.protein) : undefined,
      carbohydrates: typeof frontmatter.carbohydrates === 'number' ? frontmatter.carbohydrates : typeof frontmatter.carbs === 'number' ? frontmatter.carbs : typeof frontmatter.carbs === 'string' ? parseFloat(frontmatter.carbs) : undefined,
      fat: typeof frontmatter.fat === 'number' ? frontmatter.fat : typeof frontmatter.fat === 'string' ? parseFloat(frontmatter.fat) : undefined,
      fiber: typeof frontmatter.fiber === 'number' ? frontmatter.fiber : typeof frontmatter.fiber === 'string' ? parseFloat(frontmatter.fiber) : undefined,
      sodium: typeof frontmatter.sodium === 'number' ? frontmatter.sodium : typeof frontmatter.sodium === 'string' ? parseFloat(frontmatter.sodium) : undefined,
    };
  }

  // 9. Difficulty & Rating & Source & Image (Case-insensitive lookup across frontmatter and dataview inline fields)
  const rawDifficulty =
    findFlexibleKey(frontmatter, ['difficulty']) ?? findFlexibleKey(dataviewFields, ['difficulty']);
  const difficulty = (rawDifficulty !== undefined
    ? rawDifficulty
    : importedSourceMarker
      ? undefined
      : 'Medium') as 'Easy' | 'Medium' | 'Hard';
  const rawRating = findFlexibleKey(frontmatter, ['rating']) ?? findFlexibleKey(dataviewFields, ['rating']);
  let rating: number;
  if (rawRating === undefined || rawRating === null || rawRating === '') {
    rating = 0;
  } else if (typeof rawRating === 'number') {
    rating = rawRating === 0 ? 0 : Math.min(5, Math.max(1, rawRating));
  } else if (typeof rawRating === 'string') {
    const trimmed = rawRating.trim();
    if (trimmed === '0') {
      rating = 0;
    } else {
      const parsed = parseFloat(trimmed);
      rating = Number.isFinite(parsed) && parsed > 0 ? Math.min(5, Math.max(1, parsed)) : 5;
    }
  } else {
    rating = 0;
  }
  const rawFavorite =
    findFlexibleKey(frontmatter, ['isFavorite', 'favorite', 'favourite', 'starred', 'star']) ??
    findFlexibleKey(dataviewFields, ['isFavorite', 'favorite', 'favourite', 'starred', 'star']);
  const isFavorite = parseBooleanLike(rawFavorite);

  const source = findFlexibleKey(frontmatter, ['source', 'url']) || findFlexibleKey(dataviewFields, ['source', 'url']);
  const rawImage =
    findFlexibleKey(frontmatter, ['image', 'cover', 'thumbnail', 'photo', 'heroImage', 'banner']) ||
    findFlexibleKey(dataviewFields, ['image', 'cover', 'thumbnail', 'photo', 'heroImage', 'banner']);

  let image: string | undefined = undefined;
  if (typeof rawImage === 'string' && rawImage.trim() && rawImage.trim() !== 'undefined' && rawImage.trim() !== 'null') {
    image = rawImage.trim();
  }

  // 10. Parse Ingredients & Instructions Sections & Freeform Intro Prose
  const ingredients: ParsedIngredient[] = [];
  const instructions: RecipeStep[] = [];
  let notes = '';
  const introLines: string[] = [];

  const lines = content.split('\n');
  let currentSection: 'header' | 'ingredients' | 'instructions' | 'notes' | 'other' = 'header';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const headerMatch = line.match(/^#{2,4}\s+(.+)$/);

    if (headerMatch) {
      const headerText = headerMatch[1].toLowerCase();
      if (headerText.includes('ingredient')) {
        currentSection = 'ingredients';
        continue;
      } else if (headerText.includes('instruction') || headerText.includes('direction') || headerText.includes('method') || headerText.includes('step')) {
        currentSection = 'instructions';
        continue;
      } else if (headerText.includes('note') || headerText.includes('variation') || headerText.includes('tip') || headerText.includes('storage')) {
        currentSection = 'notes';
        continue;
      }
    }

    if (currentSection === 'header') {
      // Skip H1 title line
      if (line.match(/^#\s+/)) continue;
      // Skip callout lines
      if (line.match(/^>\s*/)) continue;
      // Skip dataview inline field lines like `Key:: Value` or `[Key:: Value]`
      if (line.match(/^\s*\[?[a-zA-Z0-9_\-\s]+::\s*[^\]\n]+\]?\s*$/)) continue;
      // Skip standalone timing or metadata lines in body
      if (
        line.match(
          /^\s*[-*•+]?\s*(?:\*{1,2}|_{1,2})?\s*(?:prep|cook|total|ready\s*in|servings?|yields?|serves|makes|calories|difficulty|cuisine|category|rating)(?:\s*time|\s*duration)?\s*[:\-–]?\s*(?:\*{1,2}|_{1,2})?\s*[:\-–]/i
        )
      ) {
        continue;
      }
      // Skip markdown thematic breaks (horizontal rules)
      if (line.match(/^\s*[-*_]{3,}\s*$/)) continue;

      introLines.push(line);
    } else if (currentSection === 'ingredients') {
      if (line.match(/^[-*+]\s+/)) {
        ingredients.push(parseIngredientLine(line));
      }
    } else if (currentSection === 'instructions') {
      const stepMatch = line.match(/^(\d+)\.\s+(.+)$/);
      if (stepMatch) {
        const stepNum = parseInt(stepMatch[1], 10);
        const stepText = stepMatch[2].trim();
        const timerMinutes = extractTimerMinutes(stepText);
        instructions.push({
          stepNumber: stepNum,
          text: stepText,
          timerMinutes,
          isCompleted: false,
        });
      } else if (line.match(/^[-*+]\s+(.+)$/)) {
        const stepText = line.replace(/^[-*+]\s+/, '').trim();
        if (stepText) {
          instructions.push({
            stepNumber: instructions.length + 1,
            text: stepText,
            timerMinutes: extractTimerMinutes(stepText),
            isCompleted: false,
          });
        }
      }
    } else if (currentSection === 'notes') {
      if (!line.startsWith('> [!')) {
        notes += (notes ? '\n' : '') + line;
      }
    }
  }

  // Fallbacks if sections were not marked with explicit headers
  if (ingredients.length === 0) {
    const listLines = lines.filter((l) => l.match(/^[-*]\s+(\[[ xX]\]\s*)?\d/));
    listLines.forEach((l) => ingredients.push(parseIngredientLine(l)));
  }

  const id = filePath || fileName.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');

  const ratingExplicit =
    Object.prototype.hasOwnProperty.call(frontmatter || {}, 'rating') ||
    Object.prototype.hasOwnProperty.call(dataviewFields || {}, 'rating');

  const rawRatingSource = findFlexibleKey(frontmatter, ['rating_source', 'ratingSource', 'ratingSource']) ??
    findFlexibleKey(dataviewFields, ['rating_source', 'ratingSource']);
  const ratingSource =
    rawRatingSource === 'imported' || rawRatingSource === 'personal'
      ? rawRatingSource
      : undefined;

  // Signature Starter provenance. A saved personal copy keeps `starter_id` so
  // duplicate detection and future collection updates never mistake it for the
  // built-in original or overwrite the user's customized copy.
  const rawStarterId = findFlexibleKey(frontmatter, ['starter_id', 'starterId']);
  const starterId =
    typeof rawStarterId === 'string' && rawStarterId.trim() ? rawStarterId.trim().slice(0, 120) : undefined;
  const rawStarterVersion = findFlexibleKey(frontmatter, ['starter_version', 'starterVersion']);
  const starterVersionNumber =
    typeof rawStarterVersion === 'number'
      ? rawStarterVersion
      : typeof rawStarterVersion === 'string'
        ? Number.parseInt(rawStarterVersion, 10)
        : undefined;
  const starterVersion =
    typeof starterVersionNumber === 'number' && Number.isFinite(starterVersionNumber) && starterVersionNumber > 0
      ? Math.trunc(starterVersionNumber)
      : undefined;

  const rawParsedRecipe: ObsidianRecipe = {
    id,
    fileName,
    filePath,
    rawMarkdown,
    title,
    tags: tags.length > 0 ? tags : ['food/recipes'],
    category,
    cuisine,
    prepTime,
    cookTime,
    totalTime,
    ...(typeof servings === 'number' ? { servings } : {}),
    ...(yieldLabel ? { yieldLabel } : {}),
    difficulty,
    rating,
    isFavorite,
    calories,
    nutrition,
    source,
    image,
    ingredients,
    instructions,
    description: introLines.join('\n').trim() || frontmatter.description || undefined,
    notes: notes.trim(),
    callouts,
    dataviewFields,
    wikilinks,
    frontmatter,
    lastModified: frontmatter.created || frontmatter.updated || frontmatter.date || undefined,
    fileHandle,
  };

  // Advanced nutrition (Phase 0): decode the namespaced `codex_nutrition` block.
  // Recognized schema v1/v2/v3 is strictly validated under its own contract; a
  // safe unknown future schema is preserved opaquely; malformed data is left
  // untouched in `frontmatter` and is never interpreted.
  const decodedAdvanced = decodeCodexNutrition(frontmatter[CODEX_NUTRITION_FRONTMATTER_KEY]);

  // Production Canonical Boundary (Load Path):
  // Convert through CanonicalRecipe to enforce Schema v1 normalization & validation
  // before delivering to the UI as an ObsidianRecipe.
  const canonical = obsidianToCanonicalRecipe(rawParsedRecipe);
  const parsed = canonicalToObsidianRecipe(canonical, fileHandle);
  if (importedSourceMarker) {
    // Canonical normalization has display-safe defaults; an imported source that
    // omitted these fields must remain absent on readback, not fabricated.
    if (rawCuisineValue === undefined) delete parsed.cuisine;
    if (rawCategoryValue === undefined) delete parsed.category;
    if (rawDifficulty === undefined) delete parsed.difficulty;
  }
  if (
    decodedAdvanced.kind === 'v1' ||
    decodedAdvanced.kind === 'v2' ||
    (decodedAdvanced.kind === 'v3' || decodedAdvanced.kind === 'v4' || decodedAdvanced.kind === 'v5' || decodedAdvanced.kind === 'v6' || decodedAdvanced.kind === 'v7' || decodedAdvanced.kind === 'v8') ||
    decodedAdvanced.kind === 'opaque'
  ) {
    parsed.codexNutrition = decodedAdvanced.value;
  }
  parsed.ratingExplicit = ratingExplicit;
  parsed.ratingSource = ratingSource;
  if (starterId) parsed.starterId = starterId;
  if (starterVersion) parsed.starterVersion = starterVersion;
  return parsed;
}

/**
 * Renders a single ingredient as a checklist line, preserving an intended Obsidian
 * wikilink when present (e.g. `[[Garlic]]` or `[[Garlic|Fresh Garlic]]`).
 * NOTE: Automatic wikilink generation is intentionally disabled. Plain ingredients remain plain.
 *
 * @param ing parsed ingredient with optional amount/unit/name/wikilink metadata
 * @param check `[ ]` or `[x]` checklist marker
 */
export function renderIngredientLine(
  ing: {
    original?: string;
    amount?: number | null;
    unit?: string;
    name?: string;
    wikilink?: string;
    wikilinkTarget?: string;
    wikilinkAlias?: string;
    isChecked?: boolean;
  },
  check: string = '[ ]'
): string {
  if (check === '[ ]' && ing.isChecked) {
    check = '[x]';
  }

  const original = (ing.original || '').trim();

  // If text has existing content, strip the checkbox marker prefix cleanly but PRESERVE wikilinks!
  if (original) {
    const text = original.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, '').trim();
    if (text) {
      return `- ${check} ${text}`.trim();
    }
  }

  // Fall back to reconstructing from structured fields when original is empty.
  const amt = ing.amount != null ? `${formatAmount(ing.amount)} ` : '';
  const unit = ing.unit ? `${ing.unit} ` : '';
  let name = (ing.name || '').trim();

  // If structured wikilink properties exist and name does not already contain brackets, preserve them
  if (!name.includes('[[')) {
    if (ing.wikilinkTarget) {
      if (ing.wikilinkAlias && ing.wikilinkAlias !== ing.wikilinkTarget) {
        name = `[[${ing.wikilinkTarget}|${ing.wikilinkAlias}]]`;
      } else {
        name = `[[${ing.wikilinkTarget}]]`;
      }
    } else if (ing.wikilink) {
      name = ing.wikilink.startsWith('[[') ? ing.wikilink : `[[${ing.wikilink}]]`;
    }
  }

  return `- ${check} ${amt}${unit}${name}`.trim();
}

interface AdvancedFrontmatterPresence {
  present: boolean;
  accessor: boolean;
}

function readDataProperty(
  object: unknown,
  key: string
): { present: boolean; accessor: boolean; value: unknown } {
  if (!object || typeof object !== 'object') return { present: false, accessor: false, value: undefined };
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(object, key);
  } catch {
    return { present: true, accessor: true, value: undefined };
  }
  if (!descriptor) return { present: false, accessor: false, value: undefined };
  if (!('value' in descriptor)) return { present: true, accessor: true, value: undefined };
  return { present: true, accessor: false, value: descriptor.value };
}

/**
 * Copies user frontmatter into the serialization target using property
 * descriptors only, so a hostile accessor is never invoked. The
 * `codex_nutrition` slot is captured separately (its value is materialized
 * defensively by `applyAdvancedNutritionRoundTrip`).
 */
function copyFrontmatterSafely(
  rawFrontmatter: unknown,
  target: Record<string, any>
): AdvancedFrontmatterPresence {
  const presence: AdvancedFrontmatterPresence = { present: false, accessor: false };
  if (!rawFrontmatter || typeof rawFrontmatter !== 'object') return presence;
  let names: string[];
  try {
    names = Object.getOwnPropertyNames(rawFrontmatter);
  } catch {
    presence.present = true;
    presence.accessor = true;
    return presence;
  }
  for (const name of names) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(rawFrontmatter, name);
    } catch {
      if (name === CODEX_NUTRITION_FRONTMATTER_KEY) {
        presence.present = true;
        presence.accessor = true;
      }
      continue;
    }
    if (!descriptor || !descriptor.enumerable) continue;
    if (name === CODEX_NUTRITION_FRONTMATTER_KEY) {
      if (!('value' in descriptor)) {
        presence.present = true;
        presence.accessor = true;
        continue;
      }
      if (descriptor.value === undefined || descriptor.value === null) continue;
      presence.present = true;
      target[name] = descriptor.value;
      continue;
    }
    // Never invoke an accessor for ordinary frontmatter.
    if (!('value' in descriptor)) continue;
    if (descriptor.value !== undefined && descriptor.value !== null) {
      target[name] = descriptor.value;
    }
  }
  return presence;
}

/**
 * Advanced-nutrition (`codex_nutrition`) round-trip helper.
 *
 * SAFE FAIL-CLOSED POLICY (documented for Phase 0):
 *  - A validated typed block (or a valid recognized schema-v1 raw block) is
 *    re-serialized from whitelisted canonical data only.
 *  - A safe unknown FUTURE schema is preserved as bounded opaque data.
 *  - A MALFORMED raw block that is safely representable is preserved as INERT
 *    STRUCTURAL DATA (never dropped, never interpreted). This is structural
 *    preservation, NOT byte-for-byte preservation: YAML formatting, comments,
 *    quoting, and key order may change during an explicit Save.
 *  - An UNREPRESENTABLE programmatic value (accessor/proxy/function/cycle/…)
 *    is REJECTED, not preserved: serialization throws a fixed, bounded error
 *    before producing Markdown, so hostile data is never handed to YAML and the
 *    user's original file is never silently overwritten with a partial result.
 *  - No block is ever created automatically.
 */
function applyAdvancedNutritionRoundTrip(
  frontmatterObj: Record<string, any>,
  original: Partial<ObsidianRecipe>,
  recipeToSerialize: Partial<ObsidianRecipe>,
  presence: AdvancedFrontmatterPresence
): void {
  const key = CODEX_NUTRITION_FRONTMATTER_KEY;

  const typedFromOriginal = readDataProperty(original, 'codexNutrition');
  const typedFromSerialize = readDataProperty(recipeToSerialize, 'codexNutrition');
  if (typedFromOriginal.accessor || typedFromSerialize.accessor) {
    throw new Error(MARKDOWN_UNSAFE_MESSAGE);
  }
  const typedPresent = typedFromOriginal.present || typedFromSerialize.present;
  const typedValue = typedFromOriginal.present ? typedFromOriginal.value : typedFromSerialize.value;
  if (typedPresent && typedValue !== undefined && typedValue !== null) {
    try {
      frontmatterObj[key] = encodeCodexNutrition(typedValue as AdvancedNutritionBlock);
      return;
    } catch {
      // Fall through to raw handling below.
    }
  }

  if (presence.accessor) throw new Error(MARKDOWN_UNSAFE_MESSAGE);

  const rawPresent = presence.present || Object.prototype.hasOwnProperty.call(frontmatterObj, key);
  if (!rawPresent) return;

  const materialized = toInertValue(frontmatterObj[key]);
  if (!materialized.ok) throw new Error(MARKDOWN_UNSAFE_MESSAGE);
  const inert = materialized.value;

  const decoded = decodeCodexNutrition(inert);
  if (decoded.kind === 'v1' || decoded.kind === 'v2' || (decoded.kind === 'v3' || decoded.kind === 'v4' || decoded.kind === 'v5' || decoded.kind === 'v6' || decoded.kind === 'v7' || decoded.kind === 'v8') || decoded.kind === 'opaque') {
    try {
      frontmatterObj[key] = encodeCodexNutrition(decoded.value);
      return;
    } catch {
      // Fall through to inert preservation below.
    }
  }
  // Malformed but safely representable: preserve the INERT copy (never the
  // original object), so YAML never receives a hostile value.
  frontmatterObj[key] = inert;
}

/**
 * Serializes an ObsidianRecipe into pristine Obsidian Markdown with YAML frontmatter.
 * Preserves custom/unknown frontmatter fields, Dataview inline fields, and exact wikilinks.
 */
export function serializeRecipeToObsidianMarkdown(recipe: Partial<ObsidianRecipe>): string {
  // Production Canonical Boundary (Save Path):
  // If the recipe has sufficient structure, normalize through Canonical Schema
  // before converting back to the Obsidian format for serialization.
  let recipeToSerialize = recipe;
  if (recipe.title || (recipe.ingredients && recipe.ingredients.length > 0)) {
    try {
      const canonical = obsidianToCanonicalRecipe(recipe as ObsidianRecipe);
      recipeToSerialize = canonicalToObsidianRecipe(canonical, recipe.fileHandle);
      recipeToSerialize.ratingExplicit = recipe.ratingExplicit;
      recipeToSerialize.ratingSource = recipe.ratingSource;
    } catch {
      recipeToSerialize = recipe;
    }
  }

  // Start with existing frontmatter if present to preserve user-authored custom fields.
  // Descriptor-based: hostile accessors are never invoked.
  const frontmatterObj: Record<string, any> = {};
  const advancedPresence = copyFrontmatterSafely(recipeToSerialize.frontmatter, frontmatterObj);

  // Namespaced advanced-nutrition round-trip (validated encode / inert preserve).
  applyAdvancedNutritionRoundTrip(frontmatterObj, recipe, recipeToSerialize, advancedPresence);

  if (recipeToSerialize.title) {
    frontmatterObj.title = recipeToSerialize.title;
  } else if (!frontmatterObj.title) {
    frontmatterObj.title = 'Untitled Recipe';
  }

  if (recipeToSerialize.tags && recipeToSerialize.tags.length > 0) {
    frontmatterObj.tags = recipeToSerialize.tags;
  } else if (!frontmatterObj.tags) {
    frontmatterObj.tags = ['food/recipes'];
  }

  // Only assign defaults if no frontmatter existed or field was present
  if (recipeToSerialize.cuisine && (recipeToSerialize.frontmatter?.cuisine !== undefined || !recipeToSerialize.frontmatter)) {
    frontmatterObj.cuisine = recipeToSerialize.cuisine;
  }
  if (recipeToSerialize.category && (recipeToSerialize.frontmatter?.category !== undefined || !recipeToSerialize.frontmatter)) {
    frontmatterObj.category = recipeToSerialize.category;
  }
  if (recipeToSerialize.difficulty && (recipeToSerialize.frontmatter?.difficulty !== undefined || !recipeToSerialize.frontmatter)) {
    frontmatterObj.difficulty = recipeToSerialize.difficulty;
  }
  if (recipeToSerialize.rating !== undefined) {
    // An explicit user/imported rating is always durable, including an explicit
    // 5 or 0. A non-explicit legacy/default rating is only written when the
    // source already carried a rating field, so an unrelated save cannot
    // materialize a fabricated five-star rating.
    const ratingExplicit =
      (recipe as any).ratingExplicit === true ||
      recipeToSerialize.ratingExplicit === true ||
      recipe.frontmatter?.rating !== undefined ||
      recipeToSerialize.frontmatter?.rating !== undefined;
    const shouldWriteRating =
      ratingExplicit ||
      recipeToSerialize.rating !== 5 ||
      !recipeToSerialize.frontmatter;
    if (shouldWriteRating) {
      frontmatterObj.rating = recipeToSerialize.rating;
    }
  }
  if (recipe.ratingSource === 'imported' || recipe.ratingSource === 'personal' || recipeToSerialize.ratingSource === 'imported' || recipeToSerialize.ratingSource === 'personal') {
    const source = recipe.ratingSource || recipeToSerialize.ratingSource;
    if (source) frontmatterObj.rating_source = source;
  }

  // Favorite flag: canonical field name is `isFavorite`. Clean any legacy/alias
  // keys (favorite, favourite, starred, star) so a single authoritative field
  // survives the write.
  if (recipeToSerialize.isFavorite !== undefined) {
    cleanAlternateFrontmatterKeys(frontmatterObj, 'isFavorite', ['isFavorite', 'favorite', 'favourite', 'starred', 'star']);
    frontmatterObj.isFavorite = Boolean(recipeToSerialize.isFavorite);
  }

  // Timings: Persist prep_time, cook_time, total_time when present and clean alternate alias keys to avoid duplicate frontmatter fields
  if (recipeToSerialize.prepTime && recipeToSerialize.prepTime.trim()) {
    cleanAlternateFrontmatterKeys(frontmatterObj, 'prep_time', ['prep_time', 'prepTime', 'prep-time', 'prep', 'preptime']);
    frontmatterObj.prep_time = recipeToSerialize.prepTime.trim();
  }
  if (recipeToSerialize.cookTime && recipeToSerialize.cookTime.trim()) {
    cleanAlternateFrontmatterKeys(frontmatterObj, 'cook_time', ['cook_time', 'cookTime', 'cook-time', 'cook', 'cooktime']);
    frontmatterObj.cook_time = recipeToSerialize.cookTime.trim();
  }
  if (recipeToSerialize.totalTime && recipeToSerialize.totalTime.trim()) {
    cleanAlternateFrontmatterKeys(frontmatterObj, 'total_time', ['total_time', 'totalTime', 'total-time', 'total', 'totaltime']);
    frontmatterObj.total_time = recipeToSerialize.totalTime.trim();
  }
  const hasYieldLabel = Boolean(
    recipeToSerialize.yieldLabel && recipeToSerialize.yieldLabel.trim()
  );
  if (hasYieldLabel) {
    // A descriptive/range yield label is authoritative. Never persist a
    // conflicting numeric person-serving count alongside it (including stale
    // numbers copied from older frontmatter).
    delete frontmatterObj.servings;
    delete frontmatterObj.serving;
  } else if (recipeToSerialize.servings !== undefined && recipeToSerialize.servings !== null) {
    frontmatterObj.servings = recipeToSerialize.servings;
  }
  if (hasYieldLabel) {
    cleanAlternateFrontmatterKeys(frontmatterObj, 'yield', ['yield', 'yield_label', 'yieldLabel', 'yield-text', 'yield_text', 'yieldText']);
    frontmatterObj.yield = recipeToSerialize.yieldLabel!.trim();
  }
  if (
    recipeToSerialize.calories !== undefined &&
    recipeToSerialize.calories !== null &&
    String(recipeToSerialize.calories).trim()
  ) {
    frontmatterObj.calories = recipeToSerialize.calories;
  }

  if (recipeToSerialize.nutrition && typeof recipeToSerialize.nutrition === 'object') {
    const nut: Record<string, any> = {};
    if (recipeToSerialize.nutrition.calories !== undefined && recipeToSerialize.nutrition.calories !== null) {
      nut.calories = recipeToSerialize.nutrition.calories;
    }
    if (recipeToSerialize.nutrition.protein !== undefined && recipeToSerialize.nutrition.protein !== null) {
      nut.protein = recipeToSerialize.nutrition.protein;
    }
    if (recipeToSerialize.nutrition.carbohydrates !== undefined && recipeToSerialize.nutrition.carbohydrates !== null) {
      nut.carbohydrates = recipeToSerialize.nutrition.carbohydrates;
    }
    if (recipeToSerialize.nutrition.fat !== undefined && recipeToSerialize.nutrition.fat !== null) {
      nut.fat = recipeToSerialize.nutrition.fat;
    }
    if (recipeToSerialize.nutrition.fiber !== undefined && recipeToSerialize.nutrition.fiber !== null) {
      nut.fiber = recipeToSerialize.nutrition.fiber;
    }
    if (recipeToSerialize.nutrition.sodium !== undefined && recipeToSerialize.nutrition.sodium !== null) {
      nut.sodium = recipeToSerialize.nutrition.sodium;
    }
    if (recipeToSerialize.nutrition.servings !== undefined && recipeToSerialize.nutrition.servings !== null) {
      nut.servings = recipeToSerialize.nutrition.servings;
    }
    if (recipeToSerialize.nutrition.source && NUTRITION_SOURCE_VALUES.includes(recipeToSerialize.nutrition.source)) {
      nut.source = recipeToSerialize.nutrition.source;
    }
    if (recipeToSerialize.nutrition.confidence && NUTRITION_CONFIDENCE_VALUES.includes(recipeToSerialize.nutrition.confidence)) {
      nut.confidence = recipeToSerialize.nutrition.confidence;
    }
    if (recipeToSerialize.nutrition.confidenceNote && recipeToSerialize.nutrition.confidenceNote.trim()) {
      nut.confidenceNote = recipeToSerialize.nutrition.confidenceNote.trim();
    }

    if (Object.keys(nut).length > 0) {
      frontmatterObj.nutrition = nut;
      if (!frontmatterObj.calories && nut.calories) {
        // Top-level `calories` is a PER-SERVING value, while the nutrition block
        // stores WHOLE-RECIPE totals when it carries a serving denominator.
        const baseServings = nut.servings;
        frontmatterObj.calories =
          typeof baseServings === 'number' && Number.isFinite(baseServings) && baseServings > 0
            ? Math.round(nut.calories / baseServings)
            : nut.calories;
      }
    }
  }

  if (recipeToSerialize.source && recipeToSerialize.source.trim()) {
    frontmatterObj.source = recipeToSerialize.source.trim();
  }
  // Only persist image if explicitly present (do not write empty or generated placeholders)
  if (recipeToSerialize.image && recipeToSerialize.image.trim()) {
    frontmatterObj.image = recipeToSerialize.image.trim();
  }
  if (recipeToSerialize.lastModified && recipeToSerialize.frontmatter?.created) {
    frontmatterObj.created = recipeToSerialize.lastModified;
  }

  const yamlStr = yamlDump(frontmatterObj, { indent: 2, lineWidth: -1 }).trim();

  let md = `---\n${yamlStr}\n---\n\n`;
  md += `# ${recipeToSerialize.title || 'Untitled Recipe'}\n\n`;

  // Dataview inline fields (preserve all user-authored key:: value pairs in their original casing)
  if (recipeToSerialize.dataviewFields && Object.keys(recipeToSerialize.dataviewFields).length > 0) {
    for (const [k, v] of Object.entries(recipeToSerialize.dataviewFields)) {
      if (v !== undefined && v !== null && String(v).trim()) {
        md += `${k}:: ${v}\n`;
      }
    }
    md += '\n';
  }

  // Freeform body prose / description (preserved before callouts and ingredients)
  if (recipeToSerialize.description && recipeToSerialize.description.trim()) {
    md += `${recipeToSerialize.description.trim()}\n\n`;
  }

  // Callouts
  if (recipeToSerialize.callouts && recipeToSerialize.callouts.length > 0) {
    recipeToSerialize.callouts.forEach((co) => {
      md += `> [!${co.type || 'tip'}] ${co.title || "Chef's Note"}\n`;
      const coLines = co.content.split('\n');
      coLines.forEach((cl) => {
        md += `> ${cl}\n`;
      });
      md += '\n';
    });
  }

  // Ingredients (ZERO-FABRICATION: only emit when real ingredients exist)
  if (recipeToSerialize.ingredients && recipeToSerialize.ingredients.length > 0) {
    md += `## 🥘 Ingredients\n`;
    recipeToSerialize.ingredients.forEach((ing) => {
      const check = ing.isChecked ? '[x]' : '[ ]';
      md += `${renderIngredientLine(ing, check)}\n`;
    });
    md += '\n';
  }

  // Instructions (ZERO-FABRICATION: only emit when real instructions exist)
  if (recipeToSerialize.instructions && recipeToSerialize.instructions.length > 0) {
    md += `## 🍳 Instructions\n`;
    recipeToSerialize.instructions.forEach((step, idx) => {
      md += `${idx + 1}. ${step.text}\n`;
    });
    md += '\n';
  }

  // Notes & Variations
  if (recipeToSerialize.notes) {
    md += `## 💡 Notes & Variations\n${recipeToSerialize.notes}\n\n`;
  }

  return md;
}


type PreservedSectionType = 'ingredients' | 'instructions' | 'notes';

interface PreservedBodySection {
  type: PreservedSectionType | null;
  start: number;
  end: number;
  text: string;
}

interface ParsedBody {
  introEnd: number;
  sections: PreservedBodySection[];
}

function classifyPreservedHeading(heading: string): PreservedSectionType | null {
  const lower = heading.toLowerCase();
  if (lower.includes('ingredient')) return 'ingredients';
  if (
    lower.includes('instruction') ||
    lower.includes('direction') ||
    lower.includes('method') ||
    lower.includes('step')
  ) {
    return 'instructions';
  }
  if (
    lower.includes('note') ||
    lower.includes('variation') ||
    lower.includes('tip') ||
    lower.includes('storage')
  ) {
    return 'notes';
  }
  return null;
}

function parsePreservedBody(body: string): ParsedBody {
  const lines = body.split('\n');
  const starts: { index: number; type: PreservedSectionType | null }[] = [];
  let offset = 0;
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) starts.push({ index: offset, type: classifyPreservedHeading(heading[1]) });
    offset += line.length + 1;
  }
  const sections: PreservedBodySection[] = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i].index;
    const end = i + 1 < starts.length ? starts[i + 1].index : body.length;
    sections.push({ type: starts[i].type, start, end, text: body.slice(start, end) });
  }
  return {
    introEnd: starts.length > 0 ? starts[0].index : body.length,
    sections,
  };
}

function knownBlocks(body: string): Record<PreservedSectionType, string> {
  const parsed = parsePreservedBody(body);
  const result: Record<PreservedSectionType, string> = {
    ingredients: '',
    instructions: '',
    notes: '',
  };
  for (const section of parsed.sections) {
    if (section.type && !result[section.type]) result[section.type] = section.text;
  }
  return result;
}

function calloutBlocks(body: string): string[] {
  const blocks: string[] = [];
  const lines = body.split('\n');
  let current: string[] | null = null;
  for (const line of lines) {
    if (/^>\s*\[!/.test(line)) {
      if (current) blocks.push(current.join('\n').trimEnd());
      current = [line];
    } else if (current && /^>/.test(line)) {
      current.push(line);
    } else if (current) {
      blocks.push(current.join('\n').trimEnd());
      current = null;
    }
  }
  if (current) blocks.push(current.join('\n').trimEnd());
  return blocks;
}

function normalizedLines(value: string, newline: string): string {
  return value.replace(/\r?\n/g, newline);
}

function structuredParts(markdown: string): { frontmatter: string; body: string } | null {
  const match = markdown.match(/^---\s*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n)?/);
  if (match) {
    return { frontmatter: markdown.slice(0, match[0].length), body: markdown.slice(match[0].length) };
  }
  if (markdown.trim()) {
    return { frontmatter: '', body: markdown };
  }
  return null;
}

function replaceLeadingTitle(body: string, title: string, _newline: string): string {
  return body.replace(/^([^\S\r\n]*)# [^\r\n]*/m, (_match, indent: string) => `${indent}# ${title}`);
}

function replaceDescriptionIntro(
  body: string,
  description: string,
  title: string,
  newline: string
): string {
  const parsed = parsePreservedBody(body);
  const intro = body.slice(0, parsed.introEnd);
  const h1 = intro.match(/^([^\S\r\n]*)#[^\r\n]*/m);
  const beforeH1 = h1 && typeof h1.index === 'number' ? intro.slice(0, h1.index) : intro;
  const heading = h1
    ? h1[0].replace(/#[^\r\n]*/, `# ${title}`)
    : `# ${title}`;
  const cleanDescription = (description ?? '').trim();
  const rebuilt = `${beforeH1}${heading}${newline}${newline}${cleanDescription ? `${cleanDescription}${newline}${newline}` : ''}`;
  return rebuilt + body.slice(parsed.introEnd);
}

function insertOrReplaceSection(
  body: string,
  type: PreservedSectionType,
  desiredBlock: string,
  newline: string,
  baselineBlock?: string
): string {
  const parsed = parsePreservedBody(body);
  const existingIndex = parsed.sections.findIndex((section) => section.type === type);
  if (existingIndex >= 0) {
    const section = parsed.sections[existingIndex];
    let trailing = '';
    const baselineTrimmed = (baselineBlock || '').trimEnd();
    if (baselineTrimmed && section.text.startsWith(baselineTrimmed)) {
      trailing = section.text.slice(baselineTrimmed.length);
    }
    if (!desiredBlock) {
      const before = body.slice(0, section.start);
      const after = body.slice(section.end);
      return before + after;
    }
    const replacement = normalizedLines(desiredBlock.trimEnd(), newline) + trailing;
    const suffix = body.slice(section.end).replace(/^\r?\n/, '');
    // Keep a block boundary before the next custom/unknown section. Without
    // this, a replacement that ends without a newline can concatenate the next
    // heading onto the edited text, making that section disappear on re-parse.
    const separator =
      suffix && replacement && !replacement.endsWith('\n') && !suffix.startsWith('\n')
        ? newline + newline
        : '';
    return (
      body.slice(0, section.start) +
      replacement +
      separator +
      suffix
    );
  }
  if (!desiredBlock) return body;
  const order: PreservedSectionType[] = ['ingredients', 'instructions', 'notes'];
  const desiredOrder = order.indexOf(type);
  const next = parsed.sections.find(
    (section) => section.type !== null && order.indexOf(section.type) > desiredOrder
  );
  const block = normalizedLines(desiredBlock.trimEnd(), newline) + newline + newline;
  if (next) return body.slice(0, next.start) + block + body.slice(next.start);
  return body.trimEnd() + newline + newline + block;
}

function replaceCallouts(body: string, desiredCallouts: string[], newline: string): string {
  if (desiredCallouts.length === 0) {
    // Remove only recognized callout blocks; never touch ordinary blockquotes.
    return body.replace(/^>\s*\[![^\n]*\n(?:>.*\n?)*/gm, '').replace(/\n{3,}/g, `${newline}${newline}`);
  }
  const desired = desiredCallouts.map((block) => normalizedLines(block, newline)).join(`${newline}${newline}`);
  const first = body.match(/^>\s*\[![^\n]*/m);
  if (!first || typeof first.index !== 'number') {
    const parsed = parsePreservedBody(body);
    return body.slice(0, parsed.introEnd) + desired + newline + newline + body.slice(parsed.introEnd);
  }
  // Replace the complete callout region starting at the first callout.
  const before = body.slice(0, first.index);
  const afterStart = body.slice(first.index).search(/\n(?!#)(?!>)/);
  const after = afterStart >= 0 ? body.slice(first.index + afterStart) : '';
  return before + desired + newline + newline + after.replace(/^\r?\n+/, '');
}

/**
 * R6 — canonical serialization that preserves owner-authored Markdown.
 *
 * Frontmatter is re-serialized through the canonical serializer (unknown keys
 * are carried through). The original body is retained byte-for-byte unless a
 * supported structured body field actually changed; in that case only the
 * corresponding supported section is patched. Unknown headings, prose and
 * embedded image content are never regenerated from a reduced template.
 */
export function serializeRecipePreservingContent(recipe: Partial<ObsidianRecipe>): string {
  const raw = typeof recipe.rawMarkdown === 'string' ? recipe.rawMarkdown : '';
  const title = recipe.title?.trim() || 'Untitled Recipe';
  const safeFileName = recipe.fileName || `${title.replace(/[/\\?%*:|"<>]/g, '-')}.md`;
  // Parse the raw document BEFORE generating structured frontmatter so a
  // partial recipe object without `frontmatter` still carries custom metadata.
  const baseline = raw.trim()
    ? parseObsidianRecipeMarkdown(
        raw,
        safeFileName,
        recipe.filePath || recipe.fileName || safeFileName
      )
    : null;
  const structuredSource: Partial<ObsidianRecipe> =
    baseline && recipe.frontmatter === undefined
      ? { ...recipe, frontmatter: baseline.frontmatter }
      : recipe;
  const structured = serializeRecipeToObsidianMarkdown(structuredSource);
  if (!baseline) return structured;

  const rawParts = structuredParts(raw);
  const structuredDoc = structuredParts(structured);
  if (!rawParts || !structuredDoc) return structured;

  const newline = raw.includes('\r\n') ? '\r\n' : '\n';
  const frontmatter = normalizedLines(structuredDoc.frontmatter, newline);

  const desiredBlocks = knownBlocks(structuredDoc.body);
  const baselineStructured = serializeRecipeToObsidianMarkdown(baseline);
  const baselineBlocks = knownBlocks(baselineStructured);
  const desiredCallouts = calloutBlocks(structuredDoc.body);
  const baselineCallouts = calloutBlocks(baselineStructured);
  // An ABSENT structured field means "not edited / not loaded", not an
  // intentional deletion. Only an explicitly supplied value may change body
  // content. This keeps plugin/partial recipe objects and raw-only callers from
  // erasing prose they never expressed an opinion about.
  const descriptionChanged =
    recipe.description !== undefined &&
    (recipe.description ?? '').trim() !== (baseline.description ?? '').trim();
  const calloutsChanged =
    recipe.callouts !== undefined &&
    desiredCallouts.join('\n') !== baselineCallouts.join('\n');
  const sectionChanged = (['ingredients', 'instructions', 'notes'] as const).some((type) => {
    const present =
      type === 'ingredients'
        ? recipe.ingredients !== undefined
        : type === 'instructions'
          ? recipe.instructions !== undefined
          : recipe.notes !== undefined;
    return present && desiredBlocks[type] !== baselineBlocks[type];
  });

  let body = rawParts.body;
  if (descriptionChanged) {
    body = replaceDescriptionIntro(body, recipe.description ?? '', title, newline);
  } else {
    body = replaceLeadingTitle(body, title, newline);
  }

  if (sectionChanged) {
    for (const type of ['ingredients', 'instructions', 'notes'] as const) {
      const present =
        type === 'ingredients'
          ? recipe.ingredients !== undefined
          : type === 'instructions'
            ? recipe.instructions !== undefined
            : recipe.notes !== undefined;
      if (!present || desiredBlocks[type] === baselineBlocks[type]) continue;
      body = insertOrReplaceSection(body, type, desiredBlocks[type], newline, baselineBlocks[type]);
    }
  }
  if (calloutsChanged) {
    body = replaceCallouts(body, desiredCallouts, newline);
  }

  return frontmatter + body;
}

/**
 * Parses generic Obsidian Markdown notes (e.g. ingredient guides, kitchen references)
 */
export function parseVaultNoteMarkdown(
  rawMarkdown: string,
  fileName: string = 'Untitled Note.md',
  filePath: string = ''
): VaultNote {
  let frontmatter: Record<string, any> = {};
  let content = rawMarkdown;

  const fmMatch = rawMarkdown.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (fmMatch) {
    try {
      const parsedYaml = yamlLoad(fmMatch[1]);
      if (typeof parsedYaml === 'object' && parsedYaml !== null) {
        frontmatter = parsedYaml as Record<string, any>;
      }
    } catch (e) {
      // silent fallback
    }
    content = rawMarkdown.slice(fmMatch[0].length);
  }

  let title = frontmatter.title;
  if (!title) {
    const h1Match = content.match(/^#\s+(.+)$/m);
    if (h1Match) {
      title = h1Match[1].trim();
    } else {
      title = fileName.replace(/\.md$/i, '');
    }
  }

  let rawTags: any[] = [];
  if (Array.isArray(frontmatter.tags)) {
    rawTags = frontmatter.tags;
  } else if (typeof frontmatter.tags === 'string') {
    rawTags = frontmatter.tags.split(',').map((t) => t.trim());
  } else if (frontmatter.tag) {
    rawTags = Array.isArray(frontmatter.tag) ? frontmatter.tag : [frontmatter.tag];
  }

  const tags = Array.from(new Set(rawTags.map((t) => String(t).replace(/^#/, '').trim()))).filter(Boolean);
  const id = filePath || fileName.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');

  return {
    id,
    fileName,
    filePath: filePath || fileName,
    rawMarkdown,
    title,
    tags,
    frontmatter,
    content: content.trim(),
  };
}

/**
 * ACI-05-F1. Hidden, backward-compatible metadata in canonical kitchen notes.
 * HTML comments are invisible in Obsidian reading view, survive normal editing,
 * and are ignored by older readers. Values are URI-encoded (including `-`) so a
 * value can never terminate the comment early.
 */
function encodeKitchenMeta(value: string): string {
  return encodeURIComponent(value).replace(/-/g, '%2D');
}

function decodeKitchenMeta(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

const MEAL_PLAN_RECIPE_META = /<!--\s*shiso-recipe:\s*([^\s>]+)\s*-->/i;
const SHOPPING_SOURCES_META = /<!--\s*shiso-sources:\s*([^\s>]+)\s*-->\s*$/i;

/**
 * Serializes Weekly Meal Plan into an Obsidian Markdown note
 */
function fallbackRecipeLabel(recipeId: string): string {
  const file = recipeId.split('/').pop() ?? recipeId;
  const stem = file.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim();
  return stem || 'Planned meal';
}

export function serializeMealPlanToMarkdown(mealPlan: MealPlanDay[]): string {
  const frontmatterObj = {
    type: 'meal-plan',
    updated: new Date().toISOString().split('T')[0],
  };

  const yamlStr = yamlDump(frontmatterObj, { indent: 2 }).trim();
  let md = `---\n${yamlStr}\n---\n\n# 📅 Weekly Meal Plan\n\n`;

  mealPlan.forEach((day) => {
    md += `## ${day.dayName}\n`;
    const slotLine = (label: string, slot: MealPlanDay['breakfast']) => {
      const explicitTitle = slot?.recipeTitle?.trim() || '';
      const rawId = typeof slot?.recipeId === 'string' ? slot.recipeId.trim() : '';
      const recipeTitle = explicitTitle || (rawId ? fallbackRecipeLabel(rawId) : '');
      if (!recipeTitle) return '';
      const servings = typeof slot.servings === 'number' && Number.isInteger(slot.servings) && slot.servings >= 1 && slot.servings <= 100
        ? ` (serves ${slot.servings})`
        : '';
      const recipeId = rawId ? ` <!-- shiso-recipe:${encodeKitchenMeta(rawId)} -->` : '';
      return `- **${label}**: [[${recipeTitle}]]${servings}${recipeId}\n`;
    };
    md += slotLine('Breakfast', day.breakfast);
    md += slotLine('Lunch', day.lunch);
    md += slotLine('Dinner', day.dinner);
    if (!day.breakfast?.recipeTitle && !day.lunch?.recipeTitle && !day.dinner?.recipeTitle) {
      md += `*No meals planned*\n`;
    }
    md += '\n';
  });

  return md;
}

/**
 * Parses an Obsidian Meal Plan markdown note back into MealPlanDay[]
 */
export function parseMealPlanFromMarkdown(text: string): MealPlanDay[] {
  const days: MealPlanDay[] = [
    { dayName: 'Monday' },
    { dayName: 'Tuesday' },
    { dayName: 'Wednesday' },
    { dayName: 'Thursday' },
    { dayName: 'Friday' },
    { dayName: 'Saturday' },
    { dayName: 'Sunday' },
  ];

  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const lines = text.split('\n');
  let currentDayIndex = -1;

  for (let line of lines) {
    line = line.trim();
    if (line.startsWith('## ')) {
      const headingName = line.replace(/^##\s+/, '').trim();
      const matchedIdx = dayNames.findIndex(
        (d) => d.toLowerCase() === headingName.toLowerCase()
      );
      if (matchedIdx >= 0) {
        currentDayIndex = matchedIdx;
      }
    } else if (currentDayIndex >= 0 && line.startsWith('- **')) {
      const match = line.match(/^-\s*\*\*([A-Za-z]+)\*\*:\s*(.*)$/);
      if (match) {
        const slotType = match[1].toLowerCase() as 'breakfast' | 'lunch' | 'dinner';
        const rawContent = match[2].trim();
        const recipeIdMatch = rawContent.match(MEAL_PLAN_RECIPE_META);
        const decodedRecipeId = recipeIdMatch ? decodeKitchenMeta(recipeIdMatch[1])?.trim() : undefined;
        const recipeId = decodedRecipeId ? decodedRecipeId : undefined;
        const contentWithoutMeta = rawContent.replace(/<!--\s*shiso-recipe:[^>]*-->/gi, '').trim();
        // Extract wikilink title [[Recipe Name]] and optional planned servings.
        const titleMatch = contentWithoutMeta.match(/\[\[([^\]]+)\]\]/);
        const recipeTitle = titleMatch ? titleMatch[1].trim() : contentWithoutMeta.replace(/^[-\s*]+/, '').trim();
        const servingsMatch = contentWithoutMeta.match(/\(serves\s+(\d{1,3})\)/i);
        const parsedServings = servingsMatch ? Number(servingsMatch[1]) : undefined;
        const servings = parsedServings !== undefined && Number.isInteger(parsedServings) && parsedServings >= 1 && parsedServings <= 100
          ? parsedServings
          : undefined;

        if ((recipeTitle || recipeId !== undefined) && ['breakfast', 'lunch', 'dinner'].includes(slotType)) {
          days[currentDayIndex][slotType] = {
            ...(recipeTitle ? { recipeTitle } : {}),
            ...(recipeId !== undefined ? { recipeId } : {}),
            ...(servings !== undefined ? { servings } : {}),
          };
        }
      }
    }
  }

  return days;
}

/**
 * Serializes Shopping List into an Obsidian Markdown task checklist note
 */
export function serializeShoppingListToMarkdown(groups: ShoppingCategoryGroup[]): string {
  const frontmatterObj = {
    type: 'shopping-list',
    updated: new Date().toISOString().split('T')[0],
  };

  const yamlStr = yamlDump(frontmatterObj, { indent: 2 }).trim();
  let md = `---\n${yamlStr}\n---\n\n# 🛒 Grocery Shopping List\n\n`;

  groups.forEach((group) => {
    if (group.items && group.items.length > 0) {
      md += `## ${group.category}\n`;
      group.items.forEach((item) => {
        const check = item.isChecked ? '[x]' : '[ ]';
        const sources = Array.isArray(item.recipeSources)
          ? item.recipeSources.filter((source): source is string => typeof source === 'string' && source.trim().length > 0)
          : [];
        const provenance = sources.length > 0
          ? ` <!-- shiso-sources:${encodeKitchenMeta(JSON.stringify(sources))} -->`
          : '';
        md += `- ${check} ${item.text}${provenance}\n`;
      });
      md += '\n';
    }
  });

  return md;
}

/**
 * Parses an Obsidian Shopping List markdown note into ShoppingCategoryGroup[]
 */
export function parseShoppingListFromMarkdown(text: string): ShoppingCategoryGroup[] {
  const groups: ShoppingCategoryGroup[] = [];
  const lines = text.split('\n');
  let currentCategory = 'General';
  let currentGroup: ShoppingCategoryGroup | null = null;

  for (let line of lines) {
    line = line.trim();
    if (line.startsWith('## ') || line.startsWith('### ')) {
      currentCategory = line.replace(/^#{2,3}\s+/, '').trim();
      currentGroup = groups.find((g) => g.category === currentCategory) || null;
      if (!currentGroup) {
        currentGroup = {
          category: currentCategory,
          items: [],
        };
        groups.push(currentGroup);
      }
    } else if (line.startsWith('- [') || line.startsWith('* [')) {
      const isChecked = line.startsWith('- [x]') || line.startsWith('- [X]') || line.startsWith('* [x]') || line.startsWith('* [X]');
      const sourcesMatch = line.match(SHOPPING_SOURCES_META);
      let recipeSources: string[] = [];
      if (sourcesMatch) {
        const decoded = decodeKitchenMeta(sourcesMatch[1]);
        if (decoded !== undefined) {
          try {
            const parsed = JSON.parse(decoded);
            if (Array.isArray(parsed)) {
              recipeSources = parsed.filter((source): source is string => typeof source === 'string' && source.trim().length > 0).map((source) => source.trim());
            }
          } catch {
            recipeSources = [];
          }
        }
      }
      const contentWithoutMeta = line.replace(SHOPPING_SOURCES_META, '').trim();
      const cleanText = contentWithoutMeta.replace(/^[-*]\s*\[[ xX]\]\s*/, '').trim();

      if (cleanText) {
        if (!currentGroup) {
          currentGroup = {
            category: currentCategory,
            items: [],
          };
          groups.push(currentGroup);
        }
        currentGroup.items.push({
          id: `item-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          text: cleanText,
          recipeSources,
          isChecked,
        });
      }
    }
  }

  return groups;
}
