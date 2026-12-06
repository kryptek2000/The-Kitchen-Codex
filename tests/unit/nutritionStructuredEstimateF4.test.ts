/**
 * NUT-INTEL-01-F4 — complete structured-basis reconciliation.
 *
 * A whole-line declaration may not bypass reference or container evidence.
 * Every supplied numeric constraint is validated, accepted values are
 * normalized once, contradictory evidence is rejected, and an authored
 * alternative is admitted only when the contribution contains that branch
 * alone.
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
  '20 g loosely packed fresh basil',
];
const recipe = parseObsidianRecipeMarkdown([
  '---', 'title: F4 Structured', 'servings: 2', '---', '# F4 Structured', '## Ingredients',
  ...LINES.map((line) => `- ${line}`), '## Instructions', '1. Drain the beans and use the honey.',
].join('\n'), 'F4 Structured.md', 'Recipes/F4 Structured.md');
const adapted = adaptRecipe(recipe);
if (!adapted.ok) throw new Error('fixture adaptation failed');
const [spinach, beans, honey, basil] = adapted.recipe.adapted;
const binding: AiContributionRecipeBinding = {
  recipe_digest: 'f4-structured',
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

describe('NUT-INTEL-01-F4 — complete structured-basis reconciliation', () => {
  it('rejects a whole-line declaration that contradicts supplied per-100 g reference evidence', () => {
    expect(strict(row(spinach, {
      quantity_basis: '200 kcal per 100 g reference, scaled to 25 g',
      weight_grams: 25,
      nutrient_basis: 'whole_line',
      edible_mass_grams: 25,
      nutrients: { calories: { amount: 200, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'basis_conflict' });
  });

  it('rejects contradictory container evidence even when declared whole-line', () => {
    expect(strict(row(beans, {
      quantity_basis: '800 g net mass at 25% yield; assume 400 g drained',
      weight_grams: 400,
      nutrient_basis: 'whole_line',
      container_net_mass_grams: 800,
      yield_percent: 25,
      edible_mass_grams: 400,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_contradiction' });
  });

  it('rejects a container weight that disagrees with its derived edible mass', () => {
    expect(strict(row(beans, {
      quantity_basis: '800 g net mass at 25% yield',
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      container_net_mass_grams: 800,
      yield_percent: 25,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_contradiction' });
  });

  it('accepts consistent whole-line container evidence and normalizes the edible weight once', () => {
    const checked = strict(row(beans, {
      quantity_basis: '800 g net mass at 25% yield; drained edible mass',
      weight_grams: 200,
      nutrient_basis: 'whole_line',
      container_net_mass_grams: 800,
      yield_percent: 25,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) {
      expect(checked.contributions[0]).toMatchObject({
        weight_grams: 200,
        nutrients: { calories: { amount: 300 } },
      });
    }
  });

  it('rejects a per-100 g mass that disagrees with the supplied line weight', () => {
    expect(strict(row(spinach, {
      quantity_basis: 'Reference composition scaled from 100 g',
      weight_grams: 30,
      nutrient_basis: 'per_100g',
      edible_mass_grams: 25,
      nutrients: { calories: { amount: 200, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'basis_conflict' });
  });

  it('requires a declared basis when structured numeric fields are supplied', () => {
    expect(strict(row(spinach, {
      quantity_basis: 'Whole authored line',
      weight_grams: 25,
      edible_mass_grams: 25,
      nutrients: { calories: { amount: 200, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'structured_basis_required' });
  });

  it('rejects a selected alternative that is described as an explicit blend', () => {
    expect(strict(row(honey, {
      quantity_basis: 'Honey and brown sugar blend; honey is the primary branch',
      weight_grams: 137,
      nutrient_basis: 'whole_line',
      selected_alternative: 'honey',
      nutrients: { calories: { amount: 456, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'ambiguous_alternative' });
  });

  it('rejects a contribution that names a non-selected authored branch', () => {
    expect(strict(row(honey, {
      quantity_basis: 'Brown sugar only',
      weight_grams: 137,
      nutrient_basis: 'whole_line',
      selected_alternative: 'honey',
      nutrients: { calories: { amount: 456, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'ambiguous_alternative' });
  });

  it('keeps a defensible single-alternative estimate', () => {
    const checked = strict(row(honey, {
      quantity_basis: 'Honey branch only',
      weight_grams: 85,
      nutrient_basis: 'whole_line',
      selected_alternative: 'honey',
      nutrients: { calories: { amount: 258, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.contributions[0].weight_grams).toBe(85);
  });

  it('keeps a sparse direct whole-line estimate', () => {
    const checked = strict(row(basil, {
      quantity_basis: 'One loose handful, estimated 20 g edible basil',
      weight_grams: 20,
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 5, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.contributions[0].unknown_nutrients).toEqual(['protein', 'sodium']);
  });

  it('rejects a container_yield claim that supplies net/yield only in prose', () => {
    expect(strict(row(beans, {
      quantity_basis: '800 g net mass at 25% yield; assume 400 g drained',
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 400,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_unsupported' });
  });

  it('rejects a structured yield that contradicts the stated yield', () => {
    expect(strict(row(beans, {
      quantity_basis: '800 g net mass at 25% yield; assume 400 g drained',
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 400,
      container_net_mass_grams: 800,
      yield_percent: 50,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_contradiction' });
  });

  it('derives 200 g from a valid 800 g net mass at 25% yield', () => {
    const checked = strict(row(beans, {
      quantity_basis: '800 g net mass at 25% yield; drained edible mass',
      weight_grams: 200,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 200,
      container_net_mass_grams: 800,
      yield_percent: 25,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) {
      expect(checked.contributions[0]).toMatchObject({
        weight_grams: 200,
        nutrients: { calories: { amount: 300, unit: 'kcal' } },
      });
    }
  });

  it.each([
    ['end of string', '800 g net mass; yield: 25%'],
    ['semicolon', '800 g net mass; yield: 25%; assume 400 g drained'],
    ['comma', '800 g net mass; yield: 25%, assume 400 g drained'],
    ['period', '800 g net mass; yield: 25%. Assume 400 g drained'],
    ['closing parenthesis', '800 g net mass; (yield: 25%) assume 400 g drained'],
    ['whitespace', '800 g net mass; yield: 25% assume 400 g drained'],
  ])('recognizes labeled yield ending with %s and rejects structured 50 percent', (_label, quantityBasis) => {
    expect(strict(row(beans, {
      quantity_basis: quantityBasis,
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 400,
      container_net_mass_grams: 800,
      yield_percent: 50,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_contradiction' });
  });

  it('accepts a consistent labeled yield', () => {
    const checked = strict(row(beans, {
      quantity_basis: '800 g net mass; yield: 25%; assume 200 g drained',
      weight_grams: 200,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 200,
      container_net_mass_grams: 800,
      yield_percent: 25,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.contributions[0].weight_grams).toBe(200);
  });

  it.each(['container_yield', 'whole_line'] as const)(
    'rejects a labeled 25 percent yield against structured 50 percent under %s',
    (kind) => {
      expect(strict(row(beans, {
        quantity_basis: '800 g net mass; yield: 25%; assume 400 g drained',
        weight_grams: 400,
        nutrient_basis: kind,
        edible_mass_grams: 400,
        container_net_mass_grams: 800,
        yield_percent: 50,
        nutrients: { calories: { amount: 600, unit: 'kcal' } },
      }))).toEqual({ ok: false, code: 'container_yield_contradiction' });
    },
  );

  it('abstains when an explicit yield declaration cannot be parsed', () => {
    expect(strict(row(beans, {
      quantity_basis: '800 g net mass; yield: high; assume 400 g drained',
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 400,
      container_net_mass_grams: 800,
      yield_percent: 50,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_unsupported' });
  });

  it('rejects multiple labeled yield values that conflict', () => {
    expect(strict(row(beans, {
      quantity_basis: '800 g net mass; yield: 25%; yield: 50%',
      weight_grams: 200,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 200,
      container_net_mass_grams: 800,
      yield_percent: 25,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    }))).toEqual({ ok: false, code: 'container_yield_contradiction' });
  });

  it('keeps a directly established drained amount without a net/yield claim', () => {
    const checked = strict(row(beans, {
      quantity_basis: '400 g drained edible beans',
      weight_grams: 400,
      nutrient_basis: 'container_yield',
      edible_mass_grams: 400,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    }));
    expect(checked.ok).toBe(true);
    if (checked.ok) expect(checked.contributions[0].weight_grams).toBe(400);
  });
});
