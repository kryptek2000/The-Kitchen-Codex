/**
 * ACI-LA2-B/C/D/E nutrition lifecycle regressions.
 *
 * Real pinned USDA bundle, the production Phase-4/Phase-5 path and the real
 * SHISO nutrition owner. Only the provider transport is stubbed where an AI
 * estimate is involved; no ideal resolved data is injected.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import {
  INITIAL_PHASE4_STATE,
  adaptRecipe,
  analyzeRecipe,
  buildReviewRows,
  ingredientEvidenceViews,
  phase4Reducer,
  hydrateWorkingReview,
  projectLiveRows,
  type AdvancedNutritionSession,
  type AdaptedIngredient,
  type AnalyzedRow,
  type Phase4State,
} from '../../src/core/nutritionV2/phase4';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import { buildCalculationRequest } from '../../src/core/nutritionV2/phase4/rows';
import { computeEdibleYieldSelectionDigest } from '../../src/core/nutritionV2/calculation/edibleYield';
import { CALCULATION_VERSION } from '../../src/core/nutritionV2/calculation/types';
import { validateCodexNutrition } from '../../src/core/nutritionV2/validate';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { buildAiEstimateSelection } from '../../src/core/nutritionV2/phase4/aiEstimateSelection';
import { deriveAiEstimateIdentityEvidence } from '../../src/core/nutritionV2/phase4/aiEstimateIdentityEvidence';
import type { AiEstimateChoice } from '../../src/core/nutritionV2/phase4/types';
import type { ObsidianRecipe } from '../../src/types';

const BUNDLE_DIR = join(__dirname, '../../data/advanced-nutrition/usda', USDA_BUNDLE_RELEASE_LOCK.bundle_release);

const LINES = [
  '2 lb chicken wings, split into flats and drumettes, tips removed',
  '2 tsp aluminum-free baking powder',
  '0.75 tsp fine sea salt, divided',
  '0.5 tsp garlic powder',
  '1 cup ripe mango, peeled and diced',
  '1 habanero pepper, stemmed, halved, and seeded; use to taste',
  '2 tbsp fresh lime juice',
  '1 tbsp honey',
  '1 tbsp apple cider vinegar',
  '2 tbsp water',
  '1 tbsp unsalted butter',
  '2 tbsp fresh cilantro, chopped',
];

const WINGS_MARKDOWN = `---
title: Mango Habanero Wings
servings: 4
---

# Mango Habanero Wings

## Ingredients
${LINES.map((line) => `- [ ] ${line}`).join('\n')}

## Instructions
1. Toss the wings with baking powder and salt.
2. Roast until crisp.
3. Simmer the mango, habanero, lime, honey, vinegar and water into a glaze.
4. Toss the wings in the glaze with butter and cilantro.
`;

function structured(original: string): Record<string, unknown> {
  const p = parseIngredient(original);
  if (!p.ok) return { original };
  return {
    original,
    ...(p.parsed.amount !== null ? { amount: p.parsed.amount } : {}),
    ...(p.parsed.raw_unit !== undefined ? { unit: p.parsed.raw_unit } : {}),
    name: p.parsed.query,
  };
}

function wingsRecipe(): ObsidianRecipe {
  return parseObsidianRecipeMarkdown(
    WINGS_MARKDOWN,
    'Mango Habanero Wings.md',
    'Recipes/Mango Habanero Wings.md',
  ) as ObsidianRecipe;
}

interface Prepared {
  readonly adapted: ReadonlyArray<AdaptedIngredient>;
  readonly state: Phase4State;
  readonly analysis: ReturnType<typeof analyzeRecipe>;
}

function prepare(session: AdvancedNutritionSession): Prepared {
  const adaptedResult = adaptRecipe(wingsRecipe());
  if (!adaptedResult.ok) throw new Error('adapt failed');
  const adapted = adaptedResult.recipe.adapted;
  const rows = buildReviewRows(session, adapted);
  const analysis = analyzeRecipe(session, adapted, adaptedResult.recipe.base_servings);
  let state = phase4Reducer(INITIAL_PHASE4_STATE, {
    type: 'initialize',
    recipeKey: adaptedResult.recipe.recipe_key,
    sessionIdentity: 'la2-session',
    rows,
    baseServings: adaptedResult.recipe.base_servings,
  } as never);
  state = phase4Reducer(state, {
    type: 'apply_analysis',
    matches: analysis.matches,
    portions: analysis.portions,
    countPortions: analysis.countPortions,
    householdPortions: analysis.householdPortions,
    preview: analysis.preview,
  } as never);
  return { adapted, state, analysis };
}

function liveRows(session: AdvancedNutritionSession, prepared: Prepared) {
  return projectLiveRows(
    prepared.state,
    new Map<string, AnalyzedRow>(prepared.analysis.rows.map((row) => [row.line_ref, row])),
    prepared.adapted,
    session,
    prepared.analysis.preview ? ingredientEvidenceViews(prepared.analysis.preview) : null,
    prepared.analysis.portions,
    prepared.analysis.countPortions,
  );
}

describe('ACI-LA2 nutrition lifecycle', () => {
  let session: AdvancedNutritionSession;

  beforeAll(async () => {
    const inputs = {
      files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name: string) => ({
        name,
        bytes: new Uint8Array(readFileSync(join(BUNDLE_DIR, name))),
      })),
    };
    const result = await composeAdvancedNutritionSessionFromBundle(inputs as never);
    if (!result.ok) throw new Error('bundle failed');
    session = result.session as AdvancedNutritionSession;
  }, 240_000);

  it('keeps chicken-wing discovery to chicken-wing records and pepper discovery to peppers', () => {
    const prepared = prepare(session);
    const birds = prepared.state.rows[0]!;
    const birdCandidates = (birds.review as { candidates: ReadonlyArray<{ description: string }> }).candidates;
    const descriptions = birdCandidates.map((candidate) => candidate.description.toLowerCase());
    expect(descriptions.length).toBeGreaterThan(0);
    expect(descriptions.some((description) => description.includes('chicken'))).toBe(true);
    for (const description of descriptions) {
      expect(description).not.toMatch(/turkey|salmon|tahini|sesame/);
    }
    const pepper = prepared.state.rows[5]!;
    const pepperDescriptions = (pepper.review as { candidates: ReadonlyArray<{ description: string }> }).candidates.map((candidate) => candidate.description.toLowerCase());
    expect(pepperDescriptions.some((description) => description.includes('pepper'))).toBe(true);
    expect(pepperDescriptions.every((description) => !description.includes('sandwich'))).toBe(true);
  }, 240_000);

  it('refuses an identity-only source selection when the record is an edible fraction of the authored whole form', () => {
    const controller = createShisoNutritionReviewController(wingsRecipe(), session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    controller.analyze();
    const wingsRef = controller.getState().rows[0]!.line_ref;
    const outcome = controller.selectUsdaNutritionSource({
      lineRef: wingsRef,
      // Chicken, broilers or fryers, wing, meat and skin, raw
      fdcId: 172390,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.code).toBe('edible_basis_required');
      expect(outcome.summary).toContain('edible fraction');
      expect(outcome.summary).toContain('edible yield');
    }
    expect(controller.getState().matches[wingsRef]?.fdc_id).not.toBe(172390);
    expect(controller.getState().edibleYields?.[wingsRef]).toBeUndefined();
  }, 240_000);

  it('accepts an identity-only source selection for a compatible direct-mass line', () => {
    const markdown = `---
title: Ordinary Direct Mass
servings: 1
---

# Ordinary Direct Mass

## Ingredients
- 114 g unsalted butter

## Instructions
1. Melt the butter.
`;
    const recipe = parseObsidianRecipeMarkdown(
      markdown,
      'Ordinary Direct Mass.md',
      'Recipes/Ordinary Direct Mass.md',
    ) as ObsidianRecipe;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    controller.analyze();
    const butterRef = controller.getState().rows[0]!.line_ref;
    const hit = session.searchFoods('butter, unsalted', 1);
    expect(hit.ok).toBe(true);
    if (!hit.ok || hit.results[0] === undefined) return;
    const outcome = controller.selectUsdaNutritionSource({
      lineRef: butterRef,
      fdcId: hit.results[0].fdc_id,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const evidence = controller.getState().preview?.ingredients.find((entry) => entry.line_ref === butterRef);
    expect(evidence?.mass_source).toBe('direct_mass');
    expect(evidence?.resolved_grams).toBeCloseTo(114, 6);
    expect(evidence?.mass_basis_issue).toBeUndefined();
  }, 240_000);

  it('accepts compatible boneless/skin component bases and still refuses excluded components', () => {
    const bundle = buildMatchingBundle([
      { fdcId: 7203, dataType: 'sr_legacy', description: 'Chicken, broilers or fryers, breast, meat and skin, raw', caloriesAmount: 172 },
      { fdcId: 7204, dataType: 'sr_legacy', description: 'Chicken, broilers or fryers, breast, meat only, raw', caloriesAmount: 120 },
      { fdcId: 7104, dataType: 'sr_legacy', description: 'Butter, unsalted' },
    ]);
    const made = createAdvancedNutritionSession(bundle.manifest, bundle.records);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const cases = [
      { line: '200 g boneless, skin-on chicken breast', fdcId: 7203, ok: true, grams: 200, mass: 'direct_mass' },
      { line: '200 g boneless, skinless chicken breast', fdcId: 7204, ok: true, grams: 200, mass: 'direct_mass' },
      { line: '57 g unsalted butter', fdcId: 7104, ok: true, grams: 57, mass: 'direct_mass' },
      { line: '200 g bone-in chicken breast', fdcId: 7203, yieldPercent: 60, ok: true, grams: 120, mass: 'edible_yield' },
      { line: '200 g boneless, skinless chicken breast', fdcId: 7203, ok: false, grams: 0, mass: null },
      { line: '200 g bone-in chicken breast', fdcId: 7203, ok: false, grams: 0, mass: null },
      { line: '200 g skin-on chicken breast', fdcId: 7204, ok: false, grams: 0, mass: null },
      { line: '200 g boneless, skinless chicken breast', fdcId: 7203, yieldPercent: 60, ok: false, grams: 0, mass: null },
    ];
    for (const testCase of cases) {
      const markdown = `---\ntitle: Basis Fixture\nservings: 1\n---\n# Basis Fixture\n## Ingredients\n- ${testCase.line}\n## Instructions\n1. Cook.\n`;
      const recipe = parseObsidianRecipeMarkdown(markdown, 'Basis Fixture.md', 'Recipes/Basis Fixture.md') as ObsidianRecipe;
      const controller = createShisoNutritionReviewController(recipe, made.session);
      expect(controller).not.toBeNull();
      if (controller === null) continue;
      controller.analyze();
      const lineRef = controller.getState().rows[0]!.line_ref;
      const outcome = controller.selectUsdaNutritionSource({
        lineRef,
        fdcId: testCase.fdcId,
        selectionOrigin: 'shiso_user_directed',
        ...(testCase.yieldPercent !== undefined
          ? { edibleYieldPercent: testCase.yieldPercent, edibleYieldRationale: 'Illustrative test yield.' }
          : {}),
      });
      expect(outcome.ok, testCase.line).toBe(testCase.ok);
      if (outcome.ok) {
        const evidence = controller.getState().preview?.ingredients.find((entry) => entry.line_ref === lineRef);
        expect(evidence?.mass_source).toBe(testCase.mass);
        expect(evidence?.resolved_grams).toBeCloseTo(testCase.grams, 6);
        expect(evidence?.mass_basis_issue).toBeUndefined();
      } else {
        expect(outcome.code).toBe('edible_basis_required');
        if (testCase.yieldPercent !== undefined) {
          expect(outcome.summary).toMatch(/cannot represent|cannot introduce/);
        } else {
          expect(outcome.summary).toContain('incompatible included component');
        }
      }
    }

    // Even a directly supplied, structurally valid yield selection cannot make
    // the calculator accept a record that includes an authored-excluded
    // component.
    const incompatibleLine = '200 g boneless, skinless chicken breast';
    const markdown = `---\ntitle: Direct Yield Fixture\nservings: 1\n---\n# Direct Yield Fixture\n## Ingredients\n- ${incompatibleLine}\n## Instructions\n1. Cook.\n`;
    const recipe = parseObsidianRecipeMarkdown(markdown, 'Direct Yield Fixture.md', 'Recipes/Direct Yield Fixture.md') as ObsidianRecipe;
    const adaptation = adaptRecipe(recipe);
    expect(adaptation.ok).toBe(true);
    if (!adaptation.ok) return;
    const controller = createShisoNutritionReviewController(recipe, made.session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    controller.analyze();
    const lineRef = controller.getState().rows[0]!.line_ref;
    const search = made.session.searchFoods('7203', 1);
    expect(search.ok).toBe(true);
    if (!search.ok || search.results[0] === undefined) return;
    const row = controller.getState().rows[0]!;
    const manualMatch = {
      kind: 'manual' as const,
      fdc_id: 7203,
      review_digest: row.review_digest ?? '',
      record_digest: search.results[0].record_digest,
      catalog_digest: made.session.metadata().catalog_digest,
      selectionOrigin: 'shiso_user_directed' as const,
      description: search.results[0].description,
    };
    const manualState = phase4Reducer(controller.getState(), {
      type: 'select_match',
      lineRef,
      choice: manualMatch,
    });
    const plainRequest = buildCalculationRequest(adaptation.recipe.adapted, manualState) as {
      readonly ingredients: ReadonlyArray<Record<string, unknown>>;
    };
    const plain = made.session.calculate(plainRequest as never);
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    const evidence = plain.preview.ingredients[0]!;
    expect(evidence.mass_basis_issue).toContain('incompatible included component');
    const payload = {
      calculation_version: CALCULATION_VERSION,
      line_ref: lineRef,
      ingredient_identity_digest: evidence.ingredient_identity_digest,
      bundle_release: made.session.metadata().bundle_release,
      fdc_id: 7203,
      record_digest: evidence.record_digest!,
      purchased_grams: 200,
      yield_percent: 60,
      edible_grams: 120,
      basis: 'shiso_estimate' as const,
      rationale_digest: `sha256:${'a'.repeat(64)}`,
    };
    const forged = {
      ...payload,
      selection_digest: computeEdibleYieldSelectionDigest(payload as never),
    };
    const directRequest = {
      ...plainRequest,
      ingredients: plainRequest.ingredients.map((entry, index) =>
        index === 0 ? { ...entry, edible_yield_selection: forged } : entry,
      ),
    };
    const direct = made.session.calculate(directRequest as never);
    expect(direct.ok).toBe(false);
    if ('failure' in direct) expect(direct.failure.code).toBe('invalid_portion_selection');
  }, 240_000);

  it('projects an accepted AI mass estimate as resolved evidence instead of leaving the row unresolved', () => {
    const prepared = prepare(session);
    const rows = liveRows(session, prepared);
    const limeIndex = 6;
    const limeRef = prepared.adapted[limeIndex].line_ref;
    // Baseline: identity is matched but there is no volume portion, so the row
    // truthfully needs an amount.
    expect(rows[limeIndex]!.status).toBe('needs_amount');

    const evidence = deriveAiEstimateIdentityEvidence({ session, state: prepared.state, lineRef: limeRef });
    expect(evidence).not.toBeNull();
    if (evidence === null) return;
    const match = prepared.state.matches[limeRef]!;
    const built = buildAiEstimateSelection(limeRef, evidence, {
      fdc_id: evidence.fdc_id,
      record_digest: evidence.record_digest,
      review_digest: match.review_digest,
      lower_grams: 25,
      upper_grams: 36,
      representative_grams: 30.5,
      representative_policy: 'midpoint',
      provenance: 'ai_estimate',
      snapshot_binding: 'la2-test-snapshot',
      selection: undefined,
    } as never);
    expect(built.ok).toBe(true);
    if (built.ok !== true) return;
    const choice = {
      fdc_id: evidence.fdc_id,
      record_digest: evidence.record_digest,
      review_digest: match.review_digest,
      lower_grams: 25,
      upper_grams: 36,
      representative_grams: 30.5,
      representative_policy: 'midpoint',
      provenance: 'ai_estimate',
      snapshot_binding: 'la2-test-snapshot',
      selection: built.selection,
    } as unknown as AiEstimateChoice;
    const next = phase4Reducer(prepared.state, { type: 'select_ai_estimate', lineRef: limeRef, choice });
    expect(next).not.toBe(prepared.state);
    // The accepted contribution invalidates the older preview instead of
    // leaving its counts displayed as current.
    expect(next.status).toBe('preview_stale');

    const after = projectLiveRows(
      next,
      new Map<string, AnalyzedRow>(prepared.analysis.rows.map((row) => [row.line_ref, row])),
      prepared.adapted,
      session,
      prepared.analysis.preview ? ingredientEvidenceViews(prepared.analysis.preview) : null,
      prepared.analysis.portions,
      prepared.analysis.countPortions,
    );
    expect(after[limeIndex]!.status).toBe('matched');
    expect(after[limeIndex]!.mass_source).toBe('ai_estimate');
    expect(after[limeIndex]!.resolved_grams).toBe(30.5);
  }, 240_000);


  it('applies one disclosed edible-yield assumption over purchased mass and replaces rather than stacks it', () => {
    const controller = createShisoNutritionReviewController(wingsRecipe(), session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    controller.analyze();
    const wingsRef = controller.getState().rows[0]!.line_ref;
    const rationale = 'Bone, tips and joints are discarded; edible meat and skin are about 60% of purchased wing mass.';
    const first = controller.selectUsdaNutritionSource({
      lineRef: wingsRef,
      fdcId: 172390,
      selectionOrigin: 'shiso_user_directed',
      edibleYieldPercent: 60,
      edibleYieldRationale: rationale,
    });
    expect(first).toMatchObject({ ok: true });
    if (!first.ok) return;
    expect(first.edible_yield).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate', rationale });
    expect(first.resolved_grams).toBeCloseTo(907.18474 * 0.6, 3);
    const evidence = controller.getState().preview?.ingredients.find((entry) => entry.line_ref === wingsRef);
    expect(evidence?.mass_source).toBe('edible_yield');
    expect(evidence?.edible_yield?.purchased_grams).toBeCloseTo(907.18474, 3);

    // A second identical assumption is idempotent; a different one replaces it.
    const again = controller.selectUsdaNutritionSource({
      lineRef: wingsRef, fdcId: 172390, selectionOrigin: 'shiso_user_directed',
      edibleYieldPercent: 60, edibleYieldRationale: rationale,
    });
    expect(again.ok).toBe(true);
    expect(controller.getState().edibleYields?.[wingsRef]?.yield_percent).toBe(60);
    const replaced = controller.selectUsdaNutritionSource({
      lineRef: wingsRef, fdcId: 172390, selectionOrigin: 'shiso_user_directed',
      edibleYieldPercent: 55, edibleYieldRationale: rationale,
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.resolved_grams).toBeCloseTo(907.18474 * 0.55, 3);
    expect(controller.getState().edibleYields?.[wingsRef]?.yield_percent).toBe(55);
  }, 240_000);

  it('rejects an invalid edible-yield percentage or a missing rationale without changing the review', () => {
    const controller = createShisoNutritionReviewController(wingsRecipe(), session);
    if (controller === null) return;
    controller.analyze();
    const wingsRef = controller.getState().rows[0]!.line_ref;
    const before = controller.getState();
    for (const percent of [0, 100, -5, Number.NaN]) {
      const outcome = controller.selectUsdaNutritionSource({
        lineRef: wingsRef, fdcId: 172390, edibleYieldPercent: percent, edibleYieldRationale: 'disclose',
      });
      expect(outcome.ok).toBe(false);
    }
    const noRationale = controller.selectUsdaNutritionSource({
      lineRef: wingsRef, fdcId: 172390, edibleYieldPercent: 60, edibleYieldRationale: '   ',
    });
    expect(noRationale.ok).toBe(false);
    expect(controller.getState().edibleYields?.[wingsRef]).toBeUndefined();
    expect(controller.getState().operationSeq).toBe(before.operationSeq);
  }, 240_000);

  it('persists the edible-yield assumption as schema-v7 provenance and reopens it', async () => {
    const recipe = wingsRecipe();
    const controller = createShisoNutritionReviewController(recipe, session);
    if (controller === null) return;
    controller.analyze();
    const wingsRef = controller.getState().rows[0]!.line_ref;
    const rationale = 'Bone, tips and joints are discarded; edible meat and skin are about 60% of purchased wing mass.';
    const selected = controller.selectUsdaNutritionSource({
      lineRef: wingsRef, fdcId: 172390, selectionOrigin: 'shiso_user_directed',
      edibleYieldPercent: 60, edibleYieldRationale: rationale,
    });
    expect(selected.ok).toBe(true);
    if (!selected.ok) return;

    let written: ObsidianRecipe | null = null;
    let markdown = '';
    const result = await applyAdvancedNutrition({
      session,
      recipe,
      state: controller.getState(),
      expectedMode: 'create',
      write: async (updated: ObsidianRecipe) => {
        written = updated;
        markdown = serializeRecipeToObsidianMarkdown(updated);
      },
      readBack: async () => markdown,
    }, {});
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(written).not.toBeNull();
    const block = (written as unknown as { codexNutrition?: { schema?: number; ingredients?: ReadonlyArray<Record<string, any>> } }).codexNutrition;
    expect(block?.schema).toBe(7);
    const persisted = block?.ingredients?.find((entry) => entry['line_ref'] === wingsRef);
    expect(persisted?.['edible_yield']).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate', rationale });
    expect(persisted?.['conversion_basis']).toBe('direct_mass');
    expect(persisted?.['amount']?.value).toBeCloseTo(907.18474 * 0.6, 5);
    expect(markdown).toContain('edible_yield');
    // Schema 7 is the only contract that carries edible_yield. Downgrading the
    // discriminator while keeping the field must fail, not silently persist it.
    expect(validateCodexNutrition(block).ok).toBe(true);
    expect(validateCodexNutrition({ ...block, schema: 6 }).ok).toBe(false);

    const reparsed = parseObsidianRecipeMarkdown(markdown, 'Mango Habanero Wings.md', 'Recipes/Mango Habanero Wings.md') as ObsidianRecipe;
    expect(reparsed.codexNutrition).toBeDefined();
    const adaptedResult = adaptRecipe(reparsed);
    expect(adaptedResult.ok).toBe(true);
    if (!adaptedResult.ok) return;
    const hydrated = hydrateWorkingReview({
      session,
      recipeKey: adaptedResult.recipe.recipe_key,
      baseServings: adaptedResult.recipe.base_servings,
      adapted: adaptedResult.recipe.adapted,
      rows: buildReviewRows(session, adaptedResult.recipe.adapted),
      // The block was just proven schema 7; OpaqueCodexNutrition is impossible here.
      savedBlock: reparsed.codexNutrition as Exclude<typeof reparsed.codexNutrition, { kind: 'opaque' }>,
    });
    expect(hydrated?.edibleYields[wingsRef]?.yield_percent).toBe(60);
    expect(hydrated?.edibleYields[wingsRef]?.rationale).toBe(rationale);
    expect(hydrated?.edibleYields[wingsRef]?.edible_grams).toBeCloseTo(907.18474 * 0.6, 3);
  }, 240_000);

  it('refuses missing, invalid, conflicting, and forged edible-yield authority without inventing mass', () => {
    const recipe = wingsRecipe();
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    controller.analyze();
    const wingsRef = controller.getState().rows[0]!.line_ref;
    const adaptedResult = adaptRecipe(recipe);
    expect(adaptedResult.ok).toBe(true);
    if (!adaptedResult.ok) return;
    const adapted = adaptedResult.recipe.adapted;

    // Missing assumption: the calculator refuses to turn the purchased wing
    // mass into edible meat-and-skin nutrition. The line stays unresolved with
    // an actionable basis issue and contributes nothing.
    const search = session.searchFoods('172390', 1);
    expect(search.ok).toBe(true);
    if (!search.ok || search.results[0] === undefined) return;
    const row = controller.getState().rows.find((entry) => entry.line_ref === wingsRef);
    const manualMatch = {
      kind: 'manual' as const,
      fdc_id: 172390,
      review_digest: row?.review_digest ?? '',
      record_digest: search.results[0].record_digest,
      catalog_digest: session.metadata().catalog_digest,
      selectionOrigin: 'shiso_user_directed' as const,
      description: search.results[0].description,
    };
    const manualState = phase4Reducer(controller.getState(), {
      type: 'select_match',
      lineRef: wingsRef,
      choice: manualMatch,
    });
    const plainRequest = buildCalculationRequest(adapted, manualState);
    const plain = session.calculate(plainRequest as never);
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    const plainLine = plain.preview.ingredients.find((entry) => entry.line_ref === wingsRef);
    expect(plainLine?.outcome).toBe('no_mass');
    expect(plainLine?.mass_source).toBeUndefined();
    expect(plainLine?.resolved_grams).toBeUndefined();
    expect(plainLine?.edible_yield).toBeUndefined();
    expect(plainLine?.mass_basis_issue).toContain('edible fraction');
    expect(plainLine?.mass_basis_issue).toContain('edible yield');
    expect(plainLine?.contributing_nutrients).toEqual([]);
    expect(plain.preview.unresolved.find((entry) => entry.line_ref === wingsRef)?.mass_basis_issue)
      .toContain('edible fraction');
    // The MANUAL workflow uses the same reducer/calculator boundary. Its live
    // row must show the basis issue instead of a resolved 907.18474 g mass.
    const live = projectLiveRows(
      manualState,
      new Map(),
      adapted,
      session,
      ingredientEvidenceViews(plain.preview),
    );
    const liveWing = live.find((entry) => entry.line_ref === wingsRef);
    expect(liveWing?.status).toBe('needs_amount');
    expect(liveWing?.resolved_grams).toBeUndefined();
    expect(liveWing?.mass_basis_issue).toContain('edible fraction');

    // Valid assumption: the SAME calculator derives the edible mass and scales
    // the contribution instead of accepting a caller-supplied number.
    const yieldSelection = controller.selectUsdaNutritionSource({
      lineRef: wingsRef,
      fdcId: 172390,
      selectionOrigin: 'shiso_user_directed',
      edibleYieldPercent: 60,
      edibleYieldRationale: 'Bone, tips and joints are discarded; edible meat and skin are about 60% of purchased wing mass.',
    });
    expect(yieldSelection.ok).toBe(true);
    if (!yieldSelection.ok) return;
    const state = controller.getState();
    const validRequest = buildCalculationRequest(adapted, state) as {
      readonly servings: number;
      readonly nutrient_scope: ReadonlyArray<string>;
      readonly ingredients: ReadonlyArray<Record<string, unknown>>;
    };
    const valid = session.calculate(validRequest as never);
    expect(valid.ok).toBe(true);
    if (!valid.ok) return;
    const validLine = valid.preview.ingredients.find((entry) => entry.line_ref === wingsRef);
    expect(validLine?.mass_source).toBe('edible_yield');
    expect(validLine?.resolved_grams).toBeCloseTo(907.18474 * 0.6, 6);
    expect(validLine?.edible_yield?.purchased_grams).toBeCloseTo(907.18474, 6);
    expect(validLine?.edible_yield?.edible_grams).toBeCloseTo(907.18474 * 0.6, 6);
    const validWingsTotals = session.calculate({
      servings: 1,
      nutrient_scope: ['calories'],
      ingredients: [validRequest.ingredients[0]!],
    } as never);
    expect(validWingsTotals.ok).toBe(true);
    if (!validWingsTotals.ok) return;
    expect(validWingsTotals.preview.totals.calories?.amount).toBeGreaterThan(0);
    expect(validWingsTotals.preview.ingredients[0]?.mass_basis_issue).toBeUndefined();

    const validSelection = state.edibleYields?.[wingsRef]?.selection;
    expect(validSelection).toBeDefined();
    if (validSelection === undefined) return;
    const runYield = (patch: Record<string, unknown>) => {
      const forged = { ...validSelection, ...patch } as Record<string, unknown>;
      const { selection_digest: _ignored, ...payload } = forged;
      const selection = {
        ...forged,
        selection_digest: computeEdibleYieldSelectionDigest(payload as never),
      };
      const request = {
        ...validRequest,
        ingredients: validRequest.ingredients.map((entry, index) =>
          index === 0 ? { ...entry, edible_yield_selection: selection } : entry,
        ),
      };
      return session.calculate(request as never);
    };
    const badDigest = session.calculate({
      ...validRequest,
      ingredients: validRequest.ingredients.map((entry, index) =>
        index === 0
          ? {
              ...entry,
              edible_yield_selection: {
                ...validSelection,
                selection_digest: `sha256:${'0'.repeat(64)}`,
              },
            }
          : entry,
      ),
    } as never);
    expect(badDigest.ok).toBe(false);
    for (const patch of [
      { yield_percent: 100, edible_grams: 907.18474 },
      { purchased_grams: 500, edible_grams: 300 },
      { record_digest: `sha256:${'0'.repeat(64)}` },
      { line_ref: 'ing:not-this-line' },
      { ingredient_identity_digest: `sha256:${'0'.repeat(64)}` },
      { bundle_release: 'not-the-authenticated-release' },
      { basis: 'verified_usda' },
      { rationale_digest: 'not-a-digest' },
      { fabricated_provenance: true },
    ]) {
      expect(runYield(patch).ok, JSON.stringify(patch)).toBe(false);
    }

    // Conflicting assumption: an edible yield is a transformation of authored
    // direct mass, so it cannot coexist with a source-portion authority.
    const conflictRequest = {
      ...validRequest,
      ingredients: validRequest.ingredients.map((entry, index) =>
        index === 0 ? { ...entry, portion_selection: {} } : entry,
      ),
    };
    const conflict = session.calculate(conflictRequest as never);
    expect(conflict.ok).toBe(false);
    if ('failure' in conflict) expect(conflict.failure.code).toBe('invalid_portion_selection');
  }, 240_000);

  it('applies an edible yield only to its own direct-mass line and leaves another direct-mass line untouched', async () => {
    const markdown = `---
title: Two Direct Masses
servings: 2
---

# Two Direct Masses

## Ingredients
- 2 lb chicken wings, split into flats and drumettes, tips removed
- 114 g unsalted butter

## Instructions
1. Roast the wings and melt the butter.
`;
    const recipe = parseObsidianRecipeMarkdown(
      markdown,
      'Two Direct Masses.md',
      'Recipes/Two Direct Masses.md',
    ) as ObsidianRecipe;
    const controller = createShisoNutritionReviewController(recipe, session);
    expect(controller).not.toBeNull();
    if (controller === null) return;
    controller.analyze();
    const adaptedResult = adaptRecipe(recipe);
    expect(adaptedResult.ok).toBe(true);
    if (!adaptedResult.ok) return;
    const adapted = adaptedResult.recipe.adapted;
    const wingsRef = adapted[0]!.line_ref;
    const butterRef = adapted[1]!.line_ref;

    const butterHit = session.searchFoods('butter, unsalted', 1);
    expect(butterHit.ok).toBe(true);
    if (!butterHit.ok || butterHit.results.length === 0) throw new Error('butter fixture record is missing');
    const butterSelection = controller.selectUsdaNutritionSource({
      lineRef: butterRef,
      fdcId: butterHit.results[0]!.fdc_id,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(butterSelection.ok).toBe(true);
    const wingsSelection = controller.selectUsdaNutritionSource({
      lineRef: wingsRef,
      fdcId: 172390,
      selectionOrigin: 'shiso_user_directed',
      edibleYieldPercent: 60,
      edibleYieldRationale: 'Bone, tips and joints are discarded; edible meat and skin are about 60% of purchased wing mass.',
    });
    expect(wingsSelection.ok).toBe(true);
    expect(controller.getState().edibleYields?.[butterRef]).toBeUndefined();
    const preview = controller.getState().preview;
    const butterLine = preview?.ingredients.find((entry) => entry.line_ref === butterRef);
    expect(butterLine?.mass_source).toBe('direct_mass');
    expect(butterLine?.resolved_grams).toBeCloseTo(114, 6);
    expect(butterLine?.edible_yield).toBeUndefined();
    const wingsLine = preview?.ingredients.find((entry) => entry.line_ref === wingsRef);
    expect(wingsLine?.mass_source).toBe('edible_yield');
    expect(wingsLine?.resolved_grams).toBeCloseTo(907.18474 * 0.6, 6);

    let written: ObsidianRecipe | null = null;
    const applied = await applyAdvancedNutrition({
      session,
      recipe,
      state: controller.getState(),
      expectedMode: 'create',
      write: async (updated: ObsidianRecipe) => { written = updated; },
      readBack: async () => serializeRecipeToObsidianMarkdown(written as ObsidianRecipe),
    }, {});
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    const block = (written as unknown as {
      codexNutrition?: {
        schema?: number;
        ingredients?: ReadonlyArray<Record<string, any>>;
      };
    } | null)?.codexNutrition;
    expect(block?.schema).toBe(7);
    const persistedButter = block?.ingredients?.find((entry) => entry['line_ref'] === butterRef);
    expect(persistedButter?.['conversion_basis']).toBe('direct_mass');
    expect(persistedButter?.['edible_yield']).toBeUndefined();
    expect(persistedButter?.['amount']?.value).toBeCloseTo(114, 6);
    const persistedWings = block?.ingredients?.find((entry) => entry['line_ref'] === wingsRef);
    expect(persistedWings?.['edible_yield']).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate' });
    expect(persistedWings?.['amount']?.value).toBeCloseTo(907.18474 * 0.6, 6);
  }, 240_000);

  it('does not let hydration revive a legacy full-purchased-mass wing block as resolved edible nutrition', () => {
    const recipe = wingsRecipe();
    const adaptedResult = adaptRecipe(recipe);
    expect(adaptedResult.ok).toBe(true);
    if (!adaptedResult.ok) return;
    const adapted = adaptedResult.recipe.adapted;
    const wingsRef = adapted[0]!.line_ref;
    const rows = buildReviewRows(session, adapted);
    const legacyBlock = {
      schema: 5,
      basis: 'total',
      servings: adaptedResult.recipe.base_servings,
      status: 'complete',
      computed_at: '2026-12-12T00:00:00.000Z',
      ingredient_digest: `sha256:${'0'.repeat(64)}`,
      dv_standard: 'fda_adult_4plus_2020',
      sources: ['usda_fdc'],
      source_releases: { usda_fdc: session.metadata().bundle_release },
      nutrient_scope: ['calories'],
      nutrients: {},
      ingredients: [{
        line_ref: wingsRef,
        source: 'usda_fdc',
        source_food_id: '172390',
        source_release: session.metadata().bundle_release,
        match_status: 'confirmed',
        resolved: true,
        user_confirmed: true,
        amount: { value: 907.18474, unit: 'g' },
        conversion_basis: 'direct_mass',
      }],
      unresolved: [],
      ai_contributions: [],
    };
    const hydrated = hydrateWorkingReview({
      session,
      recipeKey: adaptedResult.recipe.recipe_key,
      baseServings: adaptedResult.recipe.base_servings,
      adapted,
      rows,
      savedBlock: legacyBlock as never,
    });
    expect(hydrated).not.toBeNull();
    if (hydrated === null) return;
    expect(hydrated.matches[wingsRef]?.fdc_id).toBe(172390);
    const state = {
      ...INITIAL_PHASE4_STATE,
      status: 'ready',
      recipeKey: adaptedResult.recipe.recipe_key,
      sessionIdentity: 'legacy-hydration',
      baseServings: adaptedResult.recipe.base_servings,
      selectedServings: adaptedResult.recipe.base_servings,
      rows,
      matches: hydrated.matches,
      portions: hydrated.portions,
      countPortions: hydrated.countPortions,
      userMasses: hydrated.userMasses,
      householdPortions: hydrated.householdPortions,
      edibleYields: hydrated.edibleYields,
      aiEstimates: hydrated.aiEstimates,
    } as Phase4State;
    const calculated = session.calculate(buildCalculationRequest(adapted, state));
    expect(calculated.ok).toBe(true);
    if (!calculated.ok) return;
    const wing = calculated.preview.ingredients.find((entry) => entry.line_ref === wingsRef);
    expect(wing?.outcome).toBe('no_mass');
    expect(wing?.resolved_grams).toBeUndefined();
    expect(wing?.mass_basis_issue).toContain('edible fraction');
    expect(calculated.preview.unresolved.find((entry) => entry.line_ref === wingsRef)?.outcome).toBe('no_mass');
  }, 240_000);
});
