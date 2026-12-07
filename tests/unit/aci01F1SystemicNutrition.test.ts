/**
 * ACI-01-F1 — systemic nutrition investigation and lifecycle regressions.
 *
 * Uses the REAL pinned USDA bundle for the owner's exact known wordings and the
 * EXISTING Phase 4/5 Apply boundary. No new engine or persistence path.
 */

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';

import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import { analyzeRecipe } from '../../src/core/nutritionV2/phase4/analyzer';
import { buildReviewRows } from '../../src/core/nutritionV2/phase4/rows';
import { INITIAL_PHASE4_STATE, phase4Reducer } from '../../src/core/nutritionV2/phase4/state';
import { phase4SessionIdentity } from '../../src/core/nutritionV2/phase4/types';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { combineAiContributionsWithPreview, type AiNutrientContribution } from '../../src/core/nutritionV2/aiContribution';
import { applyAdvancedNutrition, verifyPersistedNutritionBlock } from '../../src/application/advancedNutritionApply';
import { classifyReviewConfidence, selectBestEffortMatch } from '../../src/core/nutritionV2/matching/confidence';
import { parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from '../../src/utils/markdownParser';
import { resolveRecipeNutritionPresentation } from '../../src/core/nutritionV2/phase5c/presentation';
import { savedReportMeta } from '../../src/core/nutritionV2/phase5c/savedReport';
import type { AdvancedNutritionSession, AdaptedIngredient } from '../../src/core/nutritionV2/phase4/types';
import type { ObsidianRecipe } from '../../src/types';

const BUNDLE_DIR = join(__dirname, '../../data/advanced-nutrition/usda/usda_fdc_1f3e3068a7ae0702f360d1caae40a628');
const BROCCOLI = [
  '6 cups broccoli florets, chopped',
  '2 large apples (finely chopped (I used gala apples))',
  '1/2 cup light mayonnaise',
  '1/2 cup plain Greek yogurt',
  '2 tablespoons honey',
  '1 tablespoon lemon juice',
  '1/4 cup red onion, finely chopped',
  '1/2 cup dried cranberries',
  '1/4 cup sunflower seeds',
  '4 slices bacon, cooked and crumbled',
  '1/2 teaspoon salt',
  '1/4 teaspoon black pepper',
];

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
  if (!parsed.ok) throw new Error(`parse failed: ${line}`);
  return {
    line_ref: `ing:${index}`,
    ingredient: {
      original: line,
      name: parsed.parsed.query,
      line_ref: `ing:${index}`,
      ...(parsed.parsed.amount !== null ? { amount: parsed.parsed.amount } : {}),
      ...(parsed.parsed.raw_unit ? { unit: parsed.parsed.raw_unit } : {}),
    },
  };
}

