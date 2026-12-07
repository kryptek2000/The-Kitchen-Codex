/**
 * NUT-INTEL-01 — Tier-C estimates cross the existing Apply boundary.
 *
 * Proves a validated `ai_estimate` contribution for an otherwise unresolved
 * line:
 *   - is accepted by the genuine Phase 4 working state;
 *   - makes the genuine Phase 5 preview authorization eligible;
 *   - is persisted by the existing Phase 5B Apply coordinator, not a parallel
 *     writer;
 *   - appears in the serialized codex_nutrition block with honest
 *     `ai_estimate` provenance and no fabricated USDA identity.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

import { buildCalculationBundle } from '../fixtures/usdaCalculationFixtures';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { buildCalculationRequest, buildReviewRows } from '../../src/core/nutritionV2/phase4/rows';
import { INITIAL_PHASE4_STATE, phase4Reducer } from '../../src/core/nutritionV2/phase4/state';
import { phase4SessionIdentity } from '../../src/core/nutritionV2/phase4/types';
import { combineAiContributionsWithPreview, type AiNutrientContribution } from '../../src/core/nutritionV2/aiContribution';
import { previewNutritionApplyEligibility } from '../../src/core/nutritionV2/phase5';
import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import {
  createNutritionWriteAuthority,
  validateNutritionWriteAuthority,
} from '../../src/core/shiso/nutritionWriteAuthority';
import {
  parseObsidianRecipeMarkdown,
  parseIngredientLine,
  serializeRecipeToObsidianMarkdown,
} from '../../src/utils/markdownParser';
import { decodeCodexNutrition } from '../../src/core/nutritionV2/validate';
import { resolveRecipeNutritionPresentation } from '../../src/core/nutritionV2/phase5c/presentation';
import { savedReportMeta } from '../../src/core/nutritionV2/phase5c/savedReport';
import type { AdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/types';
import type { ObsidianRecipe } from '../../src/types';

const BUNDLE = buildCalculationBundle([
  {
    fdcId: 9001,
    dataType: 'sr_legacy',
    description: 'Mystery, raw',
    nutrients: { calories: 100, protein: 1 },
    portions: [{ usda_portion_id: 1, amount: 1, measure: 'cup', gram_weight: 100, sequence: 1 }],
  },
]);
const sessionResult = createAdvancedNutritionSession(BUNDLE.manifest, BUNDLE.records);
if (!sessionResult.ok) throw new Error('session failed');
const session: AdvancedNutritionSession = sessionResult.session;

function structured(line: string): Record<string, unknown> {
  const parsed = parseIngredientLine(line);
  const output: Record<string, unknown> = { original: parsed.original, name: parsed.name };
  if (parsed.amount !== null) output.amount = parsed.amount;
  if (parsed.unit) output.unit = parsed.unit;
  return output;
}

function recipe(): ObsidianRecipe {
  return {
    id: 'estimate-apply',
    fileName: 'EstimateApply.md',
    filePath: 'Recipes/EstimateApply.md',
    rawMarkdown: '',
    title: 'Estimate Apply',
    tags: ['food/recipes'],
    category: 'Dinner',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 4,
    servings: 2,
    ingredients: [structured('1 cup Zzz')] as never,
    instructions: [{ stepNumber: 1, text: 'Combine and serve.' }] as never,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function contribution(lineRef: string, ingredient: string): AiNutrientContribution {
  return {
    line_ref: lineRef,
    ingredient,
    quantity_basis: 'one cup; representative edible household weight',
    weight_grams: 120,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    nutrients: {
      calories: { amount: 160, unit: 'kcal' },
      protein: { amount: 3, unit: 'g' },
      fat: { amount: 5, unit: 'g' },
      carbohydrates: { amount: 24, unit: 'g' },
    },
    unknown_nutrients: ['fiber', 'sodium'],
    assumptions: ['Representative edible household weight; USDA identity unavailable.'],
    confidence: 'low',
    sources: [],
  };
}

describe('NUT-INTEL-01 — estimated nutrition uses the existing Apply path', () => {
  it('authorizes, applies and serializes a validated AI estimate', async () => {
    const target = recipe();
    const adaptation = adaptRecipe(target);
    if (!adaptation.ok) throw new Error('adapt failed');
    const adapted = adaptation.recipe.adapted;
    const lineRef = adapted[0].line_ref;
    let state = phase4Reducer(INITIAL_PHASE4_STATE, {
      type: 'initialize',
      recipeKey: adaptation.recipe.recipe_key,
      sessionIdentity: phase4SessionIdentity(session.metadata()),
      rows: buildReviewRows(session, adapted),
      baseServings: adaptation.recipe.base_servings,
    });
    const calculated = session.calculate(buildCalculationRequest(adapted, state));
    if (!calculated.ok) throw new Error('calculation failed');
    expect(calculated.preview.status).not.toBe('complete');
    expect(calculated.preview.unresolved.some((entry) => entry.line_ref === lineRef)).toBe(true);

    const estimate = contribution(lineRef, adapted[0].ingredient.original);
    const combined = combineAiContributionsWithPreview(calculated.preview, [estimate]);
    state = phase4Reducer(state, {
      type: 'accept_ai_nutrition',
      recipeKey: adaptation.recipe.recipe_key,
      servings: adaptation.recipe.base_servings,
      contributions: [estimate],
    });
    state = phase4Reducer(state, {
      type: 'preview_succeeded',
      seq: state.operationSeq,
      recipeKey: adaptation.recipe.recipe_key,
      preview: combined,
    });

    expect(previewNutritionApplyEligibility({
      session,
      recipe: target,
      state,
    })).toBe(true);

    const directory = mkdtempSync(join(tmpdir(), 'tkc-nut-intel-apply-'));
    const file = join(directory, 'EstimateApply.md');
    let written: ObsidianRecipe | null = null;
    try {
      const applied = await applyAdvancedNutrition({
        session,
        recipe: target,
        state,
        expectedMode: 'create',
        write: async (updated) => {
          written = updated;
          writeFileSync(file, serializeRecipeToObsidianMarkdown(updated), 'utf8');
        },
        readBack: async () => readFileSync(file, 'utf8'),
      });
      expect(applied.ok).toBe(true);
    } finally {
      // Read the actual disposable Markdown before removing the temporary dir.
      if (!written) throw new Error('write was not called');
      const markdown = readFileSync(file, 'utf8');
      const parsed = parseObsidianRecipeMarkdown(markdown, written.fileName, written.filePath);
      const decoded = decodeCodexNutrition(parsed.codexNutrition);
      expect(decoded.kind).toBe('v5');
      if (decoded.kind !== 'v5') return;
      const ai = decoded.value.ai_contributions ?? [];
      expect(ai).toHaveLength(1);
      expect(ai[0].line_ref).toBe(lineRef);
      expect(ai[0].classification).toBe('ai_estimate');
      expect(ai[0].sources).toEqual([]);
      expect(ai[0].assumptions.length).toBeGreaterThan(0);
      expect(markdown).toContain('ai_estimate');
      expect(markdown).not.toContain('fdc_id');

      // The persisted AI contribution must be the SAME canonical result every
      // surface reads after reopening: saved presentation/report resolve the
      // estimated line and leave nothing unresolved.
      const presentation = resolveRecipeNutritionPresentation(parsed);
      expect(presentation.advanced_resolved_count).toBe(1);
      expect(presentation.advanced_unresolved_count).toBe(0);
      // Ingredient coverage is complete; nutrient coverage may remain partial
      // because the estimate intentionally leaves some nutrients unknown.
      expect(presentation.advanced_complete).toBe(false);
      const meta = savedReportMeta(decoded.value);
      expect(meta.resolved_count).toBe(1);
      expect(meta.unresolved_count).toBe(0);
      expect(meta.complete).toBe(true);

      // The same existing standing-authority boundary accepts the nutrition-only
      // AI-estimate block. This is the Save path the card's automatic standing
      // transaction uses after Apply.
      const created = createNutritionWriteAuthority({
        base: target,
        reviewed: target,
        applied: written,
        vaultScope: 'vault:test',
        operationId: 'nutrition-op-ai-estimate',
      });
      expect(created.ok).toBe(true);
      if (created.ok) {
        const validated = validateNutritionWriteAuthority({
          authority: created.authority,
          base: target,
          working: written,
          vaultScope: 'vault:test',
        });
        expect(validated.ok).toBe(true);
        if (validated.ok) expect(validated.kind).toBe('nutrition_only');
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
