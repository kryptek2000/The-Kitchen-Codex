import { describe, expect, it } from 'vitest';

import { buildCalculationBundle, type CalcRecordSpec } from '../fixtures/usdaCalculationFixtures';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';
import type { PortionCandidate } from '../../src/core/nutritionV2/calculation/types';

/**
 * ACI-LA1-F1 — delegated standing nutrition authority.
 *
 * Synthetic USDA-shaped fixtures only. The recipe is the accepted Carbonara
 * ingredient set; the eight records are deterministic stand-ins for the
 * authenticated catalogue. No provider, Vault, or production profile is used.
 */

const CARBONARA_MARKDOWN = `---
title: Classic Roman Carbonara
servings: 3
category: Pasta
cuisine: Italian
---

# Classic Roman Carbonara

## Ingredients
- [ ] 350 g spaghetti or rigatoni
- [ ] 150 g guanciale, cut into 1/4-inch lardons (or thick-cut pancetta)
- [ ] 4 large egg yolks
- [ ] 1 large whole egg
- [ ] 75 g Pecorino Romano, finely grated
- [ ] 25 g Parmigiano-Reggiano, finely grated
- [ ] 1 tbsp coarsely ground black pepper, toasted
- [ ] 1 tbsp kosher salt, for the pasta water

## Instructions
1. Whisk the eggs and cheese.
2. Render the guanciale.
3. Toss with the pasta.
`;

const SPECS: ReadonlyArray<CalcRecordSpec> = [
  {
    fdcId: 7101,
    dataType: 'sr_legacy',
    description: 'Spaghetti, cooked',
    nutrients: { calories: 158, protein: 5.8, carbohydrates: 30.9, fat: 0.9 },
    portions: [{ usda_portion_id: 1, amount: 1, measure: 'cup', gram_weight: 140, sequence: 1 }],
  },
  {
    fdcId: 7102,
    dataType: 'sr_legacy',
    description: 'Guanciale, cured',
    nutrients: { calories: 655, protein: 9.5, fat: 69 },
  },
  {
    fdcId: 7103,
    dataType: 'sr_legacy',
    description: 'Egg yolk, raw, fresh',
    nutrients: { calories: 322, protein: 15.9, fat: 26.5 },
    portions: [{ usda_portion_id: 2, amount: 1, measure: 'egg', modifier: 'large', gram_weight: 17, sequence: 1 }],
  },
  {
    fdcId: 7104,
    dataType: 'sr_legacy',
    description: 'Egg, whole, raw, fresh',
    nutrients: { calories: 143, protein: 12.6, fat: 9.5 },
    portions: [{ usda_portion_id: 3, amount: 1, measure: 'egg', modifier: 'large', gram_weight: 50, sequence: 1 }],
  },
  {
    fdcId: 7105,
    dataType: 'sr_legacy',
    description: 'Pecorino Romano cheese',
    nutrients: { calories: 387, protein: 25, fat: 32 },
  },
  {
    fdcId: 7106,
    dataType: 'sr_legacy',
    description: 'Parmigiano-Reggiano cheese',
    nutrients: { calories: 392, protein: 35.8, fat: 25 },
  },
  {
    fdcId: 7107,
    dataType: 'sr_legacy',
    description: 'Pepper, black, ground',
    nutrients: { calories: 251, protein: 10.4, fat: 3.3 },
    portions: [{ usda_portion_id: 4, amount: 1, measure: 'tablespoon', gram_weight: 6, sequence: 1 }],
  },
  {
    fdcId: 7108,
    dataType: 'fndds',
    description: 'Salt, table',
    nutrients: { sodium: 38758 },
    portions: [{ usda_portion_id: 5, measure: '1 tablespoon', gram_weight: 18, sequence: 1 }],
  },
];

const BUNDLE = buildCalculationBundle(SPECS);
const SESSION_RESULT = createAdvancedNutritionSession(BUNDLE.manifest, BUNDLE.records);
if (!SESSION_RESULT.ok) throw new Error('synthetic nutrition session failed');
const SESSION = SESSION_RESULT.session;

function carbonara(): ObsidianRecipe {
  return parseObsidianRecipeMarkdown(
    CARBONARA_MARKDOWN,
    'Classic Roman Carbonara.md',
    'Recipes/Classic Roman Carbonara.md',
  ) as ObsidianRecipe;
}

