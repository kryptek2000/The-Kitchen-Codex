import { parseCanonicalIngredientParts, convertMassToGrams, normalizeUnit } from '../../../utils/measurements';
import { isPartialMachineNutrition } from '../../../utils/nutrition';
/**
 * The Kitchen Codex — Advanced Nutrition Phase 5C: consolidated nutrition
 * presentation selector.
 *
 * PURE, platform-neutral, deterministic, read-only. This is the SINGLE place
 * that decides which nutrition representation a recipe presents, so precedence
 * is never scattered as ad-hoc `if (codexNutrition)` logic across components.
 *
 * PRECEDENCE (non-destructive; no merging, no averaging, no migration):
 *   - a valid recognized schema-v1 `codex_nutrition` block is the preferred
 *     display authority (`advanced_saved`, or `advanced_stale` when the saved
 *     basis no longer matches the current recipe);
 *   - an opaque unknown FUTURE schema is reported as `advanced_unsupported` and
 *     never interpreted or overwritten;
 *   - a malformed recognized schema-v1 block is reported as `advanced_invalid`;
 *   - otherwise the existing simple nutrition / top-level calories are the
 *     legacy fallback (`legacy`), or `none` when neither exists.
 *
 * It NEVER writes, never migrates, never merges legacy values into Advanced (or
 * vice versa), and never mutates its input. Untrusted recipe data is read through
 * guarded own-data descriptors and materialized inertly.
 */

import {
  CODEX_NUTRITION_FRONTMATTER_KEY,
  DANGEROUS_KEYS,
  isPlainObject,
  toInertValue,
  type CodexNutritionV1,
  type CodexNutritionV2,
  type CodexNutritionV3,
  type CodexNutritionV4,
  type CodexNutritionV5,
  type CodexNutritionV6,
  type CodexNutritionV7,
  type CodexNutritionV8,
} from '../schema';
import { decodeCodexNutrition } from '../validate';
import { readOwnDataField } from '../phase4/materialize';
import { adaptRecipe } from '../phase4/adapt';
import { parseIngredient } from '../matching/parse';
import type { AdaptedIngredient } from '../phase4/types';
import { isQualitativeIngredientText } from '../../../utils/ingredientSemantics';
import { requestedServingAmount } from '../../../utils/servingMath';
import { nutritionForRequestedServings } from '../../../utils/nutrition';
import type { RecipeNutrition } from '../../../types';
import { hasUsableAiNutrientValue } from '../aiContribution';

export const NUTRITION_PRESENTATION_VERSION = 'usda_phase5c_presentation_v1';

export type NutritionPresentationKind =
  | 'advanced_saved'
  | 'advanced_stale'
  | 'advanced_unsupported'
  | 'advanced_invalid'
  | 'legacy'
  | 'none';

export type NutritionStaleReason = 'servings_changed' | 'ingredients_changed' | 'quantity_conflict';

export interface NutritionPresentation {
  readonly version: string;
  readonly kind: NutritionPresentationKind;
  /** The decoded recognized schema-v1/v2 block (advanced_saved / advanced_stale). */
  readonly advanced: CodexNutritionV1 | CodexNutritionV2 | CodexNutritionV3 | CodexNutritionV4 | CodexNutritionV5 | CodexNutritionV6 | CodexNutritionV7 | CodexNutritionV8 | undefined;
  /** The stored whole-recipe serving denominator of the Advanced block. */
  readonly advanced_servings: number | undefined;
  /** The stored whole-recipe calories total of the Advanced block. */
  readonly advanced_calories_total: number | undefined;
  readonly advanced_stale: boolean;
  readonly stale_reasons: ReadonlyArray<NutritionStaleReason>;
  /** Materialized legacy/simple nutrition (never the original hostile object). */
  readonly legacy_nutrition: Readonly<Record<string, unknown>> | undefined;
  /** Materialized legacy top-level calories. */
  readonly legacy_calories: unknown;
  /** A raw codex_nutrition block is present but is an unknown future schema. */
  readonly has_opaque_block: boolean;
  /** A raw codex_nutrition block is present but malformed/unreadable. */
  readonly has_malformed_block: boolean;
  /** True when a recognized Advanced result is the preferred display authority. */
  readonly advanced_preferred: boolean;
  /**
   * True ONLY when the recognized Advanced block represents complete trustworthy
   * recipe coverage (status `complete` and no unresolved ingredient lines). A
   * partial/incomplete block must NOT be presented as whole-recipe totals.
   */
  readonly advanced_complete: boolean;
  /** Resolved measurable ingredient-line count of the saved Advanced block. */
  readonly advanced_resolved_count: number;
  /** Total measurable ingredient-line count (resolved + unresolved). */
  readonly advanced_ingredient_count: number;
  /** Explicitly excluded cooking materials; accounted for but not edible/resolved. */
  readonly advanced_excluded_count: number;
  /** Lines that still need a usable nutrition contribution. */
  readonly advanced_unresolved_count: number;
  /** Separately attributed AI supplements persisted in a v6 block. */
  readonly advanced_supplement_count: number;
  /**
   * SINC-4R2: v6 supplements are parsed but not authoritative until a genuine
   * source-backed preview verifies them. Pure presentation never has that
   * evidence, so totals must not be used as authoritative.
   */
  readonly advanced_verification_required: boolean;
}