function observationRecipe(adapted: ReadonlyArray<AdaptedIngredient>): ObsidianRecipe {
  return {
    id: 'aci01f1-broccoli',
    fileName: 'Broccoli Apple Salad.md',
    filePath: 'Recipes/Broccoli Apple Salad.md',
    rawMarkdown: '',
    title: 'Broccoli Apple Salad',
    tags: ['food/recipes'],
    category: 'Salad',
    cuisine: 'American',
    difficulty: 'Easy',
    rating: 5,
    servings: 6,
    ingredients: adapted.map((entry) => ({
      original: entry.ingredient.original,
      name: entry.ingredient.name,
      ...(entry.ingredient.amount !== undefined ? { amount: entry.ingredient.amount } : {}),
      ...(entry.ingredient.unit !== undefined ? { unit: entry.ingredient.unit } : {}),
    })) as never,
    instructions: [{ stepNumber: 1, text: 'Toss all ingredients and chill before serving.' }] as never,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function contribution(
  lineRef: string,
  ingredient: string,
  weight: number,
  calories: number,
  macros: { protein: number; carbohydrates: number; fat: number; fiber: number; sodium: number },
): AiNutrientContribution {
  return {
    line_ref: lineRef,
    ingredient,
    quantity_basis: 'bounded representative edible portion for this authored line',
    weight_grams: weight,
    disposition: 'edible',
    exclusion_role: 'none',
    exclusion_assumption: '',
    classification: 'ai_estimate',
    nutrients: {
      calories: { amount: calories, unit: 'kcal' },
      protein: { amount: macros.protein, unit: 'g' },
      carbohydrates: { amount: macros.carbohydrates, unit: 'g' },
      fat: { amount: macros.fat, unit: 'g' },
      fiber: { amount: macros.fiber, unit: 'g' },
      sodium: { amount: macros.sodium, unit: 'mg' },
    },
    unknown_nutrients: ['calcium', 'iron'],
    assumptions: ['Representative household portion; source identity unavailable.'],
    confidence: 'low',
    sources: [],
  };
}

describe('ACI-01-F1 — systemic source-first resolution', () => {
  it('resolves the exact owner apple, cacao and compound chicken wordings', () => {
    const apple = analyzeRecipe(session, [adaptedLine(BROCCOLI[1], 1)], 6).rows[0];
    expect(apple.status).toBe('matched');
    expect(apple.selected_fdc_id).toBe(168204);
    const applePreview = analyzeRecipe(session, [adaptedLine(BROCCOLI[1], 1)], 6).preview;
    expect(applePreview?.ingredients[0]?.resolved_grams).toBeCloseTo(400, 5);

    const brownSugarReview = session.reviewIngredient({ name: '1/2 cup light brown sugar (packed)' });
    expect(brownSugarReview.outcome).toBe('review_required');
    expect(brownSugarReview.candidates.some((candidate) => candidate.fdc_id === 168833)).toBe(true);
    // The broadened candidate is manual-review evidence only. Removing
    // `light`/`packed` must never manufacture automatic or best-effort authority.
    expect(brownSugarReview.fallback_qualifiers).toEqual(expect.arrayContaining(['light', 'packed']));
    expect(classifyReviewConfidence(brownSugarReview)).toBe('unresolved');
    expect(selectBestEffortMatch(brownSugarReview)).toBeUndefined();

    const cocoaLine = adaptedLine('1 teaspoon unsweetened cacao powder', 3);
    const cocoa = analyzeRecipe(session, [cocoaLine], 8).rows[0];
    expect(cocoa.status).toBe('matched');
    expect(cocoa.selected_fdc_id).toBe(169593);

    const chickenLine = adaptedLine('4 (5-ounce) boneless, skinless chicken breasts', 1);
    const chicken = analyzeRecipe(session, [chickenLine], 4);
    expect(chicken.rows[0]?.status).toBe('matched');
    expect(chicken.rows[0]?.selected_fdc_id).toBe(2646170);
    expect(chicken.preview?.ingredients[0]?.resolved_grams).toBeCloseTo(566.9904625, 5);
  });

  it('persists an AI-estimated unresolved line and reads it back as the same complete coverage', async () => {
    const target = observationRecipe(BROCCOLI.map(adaptedLine));
    const adaptation = adaptRecipe(target);
    if (!adaptation.ok) throw new Error('adapt failed');
    const adapted = adaptation.recipe.adapted;
    const analysis = analyzeRecipe(session, adapted, 6);
    expect(analysis.rows.find((row) => row.original_text === BROCCOLI[1])?.status).toBe('matched');
    expect(analysis.rows.find((row) => row.original_text === BROCCOLI[2])?.status).toBe('matched');

    const unresolved = analysis.preview?.unresolved.map((entry) => entry.line_ref) ?? [];
    expect(unresolved.length).toBeGreaterThan(0);
    const contributions = unresolved.map((ref, index) => {
      const line = adapted.find((entry) => entry.line_ref === ref)!.ingredient.original;
      return contribution(
        ref,
        line,
        index === 0 ? 35 : 32,
        index === 0 ? 204 : 173,
        index === 0
          ? { protein: 7, carbohydrates: 7, fat: 18, fiber: 3, sodium: 3 }
          : { protein: 12, carbohydrates: 0.5, fat: 14, fiber: 0, sodium: 600 },
      );
    });

    let state = phase4Reducer(INITIAL_PHASE4_STATE, {
      type: 'initialize',
      recipeKey: adaptation.recipe.recipe_key,
      sessionIdentity: phase4SessionIdentity(session.metadata()),
      rows: buildReviewRows(session, adapted),
      baseServings: 6,
    });
    state = phase4Reducer(state, {
      type: 'apply_analysis',
      matches: analysis.matches,
      portions: analysis.portions,
      countPortions: analysis.countPortions,
      householdPortions: analysis.householdPortions,
      preview: analysis.preview,
    });
    state = phase4Reducer(state, {
      type: 'accept_ai_nutrition',
      recipeKey: state.recipeKey!,
      servings: 6,
      contributions,
    });
    const combined = combineAiContributionsWithPreview(analysis.preview!, contributions);
    state = phase4Reducer(state, {
      type: 'preview_succeeded',
      seq: state.operationSeq,
      recipeKey: state.recipeKey!,
      preview: combined,
    });

    const directory = mkdtempSync(join(tmpdir(), 'aci01f1-lifecycle-'));
    const file = join(directory, 'Broccoli Apple Salad.md');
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
      if (!written) throw new Error('write was not called');
      const markdown = readFileSync(file, 'utf8');
      const parsed = parseObsidianRecipeMarkdown(markdown, written.fileName, written.filePath);
      const presentation = resolveRecipeNutritionPresentation(parsed);
      const meta = savedReportMeta(presentation.advanced!);
      expect(meta.resolved_count).toBe(12);
      expect(meta.unresolved_count).toBe(0);
      expect(presentation.advanced_resolved_count).toBe(12);
      expect(presentation.advanced_unresolved_count).toBe(0);
      expect(verifyPersistedNutritionBlock(markdown, written, written.codexNutrition!)).toBe(true);
      const altered = {
        ...parsed,
        codexNutrition: { ...(parsed.codexNutrition as unknown as Record<string, unknown>), servings: 5 },
      } as unknown as ObsidianRecipe;
      expect(verifyPersistedNutritionBlock(serializeRecipeToObsidianMarkdown(altered), written, written.codexNutrition!)).toBe(false);
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60000);
});
