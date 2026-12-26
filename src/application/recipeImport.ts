/**
 * The Kitchen Codex — existing Recipe Grabber import into SHISO's Culinary Studio (KCI-01).
 *
 * This module is the browser-side bridge between the EXISTING `/api/grab-recipe`
 * extraction authority and the accepted UI-04 working-recipe owner. It:
 *   - calls the same extraction route with the same AI-selection headers;
 *   - preserves source-authored recipe facts (title, attribution, source URL,
 *     ingredients, measurements, instructions, yield, timings, notes, callouts,
 *     image reference, extraction issues and authored ingredient alternatives);
 *   - turns an extracted result into an UNSAVED, editable working recipe;
 *   - never writes to the Vault, never converts measurements, never fabricates
 *     missing metadata and never silently selects an authored alternative.
 */

import type { NetworkAdapter, NetworkRequestOptions } from './adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from './aiSelection';
import type { GeneratedIngredient, GeneratedRecipeDraft, GeneratedStep } from '../schema/generatedRecipe';
import type { ObsidianCallout, ObsidianRecipe, ParsedIngredient, RecipeStep } from '../types';
import { canonicalHttpUrl } from '../utils/recipeImageSafety';
import { resolveNewRecipeVaultPath } from '../core/vaultPath';
import { parseIngredientLine, serializeRecipeToObsidianMarkdown } from '../utils/markdownParser';
import {
  evaluateRequestedAuthorIdentity,
  type ShisoAuthorEvidence,
  type ShisoAuthorIdentityStatus,
  type ShisoImportedAuthorIdentity,
} from '../core/shiso/recipeAuthorIdentity';

export const RECIPE_IMPORT_ENDPOINT = '/api/grab-recipe';

export interface ShisoImportedIngredientOption {
  readonly label: string;
  readonly ingredients: readonly ParsedIngredient[];
}

export interface ShisoImportedIngredientChoice {
  readonly label: string;
  readonly options: readonly ShisoImportedIngredientOption[];
}

export interface ShisoImportedRecipeOrigin {
  readonly kind: 'direct_url' | 'discovery_candidate';
  /** The owner-supplied or discovered HTTPS URL the application requested. */
  readonly requestedUrl: string;
  /** Application-verified source identity after safe retrieval/redirects. */
  readonly sourceUrl: string;
  readonly candidateId?: string;
  readonly candidateTitle?: string;
  readonly candidateSourceName?: string;
  readonly selectionNote?: string;
  readonly discoveryRoute?: { readonly provider: string; readonly model: string };
}

export interface ShisoImportedRecipeState {
  readonly origin: ShisoImportedRecipeOrigin;
  readonly extractionStatus: 'complete' | 'incomplete';
  readonly extractionMethod?: string;
  readonly extractionIssues: readonly string[];
  /** Explicit owner acknowledgement after completing an incomplete import. */
  readonly reviewAcknowledged: boolean;
  readonly ingredientChoices: readonly ShisoImportedIngredientChoice[];
  readonly selectedChoices: Readonly<Record<number, number>>;
  readonly sourceAttribution?: string;
  readonly author?: string;
  /** Reliable source-authored author evidence retained for provenance. */
  readonly authorEvidence: readonly ShisoAuthorEvidence[];
  /** Requested-author verification / explicit owner-accepted difference. */
  readonly authorIdentity: ShisoImportedAuthorIdentity;
  /** The prepared recipe projection matching the current working draft. */
  readonly recipe: ObsidianRecipe;
}

export interface NormalizedImportedRecipe {
  readonly recipe: ObsidianRecipe;
  readonly extractionStatus: 'complete' | 'incomplete';
  readonly extractionMethod?: string;
  readonly extractionIssues: readonly string[];
  readonly ingredientChoices: readonly ShisoImportedIngredientChoice[];
  readonly sourceUrl: string;
  readonly sourceAttribution?: string;
  readonly author?: string;
  readonly authorEvidence: readonly ShisoAuthorEvidence[];
}

export type RecipeImportFetchResult =
  | { readonly ok: true; readonly status: 'complete' | 'incomplete'; readonly imported: NormalizedImportedRecipe }
  | { readonly ok: false; readonly status: 'failed' | 'cancelled'; readonly code: string; readonly message: string };

const MAX_URL_CHARS = 2048;
const MAX_INGREDIENT_LINE_CHARS = 4000;
const MAX_STEP_TEXT_CHARS = 8000;
const MAX_ISSUES = 12;
const MAX_CHOICES = 12;
const MAX_OPTIONS_PER_CHOICE = 8;
const MAX_OPTION_INGREDIENTS = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return undefined;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed;
}

function cleanSourceUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const canonical = canonicalHttpUrl(value);
  if (!canonical) return undefined;
  try {
    const parsed = new URL(canonical);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    return canonical;
  } catch {
    return undefined;
  }
}

function readIngredients(raw: unknown, maxItems = 80): ParsedIngredient[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ParsedIngredient[] = [];
  for (const entry of raw.slice(0, maxItems)) {
    if (!isRecord(entry)) continue;
    const originalRaw = boundedText(entry['original'], MAX_INGREDIENT_LINE_CHARS)
      ?? boundedText(entry['name'], MAX_INGREDIENT_LINE_CHARS);
    if (!originalRaw) continue;
    const parsed = parseIngredientLine(originalRaw);
    const name = boundedText(entry['name'], 500) ?? parsed.name ?? originalRaw;
    const amount = typeof entry['amount'] === 'number' && Number.isFinite(entry['amount'])
      ? entry['amount']
      : entry['amount'] === null || entry['amount'] === undefined
        ? parsed.amount ?? null
        : parsed.amount ?? null;
    const unit = boundedText(entry['unit'], 40) ?? parsed.unit;
    const note = boundedText(entry['note'], 300);
    out.push({
      original: originalRaw,
      amount,
      ...(unit !== undefined && unit.length > 0 ? { unit } : {}),
      name,
      ...(note ? { note } : {}),
    });
  }
  return out;
}