function readField(object: object, key: string): { ok: true; present: boolean; value: unknown } | { ok: false } {
  return readOwnDataField(object, key);
}

/** Materializes legacy nutrition into inert bounded plain data, or undefined. */
function readLegacyNutrition(recipe: object): Readonly<Record<string, unknown>> | undefined {
  const field = readField(recipe, 'nutrition');
  if (!field.ok || !field.present || field.value === null || field.value === undefined) return undefined;
  if (typeof field.value !== 'object' || Array.isArray(field.value) || !isPlainObject(field.value)) return undefined;
  // Canonical parsed recipes keep the simple nutrition shape with optional
  // fields present as own `undefined` values (for example `servings` or
  // `source`). Those keys mean "absent", not malformed data. Copy only own
  // enumerable DATA fields, omit explicit undefined slots, then use the same
  // bounded inert materializer for everything else. Accessors, symbols,
  // hidden properties, non-plain prototypes and dangerous keys still fail
  // closed exactly as before.
  const raw = field.value;
  let names: string[];
  try {
    if (Object.getOwnPropertySymbols(raw).length > 0) return undefined;
    names = Object.getOwnPropertyNames(raw);
  } catch {
    return undefined;
  }
  const cleaned: Record<string, unknown> = {};
  for (const name of names) {
    if (DANGEROUS_KEYS.has(name)) return undefined;
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(raw, name);
    } catch {
      return undefined;
    }
    if (!descriptor || !('value' in descriptor) || descriptor.enumerable !== true) return undefined;
    if (descriptor.value === undefined) continue;
    cleaned[name] = descriptor.value;
  }
  if (Object.keys(cleaned).length === 0) return undefined;
  const materialized = toInertValue(cleaned);
  if (!materialized.ok || !isPlainObject(materialized.value)) return undefined;
  return Object.freeze(materialized.value);
}

function readLegacyCalories(recipe: object): unknown {
  const field = readField(recipe, 'calories');
  if (!field.ok || !field.present) return undefined;
  return field.value;
}

/** Reads the raw stored block, preferring the raw frontmatter slot. */
function readRawAdvancedBlock(recipe: object): unknown {
  const frontmatter = readField(recipe, 'frontmatter');
  if (frontmatter.ok && frontmatter.present && frontmatter.value !== null && frontmatter.value !== undefined) {
    if (isPlainObject(frontmatter.value)) {
      const raw = readField(frontmatter.value, CODEX_NUTRITION_FRONTMATTER_KEY);
      if (raw.ok && raw.present && raw.value !== null && raw.value !== undefined) return raw.value;
    }
  }
  const typed = readField(recipe, 'codexNutrition');
  if (typed.ok && typed.present && typed.value !== null && typed.value !== undefined) return typed.value;
  return undefined;
}

/** True when an adapted ingredient is qualitative (never measurable). */
function isQualitativeAdapted(entry: AdaptedIngredient): boolean {
  const parsed = parseIngredient(entry.ingredient);
  if (!parsed.ok) return false;
  const hasMeasurableQuantity = typeof parsed.parsed.amount === 'number' && Number.isFinite(parsed.parsed.amount);
  if (hasMeasurableQuantity) return false;
  return isQualitativeIngredientText(`${parsed.parsed.query} ${parsed.parsed.original_text}`);
}

function sameStringSet(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  for (let i = 0; i < sortedA.length; i += 1) if (sortedA[i] !== sortedB[i]) return false;
  return true;
}

/**
 * Conservative staleness detection for a saved Advanced block relative to the
 * current recipe. It detects a changed serving denominator and a changed
 * measurable-ingredient set (by canonical line reference). Qualitative
 * ingredients are excluded exactly as the calculation layer excludes them, so an
 * unchanged recipe never reports stale.
 *
 * FAIL CLOSED: when the current recipe cannot be adapted (unreadable/empty/
 * malformed ingredient structure), the saved basis CANNOT be verified, so the
 * saved result is reported as stale/unverifiable rather than silently trusted.
 * The saved block is never deleted or mutated.
 */
