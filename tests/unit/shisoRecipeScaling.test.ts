import { describe, expect, it } from 'vitest';
import { scaleShisoRecipe } from '../../src/core/shiso/recipeScaling';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4';

function soup(overrides: Record<string, unknown> = {}) {
  return {
    id: 'Recipes/Dinner/Chicken Soup.md',
    fileName: 'Chicken Soup.md',
    filePath: 'Recipes/Dinner/Chicken Soup.md',
    title: 'Chicken Soup',
    tags: ['food/recipes'],
    category: 'Dinner',
    cuisine: 'American',
    servings: 4,
    difficulty: 'Easy',
    rating: 0,
    ingredients: [
      { original: '1 tbsp olive oil', amount: 1, unit: 'tbsp', name: 'olive oil' },
      { original: '1 onion, diced', amount: 1, name: 'onion', note: 'diced' },
      { original: '2 cups chicken stock', amount: 2, unit: 'cups', name: 'chicken stock' },
      { original: '2 tsp chilli flakes', amount: 2, unit: 'tsp', name: 'chilli flakes' },
      { original: 'Salt to taste', amount: null, name: 'Salt' },
      { original: '2-3 cloves garlic', amount: 2, unit: 'cloves', name: 'garlic' },
    ],
    instructions: [
      { stepNumber: 1, text: 'Soften the onion in the oil.' },
      { stepNumber: 2, text: 'Add the stock and simmer for 20 minutes.' },
    ],
    notes: 'A simple soup.',
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: { title: 'Chicken Soup' },
    ...overrides,
  };
}

