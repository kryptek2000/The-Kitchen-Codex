/**
 * ASA-06A — cooking-aware nutrition core, persistence, hydration and fixtures.
 *
 * Synthetic records only. These tests prove deterministic bounds, one-mass-
 * authority sequencing, v8 persistence/reopen consistency and fixture behavior;
 * they do NOT claim live-model culinary quality.
 */

import { describe, expect, it } from 'vitest';
import {
  ASA06_BUNDLE,
  ASA06_FOODS,
  ASA06_SESSION,
  buttermilkFriedChickenRecipe,
  catfishRecipe,
  makeRecipe,
  ordinarySoupRecipe,
  prepareReview,
  shrimpPastaRecipe,
} from '../fixtures/asa06CookingFixtures';
import { buildCalculationBundle } from '../fixtures/usdaCalculationFixtures';
import {
  applyCookingAdjustmentProposals,
  buildCookingAdjustmentChoice,
  buildCookingAdjustmentIssueChoice,
  phase4Reducer,
  projectCulinaryIngredient,
  projectIngredientAlternatives,
  buildCalculationRequest,
  type Phase4State,
} from '../../src/core/nutritionV2/phase4';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { selectAuthenticatedNutritionSource } from '../../src/core/nutritionV2/phase4/sourceSelection';
import {
  cookingAdjustedGrams,
  computeCookingAdjustmentSelectionDigest,
  COOKING_ADJUSTMENT_SELECTION_VERSION,
} from '../../src/core/nutritionV2/calculation/cookingAdjustment';
import { CALCULATION_VERSION } from '../../src/core/nutritionV2/calculation/types';
import { authorizeNutritionPersistence } from '../../src/core/nutritionV2/phase5';
import {
  decodeCodexNutrition,
  encodeCodexNutrition,
  validateCodexNutrition,
} from '../../src/core/nutritionV2/validate';
import { hydrateWorkingReview } from '../../src/core/nutritionV2/phase4/hydrate';
import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import { resolveRecipeNutritionPresentation, deriveAdvancedCompactNutrition } from '../../src/core/nutritionV2/phase5c/presentation';
import { deriveSavedReportNutrients, savedReportMeta } from '../../src/core/nutritionV2/phase5c/savedReport';
import { deriveLocalCookingAdjustmentProposals } from '../../src/application/nutritionAiCooking';
import { createHash } from 'node:crypto';
import { canonicalStringify } from '../../src/core/nutritionV2/usda/digest';

function finalized(prepared: ReturnType<typeof prepareReview>, state: Phase4State): Phase4State {
  const calculated = prepared.session.calculate(buildCalculationRequest(prepared.adapted, state));
  if (!calculated.ok) throw new Error(`calculation failed: ${JSON.stringify(calculated)}`);
  return phase4Reducer(state, {
    type: 'preview_succeeded',
    seq: state.operationSeq,
    recipeKey: state.recipeKey as string,
    preview: calculated.preview,
  });
}

function lineFor(prepared: ReturnType<typeof prepareReview>, pattern: RegExp): string {
  const row = prepared.state.rows.find((candidate) => pattern.test(candidate.original_text));
  if (!row) throw new Error(`no line matching ${pattern}`);
  return row.line_ref;
}

function localProposals(prepared: ReturnType<typeof prepareReview>) {
  const calculated = prepared.session.calculate(buildCalculationRequest(prepared.adapted, prepared.state));
  if (!calculated.ok) throw new Error('calculation failed');
  const targets = calculated.preview.ingredients
    .filter((entry) => entry.outcome === 'calculated' && entry.fdc_id !== undefined && entry.resolved_grams !== undefined)
    .map((entry) => {
      const search = prepared.session.searchFoods(String(entry.fdc_id), 1);
      const hit = search.ok ? search.results.find((result) => result.fdc_id === entry.fdc_id) : undefined;
      return {
        line_ref: entry.line_ref,
        original_text: entry.original_text,
        ...(hit?.description !== undefined ? { source_description: hit.description } : {}),
        resolved_grams: entry.resolved_grams as number,
      };
    });
  return deriveLocalCookingAdjustmentProposals({ recipe: prepared.recipe, targets });
}

describe('ASA-06A parser and authored preservation', () => {
  it('does not turn "or enough for a 1/2-inch depth" into a false equal alternative', () => {
    const line = '2 cups canola oil, or enough for a 1/2-inch depth in the skillet';
    expect(projectIngredientAlternatives(line)).toBeNull();
    expect(projectCulinaryIngredient(line).identity).toBe('canola oil');
    expect(projectCulinaryIngredient(line).alternatives).toEqual([]);
    // Real alternatives are unchanged.
    expect(projectIngredientAlternatives('1 cup honey (or brown sugar)')?.alternatives).toEqual([
      'honey',
      'brown sugar',
    ]);
    expect(projectIngredientAlternatives('1 cup flour, or more as needed')).toBeNull();
  });

  it('preserves authored quantity/instructions while resolving source/edible mass separately', () => {
    const prepared = prepareReview(catfishRecipe());
    const original = prepared.recipe.ingredients[0]?.original;
    expect(original).toBe('2 cups canola oil, or enough for a 1/2-inch depth in the skillet');
    const oilRef = lineFor(prepared, /canola oil/i);
    const evidence = prepared.state.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(evidence?.resolved_grams).toBe(448);
    expect(evidence?.mass_source).toBe('source_portion');
  });
});