function detectAdvancedStale(
  recipe: object,
  block: CodexNutritionV1 | CodexNutritionV2 | CodexNutritionV3 | CodexNutritionV4 | CodexNutritionV5 | CodexNutritionV6 | CodexNutritionV7 | CodexNutritionV8
): ReadonlyArray<NutritionStaleReason> {
  const reasons: NutritionStaleReason[] = [];
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) return ['ingredients_changed'];

  if (block.servings !== adaptation.recipe.base_servings) reasons.push('servings_changed');

  const currentRefs = adaptation.recipe.adapted
    .filter((entry) => !isQualitativeAdapted(entry))
    .map((entry) => entry.line_ref);
  const storedRefs = new Set([
    ...block.ingredients.map((entry) => entry.line_ref),
    ...block.unresolved.map((entry) => entry.line_ref),
    ...(block.schema === 5 ? block.ai_contributions.map((entry) => entry.line_ref) : block.schema === 6 || block.schema === 7 || block.schema === 8 ? (block.ai_contributions ?? []).map((entry) => entry.line_ref) : []),
  ]);
  if (!sameStringSet(currentRefs, [...storedRefs])) reasons.push('ingredients_changed');
  // A matching line hash proves the text, not the correctness of saved grams.
  // Check directly written weights without requiring a catalog or guessing food.
  for (const entry of adaptation.recipe.adapted) {
    const parsed = parseIngredient(entry.ingredient);
    if (!parsed.ok) continue;
    const parts = parseCanonicalIngredientParts(parsed.parsed.original_text);
    if (parts.unitKind !== 'mass') continue;
    const unit = normalizeUnit(parts.unit);
    if (!unit) continue;
    const q = parts.quantity;
    const lower = q.kind === 'range' ? q.lower : q.amount;
    const upper = q.kind === 'range' ? q.upper : q.amount;
    if (lower === null || upper === null) continue;
    const low = convertMassToGrams(lower, unit), high = convertMassToGrams(upper, unit);
    const savedEntry = block.ingredients.find(e => e.line_ref === entry.line_ref);
    const saved = savedEntry?.amount?.value;
    if (saved !== undefined && low !== undefined && high !== undefined &&
        (saved < low - 0.01 || saved > high + 0.01)) {
      // A schema-v7 edible-yield assumption intentionally transforms the
      // authored purchased mass into a smaller edible mass. That disclosed
      // transformation is not a quantity conflict when its own purchased and
      // edible grams bind the authored line and the saved amount.
      const yieldEvidence = (savedEntry as { readonly edible_yield?: {
        readonly purchased_grams?: number;
        readonly edible_grams?: number;
      } } | undefined)?.edible_yield;
      const explainedByEdibleYield = yieldEvidence !== undefined &&
        typeof yieldEvidence.purchased_grams === 'number' &&
        typeof yieldEvidence.edible_grams === 'number' &&
        yieldEvidence.purchased_grams >= low - 0.01 &&
        yieldEvidence.purchased_grams <= high + 0.01 &&
        Math.abs(yieldEvidence.edible_grams - saved) <= 0.01;
      if (!explainedByEdibleYield) {
        reasons.push('quantity_conflict');
        break;
      }
    }
  }

  return reasons;
}

/**
 * Resolves the consolidated nutrition presentation for a recipe. Never throws;
 * hostile/unreadable input fails closed to the safest available representation.
 */