describe('ACI-03 deterministic recipe scaling', () => {
  it('scales unambiguous amounts to six servings and preserves identity and preparation', () => {
    const recipe = soup();
    const before = JSON.stringify(recipe);
    const result = scaleShisoRecipe(recipe, { target_servings: 6 });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(recipe)).toBe(before);
    expect(result.serving_change).toEqual({ from: 4, to: 6 });
    const scaled = result.recipe as any;
    expect(scaled.servings).toBe(6);
    expect(scaled.title).toBe('Chicken Soup');
    expect(scaled.filePath).toBe('Recipes/Dinner/Chicken Soup.md');
    expect(scaled.ingredients[0].original).toBe('1 1/2 tbsp olive oil');
    expect(scaled.ingredients[1].original).toBe('1 1/2 onion, diced');
    expect(scaled.ingredients[2].original).toBe('3 cups chicken stock');
    expect(scaled.ingredients[3].original).toBe('3 tsp chilli flakes');
    // Salt has no numeric amount; the range line is deliberately left alone.
    expect(scaled.ingredients[4].original).toBe('Salt to taste');
    expect(scaled.ingredients[5].original).toBe('2-3 cloves garlic');
    expect(result.skipped.map((entry) => entry.line_ref)).toHaveLength(2);
  });

  it('applies explicit absolute overrides after proportional scaling', () => {
    const recipe = soup();
    const adapted = adaptRecipe(recipe as never);
    if (!adapted.ok) throw new Error('fixture did not adapt');
    const chilliRef = adapted.recipe.adapted[3]!.line_ref;
    const result = scaleShisoRecipe(recipe, {
      target_servings: 6,
      adjustments: [{ line_ref: chilliRef, new_amount: 2 }],
    });
    expect(result.ok).toBe(true);
    const scaled = result.recipe as any;
    expect(scaled.servings).toBe(6);
    expect(scaled.ingredients[0].original).toBe('1 1/2 tbsp olive oil');
    expect(scaled.ingredients[2].original).toBe('3 cups chicken stock');
    expect(scaled.ingredients[3].original).toBe('2 tsp chilli flakes');
    expect(result.applied.some((entry) => entry.kind === 'override')).toBe(false);
    expect(result.skipped.some((entry) => entry.reason.includes('Explicit override'))).toBe(true);
  });

  it('applies an override after scaling using the scaled line identity, not the pre-scale identity', () => {
    const recipe = soup();
    const adapted = adaptRecipe(recipe as never);
    if (!adapted.ok) throw new Error('fixture did not adapt');
    const chilliRef = adapted.recipe.adapted[3]!.line_ref;
    const result = scaleShisoRecipe(recipe, {
      target_servings: 6,
      adjustments: [{ line_ref: chilliRef, new_amount: 2, new_unit: 'tbsp' }],
    });
    expect(result.ok).toBe(true);
    const scaled = result.recipe as any;
    expect(scaled.servings).toBe(6);
    expect(scaled.ingredients[0].original).toBe('1 1/2 tbsp olive oil');
    expect(scaled.ingredients[3].original).toBe('2 tbsp chilli flakes');
  });

  it('reports no serving change when only an override changes at the same yield', () => {
    const recipe = soup();
    const adapted = adaptRecipe(recipe as never);
    if (!adapted.ok) throw new Error('fixture did not adapt');
    const chilliRef = adapted.recipe.adapted[3]!.line_ref;
    const result = scaleShisoRecipe(recipe, {
      target_servings: 4,
      adjustments: [{ line_ref: chilliRef, new_amount: 1 }],
    });
    expect(result.ok).toBe(true);
    expect(result.serving_change).toBeNull();
    expect((result.recipe as any).ingredients[3].original).toBe('1 tsp chilli flakes');
  });

  it('skips a package-size number in the food name as ambiguous', () => {
    const result = scaleShisoRecipe({
      ...soup(),
      ingredients: [{ original: '2 cups chicken stock (15 oz can)', amount: 2, unit: 'cups', name: 'chicken stock (15 oz can)' }],
    }, { target_servings: 6 });
    expect(result.ok).toBe(true);
    expect((result.recipe as any).ingredients[0].original).toBe('2 cups chicken stock (15 oz can)');
    expect(result.skipped).toHaveLength(1);
  });

  it('fails closed for an unknown override line reference', () => {
    const result = scaleShisoRecipe(soup(), {
      target_servings: 6,
      adjustments: [{ line_ref: 'not-a-real-line', new_amount: 2 }],
    });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('no longer part of this recipe');
  });

  it('rewrites only the instructions explicitly supplied and recomputes the timer', () => {
    const result = scaleShisoRecipe(soup(), {
      target_servings: 6,
      instruction_edits: [
        { step_index: 1, new_text: 'Add the stock and simmer for 30 minutes, until the chicken is tender.' },
      ],
    });
    expect(result.ok).toBe(true);
    const scaled = result.recipe as any;
    expect(scaled.instructions[0].text).toBe('Soften the onion in the oil.');
    expect(scaled.instructions[1].text).toContain('30 minutes');
    expect(scaled.instructions[1].timerMinutes).toBe(30);
    expect(result.instruction_changes).toHaveLength(1);
  });

  it('rejects invalid targets, unknown overrides and duplicate instruction edits', () => {
    expect(scaleShisoRecipe(soup(), { target_servings: 0 }).ok).toBe(false);
    expect(scaleShisoRecipe(soup(), { target_servings: 6, instruction_edits: [{ step_index: 9, new_text: 'x' }] }).ok).toBe(false);
    expect(scaleShisoRecipe(soup(), {
      target_servings: 6,
      instruction_edits: [
        { step_index: 1, new_text: 'One.' },
        { step_index: 1, new_text: 'Two.' },
      ],
    }).ok).toBe(false);
  });

  it('fails closed for same-servings no-op requests', () => {
    const result = scaleShisoRecipe(soup(), { target_servings: 4 });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('already serves 4');
  });

  it('skips textual alternatives and unsupported quantity forms', () => {
    const result = scaleShisoRecipe({
      ...soup(),
      ingredients: [
        { original: '1 or 2 tbsp olive oil', amount: 1, unit: 'tbsp', name: 'olive oil' },
        { original: '1 to 2 cups chicken stock', amount: 1, unit: 'cups', name: 'chicken stock' },
        { original: '2 x 400 g cans tomatoes', amount: 2, unit: 'cans', name: 'tomatoes' },
        { original: '1 14-ounce can tomatoes', amount: 1, unit: 'can', name: 'tomatoes' },
      ],
    }, { target_servings: 6 });
    expect(result.ok).toBe(true);
    expect(result.applied).toHaveLength(0);
    expect(result.skipped).toHaveLength(4);
  });

  it('rejects unknown top-level scaling fields at the core boundary', () => {
    const result = scaleShisoRecipe(soup(), { target_servings: 6, surprise: true });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('unsupported field');
  });

  it('rejects a fractional current serving count', () => {
    const result = scaleShisoRecipe(soup({ servings: 4.5 }), { target_servings: 6 });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('whole-number serving count');
  });

  it('rejects an out-of-range scaling ratio', () => {
    const result = scaleShisoRecipe(soup({ servings: 1 }), { target_servings: 1000 });
    expect(result.ok).toBe(false);
    expect(result.summary).toContain('outside the safe scaling range');
  });
});