function portionIndex(
  fdcId: number,
  accepts: (candidate: PortionCandidate) => boolean,
): number {
  const review = SESSION.reviewPortions(fdcId);
  if (!review.ok) throw new Error(`portions unavailable for ${fdcId}`);
  const candidate = review.review.candidates.find(accepts);
  if (!candidate) throw new Error(`required portion unavailable for ${fdcId}: ${JSON.stringify(review.review.candidates)}`);
  return candidate.index;
}

interface SelectionSpec {
  readonly prefix: string;
  readonly fdcId: number;
  readonly portion?: (candidate: PortionCandidate) => boolean;
}

const SELECTIONS: ReadonlyArray<SelectionSpec> = [
  { prefix: '350 g spaghetti', fdcId: 7101 },
  { prefix: '150 g guanciale', fdcId: 7102 },
  { prefix: '4 large egg yolks', fdcId: 7103, portion: (candidate) => candidate.kind === 'count' || /large|piece/i.test(candidate.display_label) },
  { prefix: '1 large whole egg', fdcId: 7104, portion: (candidate) => candidate.kind === 'count' || /piece/i.test(candidate.display_label) },
  { prefix: '75 g Pecorino', fdcId: 7105 },
  { prefix: '25 g Parmigiano', fdcId: 7106 },
  { prefix: '1 tbsp coarsely ground black pepper', fdcId: 7107, portion: (candidate) => candidate.unit === 'tbsp' || /tablespoon/i.test(candidate.display_label) },
  { prefix: '1 tbsp kosher salt', fdcId: 7108, portion: (candidate) => candidate.unit === 'tbsp' || /tablespoon/i.test(candidate.display_label) },
];

function toolRecipeFor(recipe: ObsidianRecipe, controller: ReturnType<typeof createShisoNutritionReviewController>): NonNullable<ShisoToolContext['recipe']> {
  if (controller === null) throw new Error('controller unavailable');
  const rows = controller.getSnapshot()!.reviewRows;
  const lineRefByText = new Map(rows.map((row) => [row.original_text, row.line_ref]));
  return {
    ...recipe,
    ingredients: recipe.ingredients.map((ingredient) => ({
      ...ingredient,
      text: ingredient.original,
      line_ref: lineRefByText.get(ingredient.original) ?? '',
    })),
  } as NonNullable<ShisoToolContext['recipe']>;
}

function contextFor(
  recipe: NonNullable<ShisoToolContext['recipe']>,
  controller: NonNullable<ReturnType<typeof createShisoNutritionReviewController>>,
  standing: boolean,
): ShisoToolContext {
  return {
    session: SESSION,
    recipe,
    nutrition: controller.getSnapshot()!,
    applyNutritionSourceSelection: (input) => Promise.resolve(controller.selectUsdaNutritionSource(input)),
    standingNutritionAuthority: standing,
  };
}

async function selectAll(
  recipe: NonNullable<ShisoToolContext['recipe']>,
  controller: NonNullable<ReturnType<typeof createShisoNutritionReviewController>>,
  standing: boolean,
) {
  const snapshot = controller.getSnapshot()!;
  const rowByPrefix = (prefix: string) => {
    const row = snapshot.reviewRows.find((candidate) => candidate.original_text.startsWith(prefix));
    if (!row) throw new Error(`line not found: ${prefix}`);
    return row;
  };
  for (const selection of SELECTIONS) {
    const row = rowByPrefix(selection.prefix);
    const portion = selection.portion === undefined ? undefined : portionIndex(selection.fdcId, selection.portion);
    const result = await executeShisoTool({
      tool: 'select_usda_nutrition_source',
      line_ref: row.line_ref,
      fdc_id: selection.fdcId,
      ...(portion !== undefined ? { portion_index: portion } : {}),
    }, contextFor(recipe, controller, standing));
    if (!result.ok) throw new Error(`selection failed for ${selection.prefix}: ${(result as { message?: string }).message ?? 'unknown'}`);
  }
  return snapshot;
}

function failureCode(result: Awaited<ReturnType<typeof applyAdvancedNutrition>>): string {
  return result.ok ? 'ok' : (result as { failure: { code: string } }).failure.code;
}

