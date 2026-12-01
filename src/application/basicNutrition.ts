/** One Basic Nutrition engine, shared by both buttons. The browser acquires
 * the pinned local bundle on explicit calculation; this service never calls AI
 * or writes a recipe. Quantities and per-nutrient coverage remain traceable.
 */
import { calculateCatalogBasicNutrition } from './catalogBasicNutrition';
import type { AdvancedNutritionSession } from '../core/nutritionV2/phase4/types';
import type { RecipeNutrition } from '../types';
import type { BasicNutritionEstimate, BasicNutritionInput } from './basicNutritionTypes';

export type {
  BasicNutritionCoverage,
  BasicNutritionEstimate,
  BasicNutritionInput,
  BasicNutritionLine,
  BasicNutritionNutrientCoverage,
  BasicNutritionTotals,
} from './basicNutritionTypes';

export function calculateBasicNutrition(input: BasicNutritionInput, session: AdvancedNutritionSession): BasicNutritionEstimate {
  return calculateCatalogBasicNutrition(input, session);
}

/** Converts complete or explicitly approved partial data to the existing
 * Markdown nutrition shape. confidenceNote carries the machine-readable PARTIAL
 * marker consumed by isPartialMachineNutrition; unresolved nutrients are absent.
 */
export function basicEstimateToNutrition(
  estimate: BasicNutritionEstimate,
  options: { readonly allowPartial?: boolean } = {},
): RecipeNutrition | null {
  if (!estimate.ok || (!estimate.coverage.complete && options.allowPartial !== true)) return null;
  const values = estimate.coverage.complete ? estimate.totals : estimate.knownSubtotal;
  if (!values || !Object.values(values).some((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  return {
    ...(values.calories !== null ? { calories: values.calories } : {}),
    ...(values.protein !== null ? { protein: values.protein } : {}),
    ...(values.carbohydrates !== null ? { carbohydrates: values.carbohydrates } : {}),
    ...(values.fat !== null ? { fat: values.fat } : {}),
    ...(values.fiber !== null ? { fiber: values.fiber } : {}),
    ...(values.sodium !== null ? { sodium: values.sodium } : {}),
    servings: estimate.baseServings,
    source: 'offline_heuristic',
    confidence: estimate.confidence === 'unknown' ? 'low' : estimate.confidence,
    confidenceNote: estimate.coverage.complete
      ? estimate.confidenceNote
      : `${estimate.confidenceNote} PARTIAL subtotal: unresolved ingredients are excluded; recipe totals are unknown.`,
  };
}