function readInstructions(raw: unknown): RecipeStep[] | null {
  if (!Array.isArray(raw)) return null;
  const out: RecipeStep[] = [];
  for (const entry of raw.slice(0, 100)) {
    if (isRecord(entry)) {
      const text = boundedText(entry['text'], MAX_STEP_TEXT_CHARS);
      if (!text) continue;
      const timerMinutes = typeof entry['timerMinutes'] === 'number' && Number.isFinite(entry['timerMinutes'])
        ? entry['timerMinutes']
        : undefined;
      out.push({
        stepNumber: out.length + 1,
        text,
        ...(timerMinutes !== undefined ? { timerMinutes } : {}),
      });
    } else if (typeof entry === 'string') {
      const text = boundedText(entry, MAX_STEP_TEXT_CHARS);
      if (text) out.push({ stepNumber: out.length + 1, text });
    }
  }
  return out;
}

function readCallouts(raw: unknown): ObsidianCallout[] {
  if (!Array.isArray(raw)) return [];
  const allowed = new Set(['tip', 'warning', 'info', 'note', 'quote', 'important']);
  const out: ObsidianCallout[] = [];
  for (const entry of raw.slice(0, 24)) {
    if (!isRecord(entry)) continue;
    const content = boundedText(entry['content'], 4000);
    if (!content) continue;
    const rawType = typeof entry['type'] === 'string' ? entry['type'] : 'note';
    const title = boundedText(entry['title'], 200);
    out.push({
      type: (allowed.has(rawType) ? rawType : 'note') as ObsidianCallout['type'],
      ...(title ? { title } : {}),
      content,
    });
  }
  return out;
}

function readIngredientChoices(raw: unknown): ShisoImportedIngredientChoice[] {
  if (!Array.isArray(raw)) return [];
  const choices: ShisoImportedIngredientChoice[] = [];
  for (const entry of raw.slice(0, MAX_CHOICES)) {
    if (!isRecord(entry)) continue;
    const label = boundedText(entry['label'], 160);
    const rawOptions = entry['options'];
    if (!label || !Array.isArray(rawOptions)) continue;
    const options: ShisoImportedIngredientOption[] = [];
    for (const optionRaw of rawOptions.slice(0, MAX_OPTIONS_PER_CHOICE)) {
      if (!isRecord(optionRaw)) continue;
      const optionLabel = boundedText(optionRaw['label'], 160);
      const ingredients = readIngredients(optionRaw['ingredients'], MAX_OPTION_INGREDIENTS);
      if (!optionLabel || !ingredients || ingredients.length === 0) continue;
      options.push({ label: optionLabel, ingredients });
    }
    if (options.length >= 2) choices.push({ label, options });
  }
  return choices;
}

function readTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return ['food/recipes'];
  const out: string[] = [];
  for (const entry of raw.slice(0, 40)) {
    const tag = boundedText(entry, 80)?.replace(/^#/, '');
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.length > 0 ? out : ['food/recipes'];
}

function readAuthorEvidence(raw: unknown): ShisoAuthorEvidence[] {
  if (!Array.isArray(raw)) return [];
  const out: ShisoAuthorEvidence[] = [];
  for (const entry of raw.slice(0, 8)) {
    if (!isRecord(entry)) continue;
    const name = boundedText(entry['name'], 240);
    const source = entry['source'];
    if (!name || (source !== 'json_ld_author' && source !== 'meta_author' && source !== 'visible_byline')) continue;
    if (out.some((existing) => existing.name.toLowerCase() === name.toLowerCase() && existing.source === source)) continue;
    out.push({ name, source });
  }
  return [
    ...out.filter((entry) => entry.source === 'json_ld_author'),
    ...out.filter((entry) => entry.source !== 'json_ld_author'),
  ];
}

function readDefaultedMetadata(raw: unknown): Set<'category' | 'cuisine' | 'difficulty'> {
  const out = new Set<'category' | 'cuisine' | 'difficulty'>();
  if (!Array.isArray(raw)) return out;
  for (const entry of raw.slice(0, 6)) {
    if (entry === 'category' || entry === 'cuisine' || entry === 'difficulty') out.add(entry);
  }
  return out;
}

function buildPreparedRecipeFields(input: {
  readonly title: string;
  readonly description?: string;
  readonly cuisine?: string;
  readonly category?: string;
  readonly difficulty?: 'Easy' | 'Medium' | 'Hard';
  readonly prepTime?: string;
  readonly cookTime?: string;
  readonly totalTime?: string;
  readonly servings?: number;
  readonly yieldLabel?: string;
  readonly calories?: string | number;
  readonly rating?: number;
  readonly ratingExplicit?: boolean;
  readonly ratingSource?: 'imported' | 'personal';
  readonly source?: string;
  readonly author?: string;
  readonly sourceUrl: string;
  readonly image?: string;
  readonly tags: readonly string[];
  readonly ingredients: readonly ParsedIngredient[];
  readonly instructions: readonly RecipeStep[];
  readonly callouts: readonly ObsidianCallout[];
  readonly notes?: string;
}): ObsidianRecipe {
  const title = input.title.trim();
  const fileName = resolveNewRecipeVaultPath(title);
  const frontmatter: Record<string, unknown> = {
    source_url: input.sourceUrl,
    ...(input.author ? { author: input.author } : {}),
    // Only source-authored/owner-supplied metadata enters canonical frontmatter;
    // missing category/cuisine/difficulty stay absent (display placeholders are
    // never persisted).
    ...(input.category ? { category: input.category } : {}),
    ...(input.cuisine ? { cuisine: input.cuisine } : {}),
    ...(input.difficulty ? { difficulty: input.difficulty } : {}),
  };
  const recipe: ObsidianRecipe = {
    id: fileName,
    fileName,
    filePath: fileName,
    rawMarkdown: '',
    title,
    tags: [...input.tags],
    ...(input.category ? { category: input.category } : {}),
    ...(input.cuisine ? { cuisine: input.cuisine } : {}),
    ...(input.prepTime ? { prepTime: input.prepTime } : {}),
    ...(input.cookTime ? { cookTime: input.cookTime } : {}),
    ...(input.totalTime ? { totalTime: input.totalTime } : {}),
    ...(input.yieldLabel
      ? { yieldLabel: input.yieldLabel }
      : input.servings !== undefined && Number.isFinite(input.servings) && input.servings > 0
        ? { servings: Math.round(input.servings) }
        : {}),
    ...(input.difficulty ? { difficulty: input.difficulty } : {}),
    rating: typeof input.rating === 'number' && Number.isFinite(input.rating) ? input.rating : 0,
    ...(input.ratingExplicit === true ? { ratingExplicit: true } : {}),
    ...(input.ratingSource ? { ratingSource: input.ratingSource } : {}),
    ...(input.calories !== undefined && input.calories !== '' ? { calories: input.calories } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.image ? { image: input.image } : {}),
    ingredients: input.ingredients.map((ingredient) => ({ ...ingredient })),
    instructions: input.instructions.map((step, index) => ({
      stepNumber: index + 1,
      text: step.text,
      ...(step.timerMinutes !== undefined && step.timerMinutes !== null
        ? { timerMinutes: step.timerMinutes }
        : {}),
    })),
    ...(input.description ? { description: input.description } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    callouts: input.callouts.map((callout) => ({ ...callout })),
    dataviewFields: {},
    wikilinks: [],
    frontmatter,
  };
  recipe.rawMarkdown = serializeRecipeToObsidianMarkdown(recipe);
  return recipe;
}

function normalizeExtractedRecipe(raw: unknown, requestedUrl: string, incomplete: boolean, issues: readonly string[]): NormalizedImportedRecipe | null {
  if (!isRecord(raw)) return null;
  const title = boundedText(raw['title'], 240);
  if (!title) return null;
  const ingredients = readIngredients(raw['ingredients']);
  const instructions = readInstructions(raw['instructions']);
  if (!ingredients || !instructions) return null;
  const ingredientChoices = readIngredientChoices(raw['ingredientChoices']);
  const hasChoiceIngredients = ingredientChoices.some((choice) =>
    choice.options.some((option) => option.ingredients.length > 0),
  );
  const extractionIssues: string[] = [];
  for (const issue of issues) {
    const bounded = boundedText(issue, 500);
    if (bounded && !extractionIssues.includes(bounded)) extractionIssues.push(bounded);
  }
  if (ingredients.length === 0 && !hasChoiceIngredients && !extractionIssues.includes('No ingredients were extracted.')) {
    extractionIssues.push('No ingredients were extracted.');
  }
  if (instructions.length === 0 && !extractionIssues.includes('No cooking instructions were extracted.')) {
    extractionIssues.push('No cooking instructions were extracted.');
  }
  const extractionStatus: 'complete' | 'incomplete' = incomplete || extractionIssues.length > 0
    ? 'incomplete'
    : 'complete';
  const sourceUrl = cleanSourceUrl(raw['sourceUrl']) ?? cleanSourceUrl(raw['source']) ?? requestedUrl;
  const sourceAttribution = boundedText(raw['source'], 240);
  const authorEvidence = readAuthorEvidence(raw['authorEvidence']);
  const author = authorEvidence[0]?.name ?? boundedText(raw['author'], 240);
  const description = boundedText(raw['description'], 2000);
  const defaulted = readDefaultedMetadata(raw['defaultedMetadata']);
  const cuisine = defaulted.has('cuisine') ? undefined : boundedText(raw['cuisine'], 120);
  const category = defaulted.has('category') ? undefined : boundedText(raw['category'], 120);
  const difficultyRaw = raw['difficulty'];
  const difficulty: 'Easy' | 'Medium' | 'Hard' | undefined =
    !defaulted.has('difficulty') && (difficultyRaw === 'Easy' || difficultyRaw === 'Medium' || difficultyRaw === 'Hard')
      ? difficultyRaw
      : undefined;
  const prepTime = boundedText(raw['prepTime'], 60);
  const cookTime = boundedText(raw['cookTime'], 60);
  const totalTime = boundedText(raw['totalTime'], 60);
  const yieldLabel = boundedText(raw['yieldLabel'], 200);
  const rawServings = raw['servings'];
  const servings = !yieldLabel && typeof rawServings === 'number' && Number.isFinite(rawServings) && rawServings > 0
    ? Math.round(rawServings)
    : undefined;
  const rawCalories = raw['calories'];
  const calories = typeof rawCalories === 'number' && Number.isFinite(rawCalories)
    ? rawCalories
    : boundedText(rawCalories, 80);
  const ratingRaw = raw['rating'];
  const rating = typeof ratingRaw === 'number' && Number.isFinite(ratingRaw) ? ratingRaw : 0;
  const ratingSourceRaw = raw['ratingSource'];
  const ratingSource = ratingSourceRaw === 'imported' || ratingSourceRaw === 'personal'
    ? ratingSourceRaw
    : undefined;
  const ratingExplicit = rating > 0 || ratingSource !== undefined;
  const image = cleanSourceUrl(raw['image']);
  const tags = readTags(raw['tags']);
  const callouts = readCallouts(raw['callouts']);
  const notes = boundedText(raw['notes'], 6000);
  const extractionMethod = boundedText(raw['extractionMethod'], 120);

  const recipe = buildPreparedRecipeFields({
    title,
    ...(description ? { description } : {}),
    ...(cuisine ? { cuisine } : {}),
    ...(category ? { category } : {}),
    ...(difficulty ? { difficulty } : {}),
    ...(prepTime ? { prepTime } : {}),
    ...(cookTime ? { cookTime } : {}),
    ...(totalTime ? { totalTime } : {}),
    ...(servings !== undefined ? { servings } : {}),
    ...(yieldLabel ? { yieldLabel } : {}),
    ...(calories !== undefined ? { calories } : {}),
    ...(rating !== 0 || ratingExplicit ? { rating, ratingExplicit } : {}),
    ...(ratingSource ? { ratingSource } : {}),
    ...(sourceAttribution ? { source: sourceAttribution } : {}),
    ...(author ? { author } : {}),
    sourceUrl,
    ...(image ? { image } : {}),
    tags,
    ingredients,
    instructions,
    callouts,
    ...(notes ? { notes } : {}),
  });

  return {
    recipe,
    extractionStatus,
    ...(extractionMethod ? { extractionMethod } : {}),
    extractionIssues,
    ingredientChoices,
    sourceUrl,
    ...(sourceAttribution ? { sourceAttribution } : {}),
    ...(author ? { author } : {}),
    authorEvidence,
  };
}

function grabberFailure(code: string, status: number | undefined, serverMessage: string | undefined): string {
  const mapped = boundedText(serverMessage, 600);
  if (mapped) return mapped;
  switch (code) {
    case 'WAF_PROTECTION_BLOCKED':
      return 'This recipe website is protected by automated bot protection. Nothing was imported.';
    case 'INVALID_URL':
      return 'The recipe URL was not accepted. Nothing was imported.';
    case 'SOURCE_TOO_LARGE':
      return 'The recipe page was too large to import. Nothing was imported.';
    case 'FETCH_TIMEOUT':
      return 'The recipe website did not respond in time. Nothing was imported.';
    case 'EXTRACTION_FAILED':
      return 'No usable recipe could be extracted from that page. Nothing was imported.';
    case 'PROVIDER_FAILURE':
      return 'The extraction provider failed. Nothing was imported.';
    case 'NETWORK_ERROR':
      return 'The recipe website could not be reached. Nothing was imported.';
    default:
      if (status === 403) return 'This recipe website refused access. Nothing was imported.';
      if (status === 413) return 'The recipe page was too large to import. Nothing was imported.';
      if (status === 429) return 'Recipe import is busy right now. Please try again shortly. Nothing was imported.';
      if (status === 504) return 'The recipe website did not respond in time. Nothing was imported.';
      return 'The recipe could not be imported. Nothing was imported.';
  }
}

/**
 * Calls the EXISTING `/api/grab-recipe` extraction route for one exact URL.
 * It uses the same AI selection/pricing headers as the Recipe Grabber UI and
 * returns a bounded normalized recipe or a truthful failure. No Vault write or
 * working-recipe mutation occurs here.
 */
export async function importRecipeFromUrl(args: {
  readonly network: NetworkAdapter;
  readonly url: string;
  readonly signal?: AbortSignal;
}): Promise<RecipeImportFetchResult> {
  const cleanUrl = cleanSourceUrl(args.url);
  if (!cleanUrl || cleanUrl.length > MAX_URL_CHARS) {
    return { ok: false, status: 'failed', code: 'INVALID_URL', message: 'A valid recipe http(s) URL is required. Nothing was imported.' };
  }
  if (args.signal?.aborted) {
    return { ok: false, status: 'cancelled', code: 'cancelled', message: 'Recipe import was cancelled. Nothing was imported.' };
  }
  let response;
  try {
    const options: NetworkRequestOptions = await buildAiSelectionRequestOptions(
      args.signal !== undefined ? { signal: args.signal } : undefined,
    );
    response = await args.network.post<Record<string, unknown>>(
      RECIPE_IMPORT_ENDPOINT,
      { url: cleanUrl },
      options,
    );
  } catch {
    if (args.signal?.aborted) {
      return { ok: false, status: 'cancelled', code: 'cancelled', message: 'Recipe import was cancelled. Nothing was imported.' };
    }
    return { ok: false, status: 'failed', code: 'NETWORK_ERROR', message: 'The recipe could not be imported because the service was unreachable. Nothing was imported.' };
  }
  if (args.signal?.aborted) {
    return { ok: false, status: 'cancelled', code: 'cancelled', message: 'Recipe import was cancelled. Nothing was imported.' };
  }
  const data = isRecord(response?.data) ? response.data : null;
  if (!data) {
    return { ok: false, status: 'failed', code: 'INVALID_RESPONSE', message: 'The import service returned an unreadable response. Nothing was imported.' };
  }
  const rawIssues = Array.isArray(data['issues']) ? data['issues'] : [];
  const incompleteRecovered = isRecord(data['recipe']) && (
    data['status'] === 'incomplete'
    || data['code'] === 'INCOMPLETE_EXTRACTION'
  );
  if ((!response.ok || data['success'] !== true) && !incompleteRecovered) {
    const code = typeof data['code'] === 'string' && data['code'].trim()
      ? data['code'].trim().slice(0, 80)
      : 'IMPORT_FAILED';
    const serverMessage = typeof data['message'] === 'string'
      ? data['message']
      : typeof data['error'] === 'string'
        ? data['error']
        : undefined;
    return {
      ok: false,
      status: 'failed',
      code,
      message: grabberFailure(code, response.status, serverMessage),
    };
  }
  const rawRecipe = data['recipe'];
  if (!isRecord(rawRecipe)) {
    return { ok: false, status: 'failed', code: 'INVALID_RESPONSE', message: 'The import did not return a usable recipe. Nothing was imported.' };
  }
  const rawIssuesFromRecipe = Array.isArray(rawRecipe['extractionIssues']) ? rawRecipe['extractionIssues'] : [];
  const issues = (rawIssuesFromRecipe.length > 0 ? rawIssuesFromRecipe : rawIssues)
    .filter((issue): issue is string => typeof issue === 'string')
    .slice(0, MAX_ISSUES);
  const incomplete = incompleteRecovered
    || data['status'] === 'incomplete'
    || data['code'] === 'INCOMPLETE_EXTRACTION'
    || rawRecipe['extractionStatus'] === 'incomplete';
  const normalized = normalizeExtractedRecipe(rawRecipe, cleanUrl, incomplete, issues);
  if (!normalized) {
    return { ok: false, status: 'failed', code: 'INVALID_RESPONSE', message: 'The import did not return a usable recipe. Nothing was imported.' };
  }
  return {
    ok: true,
    status: normalized.extractionStatus,
    imported: normalized,
  };
}

function ingredientFromDraft(ingredient: GeneratedIngredient): ParsedIngredient {
  const quantity = [ingredient.amount !== undefined && ingredient.amount !== null ? String(ingredient.amount) : '', ingredient.unit ?? '']
    .filter((part) => part.length > 0)
    .join(' ');
  const line = `${quantity ? `${quantity} ` : ''}${ingredient.name}${ingredient.preparation ? `, ${ingredient.preparation}` : ''}${ingredient.optional ? ' (optional)' : ''}`.trim();
  return {
    original: line || ingredient.name,
    ...(ingredient.amount !== undefined ? { amount: ingredient.amount } : {}),
    ...(ingredient.unit ? { unit: ingredient.unit } : {}),
    name: ingredient.name,
    ...(ingredient.preparation ? { note: ingredient.preparation } : {}),
  };
}

function sameGeneratedIngredient(a: GeneratedIngredient | undefined, b: GeneratedIngredient): boolean {
  if (!a) return false;
  return (a.amount ?? null) === (b.amount ?? null)
    && (a.unit ?? '') === (b.unit ?? '')
    && a.name === b.name
    && (a.preparation ?? '') === (b.preparation ?? '')
    && (a.optional === true) === (b.optional === true);
}

function draftIngredientsFromRecipe(recipe: ObsidianRecipe): GeneratedIngredient[] {
  return recipe.ingredients.map((ingredient) => {
    const parsed = parseIngredientLine(ingredient.original);
    const amount = ingredient.amount !== undefined && ingredient.amount !== null
      ? ingredient.amount
      : parsed.amount !== null && parsed.amount !== undefined
        ? parsed.amount
        : undefined;
    const unit = ingredient.unit || parsed.unit;
    const name = ingredient.name || parsed.name || ingredient.original;
    const note = ingredient.note?.trim();
    return {
      ...(amount !== undefined ? { amount } : {}),
      ...(unit ? { unit } : {}),
      name,
      ...(note ? { preparation: note } : {}),
    };
  });
}

function draftStepsFromRecipe(recipe: ObsidianRecipe): GeneratedStep[] {
  return recipe.instructions.map((step) => ({
    text: step.text,
    ...(step.timerMinutes !== undefined && step.timerMinutes !== null ? { timerMinutes: step.timerMinutes } : {}),
  }));
}

export function draftFromImportedRecipe(recipe: ObsidianRecipe): GeneratedRecipeDraft {
  const summary = recipe.description?.trim();
  const notes = recipe.notes?.trim();
  const course = typeof recipe.frontmatter?.['course'] === 'string' && recipe.frontmatter['course'].trim()
    ? recipe.frontmatter['course'].trim()
    : undefined;
  return {
    title: recipe.title,
    ...(summary ? { description: summary } : {}),
    ...(recipe.servings !== undefined ? { servings: recipe.servings } : {}),
    ...(recipe.prepTime ? { prepTime: recipe.prepTime } : {}),
    ...(recipe.cookTime ? { cookTime: recipe.cookTime } : {}),
    ...(recipe.totalTime ? { totalTime: recipe.totalTime } : {}),
    ingredients: draftIngredientsFromRecipe(recipe),
    steps: draftStepsFromRecipe(recipe),
    ...(recipe.tags.length > 0 ? { tags: [...recipe.tags] } : {}),
    ...(recipe.cuisine ? { cuisine: recipe.cuisine } : {}),
    ...(course ? { course } : {}),
    ...(recipe.difficulty ? { difficulty: recipe.difficulty } : {}),
    ...(notes ? { notes } : {}),
  };
}

export function createImportedWorkingState(input: {
  readonly imported: NormalizedImportedRecipe;
  readonly origin: ShisoImportedRecipeOrigin;
  readonly authorIdentity?: ShisoImportedAuthorIdentity;
}): { readonly imported: ShisoImportedRecipeState; readonly draft: GeneratedRecipeDraft } {
  const authorEvidence = input.imported.authorEvidence ?? [];
  const authorIdentity = input.authorIdentity
    ?? evaluateRequestedAuthorIdentity(null, authorEvidence);
  const state: ShisoImportedRecipeState = {
    origin: input.origin,
    extractionStatus: input.imported.extractionStatus,
    ...(input.imported.extractionMethod ? { extractionMethod: input.imported.extractionMethod } : {}),
    extractionIssues: [...input.imported.extractionIssues],
    reviewAcknowledged: false,
    ingredientChoices: input.imported.ingredientChoices,
    selectedChoices: {},
    ...(input.imported.sourceAttribution ? { sourceAttribution: input.imported.sourceAttribution } : {}),
    ...(input.imported.author ? { author: input.imported.author } : {}),
    authorEvidence,
    authorIdentity,
    recipe: input.imported.recipe,
  };
  return { imported: state, draft: draftFromImportedRecipe(input.imported.recipe) };
}

function refreshPreparedRecipe(
  previous: ShisoImportedRecipeState,
  next: {
    readonly title: string;
    readonly description?: string;
    readonly cuisine?: string;
    readonly category?: string;
    readonly difficulty?: 'Easy' | 'Medium' | 'Hard';
    readonly prepTime?: string;
    readonly cookTime?: string;
    readonly totalTime?: string;
    readonly servings?: number;
    readonly yieldLabel?: string;
    readonly tags: readonly string[];
    readonly ingredients: readonly ParsedIngredient[];
    readonly instructions: readonly RecipeStep[];
    readonly notes?: string;
  },
): ObsidianRecipe {
  const old = previous.recipe;
  return buildPreparedRecipeFields({
    title: next.title,
    ...(next.description ? { description: next.description } : {}),
    ...(next.cuisine ? { cuisine: next.cuisine } : {}),
    ...(next.category ? { category: next.category } : {}),
    ...(next.difficulty ? { difficulty: next.difficulty } : {}),
    ...(next.prepTime ? { prepTime: next.prepTime } : {}),
    ...(next.cookTime ? { cookTime: next.cookTime } : {}),
    ...(next.totalTime ? { totalTime: next.totalTime } : {}),
    ...(next.servings !== undefined ? { servings: next.servings } : {}),
    ...(next.yieldLabel ? { yieldLabel: next.yieldLabel } : {}),
    ...(old.calories !== undefined ? { calories: old.calories } : {}),
    ...(old.rating !== undefined ? { rating: old.rating } : {}),
    ...(old.ratingExplicit !== undefined ? { ratingExplicit: old.ratingExplicit } : {}),
    ...(old.ratingSource ? { ratingSource: old.ratingSource } : {}),
    ...(old.source ? { source: old.source } : {}),
    ...(previous.author ? { author: previous.author } : {}),
    sourceUrl: previous.origin.sourceUrl,
    ...(old.image ? { image: old.image } : {}),
    tags: next.tags,
    ingredients: next.ingredients,
    instructions: next.instructions,
    callouts: old.callouts,
    ...(next.notes ? { notes: next.notes } : {}),
  });
}

/**
 * Reconciles an owner edit of the working draft without losing source metadata,
 * raw authored lines or source identity. Untouched fields/lines stay verbatim.
 */
export function rebuildImportedStateWithDraft(
  state: ShisoImportedRecipeState,
  draft: GeneratedRecipeDraft,
): ShisoImportedRecipeState {
  const old = state.recipe;
  const oldDraft = draftFromImportedRecipe(old);
  const servingsChanged = (oldDraft.servings ?? null) !== (draft.servings ?? null);
  // A descriptive yield remains authoritative unless the owner explicitly edits
  // the servings field. Never convert between yield types automatically.
  const yieldLabel = !servingsChanged && old.yieldLabel ? old.yieldLabel : undefined;
  const servings = yieldLabel ? undefined : draft.servings;
  const ingredients = draft.ingredients.map((ingredient, index) => {
    const oldEntry = oldDraft.ingredients[index];
    if (old.ingredients[index] && oldEntry && sameGeneratedIngredient(oldEntry, ingredient)) {
      return { ...old.ingredients[index]! };
    }
    return ingredientFromDraft(ingredient);
  });
  const instructions = draft.steps.map((step, index) => {
    const oldStep = oldDraft.steps[index];
    if (old.instructions[index] && oldStep
      && oldStep.text === step.text
      && (oldStep.timerMinutes ?? null) === (step.timerMinutes ?? null)) {
      return { ...old.instructions[index]!, stepNumber: index + 1 };
    }
    return {
      stepNumber: index + 1,
      text: step.text,
      ...(step.timerMinutes !== undefined ? { timerMinutes: step.timerMinutes } : {}),
    };
  });
  const recipe = refreshPreparedRecipe(state, {
    title: draft.title,
    ...(draft.description ? { description: draft.description } : {}),
    ...(draft.cuisine ? { cuisine: draft.cuisine } : {}),
    ...(old.category ? { category: old.category } : {}),
    ...((draft.difficulty ?? old.difficulty) ? { difficulty: draft.difficulty ?? old.difficulty } : {}),
    ...(draft.prepTime ? { prepTime: draft.prepTime } : {}),
    ...(draft.cookTime ? { cookTime: draft.cookTime } : {}),
    ...(draft.totalTime ? { totalTime: draft.totalTime } : {}),
    ...(servings !== undefined ? { servings } : {}),
    ...(yieldLabel ? { yieldLabel } : {}),
    tags: draft.tags ?? old.tags,
    ingredients,
    instructions,
    ...(draft.notes ? { notes: draft.notes } : {}),
  });
  return {
    ...state,
    recipe,
  };
}

export function selectImportedIngredientChoice(
  state: ShisoImportedRecipeState,
  choiceIndex: number,
  optionIndex: number,
): ShisoImportedRecipeState | null {
  const choice = state.ingredientChoices[choiceIndex];
  if (!choice || optionIndex < 0 || optionIndex >= choice.options.length) return null;
  if (state.selectedChoices[choiceIndex] === optionIndex) return state;
  return {
    ...state,
    selectedChoices: { ...state.selectedChoices, [choiceIndex]: optionIndex },
  };
}

export function markImportedRecipeReviewAcknowledged(
  state: ShisoImportedRecipeState,
): ShisoImportedRecipeState {
  if (state.reviewAcknowledged) return state;
  return { ...state, reviewAcknowledged: true };
}

export function importedRecipeChoicesResolved(state: ShisoImportedRecipeState): boolean {
  return state.ingredientChoices.every((choice, index) => {
    const selected = state.selectedChoices[index];
    return typeof selected === 'number'
      && Number.isInteger(selected)
      && selected >= 0
      && selected < choice.options.length;
  });
}

export type ImportedSaveReadiness =
  | { readonly ok: true; readonly recipe: ObsidianRecipe }
  | {
      readonly ok: false;
      readonly reason_code:
        | 'import_review_required'
        | 'choice_required'
        | 'recipe_author_mismatch'
        | 'recipe_author_unverified';
      readonly message: string;
    };

/** Resolves the exact recipe to persist only after review/choice/authority requirements pass. */
export function resolveImportedRecipeForSave(state: ShisoImportedRecipeState): ImportedSaveReadiness {
  const identity = state.authorIdentity;
  if (identity.requested_author) {
    if (identity.accepted_different !== true && identity.status === 'mismatch') {
      return {
        ok: false,
        reason_code: 'recipe_author_mismatch',
        message: `This recipe is attributed to ${identity.extracted_authors.join(', ') || 'another author'}, not the requested author ${identity.requested_author}. It cannot be saved as the requested recipe.`,
      };
    }
    if (identity.accepted_different !== true && identity.status !== 'verified_match') {
      return {
        ok: false,
        reason_code: 'recipe_author_unverified',
        message: `Reliable source authorship could not be verified for the requested author ${identity.requested_author}.`,
      };
    }
  }
  const hasRecoverableContent = state.recipe.ingredients.length > 0 || state.ingredientChoices.length > 0;
  if (state.extractionStatus === 'incomplete') {
    const missingContent = !hasRecoverableContent || state.recipe.instructions.length === 0;
    if (!state.reviewAcknowledged || missingContent) {
      return {
        ok: false,
        reason_code: 'import_review_required',
        message: 'This imported recipe is incomplete and needs review before saving. Complete the missing details and explicitly acknowledge the review.',
      };
    }
  }
  if (state.recipe.ingredients.length === 0 && state.ingredientChoices.length === 0) {
    return {
      ok: false,
      reason_code: 'import_review_required',
      message: 'No recipe ingredients are available to save. Complete the imported recipe first.',
    };
  }
  if (state.recipe.instructions.length === 0) {
    return {
      ok: false,
      reason_code: 'import_review_required',
      message: 'No cooking instructions are available to save. Complete the imported recipe first.',
    };
  }
  if (!importedRecipeChoicesResolved(state)) {
    return {
      ok: false,
      reason_code: 'choice_required',
      message: 'Choose one option for each imported ingredient alternative before saving.',
    };
  }
  const appended: ParsedIngredient[] = [];
  state.ingredientChoices.forEach((choice, index) => {
    const selected = state.selectedChoices[index]!;
    const option = choice.options[selected];
    if (option) appended.push(...option.ingredients.map((ingredient) => ({ ...ingredient })));
  });
  const ingredients = [...state.recipe.ingredients.map((ingredient) => ({ ...ingredient })), ...appended];
  const recipe = buildPreparedRecipeFields({
    title: state.recipe.title,
    ...(state.recipe.description ? { description: state.recipe.description } : {}),
    ...(state.recipe.cuisine ? { cuisine: state.recipe.cuisine } : {}),
    ...(state.recipe.category ? { category: state.recipe.category } : {}),
    ...(state.recipe.difficulty ? { difficulty: state.recipe.difficulty } : {}),
    ...(state.recipe.prepTime ? { prepTime: state.recipe.prepTime } : {}),
    ...(state.recipe.cookTime ? { cookTime: state.recipe.cookTime } : {}),
    ...(state.recipe.totalTime ? { totalTime: state.recipe.totalTime } : {}),
    ...(state.recipe.servings !== undefined ? { servings: state.recipe.servings } : {}),
    ...(state.recipe.yieldLabel ? { yieldLabel: state.recipe.yieldLabel } : {}),
    ...(state.recipe.calories !== undefined ? { calories: state.recipe.calories } : {}),
    ...(state.recipe.rating !== undefined ? { rating: state.recipe.rating } : {}),
    ...(state.recipe.ratingExplicit !== undefined ? { ratingExplicit: state.recipe.ratingExplicit } : {}),
    ...(state.recipe.ratingSource ? { ratingSource: state.recipe.ratingSource } : {}),
    ...(state.recipe.source ? { source: state.recipe.source } : {}),
    ...(state.author ? { author: state.author } : {}),
    sourceUrl: state.origin.sourceUrl,
    ...(state.recipe.image ? { image: state.recipe.image } : {}),
    tags: state.recipe.tags,
    ingredients,
    instructions: state.recipe.instructions,
    callouts: state.recipe.callouts,
    ...(state.recipe.notes ? { notes: state.recipe.notes } : {}),
  });
  return { ok: true, recipe };
}

/** Validates and restores a bounded imported working recipe from device-local draft continuity. */
export function parseStoredImportedRecipeState(
  raw: unknown,
  draft: GeneratedRecipeDraft,
): ShisoImportedRecipeState | null {
  if (!isRecord(raw)) return null;
  const originRaw = raw['origin'];
  if (!isRecord(originRaw)) return null;
  const kind = originRaw['kind'];
  if (kind !== 'direct_url' && kind !== 'discovery_candidate') return null;
  const requestedUrl = cleanSourceUrl(originRaw['requestedUrl']);
  const sourceUrl = cleanSourceUrl(originRaw['sourceUrl']);
  if (!requestedUrl || !sourceUrl) return null;
  const candidateId = boundedText(originRaw['candidateId'], 200);
  const candidateTitle = boundedText(originRaw['candidateTitle'], 240);
  const candidateSourceName = boundedText(originRaw['candidateSourceName'], 160);
  const selectionNote = boundedText(originRaw['selectionNote'], 240);
  let discoveryRoute: { provider: string; model: string } | undefined;
  if (originRaw['discoveryRoute'] !== undefined) {
    if (!isRecord(originRaw['discoveryRoute'])) return null;
    const provider = boundedText(originRaw['discoveryRoute']['provider'], 80);
    const model = boundedText(originRaw['discoveryRoute']['model'], 160);
    if (!provider || !model) return null;
    discoveryRoute = { provider, model };
  }
  const origin: ShisoImportedRecipeOrigin = {
    kind,
    requestedUrl,
    sourceUrl,
    ...(candidateId ? { candidateId } : {}),
    ...(candidateTitle ? { candidateTitle } : {}),
    ...(candidateSourceName ? { candidateSourceName } : {}),
    ...(selectionNote ? { selectionNote } : {}),
    ...(discoveryRoute ? { discoveryRoute } : {}),
  };
  const extractionStatus = raw['extractionStatus'];
  if (extractionStatus !== 'complete' && extractionStatus !== 'incomplete') return null;
  if (typeof raw['reviewAcknowledged'] !== 'boolean') return null;
  const extractionMethod = boundedText(raw['extractionMethod'], 120);
  const rawIssues = raw['extractionIssues'];
  if (!Array.isArray(rawIssues) || rawIssues.length > MAX_ISSUES) return null;
  const extractionIssues: string[] = [];
  for (const issue of rawIssues) {
    const text = boundedText(issue, 500);
    if (!text) return null;
    if (!extractionIssues.includes(text)) extractionIssues.push(text);
  }
  const rawChoices = raw['ingredientChoices'];
  if (!Array.isArray(rawChoices) || rawChoices.length > MAX_CHOICES) return null;
  const ingredientChoices = readIngredientChoices(rawChoices);
  if (ingredientChoices.length !== rawChoices.length) return null;
  const rawSelected = raw['selectedChoices'];
  if (!isRecord(rawSelected)) return null;
  const selectedChoices: Record<number, number> = {};
  for (const [key, value] of Object.entries(rawSelected)) {
    if (!/^\d+$/.test(key)) return null;
    const choiceIndex = Number.parseInt(key, 10);
    const choice = ingredientChoices[choiceIndex];
    if (!choice || typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= choice.options.length) {
      return null;
    }
    selectedChoices[choiceIndex] = value;
  }
  const sourceAttribution = boundedText(raw['sourceAttribution'], 240);
  const author = boundedText(raw['author'], 240);
  const authorEvidence = readAuthorEvidence(raw['authorEvidence']);
  const identityRaw = raw['authorIdentity'];
  if (!isRecord(identityRaw)) return null;
  const storedIdentityStatus = identityRaw['status'];
  if (
    storedIdentityStatus !== 'not_constrained'
    && storedIdentityStatus !== 'verified_match'
    && storedIdentityStatus !== 'missing'
    && storedIdentityStatus !== 'ambiguous'
    && storedIdentityStatus !== 'mismatch'
    && storedIdentityStatus !== 'accepted_different'
  ) return null;
  const storedRequestedAuthor = boundedText(identityRaw['requested_author'], 120);
  const storedAcceptedDifferent = identityRaw['accepted_different'] === true;
  if (storedIdentityStatus === 'not_constrained' && storedRequestedAuthor) return null;
  if (storedIdentityStatus !== 'not_constrained' && !storedRequestedAuthor) return null;
  if (storedIdentityStatus === 'accepted_different' && (!storedAcceptedDifferent || !storedRequestedAuthor)) return null;
  // Recompute identity from stored reliable evidence instead of trusting a
  // serialized status; only an owner-accepted difference is stored as such.
  const recomputedIdentity = evaluateRequestedAuthorIdentity(storedRequestedAuthor ?? null, authorEvidence);
  const authorIdentity: ShisoImportedAuthorIdentity = storedAcceptedDifferent && storedRequestedAuthor
    ? {
        requested_author: storedRequestedAuthor,
        extracted_authors: recomputedIdentity.extracted_authors,
        status: 'accepted_different',
        accepted_different: true,
      }
    : recomputedIdentity;
  const recipeRaw = raw['recipe'];
  if (!isRecord(recipeRaw)) return null;
  const recipeTitle = boundedText(recipeRaw['title'], 240);
  if (!recipeTitle) return null;
  const recipeIngredients = readIngredients(recipeRaw['ingredients']);
  const recipeInstructions = readInstructions(recipeRaw['instructions']);
  if (!recipeIngredients || !recipeInstructions) return null;
  const description = boundedText(recipeRaw['description'], 2000);
  const cuisine = boundedText(recipeRaw['cuisine'], 120);
  const category = boundedText(recipeRaw['category'], 120);
  const difficultyRaw = recipeRaw['difficulty'];
  const difficulty: 'Easy' | 'Medium' | 'Hard' | undefined =
    difficultyRaw === 'Easy' || difficultyRaw === 'Medium' || difficultyRaw === 'Hard'
      ? difficultyRaw
      : undefined;
  const prepTime = boundedText(recipeRaw['prepTime'], 60);
  const cookTime = boundedText(recipeRaw['cookTime'], 60);
  const totalTime = boundedText(recipeRaw['totalTime'], 60);
  const yieldLabel = boundedText(recipeRaw['yieldLabel'], 200);
  const servings = !yieldLabel && typeof recipeRaw['servings'] === 'number'
    && Number.isInteger(recipeRaw['servings']) && recipeRaw['servings'] > 0
    ? recipeRaw['servings']
    : undefined;
  const rawCalories = recipeRaw['calories'];
  const calories = typeof rawCalories === 'number' && Number.isFinite(rawCalories)
    ? rawCalories
    : boundedText(rawCalories, 80);
  const rating = typeof recipeRaw['rating'] === 'number' && Number.isFinite(recipeRaw['rating'])
    ? recipeRaw['rating']
    : 0;
  const ratingExplicit = recipeRaw['ratingExplicit'] === true;
  const ratingSourceRaw = recipeRaw['ratingSource'];
  const ratingSource = ratingSourceRaw === 'imported' || ratingSourceRaw === 'personal'
    ? ratingSourceRaw
    : undefined;
  const source = boundedText(recipeRaw['source'], 240);
  const image = cleanSourceUrl(recipeRaw['image']);
  const rawTags = recipeRaw['tags'];
  if (!Array.isArray(rawTags) || rawTags.length > 40) return null;
  const tags = readTags(rawTags);
  const callouts = readCallouts(recipeRaw['callouts']);
  const notes = boundedText(recipeRaw['notes'], 6000);
  const recipe = buildPreparedRecipeFields({
    title: recipeTitle,
    ...(description ? { description } : {}),
    ...(cuisine ? { cuisine } : {}),
    ...(category ? { category } : {}),
    ...(difficulty ? { difficulty } : {}),
    ...(prepTime ? { prepTime } : {}),
    ...(cookTime ? { cookTime } : {}),
    ...(totalTime ? { totalTime } : {}),
    ...(servings !== undefined ? { servings } : {}),
    ...(yieldLabel ? { yieldLabel } : {}),
    ...(calories !== undefined ? { calories } : {}),
    ...(rating !== 0 || ratingExplicit ? { rating, ratingExplicit } : {}),
    ...(ratingSource ? { ratingSource } : {}),
    ...(source ? { source } : {}),
    ...(author ? { author } : {}),
    sourceUrl: origin.sourceUrl,
    ...(image ? { image } : {}),
    tags,
    ingredients: recipeIngredients,
    instructions: recipeInstructions,
    callouts,
    ...(notes ? { notes } : {}),
  });
  const base: ShisoImportedRecipeState = {
    origin,
    extractionStatus,
    ...(extractionMethod ? { extractionMethod } : {}),
    extractionIssues,
    reviewAcknowledged: raw['reviewAcknowledged'],
    ingredientChoices,
    selectedChoices,
    ...(sourceAttribution ? { sourceAttribution } : {}),
    ...(author ? { author } : {}),
    authorEvidence,
    authorIdentity,
    recipe,
  };
  // Reconcile against the stored current draft without corrupting exact source lines.
  return rebuildImportedStateWithDraft(base, draft);
}

/** Extracts canonical owner-supplied HTTP(S) URLs from raw user text. */
export function extractOwnerRecipeUrls(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return [];
  const urls: string[] = [];
  const pattern = /\bhttps?:\/\/[^\s<>"'`]+/gi;
  for (const match of text.matchAll(pattern)) {
    let raw = match[0];
    // Trim common sentence punctuation that is not part of the URL.
    while (/[),.;!?]$/.test(raw)) {
      const last = raw[raw.length - 1];
      if (last === ')' && raw.includes('(')) break;
      raw = raw.slice(0, -1);
    }
    const canonical = cleanSourceUrl(raw);
    if (canonical && canonical.length <= MAX_URL_CHARS && !urls.includes(canonical)) urls.push(canonical);
  }
  return urls;
}