describe('ACI-LA1-F1 — delegated standing nutrition authority', () => {
  it('selects one authored pasta branch and completes the eight-line Carbonara review', async () => {
    const recipe = carbonara();
    const controller = createShisoNutritionReviewController(recipe, SESSION);
    expect(controller).not.toBeNull();
    const toolRecipe = toolRecipeFor(recipe, controller);
    await selectAll(toolRecipe, controller!, true);

    const state = controller!.getState();
    const spaghettiLine = state.rows.find((row) => row.original_text.startsWith('350 g spaghetti'))!;
    const spaghettiEvidence = state.preview!.ingredients.find((entry) => entry.line_ref === spaghettiLine.line_ref);
    expect(spaghettiEvidence).toMatchObject({
      match_status: 'assistant_delegated',
      selection_origin: 'shiso_delegated',
      user_confirmed: false,
      fdc_id: 7101,
    });
    const guancialeLine = state.rows.find((row) => row.original_text.startsWith('150 g guanciale'))!;
    const guancialeEvidence = state.preview!.ingredients.find((entry) => entry.line_ref === guancialeLine.line_ref);
    expect(guancialeEvidence).toMatchObject({ fdc_id: 7102 });
    // Authored wording is untouched by the identity selection.
    expect(guancialeLine.original_text).toContain('guanciale');
    expect(spaghettiLine.original_text).toBe('350 g spaghetti or rigatoni');
    expect(controller!.getSnapshot()!.summary).toContain('8 ingredient lines: 8 source-backed');
    expect(controller!.getSnapshot()!.summary).toContain('0 requiring attention');
    expect(controller!.getState().preview?.status).toBe('complete');
  });

  it('persists the delegated selection through Apply and canonical Markdown readback', async () => {
    const recipe = carbonara();
    const controller = createShisoNutritionReviewController(recipe, SESSION);
    const toolRecipe = toolRecipeFor(recipe, controller);
    await selectAll(toolRecipe, controller!, true);
    let written: ObsidianRecipe | null = null;
    let markdown = '';
    const result = await applyAdvancedNutrition({
      session: SESSION,
      recipe,
      state: controller!.getState(),
      expectedMode: 'create',
      write: async (updated: ObsidianRecipe) => {
        written = updated;
        markdown = serializeRecipeToObsidianMarkdown(updated);
      },
      readBack: async () => markdown,
    }, { delegatedNutritionSelection: true });

    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(written).not.toBeNull();
    const block = (written as unknown as { codexNutrition?: { ingredients?: ReadonlyArray<Record<string, unknown>> } }).codexNutrition;
    expect(block).toBeDefined();
    const spaghettiLine = controller!.getState().rows.find((row) => row.original_text.startsWith('350 g spaghetti'))!;
    const persisted = block!.ingredients!.find((entry) => entry['line_ref'] === spaghettiLine.line_ref);
    expect(persisted).toMatchObject({
      selection_origin: 'shiso_delegated',
      user_confirmed: false,
      match_status: 'confirmed',
      source_food_id: '7101',
    });
    expect(markdown).toContain('shiso_delegated');
    const reparsed = parseObsidianRecipeMarkdown(
      markdown,
      'Classic Roman Carbonara.md',
      'Recipes/Classic Roman Carbonara.md',
    ) as ObsidianRecipe;
    expect(reparsed.frontmatter?.['codex_nutrition']).toBeDefined();
  });

  it('refuses the same delegated selection without the standing-authority flag', async () => {
    const recipe = carbonara();
    const controller = createShisoNutritionReviewController(recipe, SESSION);
    const toolRecipe = toolRecipeFor(recipe, controller);
    await selectAll(toolRecipe, controller!, true);

    let writes = 0;
    const result = await applyAdvancedNutrition({
      session: SESSION,
      recipe,
      state: controller!.getState(),
      expectedMode: 'create',
      write: async () => { writes += 1; },
    });
    expect(failureCode(result)).toBe('not_authorized');
    expect(writes).toBe(0);
  });

  it('refuses a delegated equal-alternative selection when authority is absent', async () => {
    const recipe = carbonara();
    const controller = createShisoNutritionReviewController(recipe, SESSION);
    const toolRecipe = toolRecipeFor(recipe, controller);
    const spaghettiLine = controller!.getSnapshot()!.reviewRows.find((row) => row.original_text.startsWith('350 g spaghetti'))!;
    const result = await executeShisoTool({
      tool: 'select_usda_nutrition_source',
      line_ref: spaghettiLine.line_ref,
      fdc_id: 7101,
    }, contextFor(toolRecipe, controller!, false));
    expect(result).toMatchObject({ ok: false, code: 'explicit_choice_required' });
  });
});
