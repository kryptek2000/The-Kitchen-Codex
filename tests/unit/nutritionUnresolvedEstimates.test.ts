/**
 * NUT-INTEL-01 — Tier-C unresolved-line estimate adapter.
 *
 * Proves the application boundary:
 *   - only the unresolved refs requested are returned;
 *   - the exact authored recipe/line text is sent to the EXISTING route;
 *   - a resolved ref or authority-shaped response is refused;
 *   - no unresolved line -> zero transport;
 *   - provider failure and cancellation are bounded and non-destructive.
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/application/aiSelection', () => ({
  buildAiSelectionRequestOptions: vi.fn(async () => ({ headers: { 'x-test-selection': 'fixture' } })),
}));

import {
  requestUnresolvedNutrientEstimates,
  NUTRITION_INTELLIGENCE_ESTIMATE_ENDPOINT,
} from '../../src/application/nutritionUnresolvedEstimates';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';

function recipe(): ObsidianRecipe {
  return {
    id: 'intel',
    fileName: 'Intel.md',
    filePath: 'Recipes/Intel.md',
    rawMarkdown: '',
    title: 'Intelligence Recipe',
    tags: [],
    category: 'Dinner',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 4,
    servings: 4,
    ingredients: [
      { original: '1 cup sliced strawberries' },
      { original: '1/2 cup toasted pecans' },
      { original: 'Salt to taste' },
    ] as never,
    instructions: [{ text: 'Combine and serve.' }] as never,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function adaptedRefs() {
  const result = adaptRecipe(recipe());
  if (!result.ok) throw new Error('adapt failed');
  return result.recipe.adapted;
}

function contribution(lineRef: string, original: string) {
  return {
    line_ref: lineRef,
    ingredient: original,
    quantity_basis: 'one cup sliced',
    weight_grams: 152,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    nutrients: {
      calories: { amount: 49, unit: 'kcal' },
      protein: { amount: 1, unit: 'g' },
    },
    unknown_nutrients: ['fat'],
    assumptions: ['Typical edible weight for one cup of sliced strawberries.'],
    confidence: 'medium',
    sources: [],
  };
}

function adapterWith(data: unknown): { adapter: NetworkAdapter; post: ReturnType<typeof vi.fn> } {
  const post = vi.fn(async () => ({ status: 200, ok: true, data }));
  return {
    adapter: { request: vi.fn(), get: vi.fn(), post } as unknown as NetworkAdapter,
    post,
  };
}

describe('NUT-INTEL-01 — unresolved nutrient estimates', () => {
  it('sends the exact authored context and returns only requested unresolved refs', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const second = adapted[1];
    const { adapter, post } = adapterWith({
      ok: true,
      recipe_digest: 'sha256:test',
      servings: 4,
      contributions: [
        contribution(first.line_ref, first.ingredient.original),
        contribution(second.line_ref, second.ingredient.original),
      ],
    });

    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0].line_ref).toBe(first.line_ref);
    expect(result.contributions[0].classification).toBe('ai_estimate');
    expect(post).toHaveBeenCalledTimes(1);
    const [path, body] = post.mock.calls[0] as unknown as [string, { recipe: { ingredients: ReadonlyArray<{ line_ref: string; text: string }> } }];
    expect(path).toBe(NUTRITION_INTELLIGENCE_ESTIMATE_ENDPOINT);
    expect(body.recipe.ingredients).toEqual(
      adapted.map((entry) => ({ line_ref: entry.line_ref, text: entry.ingredient.original }))
    );
  });

  it('does not call the provider when there is nothing unresolved', async () => {
    const { adapter, post } = adapterWith({});
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [],
    });
    expect(result.ok).toBe(false);
    expect((result as { code?: string }).code).toBe('no_unresolved_lines');
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses to estimate an intentionally qualitative line', async () => {
    const adapted = adaptedRefs();
    const salt = adapted.find((entry) => entry.ingredient.original.toLowerCase() === 'salt to taste');
    if (salt === undefined) throw new Error('qualitative fixture missing');
    const { adapter, post } = adapterWith({});
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [salt.line_ref],
    });
    expect(result.ok).toBe(false);
    expect((result as { code?: string }).code).toBe('no_unresolved_lines');
    expect(post).not.toHaveBeenCalled();
  });

  it('drops one physically impossible row without poisoning a defensible estimate for another line', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const second = adapted[1];
    const { adapter } = adapterWith({
      ok: true,
      recipe_digest: 'sha256:test',
      servings: 4,
      contributions: [
        contribution(first.line_ref, first.ingredient.original),
        {
          ...contribution(second.line_ref, second.ingredient.original),
          weight_grams: 1,
          nutrients: { calories: { amount: 10000, unit: 'kcal' } },
          assumptions: [],
        },
      ],
    });
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.contributions).toHaveLength(1);
    expect(result.contributions[0].line_ref).toBe(first.line_ref);
  });

  it('refuses an authority-shaped contribution response', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const { adapter } = adapterWith({
      ok: true,
      recipe_digest: 'sha256:test',
      servings: 4,
      contributions: [{ ...contribution(first.line_ref, first.ingredient.original), fdc_id: 123 }],
    });
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });
    expect(result.ok).toBe(false);
    expect((result as { code?: string }).code).toBe('invalid_response');
  });

  it('refuses a contribution whose exact authored line text changed', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const { adapter } = adapterWith({
      ok: true,
      recipe_digest: 'sha256:test',
      servings: 4,
      contributions: [contribution(first.line_ref, '1 cup diced strawberries')],
    });
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });
    expect(result.ok).toBe(false);
    expect((result as { code?: string }).code).toBe('invalid_response');
  });

  it('refuses negative nutrient values and duplicate line refs', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const negative = contribution(first.line_ref, first.ingredient.original);
    negative.nutrients.calories.amount = -1;
    const negativeAdapter = adapterWith({
      ok: true,
      recipe_digest: 'sha256:test',
      servings: 4,
      contributions: [negative],
    }).adapter;
    const negativeResult = await requestUnresolvedNutrientEstimates({
      network: negativeAdapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });
    expect(negativeResult.ok).toBe(false);
    expect((negativeResult as { code?: string }).code).toBe('invalid_response');

    const duplicate = contribution(first.line_ref, first.ingredient.original);
    const duplicateAdapter = adapterWith({
      ok: true,
      recipe_digest: 'sha256:test',
      servings: 4,
      contributions: [duplicate, duplicate],
    }).adapter;
    const duplicateResult = await requestUnresolvedNutrientEstimates({
      network: duplicateAdapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });
    expect(duplicateResult.ok).toBe(false);
    expect((duplicateResult as { code?: string }).code).toBe('invalid_response');
  });

  it('reports a provider failure without touching state', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const post = vi.fn(async () => ({ status: 502, ok: false, data: { ok: false, code: 'provider_error' } }));
    const adapter = { request: vi.fn(), get: vi.fn(), post } as unknown as NetworkAdapter;
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
    });
    expect(result.ok).toBe(false);
    expect((result as { code?: string }).code).toBe('provider_error');
  });

  it('honours cancellation before any transport call', async () => {
    const adapted = adaptedRefs();
    const first = adapted[0];
    const { adapter, post } = adapterWith({});
    const controller = new AbortController();
    controller.abort();
    const result = await requestUnresolvedNutrientEstimates({
      network: adapter,
      recipe: recipe(),
      unresolvedLineRefs: [first.line_ref],
      signal: controller.signal,
    });
    expect(result.ok).toBe(false);
    expect((result as { code?: string }).code).toBe('cancelled');
    expect(post).not.toHaveBeenCalled();
  });
});