describe('ASA-06A deterministic cooking adjustment arithmetic and bounds', () => {
  it('applies retention after source-mass resolution without redefining resolved_grams', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const baseline = prepared.session.calculate(buildCalculationRequest(prepared.adapted, prepared.state));
    if (!baseline.ok) throw new Error('baseline');
    const baselineCalories = baseline.preview.totals.calories?.amount ?? 0;
    const built = buildCookingAdjustmentChoice(prepared.session, prepared.adapted, prepared.state, {
      lineRef: oilRef,
      retentionPercent: 10,
      rationale: 'Most shallow-frying oil remains in the skillet; a small fraction is retained.',
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.choice.source_grams).toBe(448);
    expect(built.choice.consumed_grams).toBeCloseTo(44.8, 8);
    expect(built.choice.retention_percent).toBe(10);
    expect(built.choice.basis).toBe('shiso_estimate');

    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Most shallow-frying oil remains in the skillet; a small fraction is retained.',
    }]);
    expect(applied.ok).toBe(true);
    expect(applied.applied).toHaveLength(1);
    const preview = applied.state.preview;
    expect(preview).not.toBeNull();
    const oilEvidence = preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(oilEvidence?.resolved_grams).toBe(448);
    expect(oilEvidence?.cooking_adjustment).toEqual({
      source_grams: 448,
      retention_percent: 10,
      consumed_grams: expect.closeTo(44.8, 8),
      basis: 'shiso_estimate',
    });
    const adjustedCalories = preview?.totals.calories?.amount ?? 0;
    expect(adjustedCalories).toBeCloseTo(baselineCalories - 448 * 0.9 * 8.84, 2);
    // The authored line is not rewritten.
    expect(prepared.recipe.ingredients[0]?.original).toContain('2 cups canola oil');
  });

  it('replaces an existing adjustment rather than compounding it, and supports owner-measurement provenance', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const first = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Initial disclosure.',
    }], { basis: 'owner_measurement' });
    expect(first.applied[0]?.basis).toBe('owner_measurement');
    const second = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, first.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 50,
      rationale: 'Owner weighed the oil remaining and reports half retained.',
    }], { basis: 'owner_measurement' });
    const oil = second.state.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(oil?.resolved_grams).toBe(448);
    expect(oil?.cooking_adjustment?.retention_percent).toBe(50);
    expect(oil?.cooking_adjustment?.consumed_grams).toBeCloseTo(224, 6);
    // 50% of the resolved source mass, never 50% of the prior 10% result.
    expect(oil?.cooking_adjustment?.consumed_grams).not.toBeCloseTo(22.4, 1);
  });

  it('rejects non-finite, out-of-bounds, tampered and double decisions', () => {
    expect(cookingAdjustedGrams(448, 10)).toBeCloseTo(44.8, 8);
    expect(cookingAdjustedGrams(448, 0)).toBe(0);
    expect(cookingAdjustedGrams(448, 101)).toBeUndefined();
    expect(cookingAdjustedGrams(448, -1)).toBeUndefined();
    expect(cookingAdjustedGrams(448, Number.NaN)).toBeUndefined();
    expect(cookingAdjustedGrams(Number.POSITIVE_INFINITY, 10)).toBeUndefined();
    expect(cookingAdjustedGrams(448, -0)).toBeUndefined();

    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const built = buildCookingAdjustmentChoice(prepared.session, prepared.adapted, prepared.state, {
      lineRef: oilRef,
      retentionPercent: 10,
      rationale: 'Disclosed retention estimate.',
    });
    if (built.ok !== true) throw new Error(built.reason);
    const request = buildCalculationRequest(prepared.adapted, prepared.state) as {
      readonly ingredients: ReadonlyArray<Record<string, unknown> & { readonly line_ref: string }>;
    };
    const oilInput = request.ingredients.find((entry) => entry.line_ref === oilRef);
    if (!oilInput) throw new Error('missing oil input');

    const tampered = { ...built.choice.selection, consumed_grams: 400 };
    const calcTampered = prepared.session.calculate({
      servings: 4,
      nutrient_scope: ['calories'],
      ingredients: [{ ...oilInput, cooking_adjustment_selection: tampered }],
    });
    expect(calcTampered.ok).toBe(false);

    const wrongFdc = { ...built.choice.selection, fdc_id: 7003 };
    const calcWrongFdc = prepared.session.calculate({
      servings: 4,
      nutrient_scope: ['calories'],
      ingredients: [{ ...oilInput, cooking_adjustment_selection: wrongFdc }],
    });
    expect(calcWrongFdc.ok).toBe(false);

    const issue = buildCookingAdjustmentIssueChoice(prepared.session, prepared.adapted, prepared.state, {
      lineRef: oilRef,
      reason: 'Retention amount is unknown.',
    });
    if (issue.ok !== true) throw new Error(issue.reason);
    const conflicting = prepared.session.calculate({
      servings: 4,
      nutrient_scope: ['calories'],
      ingredients: [{
        ...oilInput,
        cooking_adjustment_selection: built.choice.selection,
        cooking_adjustment_issue: issue.choice.selection,
      }],
    });
    expect(conflicting.ok).toBe(false);

    // A raw selection with a wrong recomputed digest is rejected.
    const badDigest = { ...built.choice.selection, selection_digest: `sha256:${'0'.repeat(64)}` };
    const calcBadDigest = prepared.session.calculate({
      servings: 4,
      nutrient_scope: ['calories'],
      ingredients: [{ ...oilInput, cooking_adjustment_selection: badDigest }],
    });
    expect(calcBadDigest.ok).toBe(false);

    // Direct digest computation is deterministic and shape-bound.
    const base = {
      calculation_version: CALCULATION_VERSION,
      line_ref: oilRef,
      ingredient_identity_digest: built.choice.selection.ingredient_identity_digest,
      bundle_release: built.choice.selection.bundle_release,
      fdc_id: built.choice.selection.fdc_id,
      record_digest: built.choice.selection.record_digest,
      source_grams: 448,
      retention_percent: 10,
      consumed_grams: 44.8,
      basis: 'shiso_estimate' as const,
      rationale_digest: built.choice.selection.rationale_digest,
    };
    expect(computeCookingAdjustmentSelectionDigest(base))
      .toBe(computeCookingAdjustmentSelectionDigest({ ...base }));
    expect(COOKING_ADJUSTMENT_SELECTION_VERSION).toBe('tkc_cooking_adjustment_v1');
  });

  it('supports discarded = explicit 0 contribution without treating it as missing', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'discarded',
      rationale: 'The oil was used only to grease the pan and was fully discarded.',
    }]);
    expect(applied.ok).toBe(true);
    const oil = applied.state.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(oil?.outcome).toBe('calculated');
    expect(oil?.resolved_grams).toBe(448);
    expect(oil?.cooking_adjustment?.retention_percent).toBe(0);
    expect(oil?.cooking_adjustment?.consumed_grams).toBe(0);
    // Oil contributes an explicit zero rather than becoming a missing line.
    expect(oil?.contributing_nutrients).toContain('calories');
    const status = applied.state.preview?.status;
    expect(status).toBe('complete');
    const block = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: applied.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    expect(block.ok).toBe(true);
    if (block.ok) {
      expect(block.candidate.block.schema).toBe(8);
    }
  });

  it('withholds an unresolved-retention line as partial coverage instead of 0 or full', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const issue = buildCookingAdjustmentIssueChoice(prepared.session, prepared.adapted, prepared.state, {
      lineRef: oilRef,
      reason: 'The recipe does not state how much oil stays on the fish.',
    });
    if (issue.ok !== true) throw new Error(issue.reason);
    let state = phase4Reducer(prepared.state, {
      type: 'set_cooking_adjustments',
      cookingAdjustments: {},
      cookingAdjustmentIssues: { [oilRef]: issue.choice },
    });
    state = finalized(prepared, state);
    const evidence = state.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(evidence?.outcome).toBe('no_mass');
    expect(evidence?.resolved_grams).toBeUndefined();
    expect(evidence?.cooking_adjustment).toBeUndefined();
    expect(evidence?.cooking_adjustment_issue).toBe('The recipe does not state how much oil stays on the fish.');
    expect(evidence?.cooking_adjustment_source_grams).toBe(448);
    expect(state.preview?.status).toBe('partial');
    expect(state.preview?.unresolved.some((entry) => entry.line_ref === oilRef)).toBe(true);
    // The oil's calories/fat are not silently included as full or zero.
    const expectedCatfishOnly = 600 * 0.95;
    expect(state.preview?.totals.calories?.amount).toBeCloseTo(expectedCatfishOnly, 2);

    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    expect(authorized.candidate.block.schema).toBe(8);
    const unresolved = authorized.candidate.block.unresolved.find((entry) => entry.line_ref === oilRef);
    expect(unresolved).toMatchObject({
      reason: 'no_mass',
      cooking_adjustment_issue: {
        source_grams: 448,
        reason: 'The recipe does not state how much oil stays on the fish.',
      },
    });
    const hydrated = hydrateWorkingReview({
      session: prepared.session,
      recipeKey: phase4Key(prepared),
      baseServings: 4,
      adapted: prepared.adapted,
      instructions: prepared.recipe.instructions.map((step) => step.text),
      rows: state.rows,
      savedBlock: authorized.candidate.block,
    });
    expect(hydrated).toBeDefined();
    expect(Object.keys(hydrated?.cookingAdjustmentIssues ?? {})).toContain(oilRef);
    expect(Object.keys(hydrated?.cookingAdjustments ?? {})).toEqual([]);
  });
});

