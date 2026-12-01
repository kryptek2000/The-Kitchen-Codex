/**
 * The Kitchen Codex — neutral Basic Nutrition contracts.
 *
 * These are the shared input/estimate/coverage types for the deterministic
 * Basic Nutrition engine. Keeping them here makes the dependency direction
 * one-way:
 *
 *   basicNutritionTypes <- catalogBasicNutrition (implementation)
 *                       <- basicNutrition (public facade)
 *
 * `basicNutrition.ts` remains the public facade and re-exports these types for
 * existing consumers. No calculation, serving, coverage or provenance behavior
 * lives in this module.
 */

import type { DeterministicIngredient } from '../core/deterministicNutrition';

/** The nutrient fields this service reports (null = not sufficiently supported). */
export interface BasicNutritionTotals {
  readonly calories: number | null;
  readonly protein: number | null;
  readonly carbohydrates: number | null;
  readonly fat: number | null;
  readonly fiber: number | null;
  readonly sodium: number | null;
}

export interface BasicNutritionLine {
  readonly ingredient: string;
  readonly status: 'resolved' | 'qualitative' | 'unresolved';
  readonly grams: number | null;
  /** How the grams were derived (null when unresolved). */
  readonly basis: 'direct_mass' | 'density' | 'count_weight' | 'source_portion' | 'estimated_quantity' | null;
  readonly matchedFood: string | null;
  /** Curated-assumption note for approximated weights (density/count). */
  readonly note: string | null;
  /** Bounded reason for an unresolved line, or null. */
  readonly reason: string | null;
}

export interface BasicNutritionCoverage {
  readonly total: number;
  readonly resolved: number;
  readonly qualitative: number;
  readonly unresolved: number;
  /** True when every measurable ingredient resolved (fully covered). */
  readonly complete: boolean;
}

/** Per-nutrient source coverage. Different nutrients can cover different lines. */
export interface BasicNutritionNutrientCoverage {
  readonly status: 'complete' | 'partial' | 'missing';
  readonly covered: number;
  readonly measurable: number;
}

export interface BasicNutritionEstimate {
  /** False when no defensible contribution could be calculated. */
  readonly ok: boolean;
  /** Bounded explanation when `ok` is false. */
  readonly message: string | null;
  readonly source: 'offline_heuristic';
  readonly confidence: 'high' | 'medium' | 'low' | 'unknown';
  readonly confidenceNote: string;
  readonly baseServings: number;
  /** Whole-recipe totals (the stored-block numerator contract). */
  readonly totals: BasicNutritionTotals;
  /** Deterministic per-serving derivation of `totals`. */
  readonly perServing: BasicNutritionTotals;
  readonly knownSubtotal?: BasicNutritionTotals;
  readonly coverage: BasicNutritionCoverage;
  /** Individual source coverage for each displayed nutrient. */
  readonly nutrientCoverage: Readonly<Record<keyof BasicNutritionTotals, BasicNutritionNutrientCoverage>>;
  /** Distinct, bounded assumptions the numbers rely on. */
  readonly assumptions: readonly string[];
  readonly lines: readonly BasicNutritionLine[];
}

export interface BasicNutritionInput {
  readonly ingredients: ReadonlyArray<DeterministicIngredient>;
  /** The recipe's authored serving count (the estimate's denominator). */
  readonly servings?: unknown;
}
