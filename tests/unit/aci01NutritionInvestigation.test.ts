/**
 * ACI-01 — live nutrition intelligence investigation regressions.
 *
 * These use the REAL pinned USDA bundle, not synthetic records:
 *   - `lite mayonnaise` is the same food as `light mayonnaise` and the
 *     `Mayonnaise, light` search result advertises a usable authenticated cup
 *     portion (the previous summary reported the first raw/unusable source row);
 *   - `1/2 cup light mayonnaise` resolves to 125 g from FDC 2710220's
 *     `1 cup = 250 g` portion;
 *   - `2 large Gala apples` resolves through the SR Legacy gala record that
 *     carries `1 large = 200 g`, even though its USDA description includes the
 *     source-provenance parenthetical.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import { analyzeRecipe } from '../../src/core/nutritionV2/phase4/analyzer';
import type { AdvancedNutritionSession, AdaptedIngredient } from '../../src/core/nutritionV2/phase4/types';
import { roundNutrientAmountForPresentation } from '../../src/application/shisoNutritionObservation';

const BUNDLE_DIR = join(
  __dirname,
  '../../data/advanced-nutrition/usda/usda_fdc_1f3e3068a7ae0702f360d1caae40a628',
);

let session: AdvancedNutritionSession;

beforeAll(async () => {
  const result = await composeAdvancedNutritionSessionFromBundle({
    files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name) => ({
      name,
      bytes: new Uint8Array(readFileSync(join(BUNDLE_DIR, name))),
    })),
  });
  if (!result.ok) throw new Error('bundle failed');
  session = result.session;
}, 180000);

function adaptedLine(line: string, index: number): AdaptedIngredient {
  const parsed = parseIngredient(line);
  if (!parsed.ok) throw new Error(`fixture parse failed: ${line}`);
  const ingredient: AdaptedIngredient['ingredient'] = {
    original: line,
    name: parsed.parsed.query,
    line_ref: `ing:${index}`,
    ...(parsed.parsed.amount !== null ? { amount: parsed.parsed.amount } : {}),
    ...(parsed.parsed.raw_unit ? { unit: parsed.parsed.raw_unit } : {}),
  };
  return { line_ref: `ing:${index}`, ingredient };
}

describe('ACI-01 — source-first investigation', () => {
  it('finds lite mayonnaise and advertises its authenticated cup portion', () => {
    const search = session.searchFoods('lite mayonnaise', 10);
    expect(search.ok).toBe(true);
    if (!search.ok) return;
    const hit = search.results.find((entry) => entry.fdc_id === 2710220);
    expect(hit?.description).toBe('Mayonnaise, light');
    expect(hit?.portion_summary).toBe('1 cup = 250 g');
  });

  it('resolves 1/2 cup light mayonnaise from the authenticated 1 cup portion', () => {
    const line = adaptedLine('1/2 cup light mayonnaise', 0);
    const analysis = analyzeRecipe(session, [line], 2);
    expect(analysis.rows[0]?.status).toBe('matched');
    expect(analysis.rows[0]?.selected_fdc_id).toBe(2710220);
    const evidence = analysis.preview?.ingredients.find((entry) => entry.line_ref === line.line_ref);
    expect(evidence?.outcome).toBe('calculated');
    expect(evidence?.resolved_grams).toBeCloseTo(125, 5);
  });

  it('presents conversational calories as whole numbers without changing precision elsewhere', () => {
    expect(roundNutrientAmountForPresentation('calories', 186.0009115)).toBe(186);
    expect(roundNutrientAmountForPresentation('sodium', 393.37)).toBe(393);
    expect(roundNutrientAmountForPresentation('protein', 4.7031)).toBe(4.7);
    expect(roundNutrientAmountForPresentation('calcium', 25.1234)).toBe(25.123);
  });

  it('resolves 2 large Gala apples through the source record with a large count portion', () => {
    const line = adaptedLine('2 large Gala apples, diced', 0);
    const analysis = analyzeRecipe(session, [line], 2);
    expect(analysis.rows[0]?.status).toBe('matched');
    expect(analysis.rows[0]?.selected_fdc_id).toBe(168204);
    const evidence = analysis.preview?.ingredients.find((entry) => entry.line_ref === line.line_ref);
    expect(evidence?.outcome).toBe('calculated');
    expect(evidence?.resolved_grams).toBeCloseTo(400, 5);
  });
});
