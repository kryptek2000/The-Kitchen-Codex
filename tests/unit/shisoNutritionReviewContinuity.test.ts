/**
 * ACI-01-F2 — authoritative working-review continuity.
 *
 * The mounted review's compatible user-entered mass survives re-analysis and a
 * targeted correction on its own authority, even when the food identity was
 * selected automatically and no manual match exists.
 */
import { describe, expect, it } from 'vitest';

import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import {
  adaptRecipe,
  buildPortionChoice,
  buildUserMassChoice,
  phase4Reducer,
  type Phase4State,
} from '../../src/core/nutritionV2/phase4';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import type { ObsidianRecipe } from '../../src/types';

function fixtureRecipe(lines: readonly string[]): ObsidianRecipe {
  return {
    id: 'continuity',
    fileName: 'continuity.md',
    filePath: 'continuity.md',
    rawMarkdown: '',
    title: 'Continuity Fixture',
    tags: [],
    category: '',
    cuisine: '',
    difficulty: '',
    rating: 0,
    servings: 4,
    ingredients: lines.map((original) => ({ original })) as never,
    instructions: [],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

describe('SHISO nutrition review continuity', () => {
  it('preserves an automatically matched line’s compatible user mass after a different line is corrected', () => {
    const { manifest, records } = buildMatchingBundle([
      { fdcId: 9101, dataType: 'foundation', description: 'Chicken, rotisserie', portions: [{ amount: 1, measure: 'cup', gram_weight: 135, sequence: 1 }] },
      { fdcId: 9102, dataType: 'foundation', description: 'Onion, raw', portions: [{ amount: 1, measure: 'cup', gram_weight: 160, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const session = created.session;
    const recipe = fixtureRecipe([
      '2 cups shredded rotisserie chicken',
      '1 medium onion, diced',
    ]);
    const adapted = adaptRecipe(recipe);
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    const chickenRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    expect(controller.analyze().ok).toBe(true);

    const state = controller.getState();
    const match = state.matches[chickenRef];
    const row = state.rows.find((entry) => entry.line_ref === chickenRef);
    expect(match).toBeDefined();
    expect(row?.review).toBeDefined();
    expect(match?.automatic).toBe(true);

    const exact = session.searchFoods(String(match!.fdc_id), 5);
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    const hit = exact.results.find((entry) => entry.fdc_id === match!.fdc_id && entry.exact_fdc_id);
    expect(hit).toBeDefined();
    if (hit === undefined) return;
    const selection = {
      kind: 'manual' as const,
      fdc_id: match!.fdc_id,
      record_digest: hit.record_digest,
      catalog_digest: session.metadata().catalog_digest,
      line_ref: chickenRef,
      review_digest: match!.review_digest,
    };
    const mass = buildUserMassChoice(session, {
      lineRef: chickenRef,
      ingredient: adapted.recipe.adapted[0]!.ingredient,
      review: row?.review,
      selection,
      fdcId: match!.fdc_id,
      quantity: 19,
      unit: 'g',
    });
    expect(mass.ok).toBe(true);
    if (!mass.ok) return;
    const withMass = phase4Reducer(state, {
      type: 'select_user_mass',
      lineRef: chickenRef,
      choice: mass.choice,
    });
    expect(withMass.userMasses[chickenRef]).toBeDefined();

    const corrected = {
      ...recipe,
      ingredients: (recipe.ingredients as ReadonlyArray<unknown>).map((ingredient, index) =>
        index === 1 ? { original: '1 large onion, diced' } : ingredient
      ),
    } as unknown as ObsidianRecipe;
    const seeded = createShisoNutritionReviewController(corrected, session, {
      state: withMass as Phase4State,
    });
    expect(seeded).not.toBeNull();
    if (seeded === null) return;
    const preservedMass = seeded.getState().userMasses[chickenRef];
    expect(preservedMass?.quantity).toBe(19);
    expect(preservedMass?.unit).toBe('g');
    expect(preservedMass?.fdc_id).toBe(9101);
    expect(seeded.getState().matches[chickenRef]?.automatic).toBe(true);
    const rowAfter = seeded.getSnapshot().rows.find((entry) => entry.line_ref === chickenRef);
    expect(rowAfter?.resolved_grams).toBe(19);
    const evidence = seeded.getState().preview?.ingredients.find((entry) => entry.line_ref === chickenRef);
    expect(evidence?.match_status).toBe('auto_confirmed');

    const fresh = createShisoNutritionReviewController(corrected, session);
    expect(fresh).not.toBeNull();
    if (fresh === null) return;
    expect(fresh.getState().userMasses[chickenRef]).toBeUndefined();
  });
});


describe('SHISO nutrition review continuity — independent portion authority', () => {
  it('preserves an explicit portion when the food identity remains automatic', () => {
    const { manifest, records } = buildMatchingBundle([
      { fdcId: 9401, dataType: 'foundation', description: 'Chicken, rotisserie', portions: [
        { amount: 1, measure: 'cup', gram_weight: 135, sequence: 1 },
        { amount: 1, measure: 'cup', gram_weight: 160, sequence: 2 },
      ] },
      { fdcId: 9402, dataType: 'foundation', description: 'Onion, raw', portions: [{ amount: 1, measure: 'cup', gram_weight: 160, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const session = created.session;
    const base = fixtureRecipe([
      '2 cups shredded rotisserie chicken',
      '1 medium onion, diced',
    ]);
    const recipe = {
      ...base,
      ingredients: [
        { original: '2 cups shredded rotisserie chicken', amount: 2, unit: 'cups', name: 'shredded rotisserie chicken' },
        { original: '1 medium onion, diced' },
      ],
    } as unknown as ObsidianRecipe;
    const adapted = adaptRecipe(recipe);
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;
    const chickenRef = adapted.recipe.adapted[0]!.line_ref;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    expect(controller.analyze().ok).toBe(true);
    const state = controller.getState();
    const match = state.matches[chickenRef];
    const row = state.rows.find((entry) => entry.line_ref === chickenRef);
    expect(match?.automatic).toBe(true);
    expect(row).toBeDefined();
    const portion = buildPortionChoice(session, {
      lineRef: chickenRef,
      ingredient: adapted.recipe.adapted[0]!.ingredient,
      ...(row?.outcome === 'review_required' ? { review: row.review } : {}),
      ...(row?.outcome === 'review_required' ? { selection: { kind: 'candidate', fdc_id: match!.fdc_id, review_digest: match!.review_digest } } : {}),
      ...(row?.outcome === 'review_required' ? { automaticSelection: true } : {}),
      fdcId: match!.fdc_id!,
      portionIndex: 1,
    });
    expect(portion.ok).toBe(true);
    if (!portion.ok) return;
    const withPortion = phase4Reducer(state, {
      type: 'select_portion',
      lineRef: chickenRef,
      choice: Object.freeze({ ...portion.choice, automatic: false }),
    });
    expect(withPortion.matches[chickenRef]?.automatic).toBe(true);
    expect(withPortion.portions[chickenRef]?.portion_index).toBe(1);

    const corrected = {
      ...recipe,
      ingredients: (recipe.ingredients as ReadonlyArray<unknown>).map((ingredient, index) =>
        index === 1 ? { original: '1 large onion, diced' } : ingredient
      ),
    } as unknown as ObsidianRecipe;
    const seeded = createShisoNutritionReviewController(corrected, session, { state: withPortion });
    expect(seeded).not.toBeNull();
    if (seeded === null) return;
    expect(seeded.getState().matches[chickenRef]?.automatic).toBe(true);
    expect(seeded.getState().portions[chickenRef]?.portion_index).toBe(1);
    const rowAfter = seeded.getSnapshot().rows.find((entry) => entry.line_ref === chickenRef);
    expect(rowAfter?.resolved_grams).toBe(320);
  });
});
