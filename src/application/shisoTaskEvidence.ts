/**
 * SHISO — bounded, application-produced recipe evidence for multi-step tasks.
 *
 * The model sees only the observation returned by the immediately preceding
 * tool call. A multi-recipe research task therefore loses the first recipe's
 * facts as soon as the second recipe is retrieved. This module keeps a small,
 * bounded, verified transcript of exactly the Vault recipe facts needed for a
 * culinary deliverable: identity, servings, timing, authored ingredients and
 * instructions. It never invents a missing value and never carries the Vault
 * filesystem or an unbounded recipe payload.
 */

import { SHISO_LIMITS, type ShisoObservation } from '../core/shiso/protocol';

const MAX_RECIPES = 4;
const MAX_RECIPE_CHARS = 2200;
const MAX_INGREDIENTS = 40;
const MAX_INSTRUCTIONS = 24;
const MAX_STEP_CHARS = 360;

interface RecipeEvidence {
  readonly title: string;
  readonly provenance: string;
  servings: string;
  timing: string;
  ingredients: string[];
  ingredientTotal: number;
  ingredientsTruncated: boolean;
  instructions: Map<number, string>;
  instructionTotal: number;
  instructionsTruncated: boolean;
}

export interface ShisoTaskEvidenceStore {
  readonly recipes: Map<string, RecipeEvidence>;
}

export function createShisoTaskEvidenceStore(): ShisoTaskEvidenceStore {
  return { recipes: new Map() };
}

function text(value: unknown, limit = 400): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function ingredientText(entry: unknown): string {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return '';
  const item = entry as Record<string, unknown>;
  const authored = text(item['text'], 300);
  if (authored.length > 0) return authored;
  const amount = typeof item['amount'] === 'number' && Number.isFinite(item['amount']) ? String(item['amount']) : '';
  const unit = text(item['unit'], 40);
  const name = text(item['name'], 200);
  return `${amount} ${unit} ${name}`.trim();
}

function instructionText(entry: unknown): string {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return '';
  return text((entry as Record<string, unknown>)['text'], MAX_STEP_CHARS);
}

function instructionIndex(entry: unknown, fallback: number): number {
  if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
    const index = numberValue((entry as Record<string, unknown>)['index']);
    if (index !== null) return Math.floor(index);
  }
  return fallback;
}

function timingText(data: Record<string, unknown>): string {
  const parts = [
    ['prep', text(data['prepTime'] ?? data['prep_time'], 80)],
    ['cook', text(data['cookTime'] ?? data['cook_time'], 80)],
    ['total', text(data['totalTime'] ?? data['total_time'], 80)],
  ].filter(([, value]) => value.length > 0);
  return parts.length > 0 ? parts.map(([label, value]) => `${label}: ${value}`).join('; ') : 'not provided';
}

function identityFor(data: Record<string, unknown>): { title: string; provenance: string } {
  const title = text(data['title'], 200) || 'Untitled recipe';
  const path = text(data['file_path'] ?? data['filePath'], 240);
  const id = text(data['id'], 160);
  const provenance = path.length > 0
    ? path
    : id.length > 0
      ? `Vault recipe ${id}`
      : 'Vault recipe';
  return { title, provenance };
}

/**
 * Captures only a successful Vault recipe read. Other observations are ignored,
 * so the evidence store cannot become an arbitrary tool-output sink.
 */
export function captureShisoTaskEvidence(
  store: ShisoTaskEvidenceStore,
  observation: ShisoObservation,
): void {
  if (!observation.ok || (observation.tool !== 'get_vault_recipe' && observation.tool !== 'get_current_recipe')) return;
  const data = observation.data;
  const { title, provenance } = identityFor(data);
  const key = provenance === 'Vault recipe' ? title : provenance;
  const existing = store.recipes.get(key);
  const ingredientEntries = Array.isArray(data['ingredients']) ? data['ingredients'] : [];
  const ingredients = ingredientEntries
    .slice(0, MAX_INGREDIENTS)
    .map(ingredientText)
    .filter((entry) => entry.length > 0);
  const instructions = existing?.instructions ?? new Map<number, string>();
  const instructionEntries = Array.isArray(data['instructions']) ? data['instructions'] : [];
  instructionEntries.slice(0, MAX_INSTRUCTIONS).forEach((entry, index) => {
    const step = instructionText(entry);
    if (step.length > 0) instructions.set(instructionIndex(entry, index), step);
  });
  const instructionTotal = numberValue(data['instructions_total']) ?? instructions.size;
  const ingredientsTruncated = data['ingredients_truncated'] === true || ingredientEntries.length > MAX_INGREDIENTS;
  const instructionsTruncated = data['instructions_truncated'] === true || data['instructions_complete'] === false;
  if (ingredients.length === 0 && instructions.size === 0) return;
  store.recipes.set(key, {
    title,
    provenance,
    servings: data['servings'] === undefined || data['servings'] === null ? 'not provided' : text(String(data['servings']), 40),
    timing: timingText(data),
    ingredients,
    ingredientTotal: Math.max(numberValue(data['ingredients_total']) ?? ingredients.length, ingredients.length),
    ingredientsTruncated,
    instructions,
    instructionTotal: Math.max(instructionTotal, instructions.size),
    instructionsTruncated,
  });
}

function renderRecipe(recipe: RecipeEvidence): string {
  const sortedSteps = [...recipe.instructions.entries()].sort(([a], [b]) => a - b);
  const stepText = sortedSteps.map(([index, step]) => `${index + 1}. ${step}`).join(' ');
  const ingredients = recipe.ingredients.join('; ');
  const ingredientNote = recipe.ingredientsTruncated ? `, first ${recipe.ingredients.length}` : '';
  const instructionNote = recipe.instructionsTruncated ? `, shown ${sortedSteps.length}` : '';
  const body = [
    `RECIPE: ${recipe.title}`,
    `provenance: ${recipe.provenance}`,
    `servings: ${recipe.servings}`,
    `timing: ${recipe.timing}`,
    `ingredients (${recipe.ingredientTotal} total${ingredientNote}): ${ingredients}`,
    `instructions (${recipe.instructionTotal} total${instructionNote}): ${stepText || 'not provided'}`,
  ].join('\n');
  return body.length <= MAX_RECIPE_CHARS ? body : `${body.slice(0, MAX_RECIPE_CHARS - 1)}…`;
}

/**
 * Renders the bounded evidence sent on every model step. The caller owns the
 * final total cap; this function only guarantees each recipe is bounded.
 */
export function renderShisoTaskEvidence(store: ShisoTaskEvidenceStore): string {
  const blocks = [...store.recipes.values()].slice(0, MAX_RECIPES).map(renderRecipe);
  if (blocks.length === 0) return '';
  return blocks.join('\n\n').slice(0, SHISO_LIMITS.maxTaskEvidenceChars);
}