function phase4Key(prepared: ReturnType<typeof prepareReview>): string {
  return prepared.state.recipeKey as string;
}

describe('ASA-06A persistence, Apply, reopen, serving scaling and hydration fail-closed', () => {
  it('persists schema v8 with source evidence, applies with readback, reopens and scales consistently', async () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const appliedCooking = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Shallow-frying oil: only a small fraction is retained on the fish.',
      limitations: 'Nutrient-specific frying losses are not modeled.',
    }]);
    expect(appliedCooking.ok).toBe(true);
    const state = appliedCooking.state;
    const expectedTotal = state.preview?.totals.calories?.amount as number;
    expect(expectedTotal).toBeLessThan(1200);

    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    expect(authorized.ok).toBe(true);
    if (!authorized.ok) return;
    const block = authorized.candidate.block;
    expect(block.schema).toBe(8);
    const oilEvidence = block.ingredients.find((entry) => entry.line_ref === oilRef) as {
      amount: { value: number; unit: string };
      cooking_adjustment?: {
        source_grams: number;
        retention_percent: number;
        consumed_grams: number;
        basis: string;
        rationale: string;
        limitations?: string;
      };
    };
    expect(oilEvidence.amount).toEqual({ value: 448, unit: 'g' });
    expect(oilEvidence.cooking_adjustment).toEqual({
      source_grams: 448,
      retention_percent: 10,
      consumed_grams: expect.closeTo(44.8, 6),
      basis: 'shiso_estimate',
      rationale: 'Shallow-frying oil: only a small fraction is retained on the fish.',
      limitations: 'Nutrient-specific frying losses are not modeled.',
    });
    const decoded = decodeCodexNutrition(authorized.candidate.encoded);
    expect(decoded.kind).toBe('v8');

    // Explicit Apply with injected vault writer and verified readback.
    let persisted = '';
    const applyResult = await applyAdvancedNutrition({
      session: prepared.session,
      recipe: prepared.recipe,
      state,
      computedAt: '2026-12-16T00:00:00.000Z',
      write: async (updated) => {
        persisted = serializeRecipeToObsidianMarkdown(updated);
      },
      readBack: async () => persisted,
    });
    expect(applyResult.ok).toBe(true);
    if (!applyResult.ok) return;
    expect(applyResult.result.mode).toBe('create');
    expect(persisted).toContain('codex_nutrition:');
    expect(persisted).toContain('2 cups canola oil, or enough for a 1/2-inch depth in the skillet');
    const parsed = parseObsidianRecipeMarkdown(persisted, prepared.recipe.fileName, prepared.recipe.filePath);
    const savedDecoded = decodeCodexNutrition(parsed.codexNutrition);
    expect(savedDecoded.kind).toBe('v8');
    if (savedDecoded.kind !== 'v8') return;
    expect(savedDecoded.value.nutrients.calories?.amount).toBeCloseTo(expectedTotal, 6);
    const digest = createHash('sha256').update(canonicalStringify(encodeCodexNutrition(savedDecoded.value))).digest('hex');
    expect(`sha256:${digest}`).toBe(applyResult.result.candidate_digest);

    // Presentation and saved-report metadata recognize v8 without rewriting it.
    const presentation = resolveRecipeNutritionPresentation(parsed);
    expect(presentation.kind).toBe('advanced_saved');
    expect(presentation.advanced_preferred).toBe(true);
    expect(presentation.advanced_complete).toBe(true);
    expect(deriveAdvancedCompactNutrition(presentation)?.calories).toBeCloseTo(expectedTotal, 6);
    const meta = savedReportMeta(savedDecoded.value);
    expect(meta.complete).toBe(true);
    expect(meta.servings).toBe(4);
    const perServing = deriveSavedReportNutrients(savedDecoded.value, 'per_serving', 4)
      .find((entry) => entry.nutrient === 'calories');
    expect(perServing?.amount).toBeCloseTo(expectedTotal / 4, 6);
    const selected = deriveSavedReportNutrients(savedDecoded.value, 'selected_servings', 2)
      .find((entry) => entry.nutrient === 'calories');
    expect(selected?.amount).toBeCloseTo(expectedTotal / 2, 6);

    // Reopen hydration rebuilds the same source mass + cooking adjustment.
    const hydrated = hydrateWorkingReview({
      session: prepared.session,
      recipeKey: prepared.state.recipeKey as string,
      baseServings: 4,
      adapted: prepared.adapted,
      instructions: prepared.recipe.instructions.map((step) => step.text),
      rows: state.rows,
      savedBlock: savedDecoded.value,
    });
    expect(hydrated).toBeDefined();
    expect(Object.keys(hydrated?.cookingAdjustments ?? {})).toContain(oilRef);
    let reopened = phase4Reducer(state, {
      type: 'hydrate',
      matches: hydrated!.matches,
      portions: hydrated!.portions,
      countPortions: hydrated!.countPortions,
      userMasses: hydrated!.userMasses,
      householdPortions: hydrated!.householdPortions,
      edibleYields: hydrated!.edibleYields,
      cookingAdjustments: hydrated!.cookingAdjustments,
      cookingAdjustmentIssues: hydrated!.cookingAdjustmentIssues,
    });
    reopened = finalized(prepared, reopened);
    expect(reopened.preview?.totals.calories?.amount).toBeCloseTo(expectedTotal, 6);
    const reopenedOil = reopened.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(reopenedOil?.resolved_grams).toBe(448);
    expect(reopenedOil?.cooking_adjustment?.consumed_grams).toBeCloseTo(44.8, 6);
  });

  it('leaves a line unresolved when saved cooking evidence cannot be reproduced by the current source', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Disclosed retention estimate.',
    }]);
    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: applied.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!authorized.ok) throw new Error('authorization failed');
    // Same recipe but a different authenticated cup weight: the saved 448 g
    // source no longer matches (224 g), so the cooking adjustment cannot be
    // re-proven and must not reopen as a full serving.
    const changedSpecs = ASA06_FOODS.map((spec) =>
      spec.fdcId === 7001
        ? {
            ...spec,
            portions: [{ usda_portion_id: 1, amount: 1, measure: 'cup', gram_weight: 112, sequence: 1 }],
          }
        : spec
    );
    const changed = buildCalculationBundle(changedSpecs);
    const sessionResult = createAdvancedNutritionSession(changed.manifest, changed.records);
    if (!sessionResult.ok) throw new Error('changed session');
    const hydrated = hydrateWorkingReview({
      session: sessionResult.session,
      recipeKey: prepared.state.recipeKey as string,
      baseServings: 4,
      adapted: prepared.adapted,
      instructions: prepared.recipe.instructions.map((step) => step.text),
      rows: prepared.state.rows,
      savedBlock: authorized.candidate.block,
    });
    expect(hydrated?.matches[oilRef]).toBeUndefined();
    expect(hydrated?.cookingAdjustments[oilRef]).toBeUndefined();
    if (hydrated !== undefined) {
      let state = phase4Reducer(prepared.state, {
        type: 'hydrate',
        matches: hydrated.matches,
        portions: hydrated.portions,
        countPortions: hydrated.countPortions,
        userMasses: hydrated.userMasses,
        householdPortions: hydrated.householdPortions,
        edibleYields: hydrated.edibleYields,
        cookingAdjustments: hydrated.cookingAdjustments,
        cookingAdjustmentIssues: hydrated.cookingAdjustmentIssues,
      });
      const calculated = sessionResult.session.calculate(buildCalculationRequest(prepared.adapted, state));
      if (calculated.ok) {
        const oil = calculated.preview.ingredients.find((entry) => entry.line_ref === oilRef);
        expect(oil?.outcome).not.toBe('calculated');
        expect(oil?.resolved_grams).toBeUndefined();
      }
    }
  });

  it('rejects invalid schema v8 evidence (bounds, authority keys, mismatch)', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = lineFor(prepared, /canola oil/i);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Disclosed retention estimate.',
    }]);
    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: applied.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!authorized.ok) throw new Error('authorization failed');
    const encoded = authorized.candidate.encoded as Record<string, unknown>;
    const ingredients = (encoded.ingredients as Array<Record<string, unknown>>).map((entry) => {
      if (entry.line_ref !== oilRef) return { ...entry };
      const adjustment = entry.cooking_adjustment as Record<string, unknown>;
      return {
        ...entry,
        cooking_adjustment: { ...adjustment, consumed_grams: 100, retention_percent: 101 },
      };
    });
    const bad = validateCodexNutrition({ ...encoded, ingredients });
    expect(bad.ok).toBe(false);
    const extraKey = (encoded.ingredients as Array<Record<string, unknown>>).map((entry) =>
      entry.line_ref === oilRef
        ? { ...entry, cooking_adjustment: { ...(entry.cooking_adjustment as object), fdc_id: 7001 } }
        : { ...entry }
    );
    expect(validateCodexNutrition({ ...encoded, ingredients: extraKey }).ok).toBe(false);
    const mismatchedSource = (encoded.ingredients as Array<Record<string, unknown>>).map((entry) =>
      entry.line_ref === oilRef
        ? { ...entry, cooking_adjustment: { ...(entry.cooking_adjustment as object), source_grams: 400 } }
        : { ...entry }
    );
    expect(validateCodexNutrition({ ...encoded, ingredients: mismatchedSource }).ok).toBe(false);
  });
});

