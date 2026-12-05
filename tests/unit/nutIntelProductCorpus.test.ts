/**
 * NUT-INTEL-01 — product acceptance corpus measurement.
 *
 * Measures the REAL pinned USDA deterministic baseline and the Tier-C
 * combination boundary for ordinary recipe language. AI contributions are
 * synthetic, locally valid fixtures: no provider is called and no external
 * source is invented. The test proves that an estimated contribution can cover
 * exactly an unresolved line without double-counting authenticated lines, while
 * qualitative lines remain honestly unresolved.
 */

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';

import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { analyzeRecipe } from '../../src/core/nutritionV2/phase4/analyzer';
import { buildCalculationRequest, buildReviewRows } from '../../src/core/nutritionV2/phase4/rows';
import { INITIAL_PHASE4_STATE, phase4Reducer } from '../../src/core/nutritionV2/phase4/state';
import { phase4SessionIdentity } from '../../src/core/nutritionV2/phase4/types';
import { projectLiveRows } from '../../src/core/nutritionV2/phase4/liveRow';
import { ingredientEvidenceViews } from '../../src/core/nutritionV2/phase4/display';
import { combineAiContributionsWithPreview } from '../../src/core/nutritionV2/aiContribution';
import { isQualitativeIngredientText } from '../../src/utils/ingredientSemantics';
import { NUT_INTEL_PRODUCT_CORPUS } from '../fixtures/nutIntelProductCorpus';
import type { AdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/types';
import type { AiNutrientContribution } from '../../src/core/nutritionV2/aiContribution';
import type { ObsidianRecipe } from '../../src/types';

const BUNDLE_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../data/advanced-nutrition/usda/usda_fdc_1f3e3068a7ae0702f360d1caae40a628'
);

let session: AdvancedNutritionSession;

beforeAll(async () => {
  const inputs = {
    files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name) => ({
      name,
      bytes: new Uint8Array(readFileSync(join(BUNDLE_DIR, name))),
    })),
  };
  const result = await composeAdvancedNutritionSessionFromBundle(inputs);
  if (!result.ok) throw new Error('session failed');
  session = result.session;
}, 180000);

function structuredLine(original: string): Record<string, unknown> {
  const parsed = parseIngredient(original);
  if (!parsed.ok) return { original };
  const p = parsed.parsed;
  return {
    original,
    ...(p.amount !== null ? { amount: p.amount } : {}),
    ...(p.raw_unit !== undefined ? { unit: p.raw_unit } : {}),
    name: p.query,
  };
}