export function resolveRecipeNutritionPresentation(recipe: unknown): NutritionPresentation {
  const base = (kind: NutritionPresentationKind): NutritionPresentation =>
    Object.freeze({
      version: NUTRITION_PRESENTATION_VERSION,
      kind,
      advanced: undefined,
      advanced_servings: undefined,
      advanced_calories_total: undefined,
      advanced_stale: false,
      stale_reasons: Object.freeze([]),
      legacy_nutrition: undefined,
      legacy_calories: undefined,
      has_opaque_block: false,
      has_malformed_block: false,
      advanced_preferred: false,
      advanced_complete: false,
      advanced_resolved_count: 0,
      advanced_ingredient_count: 0,
      advanced_excluded_count: 0,
      advanced_unresolved_count: 0,
      advanced_supplement_count: 0,
      advanced_verification_required: false,
    });

  if (!isPlainObject(recipe)) return base('none');

  const legacyNutrition = readLegacyNutrition(recipe);
  const legacyCalories = readLegacyCalories(recipe);
  const legacyAvailable = legacyNutrition !== undefined || legacyCalories !== undefined;

  let decoded;
  try {
    decoded = decodeCodexNutrition(readRawAdvancedBlock(recipe));
  } catch {
    decoded = { kind: 'malformed' as const, errors: ['validation_error'] };
  }

  if (decoded.kind === 'v1' || decoded.kind === 'v2' || (decoded.kind === 'v3' || decoded.kind === 'v4' || decoded.kind === 'v5' || decoded.kind === 'v6' || decoded.kind === 'v7' || decoded.kind === 'v8')) {
    const block = decoded.value;
    const reasons = detectAdvancedStale(recipe, block);
    const stale = reasons.length > 0;
    const currentAdaptation = adaptRecipe(recipe);
    const currentRefs = currentAdaptation.ok
      ? currentAdaptation.recipe.adapted.filter((entry) => !isQualitativeAdapted(entry)).map((entry) => entry.line_ref)
      : [];
    const aiContributions = block.schema === 5 ? block.ai_contributions : (block.schema === 6 || block.schema === 7 || block.schema === 8) ? (block.ai_contributions ?? []) : [];
    const excludedRefs = new Set(aiContributions.filter((entry) => entry.disposition === 'excluded').map((entry) => entry.line_ref));
    const resolvedRefs = new Set(block.ingredients.map((entry) => entry.line_ref));
    for (const entry of aiContributions) {
      if (entry.disposition !== 'excluded' && hasUsableAiNutrientValue(entry)) resolvedRefs.add(entry.line_ref);
    }
    const unresolvedRefs = new Set(block.unresolved.map((entry) => entry.line_ref));
    for (const ref of currentRefs) {
      if (!resolvedRefs.has(ref) && !excludedRefs.has(ref)) unresolvedRefs.add(ref);
    }
    for (const ref of excludedRefs) unresolvedRefs.delete(ref);
    for (const ref of resolvedRefs) unresolvedRefs.delete(ref);
    const accountedRefs = new Set([...resolvedRefs, ...excludedRefs, ...unresolvedRefs]);
    const calories = block.nutrients.calories?.amount;
    const resolvedCount = resolvedRefs.size;
    const unresolvedCount = unresolvedRefs.size;
    const excludedCount = excludedRefs.size;
    const ingredientCount = new Set([...accountedRefs, ...currentRefs]).size;
    const hasSupplements = (block.schema === 6 || block.schema === 7 || block.schema === 8) && (block.nutrient_supplements?.length ?? 0) > 0;
    // Pure presentation cannot verify persisted supplements against the pinned
    // USDA catalog. Keep the parsed content available, but never mark it
    // complete/authoritative until a trusted hydration step verifies it.
    const verificationRequired = hasSupplements;
    const complete = !verificationRequired && block.status === 'complete' && unresolvedCount === 0 && !reasons.includes('quantity_conflict') && !reasons.includes('ingredients_changed');
    return Object.freeze({
      version: NUTRITION_PRESENTATION_VERSION,
      kind: stale ? 'advanced_stale' : 'advanced_saved',
      advanced: block,
      advanced_servings: block.servings,
      advanced_calories_total: typeof calories === 'number' && Number.isFinite(calories) ? calories : undefined,
      advanced_stale: stale,
      stale_reasons: Object.freeze([...reasons]),
      legacy_nutrition: legacyNutrition,
      legacy_calories: legacyCalories,
      has_opaque_block: false,
      has_malformed_block: false,
      advanced_preferred: true,
      advanced_complete: complete,
      advanced_resolved_count: resolvedCount,
      advanced_ingredient_count: ingredientCount,
      advanced_excluded_count: excludedCount,
      advanced_unresolved_count: unresolvedCount,
      advanced_supplement_count: (block.schema === 6 || block.schema === 8) ? (block.nutrient_supplements?.length ?? 0) : 0,
      advanced_verification_required: verificationRequired,
    });
  }

  if (decoded.kind === 'opaque') {
    return Object.freeze({
      ...base('advanced_unsupported'),
      legacy_nutrition: legacyNutrition,
      legacy_calories: legacyCalories,
      has_opaque_block: true,
    });
  }

  if (decoded.kind === 'malformed') {
    return Object.freeze({
      ...base('advanced_invalid'),
      legacy_nutrition: legacyNutrition,
      legacy_calories: legacyCalories,
      has_malformed_block: true,
    });
  }

  return Object.freeze({
    ...base(legacyAvailable ? 'legacy' : 'none'),
    legacy_nutrition: legacyNutrition,
    legacy_calories: legacyCalories,
  });
}