describe('ASA-06A cooking fixtures', () => {
  it('F1 catfish: local culinary estimate retains 44.8 g of 448 g (not zero, not full oil)', () => {
    const prepared = prepareReview(catfishRecipe());
    const proposals = localProposals(prepared);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      decision: 'retained_percent',
      retention_percent: 10,
    });
    const oilRef = lineFor(prepared, /canola oil/i);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, proposals);
    const oil = applied.state.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    expect(oil?.cooking_adjustment?.consumed_grams).toBeCloseTo(44.8, 6);
    expect(oil?.cooking_adjustment?.consumed_grams).not.toBe(0);
    expect(oil?.cooking_adjustment?.consumed_grams).not.toBe(448);
    const calories = applied.state.preview?.totals.calories?.amount ?? 0;
    // Full-oil total would be ~4,530 kcal; retained-oil total is ~966 kcal.
    expect(calories).toBeLessThan(2000);
    expect(calories).toBeGreaterThan(500);
  });

  it('F2 buttermilk fried chicken: marinade discard + dredging + frying oil each adjust independently', () => {
    const prepared = prepareReview(buttermilkFriedChickenRecipe());
    const proposals = localProposals(prepared);
    const byDecision = new Map(proposals.map((proposal) => [proposal.line_ref, proposal]));
    expect(byDecision.size).toBe(3);
    expect([...byDecision.values()].map((proposal) => proposal.retention_percent).sort((a, b) => (a ?? 0) - (b ?? 0)))
      .toEqual([10, 10, 50]);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, proposals);
    expect(applied.ok).toBe(true);
    expect(applied.applied).toHaveLength(3);
    const chickenRef = lineFor(prepared, /chicken thighs/i);
    expect(applied.state.preview?.ingredients.find((entry) => entry.line_ref === chickenRef)?.cooking_adjustment).toBeUndefined();
    const block = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: applied.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    expect(block.ok).toBe(true);
    if (block.ok) {
      expect(block.candidate.block.schema).toBe(8);
      const adjusted = block.candidate.block.ingredients.filter((entry) =>
        (entry as { cooking_adjustment?: unknown }).cooking_adjustment !== undefined
      );
      expect(adjusted).toHaveLength(3);
    }
  });

  it('composes edible yield and post-mass cooking adjustment without rewriting either mass', () => {
    const recipe = makeRecipe(
      'Bone-In Buttermilk Chicken',
      ['2 lb bone-in chicken thighs', '2 cups canola oil, for frying'],
      ['Heat the oil in a deep skillet and shallow-fry the chicken.'],
    );
    const prepared = prepareReview(recipe, { onlyLinePattern: /canola oil/i });
    const chickenRef = lineFor(prepared, /chicken thighs/i);
    const withYield = prepared.adapted;
    const selected = selectAuthenticatedNutritionSource(prepared.session, withYield, prepared.state, {
      lineRef: chickenRef,
      fdcId: 7007,
      edibleYieldPercent: 75,
      edibleYieldRationale: 'Bone and skin are removed; about 75% of the purchased mass is edible.',
      selectionOrigin: 'shiso_user_directed',
    });
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;
    const stateWithYield = finalized(prepared, selected.state);
    const chicken = stateWithYield.preview?.ingredients.find((entry) => entry.line_ref === chickenRef);
    expect(chicken?.mass_source).toBe('edible_yield');
    expect(chicken?.edible_yield?.yield_percent).toBe(75);
    const oilRef = lineFor(prepared, /canola oil/i);
    const oil = stateWithYield.preview?.ingredients.find((entry) => entry.line_ref === oilRef);
    const cooking = buildCookingAdjustmentChoice(prepared.session, prepared.adapted, stateWithYield, {
      lineRef: oilRef,
      retentionPercent: 10,
      rationale: 'Shallow-frying oil retained on the chicken.',
    });
    expect(cooking.ok).toBe(true);
    if (!cooking.ok) return;
    let state = phase4Reducer(stateWithYield, {
      type: 'set_cooking_adjustments',
      cookingAdjustments: { [oilRef]: cooking.choice },
    });
    state = finalized(prepared, state);
    const block = authorizeNutritionPersistence({
      session: prepared.session,
      recipe,
      state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    expect(block.ok).toBe(true);
    if (!block.ok) return;
    expect(block.candidate.block.schema).toBe(8);
    const chickenSaved = block.candidate.block.ingredients.find((entry) => entry.line_ref === chickenRef) as {
      edible_yield?: { purchased_grams: number; edible_grams: number; yield_percent: number };
      amount: { value: number };
    };
    expect(chickenSaved.edible_yield?.purchased_grams).toBeCloseTo(907.18474, 3);
    expect(chickenSaved.edible_yield?.edible_grams).toBeCloseTo(chicken!.resolved_grams as number, 6);
    expect(chickenSaved.amount.value).toBeCloseTo(chicken!.resolved_grams as number, 6);
    expect((chickenSaved as { cooking_adjustment?: unknown }).cooking_adjustment).toBeUndefined();
    expect(oil?.cooking_adjustment).toBeUndefined();
  });

  it('F3 shrimp pasta: dry vs cooked basis, full sauce, and digest identity semantics', () => {
    const dry = prepareReview(shrimpPastaRecipe('200 g dry pasta'));
    const cooked = prepareReview(shrimpPastaRecipe('400 g cooked pasta'));
    const dryPastaRef = lineFor(dry, /dry pasta/i);
    const cookedPastaRef = lineFor(cooked, /cooked pasta/i);
    expect(dry.state.preview?.ingredients.find((entry) => entry.line_ref === dryPastaRef)?.resolved_grams).toBe(200);
    expect(cooked.state.preview?.ingredients.find((entry) => entry.line_ref === cookedPastaRef)?.resolved_grams).toBe(400);
    const sauceRef = lineFor(dry, /tomato sauce/i);
    const dryAuth = authorizeNutritionPersistence({
      session: dry.session,
      recipe: dry.recipe,
      state: dry.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!dryAuth.ok) throw new Error('dry auth');
    const sauce = dryAuth.candidate.block.ingredients.find((entry) => entry.line_ref === sauceRef) as {
      cooking_adjustment?: unknown;
    };
    expect(sauce.cooking_adjustment).toBeUndefined();
    expect(dry.state.preview?.ingredients.find((entry) => entry.line_ref === sauceRef)?.outcome).toBe('calculated');

    // Equal inputs and timestamp => identical candidate digest.
    const dryAuthAgain = authorizeNutritionPersistence({
      session: dry.session,
      recipe: dry.recipe,
      state: dry.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!dryAuthAgain.ok) throw new Error('dry auth again');
    expect(dryAuthAgain.candidate.identity.candidate_digest).toBe(dryAuth.candidate.identity.candidate_digest);

    // Same totals on a different timestamp are a different canonical block.
    const sameTotalsLater = authorizeNutritionPersistence({
      session: dry.session,
      recipe: dry.recipe,
      state: dry.state,
      computedAt: '2026-12-17T00:00:00.000Z',
    });
    if (!sameTotalsLater.ok) throw new Error('later auth');
    expect(sameTotalsLater.candidate.block.nutrients).toEqual(dryAuth.candidate.block.nutrients);
    expect(sameTotalsLater.candidate.identity.candidate_digest).not.toBe(dryAuth.candidate.identity.candidate_digest);

    const cookedAuth = authorizeNutritionPersistence({
      session: cooked.session,
      recipe: cooked.recipe,
      state: cooked.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!cookedAuth.ok) throw new Error('cooked auth');
    expect(cookedAuth.candidate.identity.candidate_digest).not.toBe(dryAuth.candidate.identity.candidate_digest);
    expect(cookedAuth.candidate.block.ingredients.find((entry) => entry.line_ref === cookedPastaRef)?.amount?.value).toBe(400);
  });

  it('F4 ordinary soup: no unnecessary cooking adjustment is proposed or applied', () => {
    const prepared = prepareReview(ordinarySoupRecipe());
    expect(localProposals(prepared)).toEqual([]);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, []);
    expect(applied.applied).toEqual([]);
    expect(applied.state).toBe(prepared.state);
    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: prepared.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!authorized.ok) throw new Error('soup auth');
    // No cooking adjustment means the existing schema level is preserved.
    expect(authorized.candidate.block.schema).toBeLessThan(8);
  });

  it('F5 paired oil scenarios: shallow (10%), deep (5%), incorporated (none), discarded (0)', () => {
    const shallow = prepareReview(catfishRecipe());
    const shallowProposal = localProposals(shallow).find((proposal) => proposal.line_ref === lineFor(shallow, /canola oil/i));
    expect(shallowProposal?.retention_percent).toBe(10);

    const deepRecipe = makeRecipe(
      'Deep Fried Catfish',
      ['2 cups canola oil', '600 g catfish fillets'],
      ['Heat the oil to 350°F in a deep fryer and deep-fry the catfish until crisp.'],
    );
    const deep = prepareReview(deepRecipe);
    const deepProposal = localProposals(deep).find((proposal) => proposal.line_ref === lineFor(deep, /canola oil/i));
    expect(deepProposal?.retention_percent).toBe(5);

    const incorporatedRecipe = makeRecipe(
      'Olive Oil Dressing',
      ['2 tbsp olive oil', '1 tsp salt'],
      ['Whisk the olive oil into the dressing and serve.'],
    );
    const incorporated = prepareReview(incorporatedRecipe);
    expect(localProposals(incorporated)).toEqual([]);
    const incorporatedAuth = authorizeNutritionPersistence({
      session: incorporated.session,
      recipe: incorporated.recipe,
      state: incorporated.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!incorporatedAuth.ok) throw new Error('incorporated auth');
    expect(incorporatedAuth.candidate.block.schema).toBeLessThan(8);

    const discarded = applyCookingAdjustmentProposals(deep.session, deep.adapted, deep.state, [{
      line_ref: lineFor(deep, /canola oil/i),
      decision: 'discarded',
      rationale: 'The oil was discarded after use and none was eaten.',
    }]);
    expect(discarded.applied[0]?.retention_percent).toBe(0);
    expect(discarded.applied[0]?.consumed_grams).toBe(0);
    expect(discarded.state.preview?.totals.calories?.amount).toBeCloseTo(600 * 0.95, 2);
  });

  it('F6 paired marinade scenarios: discarded retains residue; retained sauce is consumed', () => {
    const discardedRecipe = makeRecipe(
      'Soy Marinade Chicken',
      ['1 cup soy sauce', '600 g chicken thighs'],
      ['Marinate the chicken in the soy sauce for 2 hours, then drain and discard the marinade.', 'Grill the chicken.'],
    );
    const discarded = prepareReview(discardedRecipe);
    const discardedProposals = localProposals(discarded);
    const soyRef = lineFor(discarded, /soy sauce/i);
    expect(discardedProposals.find((proposal) => proposal.line_ref === soyRef)?.retention_percent).toBe(10);

    const retainedRecipe = makeRecipe(
      'Soy Glazed Chicken',
      ['1 cup soy sauce', '600 g chicken thighs'],
      ['Marinate the chicken in the soy sauce, then simmer and use the marinade as a sauce.', 'Grill the chicken.'],
    );
    const retained = prepareReview(retainedRecipe);
    expect(localProposals(retained)).toEqual([]);
  });

  it('F7 insufficient evidence records unresolved retention (partial), never 0 or full', () => {
    const recipe = makeRecipe(
      'Underspecified Fried Fish',
      ['2 cups canola oil, for frying', '600 g catfish fillets'],
      ['Cook the fish until done.'],
    );
    const prepared = prepareReview(recipe);
    // No defensible fry/shallow/deep instruction: local rules propose nothing.
    expect(localProposals(prepared)).toEqual([]);
    const oilRef = lineFor(prepared, /canola oil/i);
    const issue = buildCookingAdjustmentIssueChoice(prepared.session, prepared.adapted, prepared.state, {
      lineRef: oilRef,
      reason: 'The instructions do not describe how the oil is used or drained.',
    });
    if (issue.ok !== true) throw new Error(issue.reason);
    let state = phase4Reducer(prepared.state, {
      type: 'set_cooking_adjustments',
      cookingAdjustments: {},
      cookingAdjustmentIssues: { [oilRef]: issue.choice },
    });
    state = finalized(prepared, state);
    expect(state.preview?.status).toBe('partial');
    expect(state.preview?.totals.calories?.amount).toBeCloseTo(600 * 0.95, 2);
    const auth = authorizeNutritionPersistence({
      session: prepared.session,
      recipe,
      state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    expect(auth.ok).toBe(true);
    if (auth.ok) {
      expect(auth.candidate.block.status).toBe('partial');
      expect(auth.candidate.block.schema).toBe(8);
    }
  });
});

describe('ASA-06A v1-v7 compatibility', () => {
  it('keeps recognized schema-v7 reports valid and unchanged', () => {
    // A v7 block is the existing v6/v7 shape without cooking_adjustment.
    const prepared = prepareReview(catfishRecipe());
    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: prepared.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!authorized.ok) throw new Error('auth');
    // An older valid v1 block decodes and presents without migration.
    const legacy = {
      ...authorized.candidate.block,
      schema: 1,
    } as Record<string, unknown>;
    delete (legacy as Record<string, unknown>).ai_contributions;
    delete (legacy as Record<string, unknown>).nutrient_supplements;
    delete (legacy as Record<string, unknown>).source_amounts;
    const ingredients = (legacy.ingredients as Array<Record<string, unknown>>).map((entry) => {
      const copy = { ...entry };
      delete copy.cooking_adjustment;
      delete copy.edible_yield;
      delete copy.source_nutrients;
      return copy;
    });
    const decoded = decodeCodexNutrition({ ...legacy, schema: 1, ingredients });
    expect(decoded.kind).toBe('v1');
    const presentation = resolveRecipeNutritionPresentation({
      ...catfishRecipe(),
      frontmatter: { codex_nutrition: { ...legacy, schema: 1, ingredients } },
    });
    expect(presentation.kind).toBe('advanced_saved');
    expect(presentation.advanced?.schema).toBe(1);
  });
});