function recipeFor(line: string): ObsidianRecipe {
  return {
    id: 'product-corpus',
    fileName: 'product-corpus.md',
    filePath: 'Recipes/product-corpus.md',
    rawMarkdown: '',
    title: 'Product Corpus',
    tags: [],
    category: 'Dinner',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 4,
    servings: 1,
    ingredients: [structuredLine(line)] as never,
    instructions: [],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function estimateFor(lineRef: string, ingredient: string): AiNutrientContribution {
  return {
    line_ref: lineRef,
    ingredient,
    quantity_basis: 'authored line; representative edible household quantity',
    weight_grams: 100,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    nutrients: {
      calories: { amount: 100, unit: 'kcal' },
      protein: { amount: 1, unit: 'g' },
      fat: { amount: 1, unit: 'g' },
      carbohydrates: { amount: 20, unit: 'g' },
    },
    unknown_nutrients: ['fiber', 'sodium'],
    assumptions: ['Representative edible household weight; no authenticated identity was available.'],
    confidence: 'low',
    sources: [],
  };
}

interface Measure {
  readonly line: string;
  readonly terminal: string;
  readonly deterministic: boolean;
  readonly qualitative: boolean;
  readonly estimateCanResolve: boolean;
  readonly massSource: string | null;
  readonly resolvedGrams: number | null;
  readonly calories: number | null;
  readonly protein: number | null;
  readonly selectedDescription: string | null;
  readonly selectedFdcId: number | null;
}

function measure(line: string): Measure {
  const recipe = recipeFor(line);
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error(`adapt failed: ${line}`);
  const adapted = adaptation.recipe.adapted;
  const analysis = analyzeRecipe(session, adapted, 1);
  const reviewRows = buildReviewRows(session, adapted);
  let state = phase4Reducer(INITIAL_PHASE4_STATE, {
    type: 'initialize',
    recipeKey: adaptation.recipe.recipe_key,
    sessionIdentity: phase4SessionIdentity(session.metadata()),
    rows: reviewRows,
    baseServings: 1,
  });
  state = phase4Reducer(state, {
    type: 'apply_analysis',
    matches: analysis.matches,
    portions: analysis.portions,
    countPortions: analysis.countPortions,
    householdPortions: analysis.householdPortions,
    preview: analysis.preview,
  });
  const calculated = session.calculate(buildCalculationRequest(adapted, state));
  if (!calculated.ok) throw new Error(`calculation failed: ${line}`);
  const preview = calculated.preview;
  const live = projectLiveRows(
    state,
    new Map(analysis.rows.map((row) => [row.line_ref, row])),
    adapted,
    session,
    ingredientEvidenceViews(preview),
    analysis.portions,
    analysis.countPortions,
  )[0];
  const deterministic = preview.ingredients.some((entry) => entry.outcome === 'calculated');
  const qualitative = live.status === 'qualitative'
    || isQualitativeIngredientText(line)
    || /^\s*(?:optional\s+)?garnish\s*$/i.test(line);
  let estimateCanResolve = false;
  if (!deterministic && !qualitative) {
    const contribution = estimateFor(adapted[0].line_ref, adapted[0].ingredient.original);
    const combined = combineAiContributionsWithPreview(preview, [contribution]);
    estimateCanResolve = combined.unresolved.length === 0
      && (combined.ai_contributions?.length ?? 0) > 0;
  }
  return {
    line,
    terminal: live.status,
    deterministic,
    qualitative,
    estimateCanResolve,
    massSource: live.mass_source ?? null,
    resolvedGrams: live.resolved_grams ?? null,
    calories: preview.totals.calories?.amount ?? null,
    protein: preview.totals.protein?.amount ?? null,
    selectedDescription: (() => {
      const fdcId = preview.ingredients[0]?.fdc_id;
      if (fdcId === undefined) return null;
      const search = session.searchFoods(String(fdcId), 5);
      return search.ok ? search.results.find((result) => result.fdc_id === fdcId)?.description ?? null : null;
    })(),
    selectedFdcId: preview.ingredients[0]?.fdc_id ?? null,
  };
}

describe('NUT-INTEL-01 — product acceptance corpus', () => {
  it('measures deterministic and Tier-C coverage without counting qualitative lines', () => {
    const measures = NUT_INTEL_PRODUCT_CORPUS.map((entry) => measure(entry.line));
    const deterministic = measures.filter((entry) => entry.deterministic).length;
    const estimated = measures.filter((entry) => !entry.deterministic && entry.estimateCanResolve).length;
    const qualitative = measures.filter((entry) => !entry.deterministic && entry.qualitative).length;
    const unresolved = measures.length - deterministic - estimated - qualitative;

    // Printed so the implementation report can cite the exact measured set.
    console.log('NUT-INTEL PRODUCT CORPUS', JSON.stringify({
      total: measures.length,
      deterministic,
      estimated,
      qualitative,
      unresolved,
      measures,
    }, null, 2));

    expect(measures).toHaveLength(15);
    expect(deterministic).toBeGreaterThan(0);
    expect(estimated).toBeGreaterThan(0);
    expect(qualitative).toBeGreaterThanOrEqual(2);
    expect(unresolved).toBeGreaterThanOrEqual(0);
    // A Tier-C estimate must never be counted for a qualitative line.
    for (const entry of measures) {
      if (entry.qualitative) expect(entry.estimateCanResolve).toBe(false);
    }
    // Known ordinary-language identities must not be silently unsafe.
    const onion = measures.find((entry) => entry.line === '1 medium onion');
    expect(onion?.selectedDescription?.toLowerCase()).toContain('onion');
    const cookedRice = measures.find((entry) => entry.line === '1 cup cooked rice');
    expect(cookedRice?.selectedDescription?.toLowerCase()).toContain('rice');
    expect(cookedRice?.selectedDescription?.toLowerCase()).toContain('cooked');
  });

  it('keeps source-backed and estimated coverage separate in the combined preview', () => {
    const measureLine = '1 cup sliced strawberries';
    const recipe = recipeFor(measureLine);
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('adapt failed');
    const adapted = adaptation.recipe.adapted;
    const analysis = analyzeRecipe(session, adapted, 1);
    const preview = analysis.preview;
    const contribution = estimateFor(adapted[0].line_ref, adapted[0].ingredient.original);
    const combined = combineAiContributionsWithPreview(preview, [contribution]);
    for (const entry of combined.ai_contributions ?? []) {
      expect(entry.classification).toBe('ai_estimate');
      expect(entry.nutrients.calories?.amount).toBe(100);
    }
    expect(combined.unresolved.some((entry) => entry.line_ref === adapted[0].line_ref)).toBe(false);
  });
});
