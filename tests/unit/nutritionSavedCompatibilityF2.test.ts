/**
 * NUT-INTEL-01-F2 — saved nutrition compatibility.
 *
 * A structurally valid older schema-5 spinach contribution with an empty
 * assumptions array must remain readable. The stricter current-estimate intake
 * must still reject the same contribution when it is newly supplied.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { authorizeNutritionPersistenceForApply } from '../../src/core/nutritionV2/phase5';
import { decodeCodexNutrition } from '../../src/core/nutritionV2/validate';
import { hydrateWorkingReview } from '../../src/core/nutritionV2/phase4/hydrate';
import { validateAiNutrientContributions } from '../../src/core/nutritionV2/aiContribution';

const MARKDOWN = `---
title: Legacy Spinach
servings: 2
---
# Legacy Spinach
## Ingredients
- 1 handful fresh spinach
## Instructions
1. Serve.
`;

const BUNDLE = buildMatchingBundle([
  { fdcId: 9001, dataType: 'foundation', description: 'Spinach, raw' },
]);
const SESSION_RESULT = createAdvancedNutritionSession(BUNDLE.manifest, BUNDLE.records);
if (!SESSION_RESULT.ok) throw new Error('fixture session failed');
const SESSION = SESSION_RESULT.session;

function legacyContribution(lineRef: string, ingredient: string) {
  return {
    line_ref: lineRef,
    ingredient,
    quantity_basis: 'One small loose handful, estimated 25 g edible spinach',
    weight_grams: 25,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    nutrients: {
      calories: { amount: 6, unit: 'kcal' },
      protein: { amount: 0.7, unit: 'g' },
    },
    unknown_nutrients: ['sodium'],
    // The historical block had this array empty.
    assumptions: [],
    confidence: 'low',
    sources: [],
  };
}

describe('NUT-INTEL-01-F2 — historical saved nutrition stays readable', () => {
  it('decodes, hydrates and reopens an older v5 block while new intake stays strict', async () => {
    const recipe = parseObsidianRecipeMarkdown(MARKDOWN, 'Legacy Spinach.md', 'Recipes/Legacy Spinach.md');
    const adapted = adaptRecipe(recipe);
    if (!adapted.ok) throw new Error('adapt failed');
    const controller = createShisoNutritionReviewController(recipe, SESSION);
    if (!controller) throw new Error('controller failed');
    const line = adapted.recipe.adapted[0];
    const valid = { ...legacyContribution(line.line_ref, line.ingredient.original), assumptions: ['A loose handful is assumed to be 25 g.'] };
    expect(controller.acceptAiNutrition([valid as never])).toBe(true);
    const authorized = await authorizeNutritionPersistenceForApply({
      session: SESSION,
      recipe,
      state: controller.getState(),
    });
    if (!authorized.ok) throw new Error(`authorization failed: ${JSON.stringify(authorized)}`);
    const block = JSON.parse(JSON.stringify(authorized.candidate.block)) as { schema: number; ai_contributions: Array<Record<string, unknown>> };
    block.ai_contributions[0].assumptions = [];
    expect(block.schema).toBe(5);

    expect(decodeCodexNutrition(block)).toMatchObject({ kind: 'v5' });
    expect(validateAiNutrientContributions([block.ai_contributions[0]], {
      recipe_digest: String((block as unknown as Record<string, unknown>)['ingredient_digest']),
      line_refs: [line.line_ref],
      line_text_by_ref: { [line.line_ref]: line.ingredient.original },
    })).toEqual({ ok: false, code: 'estimate_assumptions_required' });

    const savedRecipe = { ...recipe, codexNutrition: block as never, rawMarkdown: '' };
    const markdown = serializeRecipeToObsidianMarkdown(savedRecipe);
    const dir = await mkdtemp(join(tmpdir(), 'tkc-f2-legacy-'));
    const path = join(dir, 'Legacy Spinach.md');
    await writeFile(path, markdown, 'utf8');
    const before = await readFile(path, 'utf8');
    const reopened = parseObsidianRecipeMarkdown(await readFile(path, 'utf8'), 'Legacy Spinach.md', 'Recipes/Legacy Spinach.md');
    expect(await readFile(path, 'utf8')).toBe(before);
    expect(reopened.codexNutrition).toMatchObject({
      schema: 5,
      ai_contributions: [expect.objectContaining({ ingredient: '1 handful fresh spinach', assumptions: [] })],
    });

    const hydrated = hydrateWorkingReview({
      session: SESSION,
      recipeKey: adapted.recipe.recipe_key,
      baseServings: adapted.recipe.base_servings,
      adapted: adapted.recipe.adapted,
      instructions: ['Serve.'],
      rows: controller.getState().rows,
      savedBlock: block as never,
    });
    expect(hydrated).toBeDefined();
    expect(hydrated?.aiNutrition?.contributions).toHaveLength(1);
  });
});
