/**
 * ACI-01-F2 — authoritative tool contracts and recipe-mutation integrity.
 *
 * Real pinned USDA bundle. No provider calls. Proves:
 *   - explicit SHISO source selections survive a re-analysis;
 *   - an authored-mass line can bind an authenticated food identity without a
 *     conflicting source portion and calculate the authored mass;
 *   - direct-mass investigation emits a selectable no-portion action;
 *   - formatting-only edits preserve alternatives/optionality/preparation;
 *   - lossy formatting is refused before the working copy changes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { analyzeRecipe } from '../../src/core/nutritionV2/phase4';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import { applyShisoIngredientEdits } from '../../src/core/shiso/recipeEditing';
import { SHISO_DECISION_SCHEMA } from '../../src/core/shiso/protocol';
import { parseShisoDecision } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import type { AdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/types';
import type { ObsidianRecipe } from '../../src/types';
import type { AiNutrientContribution } from '../../src/core/nutritionV2/aiContribution';

const BUNDLE_DIR = join(__dirname, '../../data/advanced-nutrition/usda/usda_fdc_1f3e3068a7ae0702f360d1caae40a628');

let session: AdvancedNutritionSession;

beforeAll(async () => {
  const composed = await composeAdvancedNutritionSessionFromBundle({
    files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name) => ({
      name,
      bytes: new Uint8Array(readFileSync(join(BUNDLE_DIR, name))),
    })),
  } as never);
  if (!composed.ok) throw new Error('bundle failed');
  session = composed.session;
}, 180000);

function structured(original: string): Record<string, unknown> {
  const parsed = parseIngredient(original);
  if (!parsed.ok) return { original };
  return {
    original,
    ...(parsed.parsed.amount !== null ? { amount: parsed.parsed.amount } : {}),
    ...(parsed.parsed.raw_unit !== undefined ? { unit: parsed.parsed.raw_unit } : {}),
    name: parsed.parsed.query,
  };
}

function recipeFor(lines: readonly string[]): ObsidianRecipe {
  return {
    id: 'aci01f2',
    fileName: 'ACI01F2.md',
    filePath: 'Recipes/ACI01F2.md',
    rawMarkdown: '',
    title: 'ACI-01-F2 fixture',
    tags: ['food/recipes'],
    category: 'Dinner',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    ingredients: lines.map(structured) as never,
    instructions: [{ stepNumber: 1, text: 'Cook and serve.' }] as never,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

describe('ACI-01-F2 — direct-mass authority and reviewed-selection preservation', () => {
  it('binds cooked-pasta identity for an authored pound and preserves the selection across analyze()', () => {
    const line = '1 pound cooked fettuccine';
    const target = recipeFor([line]);
    const adapted = adaptRecipe(target);
    if (!adapted.ok) throw new Error('adapt failed');
    const lineRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(target, session);
    if (controller === null) throw new Error('controller failed');
    controller.analyze();

    const search = session.searchFoods('cooked pasta', 10);
    expect(search.ok).toBe(true);
    if (!search.ok) return;
    expect(search.results.some((result) => result.fdc_id === 2708357)).toBe(true);

    const selected = controller.selectUsdaNutritionSource({
      lineRef,
      fdcId: 2708357,
    });
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;
    expect(selected.resolved_grams).toBeCloseTo(453.59237, 5);
    const afterSelection = controller.getSnapshot()!.rows.find((row) => row.line_ref === lineRef);
    expect(afterSelection?.status).toBe('matched');
    expect(afterSelection?.mass_source).toBe('direct_mass');
    expect(afterSelection?.selected_fdc_id).toBe(2708357);

    controller.analyze();
    const afterReanalysis = controller.getSnapshot()!.rows.find((row) => row.line_ref === lineRef);
    expect(afterReanalysis?.status).toBe('matched');
    expect(afterReanalysis?.mass_source).toBe('direct_mass');
    expect(afterReanalysis?.selected_fdc_id).toBe(2708357);
    expect(afterReanalysis?.resolved_grams).toBeCloseTo(453.59237, 5);
  }, 60000);

  it('recalculates the preview from a preserved explicit selection, not the automatic source', () => {
    const line = '1 cup shredded cheddar cheese';
    const target = recipeFor([line]);
    const adapted = adaptRecipe(target);
    if (!adapted.ok) throw new Error('adapt failed');
    const lineRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(target, session);
    if (controller === null) throw new Error('controller failed');
    controller.analyze();
    const initial = controller.getSnapshot()!;
    const automaticFdcId = initial.rows[0]?.selected_fdc_id;
    const reviewRow = initial.reviewRows[0]!;
    let chosen: { fdcId: number; portionIndex: number } | null = null;
    for (const candidate of reviewRow.candidates) {
      if (candidate.fdc_id === automaticFdcId) continue;
      const portions = session.reviewPortions(candidate.fdc_id);
      if (!portions.ok) continue;
      const volume = portions.review.candidates.find((entry) =>
        entry.kind === 'volume' && entry.effective_amount !== null && entry.gram_weight > 0);
      if (volume) {
        chosen = { fdcId: candidate.fdc_id, portionIndex: volume.index };
        break;
      }
    }
    if (chosen === null) throw new Error('no alternative cheddar volume portion');
    const selected = controller.selectUsdaNutritionSource({
      lineRef,
      fdcId: chosen.fdcId,
      portionIndex: chosen.portionIndex,
    });
    expect(selected.ok).toBe(true);
    expect(controller.getSnapshot()!.rows[0]?.selected_fdc_id).toBe(chosen.fdcId);

    controller.analyze();
    const after = controller.getSnapshot()!;
    const mergedRow = after.rows[0]!;
    const previewLine = after.preview?.ingredients[0];
    // Row, preview and derived coverage must all describe the SAME explicit
    // source. Before this fix the row kept the explicit selection while the
    // preview/coverage still reported the analyzer's automatic record.
    expect(mergedRow.selected_fdc_id).toBe(chosen.fdcId);
    expect(previewLine?.fdc_id).toBe(chosen.fdcId);
    expect(previewLine?.resolved_grams).toBeCloseTo(mergedRow.resolved_grams ?? -1, 5);
    const protein = after.nutrientCoverage.find((entry) => entry.id === 'protein');
    const previewProtein = after.preview?.totals['protein'];
    if (protein !== undefined && previewProtein !== undefined && previewProtein !== null) {
      expect(protein.total_amount).toBeCloseTo(previewProtein.amount, 5);
    }
  }, 60000);

  it('emits a selectable no-portion action for a direct-mass line', async () => {
    const line = '1 pound cooked pasta';
    const target = recipeFor([line]);
    const adapted = adaptRecipe(target);
    if (!adapted.ok) throw new Error('adapt failed');
    const lineRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(target, session);
    if (controller === null) throw new Error('controller failed');
    controller.analyze();
    const snapshotRow = controller.getSnapshot()!.rows.find((entry) => entry.line_ref === lineRef);
    const ctx: ShisoToolContext = {
      session,
      recipe: {
        title: target.title,
        servings: 4,
        ingredients: adapted.recipe.adapted.map((entry) => ({
          text: entry.ingredient.original,
          name: entry.ingredient.name ?? entry.ingredient.original,
          line_ref: entry.line_ref,
        })),
        instructions: [],
      },
      // Force the investigation path to examine the line even when the
      // deterministic analyzer already auto-matched it; this isolates the
      // direct-mass action contract from auto-match disposition.
      nutrition: {
        ...controller.getSnapshot()!,
        rows: [{
          ...(snapshotRow as unknown as Record<string, unknown>),
          status: 'needs_match',
          selected_fdc_id: undefined,
          selected_description: undefined,
          resolved_grams: undefined,
          mass_source: undefined,
        }] as never,
      },
      applyNutritionSourceSelection: async (input) => controller.selectUsdaNutritionSource(input),
    };
    const investigation = await executeShisoTool({ tool: 'investigate_unresolved_ingredients' }, ctx);
    expect(investigation.ok).toBe(true);
    if (!investigation.ok) return;
    const lines = investigation.data['lines'] as Array<Record<string, unknown>>;
    const lineReport = lines.find((entry) => entry['line_ref'] === lineRef);
    expect(lineReport).toBeDefined();
    const culinary = lineReport!['culinary'] as Record<string, unknown>;
    const action = culinary['next_action'] as Record<string, unknown>;
    expect(action['kind']).toBe('select_source');
    expect(action['portion_index']).toBeUndefined();
    expect(action['direct_mass_grams']).toBeCloseTo(453.59237, 5);

    const selection = await executeShisoTool({
      tool: 'select_usda_nutrition_source',
      line_ref: lineRef,
      fdc_id: action['fdc_id'] as number,
    }, ctx);
    expect(selection.ok).toBe(true);
    if (!selection.ok) return;
    const row = controller.getSnapshot()!.rows.find((entry) => entry.line_ref === lineRef);
    expect(row?.status).toBe('matched');
    expect(row?.mass_source).toBe('direct_mass');
    expect(row?.resolved_grams).toBeCloseTo(453.59237, 5);
  }, 60000);
});

describe('ACI-01-F2 — formatting-only recipe mutation integrity', () => {
  const LINES = [
    '1 cup/4 ounces shredded Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese',
    'Any combination of hot sauce, crema, salsa and guacamole (all optional), for serving',
    '4 eggs, separated',
    '1/4-1/2 tsp chili flakes (optional)',
    '3 chicken breasts',
  ];

  function refFor(index: number): string {
    const adapted = adaptRecipe(recipeFor(LINES));
    if (!adapted.ok) throw new Error('adapt failed');
    return adapted.recipe.adapted[index]!.line_ref;
  }

  it('reformats the cheese line while preserving every alternative', () => {
    // Whitespace-only normalization: every authored comma stays exactly where
    // it was. Commas are authored boundaries, not cosmetic punctuation.
    const result = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(0),
      new_text: '1 cup / 4 ounces shredded  Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.after).toBe('1 cup / 4 ounces shredded  Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese');
    expect(result.applied[0]!.after).toContain('Mexican blend');
    expect(result.applied[0]!.after).toContain('pepper Jack');
    expect(result.applied[0]!.after).toContain('Monterey Jack');
  });

  it('reformats the optional toppings line without dropping alternatives or optionality', () => {
    // Whitespace-only normalization: the two authored commas remain in place.
    const result = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(1),
      new_text: 'Any combination of hot sauce,  crema, salsa and guacamole (all optional), for serving',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    const after = result.applied[0]!.after;
    expect(after).toBe('Any combination of hot sauce,  crema, salsa and guacamole (all optional), for serving');
    expect(after).toContain('Any combination');
    expect(after).toContain('crema');
    expect(after).toContain('salsa');
    expect(after).toContain('guacamole');
    expect(after).toContain('optional');
    expect(after).toContain('serving');
  });

  it('refuses a formatting rewrite that turns alternatives into a required list', () => {
    const result = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(0),
      new_text: '1 cup/4 ounces shredded Cheddar, Mexican blend, pepper Jack and Monterey Jack cheese',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('alternatives');
  });

  it('refuses a formatting rewrite that drops the any-combination instruction', () => {
    const result = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(1),
      new_text: 'Hot sauce, crema, salsa and guacamole (all optional), for serving',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('any combination');
  });

  it('refuses the owner-observed truncated mutations instead of publishing them', () => {
    const malformedCheese = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(0),
      new_text: '1 cup cheese (Cheddar, shredded (4 ounces)',
    }]);
    expect(malformedCheese.ok).toBe(true);
    if (!malformedCheese.ok) return;
    expect(malformedCheese.applied).toHaveLength(0);
    expect(malformedCheese.refused[0]?.reason).toBe('semantic_information_loss');

    const malformedToppings = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(1),
      new_text: 'hot sauce, optional; serve with any combination',
    }]);
    expect(malformedToppings.ok).toBe(true);
    if (!malformedToppings.ok) return;
    expect(malformedToppings.applied).toHaveLength(0);
    expect(malformedToppings.refused[0]?.reason).toBe('semantic_information_loss');
  });

  it('preserves authored preparation on a name-only rename', () => {
    const result = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(2),
      new_name: 'whole eggs',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.after).toBe('4 whole eggs, separated');
  });

  it('refuses a new_name that would silently replace authored preparation', () => {
    const result = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(2),
      new_name: 'whole eggs, beaten',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('invalid_name');
    expect(result.refused[0]?.message).toContain('new_preparation');
  });

  it('preserves an authored range and a trailing count noun on unrelated edits', () => {
    const range = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(3),
      new_preparation: 'crushed',
    }]);
    expect(range.ok).toBe(true);
    if (!range.ok) return;
    expect(range.applied[0]!.after).toBe('1/4-1/2 tsp chili flakes (optional), crushed');

    const count = applyShisoIngredientEdits(recipeFor(LINES), [{
      line_ref: refFor(4),
      new_amount: 4,
    }]);
    expect(count.ok).toBe(true);
    if (!count.ok) return;
    expect(count.applied[0]!.after).toBe('4 chicken breasts');
  });

  // ---- ACI-01-F2 R2: conservative semantic preservation --------------------
  function firstRef(lines: readonly string[]): string {
    const adapted = adaptRecipe(recipeFor(lines));
    if (!adapted.ok) throw new Error('adapt failed');
    return adapted.recipe.adapted[0]!.line_ref;
  }

  it('refuses a formatting rewrite that changes an equivalent-looking quantity', () => {
    const lines = ['1/2 cup sugar'];
    const changed = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 1/2 cup sugar',
    }]);
    expect(changed.ok).toBe(true);
    if (!changed.ok) return;
    expect(changed.applied).toHaveLength(0);
    expect(changed.refused[0]?.reason).toBe('semantic_information_loss');
    expect(changed.refused[0]?.message).toContain('numeric quantity');

    // A genuinely equivalent decimal rendering is still a formatting change.
    const equivalent = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '0.5 cup sugar',
    }]);
    expect(equivalent.ok).toBe(true);
    if (!equivalent.ok) return;
    expect(equivalent.applied).toHaveLength(1);
    expect(equivalent.applied[0]!.after).toBe('0.5 cup sugar');
  });

  it('refuses a formatting rewrite that changes a measurement unit', () => {
    const lines = ['1 cup sugar'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 ounce sugar',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('measurement unit');
  });

  it('refuses moving an authored "or" into an unrelated serving clause', () => {
    const lines = ['1 cup dried beans or lentils, for serving'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup dried beans and lentils, for serving or alongside rice',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('grouped');
  });

  it('refuses moving an optional marker to a different ingredient', () => {
    const lines = ['1 cup black beans (optional), 1 cup cooked rice'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup black beans, 1 cup cooked rice (optional)',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    // The marker moved across a parenthetical boundary; the atom sequence
    // detects the move regardless of which message names it.
    expect(result.refused[0]?.message).toMatch(/optional marker|parentheses/);
  });

  it('refuses a rewrite that reassigns amounts between ingredients', () => {
    const lines = ['1 cup flour, 2 cups sugar, 3 cups oats'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup flour, 3 cups sugar, 2 cups oats',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('numeric quantity');
  });

  it('refuses a rewrite that moves a negation to a different instruction', () => {
    const lines = ['4 eggs, beaten, not cooked'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '4 eggs, not beaten, cooked',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('negation');
  });

  it('refuses a formatting rewrite that negates authored preparation', () => {
    const lines = ['4 eggs, beaten'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '4 eggs, not beaten',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('negation');
  });

  it('refuses a formatting rewrite that drops the serving instruction', () => {
    const lines = ['1 cup salsa, for serving'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup salsa, for the table',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('serving instruction');
  });

  it('replaces a single-word food identity and keeps the comma preparation', () => {
    const lines = ['4 eggs, separated'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_name: 'whole eggs',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.after).toBe('4 whole eggs, separated');
  });

  it('refuses a name-only rename that cannot carry preparation through', () => {
    const lines = ['2 finely chopped onions'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_name: 'red onions',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('invalid_name');
    expect(result.refused[0]?.message).toContain('new_preparation');

    // The explicitly scoped operation can still change preparation.
    const scoped = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_name: 'red onions',
      new_preparation: 'diced',
    }]);
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;
    expect(scoped.applied).toHaveLength(1);
    expect(scoped.applied[0]!.after).toBe('2 red onions, diced');
  });

  it('refuses a name-only rename when preparation written after the food name would be dropped', () => {
    const lines = ['2 onions finely chopped'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_name: 'red onions',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('invalid_name');
  });

  it('refuses a rename that introduces contradicting preparation', () => {
    // "cooked" is authored preparation; "raw" contradicts it. Carrying both
    // through would be nonsense and dropping one would be silent.
    const cooked = ['1 pound cooked fettuccine'];
    const raw = applyShisoIngredientEdits(recipeFor(cooked), [{
      line_ref: firstRef(cooked),
      new_name: 'raw fettuccine',
    }]);
    expect(raw.ok).toBe(true);
    if (!raw.ok) return;
    expect(raw.applied).toHaveLength(0);
    expect(raw.refused[0]?.reason).toBe('invalid_name');
    expect(raw.refused[0]?.message).toContain('contradicts');
  });

  it('refuses a rename that would erase a cooking method', () => {
    // "roasted" is authored preparation the replacement omits.
    const lines = ['2 roasted red peppers'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_name: 'green peppers',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('invalid_name');
    expect(result.refused[0]?.message).toContain('roasted');
  });

  it('refuses a rewrite that moves an ingredient across a parenthetical group', () => {
    const lines = ['2 cups (Cheddar or Monterey Jack) and Parmesan'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '2 cups Cheddar or (Monterey Jack and Parmesan)',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('parentheses');
  });

  it('keeps the dual measure and alternative on a whitespace-only rewrite', () => {
    const lines = ['1 cup/4 ounces shredded Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup / 4 ounces shredded Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.after).toBe('1 cup / 4 ounces shredded Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese');
  });

  it('refuses adding an Oxford comma to an existing alternative list as formatting-only', () => {
    const lines = ['1 cup/4 ounces shredded Cheddar, Mexican blend, pepper Jack or Monterey Jack cheese'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup / 4 ounces shredded Cheddar, Mexican blend, pepper Jack, or Monterey Jack cheese',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    // The comma changes the authored grouping around "or"; the checker may
    // name either the punctuation or the grouping it delimits.
    expect(result.refused[0]?.message).toMatch(/punctuation|grouped/);
  });

  it('refuses removing a comma boundary between measured clauses as formatting-only', () => {
    const lines = ['1 cup flour, 2 cups sugar'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup flour 2 cups sugar',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('punctuation');
  });

  it('keeps an authored comma boundary while normalizing whitespace', () => {
    const lines = ['1 cup flour, 2 cups sugar'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup flour,  2 cups sugar',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.after).toBe('1 cup flour,  2 cups sugar');
  });

  it('keeps period abbreviation normalization cosmetic', () => {
    const lines = ['1 oz. milk'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 oz milk',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.after).toBe('1 oz milk');
  });

  it('refuses removing the dual-measure slash as formatting-only', () => {
    const line = '1 cup/4 ounces shredded cheddar cheese';
    // The slash is a secondary-mass relationship, not decoration: the existing
    // canonical parser derives 4 oz (about 113.4 g) and strips the mass from
    // the food query only while the slash is present.
    const dual = parseIngredient(line);
    expect(dual.ok).toBe(true);
    if (!dual.ok) return;
    expect(dual.parsed.grams).toBeCloseTo(113.398, 2);
    expect(dual.parsed.query).toBe('shredded cheddar cheese');

    const collapsed = parseIngredient('1 cup 4 ounces shredded cheddar cheese');
    expect(collapsed.ok).toBe(true);
    if (!collapsed.ok) return;
    expect(collapsed.parsed.grams).toBeUndefined();
    expect(collapsed.parsed.query).toContain('4 ounces');

    const result = applyShisoIngredientEdits(recipeFor([line]), [{
      line_ref: firstRef([line]),
      new_text: '1 cup 4 ounces shredded cheddar cheese',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('punctuation');
  });

  it('refuses removing an authored range separator as formatting-only', () => {
    const lines = ['1/4-1/2 tsp chili flakes'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1/4 1/2 tsp chili flakes',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('punctuation');
  });

  it('refuses a formatting rewrite that rebinds a wikilink', () => {
    const lines = ['1 cup [[Olive Oil]]'];
    const result = applyShisoIngredientEdits(recipeFor(lines), [{
      line_ref: firstRef(lines),
      new_text: '1 cup [[Avocado Oil]]',
    }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.applied).toHaveLength(0);
    expect(result.refused[0]?.reason).toBe('semantic_information_loss');
    expect(result.refused[0]?.message).toContain('wikilink');
  });

describe('ACI-01-F2 — closed tool contracts', () => {
  it('exposes portion_index and instruction paging in the provider schema', () => {
    const properties = (SHISO_DECISION_SCHEMA as {
      properties: { args: { properties: Record<string, unknown> } };
    }).properties.args.properties;
    expect(properties['portion_index']).toEqual({ type: 'integer' });
    expect(properties['instruction_offset']).toEqual({ type: 'integer' });
    expect(properties['instruction_limit']).toEqual({ type: 'integer' });
    const edits = properties['edits'] as { items: { properties: Record<string, unknown> } };
    expect(edits.items.properties['new_text']).toBeDefined();
  });

  it('parses direct-mass selection without a portion and keeps an empty correction subset empty', () => {
    const direct = parseShisoDecision({
      kind: 'tool_request',
      tool: 'select_usda_nutrition_source',
      args: { tool: 'select_usda_nutrition_source', line_ref: 'ing:0:abc', fdc_id: 2708357 },
    });
    expect(direct).toMatchObject({
      kind: 'tool_request',
      tool: 'select_usda_nutrition_source',
      args: { tool: 'select_usda_nutrition_source', line_ref: 'ing:0:abc', fdc_id: 2708357 },
    });
    expect((direct as { args: Record<string, unknown> }).args['portion_index']).toBeUndefined();

    const emptyCorrections = parseShisoDecision({
      kind: 'tool_request',
      tool: 'apply_nutrition_corrections',
      args: { tool: 'apply_nutrition_corrections', line_refs: [] },
    });
    expect(emptyCorrections).toMatchObject({
      kind: 'tool_request',
      tool: 'apply_nutrition_corrections',
      args: { tool: 'apply_nutrition_corrections', line_refs: [] },
    });
  });

  it('parses scale_recipe with bounded absolute overrides and instruction edits', () => {
    const parsed = parseShisoDecision({
      kind: 'tool_request',
      tool: 'scale_recipe',
      args: {
        tool: 'scale_recipe',
        target_servings: 6,
        adjustments: [{ line_ref: 'ing:3:abc', new_amount: 2, new_unit: 'tsp' }],
        instruction_edits: [{ step_index: 1, new_text: 'Simmer for 25 minutes.' }],
      },
    });
    expect(parsed).toMatchObject({
      kind: 'tool_request',
      tool: 'scale_recipe',
      args: {
        tool: 'scale_recipe',
        target_servings: 6,
        adjustments: [{ line_ref: 'ing:3:abc', new_amount: 2, new_unit: 'tsp' }],
        instruction_edits: [{ step_index: 1, new_text: 'Simmer for 25 minutes.' }],
      },
    });
    expect(parseShisoDecision({ kind: 'tool_request', tool: 'scale_recipe', args: { tool: 'scale_recipe', target_servings: 0 } })).toMatchObject({
      kind: 'tool_request',
      tool: 'scale_recipe',
      args: { tool: 'scale_recipe', target_servings: 0 },
    });
    // A malformed or unknown override must not be silently omitted and then
    // turned into proportional scaling of the line the user wanted to protect.
    for (const badArgs of [
      { tool: 'scale_recipe', target_servings: 6, adjustments: [{ line_ref: 'ing:3:abc', new_amount: '2' }] },
      { tool: 'scale_recipe', target_servings: 6, adjustments: [{ line_ref: 'ing:3:abc', new_amount: 2, surprise: true }] },
      { tool: 'scale_recipe', target_servings: 6, instruction_edits: [{ step_index: 1, new_text: 'x', surprise: true }] },
      { tool: 'scale_recipe', target_servings: 6, surprise: true },
    ]) {
      expect(parseShisoDecision({ kind: 'tool_request', tool: 'scale_recipe', args: badArgs })).toMatchObject({
        kind: 'tool_request',
        tool: 'scale_recipe',
        args: { tool: 'scale_recipe', target_servings: 0 },
      });
    }
  });

  it('preserves a bounded failure message and modern failure code on the wire', () => {
    const parsed = readShisoTurnRequest({
      turn_version: 'shiso_turn_request_v1',
      user_message: 'continue',
      observation: {
        ok: false,
        tool: 'select_usda_nutrition_source',
        code: 'invalid_selection',
        message: 'That USDA portion does not match the authored measurement kind.',
      },
    });
    expect(parsed).not.toBeNull();
    const observation = parsed?.observation as { ok: false; code: string; message: string };
    expect(observation.code).toBe('invalid_selection');
    expect(observation.message).toContain('authored measurement kind');
  });
});
});

describe('ACI-01-F2 — measurement compatibility and targeted correction preservation', () => {
  it('does not resolve 2 tsp lime juice through a count/yield portion', () => {
    const line = '2 tsp lime juice';
    const recipe = recipeFor([line]);
    const adapted = adaptRecipe(recipe);
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    const ref = adapted.recipe.adapted[0]!.line_ref;
    const analysis = analyzeRecipe(session, adapted.recipe.adapted, 4);
    const evidence = analysis.preview?.ingredients.find((entry) => entry.line_ref === ref);
    // The correct volume projection is roughly 10 g (2 tsp of a 30.8 g/fl oz
    // juice), never 88 g from two 44 g yield portions.
    expect(evidence?.mass_source).not.toBe('count_portion');
    if (evidence?.resolved_grams !== undefined) {
      expect(evidence.resolved_grams).toBeGreaterThan(8);
      expect(evidence.resolved_grams).toBeLessThan(12);
    }
    // The canonical count review itself must now be inapplicable for a volume
    // line, even when the selected record exposes a count/yield portion.
    const countReview = session.reviewCountPortions(adapted.recipe.adapted[0]!.ingredient, 168156);
    expect(countReview.ok !== true || countReview.review.applicable !== true).toBe(true);
  });

  it('preserves an unaffected explicit selection through a one-line correction', () => {
    const recipe = recipeFor([
      '2 tsp ground cumin',
      '1 medium onion, diced',
      '2 tsp lime juice',
    ]);
    const adapted = adaptRecipe(recipe);
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    const cuminRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    expect(controller.analyze().ok).toBe(true);

    // Resolve the ambiguous cumin line explicitly through the real review path.
    const search = session.searchFoods('cumin', 20);
    expect(search.ok).toBe(true);
    if (!search.ok) return;
    let selectedFdc: number | null = null;
    let selectedPortion: number | null = null;
    for (const result of search.results) {
      const portions = session.reviewPortions(result.fdc_id);
      if (!portions.ok) continue;
      const volume = portions.review.candidates.find((candidate) =>
        candidate.kind === 'volume'
        && candidate.effective_amount !== null
        && candidate.effective_amount > 0
        && candidate.gram_weight > 0
      );
      if (volume === undefined) continue;
      selectedFdc = result.fdc_id;
      selectedPortion = volume.index;
      break;
    }
    expect(selectedFdc).not.toBeNull();
    expect(selectedPortion).not.toBeNull();
    if (selectedFdc === null || selectedPortion === null) return;
    const selected = controller.selectUsdaNutritionSource({
      lineRef: cuminRef,
      fdcId: selectedFdc,
      portionIndex: selectedPortion,
    });
    expect(selected.ok).toBe(true);
    const selectedState = controller.getState();
    expect(selectedState.matches[cuminRef]?.automatic).not.toBe(true);
    expect(selectedState.portions[cuminRef]).toBeDefined();

    // Correct a DIFFERENT line. Cumin's content-derived ref is unchanged, so
    // its explicit selection must survive the targeted correction.
    const corrected = {
      ...recipe,
      ingredients: recipe.ingredients.map((ingredient, index) =>
        index === 1 ? { original: '1 large onion, diced' } : ingredient
      ),
    } as ObsidianRecipe;
    const correctedController = createShisoNutritionReviewController(corrected, session, {
      state: selectedState,
    });
    expect(correctedController).not.toBeNull();
    if (correctedController === null) return;
    const preservedState = correctedController.getState();
    expect(preservedState.matches[cuminRef]).toEqual(selectedState.matches[cuminRef]);
    expect(preservedState.portions[cuminRef]).toEqual(selectedState.portions[cuminRef]);
    const preservedRow = correctedController.getSnapshot().rows.find((row) => row.line_ref === cuminRef);
    expect(preservedRow?.resolved_grams).toBeGreaterThan(0);

    // Control: a fresh controller without the seed loses the explicit decision.
    const fresh = createShisoNutritionReviewController(corrected, session);
    expect(fresh).not.toBeNull();
    if (fresh === null) return;
    expect(fresh.getState().matches[cuminRef]?.automatic).not.toBe(false);
    const freshRow = fresh.getSnapshot().rows.find((row) => row.line_ref === cuminRef);
    expect(freshRow?.resolved_grams).toBeUndefined();
  }, 30000);
});

describe('ACI-01-F2 — lime-juice targeted correction path', () => {
  it('resolves 2 tsp lime juice with an authenticated fluid-ounce portion, not a yield count', () => {
    const line = '2 tsp lime juice';
    const recipe = recipeFor([line]);
    const adapted = adaptRecipe(recipe);
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    const ref = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    expect(controller.analyze().ok).toBe(true);

    // FDC 168156 exposes 1 fl oz = 30.8 g and 1 cup = 242 g. 2 tsp is 1/3 fl oz.
    const selected = controller.selectUsdaNutritionSource({
      lineRef: ref,
      fdcId: 168156,
      portionIndex: 1,
    });
    expect(selected.ok).toBe(true);
    const row = controller.getSnapshot().rows.find((entry) => entry.line_ref === ref);
    expect(row?.mass_source).toBe('source_portion');
    expect(row?.resolved_grams).toBeCloseTo(10.27, 1);
  });
});

describe('ACI-01-F2 — targeted correction preserves accepted AI nutrition', () => {
  it('keeps an unaffected line-level AI contribution through a one-line correction', () => {
    const recipe = recipeFor([
      '2 tsp ground cumin',
      '1 medium onion, diced',
      '2 tsp lime juice',
    ]);
    const adapted = adaptRecipe(recipe);
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    const cuminRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    expect(controller.analyze().ok).toBe(true);

    const contribution: AiNutrientContribution = {
      line_ref: cuminRef,
      ingredient: 'ground cumin',
      quantity_basis: '2 tsp',
      disposition: 'edible',
      exclusion_role: 'none',
      exclusion_assumption: '',
      classification: 'ai_estimate',
      nutrients: { calories: { amount: 16, unit: 'kcal' } },
      unknown_nutrients: [],
      assumptions: ['test contribution'],
      confidence: 'medium',
      sources: [],
    };
    expect(controller.acceptAiNutrition([contribution])).toBe(true);
    const before = controller.getState();
    expect(before.aiNutrition?.contributions.some((entry) => entry.line_ref === cuminRef)).toBe(true);

    const corrected = {
      ...recipe,
      ingredients: recipe.ingredients.map((ingredient, index) =>
        index === 1 ? { original: '1 large onion, diced' } : ingredient
      ),
    } as ObsidianRecipe;
    const preserved = createShisoNutritionReviewController(corrected, session, { state: before });
    expect(preserved).not.toBeNull();
    if (preserved === null) return;
    expect(preserved.getState().aiNutrition?.contributions.some((entry) => entry.line_ref === cuminRef)).toBe(true);

    const fresh = createShisoNutritionReviewController(corrected, session);
    expect(fresh).not.toBeNull();
    if (fresh === null) return;
    expect(fresh.getState().aiNutrition).toBeUndefined();
  }, 30000);
});