/**
 * Derives the ordinary compact `Nutrition & Macros` values from a recognized
 * saved Advanced block, so the NORMAL recipe presentation can stay visible and
 * authoritative without maintaining a second competing stored dataset.
 *
 * Complete nutrient values and explicitly labelled partial subtotals supply
 * compact values. Ingredient-stale or conflicting saved quantities withhold all
 * current totals. This NEVER writes, migrates, or falls back to
 * legacy values — the compact numbers come ONLY from the saved Advanced block.
 * A nutrient absent from the block is left absent (never topped up from legacy).
 */
export function deriveAdvancedCompactNutrition(
  presentation: NutritionPresentation
): RecipeNutrition | undefined {
  if (!presentation.advanced_preferred || !presentation.advanced) {
    return undefined;
  }
  if (presentation.advanced_verification_required) return undefined;
  const block = presentation.advanced;
  const out: RecipeNutrition = { servings: block.servings };
  if (presentation.stale_reasons.some(reason => reason !== 'servings_changed')) return Object.freeze(out);
  const calories = block.nutrients.calories?.amount;
  const protein = block.nutrients.protein?.amount;
  const carbohydrates = block.nutrients.carbohydrates?.amount;
  const fat = block.nutrients.fat?.amount;
  const fiber = block.nutrients.fiber?.amount;
  const sodium = block.nutrients.sodium?.amount;
  if (typeof calories === 'number' && Number.isFinite(calories)) out.calories = calories;
  if (typeof protein === 'number' && Number.isFinite(protein)) out.protein = protein;
  if (typeof carbohydrates === 'number' && Number.isFinite(carbohydrates)) out.carbohydrates = carbohydrates;
  if (typeof fat === 'number' && Number.isFinite(fat)) out.fat = fat;
  if (typeof fiber === 'number' && Number.isFinite(fiber)) out.fiber = fiber;
  if (typeof sodium === 'number' && Number.isFinite(sodium)) out.sodium = sodium;
  return Object.freeze(out);
}

/** Per-nutrient partial status used to label known values as subtotals. */
export function advancedPartialNutrients(presentation: NutritionPresentation): ReadonlyArray<'calories' | 'protein' | 'carbohydrates' | 'fat' | 'fiber' | 'sodium'> {
  const block = presentation.advanced;
  if (!presentation.advanced_preferred || !block || presentation.advanced_verification_required || presentation.stale_reasons.some(reason => reason !== 'servings_changed')) return Object.freeze([]);
  return Object.freeze((['calories', 'protein', 'carbohydrates', 'fat', 'fiber', 'sodium'] as const)
    .filter((id) => block.nutrients[id]?.status === 'partial'));
}

/**
 * Deterministic primary calories for a requested serving count. A recognized
 * Advanced block ALWAYS wins over legacy values; legacy is used only as the
 * fallback. Never writes or mutates.
 */
export function resolveNutritionDisplayCalories(
  presentation: NutritionPresentation,
  requestedServings: number
): number | string | undefined {
  // SINGLE-AUTHORITY RULE: while a recognized Advanced result is preferred,
  // calories come ONLY from that block. A missing Advanced `calories` nutrient
  // yields `undefined` — it is NEVER "topped up" from legacy/top-level calories.
  // CONSERVATIVE PARTIAL RULE: an INCOMPLETE (partial) Advanced result must not
  // be presented in the recipe header as though it were a complete calorie total.
  // The partial values are surfaced in the standard Nutrition & Macros card with
  // an explicit partial label instead.
  if (presentation.advanced_preferred) {
    if (!presentation.advanced_complete) return undefined;
    if (
      presentation.advanced_calories_total !== undefined &&
      presentation.advanced_servings !== undefined &&
      Number.isFinite(presentation.advanced_servings) &&
      presentation.advanced_servings > 0 &&
      Number.isFinite(requestedServings) &&
      requestedServings > 0
    ) {
      const derived = requestedServingAmount(
        presentation.advanced_calories_total,
        presentation.advanced_servings,
        requestedServings
      );
      if (Number.isFinite(derived)) return derived;
    }
    return undefined;
  }

  if (isPartialMachineNutrition(presentation.legacy_nutrition as RecipeNutrition)) return undefined;
  // Legacy fallback is permitted ONLY when Advanced is not the preferred authority.
  const legacy = nutritionForRequestedServings(
    presentation.legacy_nutrition as RecipeNutrition | undefined,
    requestedServings
  ).calories;
  if (legacy !== undefined && legacy !== null) return legacy;
  if (presentation.legacy_calories !== undefined && presentation.legacy_calories !== null) {
    return presentation.legacy_calories as number | string;
  }
  return undefined;
}
