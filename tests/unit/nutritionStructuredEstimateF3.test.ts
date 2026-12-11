/**
 * NUT-INTEL-01-F3 — structured estimate basis.
 *
 * Numerical conversion, container yield and alternative binding are proven with
 * machine-readable inputs. Text alone cannot establish those operations.
 */
import { describe, expect, it } from 'vitest';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import {
  validateAiNutrientContributions,
  type AiContributionRecipeBinding,
} from '../../src/core/nutritionV2/aiContribution';

const LINES = [
  '1 handful fresh spinach',
  '1 can drained black beans',
  '1/4 cup honey (or brown sugar)',
  'Two cups of the house special',
  '20 g loosely packed fresh basil',
];
const recipe = parseObsidianRecipeMarkdown([
  '---', 'title: F3 Structured', 'servings: 2', '---', '# F3 Structured', '## Ingredients',
  ...LINES.map((line) => `- ${line}`), '## Instructions', '1. Drain the beans and use the honey.',
].join('\n'), 'F3 Structured.md', 'Recipes/F3 Structured.md');
const adapted = adaptRecipe(recipe);
if (!adapted.ok) throw new Error('fixture adaptation failed');
const [spinach, beans, honey, special, basil] = adapted.recipe.adapted;
const binding: AiContributionRecipeBinding = {
  recipe_digest: 'f3-structured',
  line_refs: adapted.recipe.adapted.map((entry) => entry.line_ref),
  line_text_by_ref: Object.fromEntries(adapted.recipe.adapted.map((entry) => [entry.line_ref, entry.ingredient.original])),
};

function row(entry: typeof spinach, over: Record<string, unknown>): Record<string, unknown> {
  return {
    line_ref: entry.line_ref,
    ingredient: entry.ingredient.original,
    quantity_basis: 'Whole authored line',
    weight_grams: 25,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    confidence: 'low',
    nutrients: { calories: { amount: 6, unit: 'kcal' } },
    unknown_nutrients: ['protein', 'sodium'],
    assumptions: ['A defensible estimate.'],
    sources: [],
    ...over,
  };
}

function strict(raw: Record<string, unknown>) {
  return validateAiNutrientContributions([raw], binding, { enforceStructuredEstimateBasis: true });
}

describe('NUT-INTEL-01-F3 — structured numerical estimate basis', () => {
  it('derives whole-line nutrients from a valid per-100 g reference', () => {
    const checked = strict(row(spinach, {
      quantity_basis: 'Reference composition scaled from 100 g to the 25 g edible portion',
      weight_grams: 25,
      nutrient_basis: 'per_100g',
      edible_mass_grams: 25,
      nutrients: { calories: { amount: 200, unit: 'kcal' }, protein: { amount: 2.8, unit: 'g' } },
      unknown_nutrients: [],
    }));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.contributions[0]).toMatchObject({
      weight_grams: 25,
      nutrients: { calories: { amount: 50 }, protein: { amount: 0.7 } },
    });
  });

  it('derives and validates drained-container edible mass from net mass and yield', () => {
    const good = strict(row(beans, {
      quantity_basis: 'Drained yield from the stated net mass and percentage',
      weight_grams: 200,
      nutrient_basis: 'container_yield',
      container_net_mass_grams: 800,
      yield_percent: 25,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    }));
    expect(good.ok).toBe(true);
    if (good.ok) expect(good.contributions[0].weight_grams).toBe(200);

    const contradictory = strict(row(beans, {
      quantity_basis: 'Drained yield from the stated net mass and percentage',
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      container_net_mass_grams: 800,
      yield_percent: 25,
      edible_mass_grams: 400,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }));
    expect(contradictory).toEqual({ ok: false, code: 'container_yield_contradiction' });
  });

  it('uses the authored primary branch unless the basis names a substitute or a blend', () => {
    const primary = strict(row(honey, {
      quantity_basis: 'Honey branch only',
      weight_grams: 85,
      nutrient_basis: 'whole_line',
      selected_alternative: 'honey',
      nutrients: { calories: { amount: 258, unit: 'kcal' } },
    }));
    expect(primary.ok).toBe(true);
    // A parenthetical substitute has an authored primary branch. Omitting the
    // token must default to that primary, not block the estimate.
    const defaulted = strict(row(honey, {
      quantity_basis: 'Whole authored line, honey is the primary ingredient',
      weight_grams: 85,
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 258, unit: 'kcal' } },
    }));
    expect(defaulted.ok).toBe(true);
    if (defaulted.ok) {
      expect(defaulted.contributions[0].nutrients.calories).toMatchObject({ amount: 258, unit: 'kcal' });
    }
    expect(strict(row(honey, {
      quantity_basis: 'Blend of both alternatives',
      weight_grams: 137,
      nutrient_basis: 'whole_line',
      selected_alternative: 'honey and brown sugar',
      nutrients: { calories: { amount: 456, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'ambiguous_alternative' });
    expect(strict(row(honey, {
      quantity_basis: 'Honey and brown sugar added together',
      weight_grams: 137,
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 456, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'ambiguous_alternative' });
  });

  it('requires structured evidence instead of explanatory text and abstains on unidentified food', () => {
    const reference = strict(row(spinach, {
      quantity_basis: '200 kcal per 100 g reference, scaled to the authored 25 g line',
      weight_grams: 25,
      nutrients: { calories: { amount: 200, unit: 'kcal' } },
    }));
    expect(reference).toEqual({ ok: false, code: 'structured_basis_required' });

    expect(strict(row(special, {
      quantity_basis: 'Whole line assumed to be cooked chicken',
      weight_grams: 240,
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 396, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'indistinct_food_identity' });
  });

  it('keeps direct whole-line estimates and sparse coverage valid', () => {
    const checked = strict(row(basil, {
      quantity_basis: 'One loose cup, estimated 20 g edible basil',
      weight_grams: 20,
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 5, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.contributions[0].unknown_nutrients).toEqual(['protein', 'sodium']);
  });
});
