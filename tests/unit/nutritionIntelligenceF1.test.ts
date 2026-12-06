/**
 * NUT-INTEL-01-F1 — adversarial plausibility and source-precedence fixtures.
 *
 * These are the audit's data probes expressed as acceptance tests. They prove
 * the shared contribution validator rejects physically impossible values,
 * unsupported whole-line bases, container-yield invention, alternative double
 * counting and indistinct-food invention, while keeping defensible estimates
 * and existing higher-authority evidence.
 */
import { describe, expect, it } from 'vitest';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import {
  validateAiNutrientContributions,
  type AiContributionRecipeBinding,
  type AiNutrientContribution,
} from '../../src/core/nutritionV2/aiContribution';
import { mergeNutritionIntelligenceContributions } from '../../src/application/nutritionUnresolvedEstimates';

const LINES = [
  '1/4 cup honey (or brown sugar)',
  '1 can (400 g) drained black beans',
  '1 can drained black beans',
  '1 handful fresh spinach',
  'Cook’s mystery ingredient',
];
const recipe = parseObsidianRecipeMarkdown([
  '---', 'title: F1 Plausibility', 'servings: 2', '---', '# F1 Plausibility', '## Ingredients',
  ...LINES.map((line) => `- ${line}`), '## Instructions', '1. Drain the beans and use the honey.',
].join('\n'), 'F1 Plausibility.md', 'Recipes/F1 Plausibility.md');
const adapted = adaptRecipe(recipe);
if (!adapted.ok) throw new Error('fixture adaptation failed');
const [honey, measuredCan, plainCan, spinach, mystery] = adapted.recipe.adapted;
const binding: AiContributionRecipeBinding = {
  recipe_digest: 'f1-plausibility',
  line_refs: adapted.recipe.adapted.map((entry) => entry.line_ref),
  line_text_by_ref: Object.fromEntries(adapted.recipe.adapted.map((entry) => [entry.line_ref, entry.ingredient.original])),
};
const lineText = (entry: typeof honey): string => entry.ingredient.original;

function estimate(
  entry: typeof honey,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    line_ref: entry.line_ref,
    ingredient: lineText(entry),
    quantity_basis: 'Whole authored line, converted to an edible weight',
    weight_grams: 85,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    confidence: 'low',
    nutrients: { calories: { amount: 258, unit: 'kcal' } },
    unknown_nutrients: ['protein', 'sodium'],
    assumptions: ['A defensible household estimate for the authored quantity.'],
    sources: [],
    ...over,
  };
}

function accepted(row: Record<string, unknown>): boolean {
  return validateAiNutrientContributions([row], binding).ok;
}

describe('NUT-INTEL-01-F1 — whole-line plausibility and abstention', () => {
  it('accepts one explicitly chosen alternative and rejects double counting inside one contribution', () => {
    expect(accepted(estimate(honey, {
      quantity_basis: 'One quarter cup of honey, primary branch only',
      assumptions: ['Brown sugar is a substitution and is not added.'],
    }))).toBe(true);
    expect(accepted(estimate(honey, {
      quantity_basis: 'Honey and brown sugar added together',
      assumptions: ['Both alternatives were combined.'],
      weight_grams: 137,
      nutrients: { calories: { amount: 456, unit: 'kcal' } },
    }))).toBe(false);
  });

  it('rejects a per-100 g reference presented as the whole-line basis', () => {
    expect(accepted(estimate(spinach, {
      quantity_basis: '100 g reference values, not the authored handful',
      weight_grams: 1,
      nutrients: { calories: { amount: 23, unit: 'kcal' } },
      assumptions: ['Reference table values.'],
    }))).toBe(false);
  });

  it('rejects impossible energy density and macronutrient mass', () => {
    expect(accepted(estimate(spinach, {
      weight_grams: 1,
      nutrients: { calories: { amount: 10000, unit: 'kcal' } },
      assumptions: ['Impossible density fixture.'],
    }))).toBe(false);
    expect(accepted(estimate(spinach, {
      weight_grams: 1,
      nutrients: { protein: { amount: 600, unit: 'g' } },
      assumptions: ['Impossible protein fixture.'],
    }))).toBe(false);
  });

  it('rejects unsupported drained-can yield and accepts a disclosed drained estimate', () => {
    expect(accepted(estimate(measuredCan, {
      quantity_basis: '400 g edible beans, copied from the net label',
      weight_grams: 400,
      nutrients: { calories: { amount: 490, unit: 'kcal' } },
      assumptions: [],
    }))).toBe(false);
    expect(accepted(estimate(measuredCan, {
      quantity_basis: 'One 400 g net can, assumed 240 g drained edible beans',
      weight_grams: 240,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
      assumptions: ['Fixture assumes a 60% drained yield.'],
    }))).toBe(true);
    expect(accepted(estimate(plainCan, {
      quantity_basis: 'An exact 400 g of edible beans without a known can size',
      weight_grams: 400,
      nutrients: { calories: { amount: 490, unit: 'kcal' } },
      assumptions: ['Exact label weight.'],
    }))).toBe(false);
    expect(accepted(estimate(plainCan, {
      quantity_basis: 'Assumed standard 400 g net can and 240 g drained edible beans',
      weight_grams: 240,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
      assumptions: ['Actual can size and drained yield are unknown.'],
    }))).toBe(true);
  });

  it('requires an explicit assumption for every AI estimate and abstains on an indistinct food', () => {
    expect(accepted(estimate(spinach, { assumptions: [] }))).toBe(false);
    expect(accepted(estimate(mystery, {
      quantity_basis: 'Guessed exact ingredient and amount',
      weight_grams: 100,
      nutrients: { calories: { amount: 100, unit: 'kcal' } },
      assumptions: ['Assume it is chicken.'],
    }))).toBe(false);
  });
});

describe('NUT-INTEL-01-F1 — source precedence merge', () => {
  const base = (over: Partial<AiNutrientContribution>): AiNutrientContribution => ({
    line_ref: 'line-1',
    ingredient: '1 tbsp seasoning',
    quantity_basis: 'Whole authored tablespoon',
    weight_grams: 5,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    nutrients: { calories: { amount: 10, unit: 'kcal' } },
    unknown_nutrients: [],
    assumptions: ['Fixture assumption.'],
    confidence: 'low',
    sources: [],
    ...over,
  });

  it('never downgrades source-backed or branded evidence with an AI estimate', () => {
    const sourceBacked = base({
      classification: 'source_backed',
      sources: [{ title: 'Accepted research', url: 'https://fixture.invalid/source' }],
    });
    const branded = base({
      line_ref: 'line-2',
      classification: 'source_backed',
      source_kind: 'usda_branded',
    });
    const incoming = base({});
    const merged = mergeNutritionIntelligenceContributions([sourceBacked, branded], [incoming]);
    expect(merged).toEqual([sourceBacked, branded]);
  });

  it('allows stronger evidence to replace a weaker estimate but not the reverse', () => {
    const estimate = base({});
    const sourceBacked = base({
      classification: 'source_backed',
      sources: [{ title: 'Accepted research', url: 'https://fixture.invalid/source' }],
    });
    expect(mergeNutritionIntelligenceContributions([estimate], [sourceBacked])).toEqual([sourceBacked]);
    expect(mergeNutritionIntelligenceContributions([sourceBacked], [estimate])).toEqual([sourceBacked]);
  });
});
