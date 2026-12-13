import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import { deriveNutritionCoverage } from '../../src/core/shiso/nutritionCoverage';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { toShisoRecipeView } from '../../src/application-ui/useShisoRecipeContext';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import type { AdvancedNutritionSession } from '../../src/core/nutritionV2/phase4';
import type { ObsidianRecipe } from '../../src/types';

const ROOT = process.cwd();
const BUNDLE_DIR = join(ROOT, 'data/advanced-nutrition/usda', USDA_BUNDLE_RELEASE_LOCK.bundle_release);
const LINES = [
  '2 cups chopped vegetables (such as red onion, bell pepper, mushrooms or broccoli)',
  '1 pound breakfast sausage or Italian sausage',
  '2 pinches salt',
  '2 teaspoons unsalted butter',
  '8 burrito-size tortillas',
  '2 cups shredded cheddar cheese (or Monterey Jack)',
  '8 large eggs',
  '1 cup milk',
];
const OWNER_ANSWERS = "Vegetables: 1 cup chopped red onion and 1 cup chopped bell pepper. Sausage: breakfast sausage. Cheese: sharp cheddar only. Salt: regular table salt. Tortillas: standard burrito-size flour tortillas. Estimate salt and tortilla weights only when defensible. Do not Apply or Save.";
const INITIAL_REQUEST = "SHISO, investigate the unresolved nutrition for my Breakfast Burritos recipe. Use your available tools to identify the correct ingredients, find authenticated USDA sources, and resolve everything you can confidently resolve. Reject inappropriate food matches. Don't guess which ingredient alternatives I used. If you need information from me, ask one consolidated question covering all outstanding choices. Show me exactly what you've accomplished and what remains unresolved. Do not Apply or Save anything yet.";

let session: AdvancedNutritionSession;

beforeAll(async () => {
  const composed = await composeAdvancedNutritionSessionFromBundle({
    files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name) => ({
      name,
      bytes: new Uint8Array(readFileSync(join(BUNDLE_DIR, name))),
    })),
  } as never);
  if (!composed.ok) throw new Error('authenticated USDA fixture did not load');
  session = composed.session;
}, 180000);

function liveRecipe(): ObsidianRecipe {
  return {
    id: 'breakfast-live',
    fileName: 'Breakfast Burritos.md',
    filePath: 'Recipes/Breakfast Burritos.md',
    rawMarkdown: '',
    title: 'Breakfast Burritos',
    tags: ['food/recipes'],
    category: 'Breakfast',
    cuisine: 'Mexican',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    ingredients: LINES.map((original) => {
      const parsed = parseIngredient(original);
      return {
        original,
        name: parsed.ok ? parsed.parsed.query : original,
        ...(parsed.ok && parsed.parsed.amount !== null ? { amount: parsed.parsed.amount } : {}),
        ...(parsed.ok && parsed.parsed.raw_unit !== undefined ? { unit: parsed.parsed.raw_unit } : {}),
      };
    }),
    instructions: [{ text: 'Cook the filling and fill the tortillas.' }],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function liveToolContext(recipe: ObsidianRecipe) {
  const view = toShisoRecipeView(recipe);
  if (view === null) throw new Error('recipe view failed');
  const controller = createShisoNutritionReviewController(recipe, session);
  if (controller === null) throw new Error('review controller failed');
  let analyzed = false;
  const toolContext = {
    session,
    recipe: view,
    get nutrition() { return analyzed ? controller.getSnapshot() : null; },
    runAnalysis: () => {
      analyzed = true;
      return controller.analyze();
    },
    acceptNutritionContributions: () => true,
    applyNutritionSourceSelection: (input: never) => controller.selectUsdaNutritionSource(input),
  } as never;
  return { controller, toolContext };
}

const network = {
  request: async () => ({ status: 200, ok: true, data: {} }),
  get: async () => ({ status: 200, ok: true, data: {} }),
  post: async () => ({ status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'unused', model_invocations_used: 1, tool_calls_used: 1 } }),
} as never;

const context = {
  recipe: { title: 'Breakfast Burritos', ingredientCount: 8, stepCount: 1, servings: 4 },
  nutrition: { available: false, summary: null, unresolvedCount: 8, needsAmountCount: 0, needsMatchCount: 8, unsavedWorkingReview: false },
  recipeKey: 'breakfast-live',
  sessionIdentity: 'session-breakfast-live',
};

describe('SHISO live acceptance — self-initialized real-catalogue investigation', () => {
  it('initializes without Advanced Nutrition, selects defensible real USDA lines, and asks once', async () => {
    const recipe = liveRecipe();
    const { controller, toolContext } = liveToolContext(recipe);
    const outcome = await runShisoConversationTurn({ network, context, toolContext }, initialShisoConversation(), INITIAL_REQUEST);

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toContain('run_nutrition_analysis');
    expect(outcome.toolsUsed).toContain('investigate_unresolved_ingredients');
    expect(outcome.toolsUsed).toContain('select_usda_nutrition_source');
    expect(outcome.toolsUsed).not.toContain('apply_nutrition_review');
    expect(outcome.toolsUsed).not.toContain('save_working_recipe');
    expect(outcome.message).toMatch(/completed a bounded source-first pass/i);
    // The 2 tsp butter portion now resolves automatically through the
    // material volume-portion tolerance, so only cheddar needs an explicit
    // source selection in this turn. Both rows are still asserted below.
    expect(outcome.message).toMatch(/I selected .*Cheese, cheddar/i);
    expect(outcome.message).toMatch(/consolidated choice set|which did you actually use|authored amount is already stated|validated estimate/i);
    expect(outcome.message).toMatch(/chopped vegetables/i);
    expect(outcome.message).toMatch(/breakfast sausage/i);
    expect(outcome.message).toMatch(/pinches salt/i);
    expect(outcome.message).toMatch(/“8 burrito-size tortillas”.*(authored amount is already stated|validated estimate|what gram weight)/i);
    expect(outcome.message).not.toMatch(/Open Advanced Nutrition/i);

    const rows = controller.getSnapshot()!.rows;
    const butter = rows.find((row) => row.original_text.includes('unsalted butter'));
    const cheddar = rows.find((row) => row.original_text.includes('cheddar cheese'));
    expect(butter).toMatchObject({ status: 'matched', selected_description: 'Butter, without salt', resolved_grams: 9.466666666666667 });
    expect(cheddar).toMatchObject({ status: 'matched', selected_description: 'Cheese, cheddar', resolved_grams: 210 });
    const tortillas = rows.find((row) => row.original_text.includes('burrito-size tortillas'));
    expect(tortillas?.status).not.toBe('matched');
    expect(tortillas?.selected_fdc_id ?? null).toBeNull();
    expect(rows.filter((row) => row.status !== 'matched').length).toBeGreaterThan(0);
  }, 180000);

  it('processes the exact owner answers without losing the four verified real-catalogue selections', async () => {
    const recipe = liveRecipe();
    const { controller, toolContext } = liveToolContext(recipe);
    const initial = await runShisoConversationTurn({ network, context, toolContext }, initialShisoConversation(), INITIAL_REQUEST);
    expect(initial.ok).toBe(true);
    expect(controller.getSnapshot()!.rows.filter((row) => row.status === 'matched')).toHaveLength(4);

    const continuation = await runShisoConversationTurn(
      { network, context, toolContext },
      initial.state,
      OWNER_ANSWERS,
    );

    expect(continuation.ok).toBe(true);
    expect(continuation.message).toMatch(/I processed your answers/i);
    expect(continuation.message).toMatch(/No new authenticated source could be selected without guessing/i);
    expect(continuation.message).toMatch(/multi-ingredient mixture/i);
    expect(continuation.message).toMatch(/breakfast sausage/i);
    expect(continuation.message).toMatch(/no authenticated per-item count portion|no authenticated mass portion/i);
    expect(continuation.message).toMatch(/pinches/i);
    expect(continuation.message).toMatch(/per-item count portion/i);
    expect(continuation.message).toMatch(/sharp cheddar/i);
    expect(continuation.message).toMatch(/existing Cheese, cheddar selection remains/i);
    expect(continuation.message).toMatch(/Previously verified selections remain attached/i);
    expect(continuation.message).toMatch(/Butter, without salt/);
    expect(continuation.message).toMatch(/Cheese, cheddar/);
    expect(continuation.message).toMatch(/4 of 8 ingredient lines are source-backed/i);
    expect(continuation.message).toMatch(/Nothing was applied or saved/i);
    expect(continuation.toolsUsed).not.toContain('apply_nutrition_review');
    expect(continuation.toolsUsed).not.toContain('save_working_recipe');

    const rows = controller.getSnapshot()!.rows;
    expect(rows.filter((row) => row.status === 'matched')).toHaveLength(4);
    expect(rows.find((row) => row.original_text.includes('unsalted butter'))).toMatchObject({ status: 'matched', selected_description: 'Butter, without salt' });
    expect(rows.find((row) => row.original_text.includes('cheddar cheese'))).toMatchObject({ status: 'matched', selected_description: 'Cheese, cheddar' });
    expect(rows.find((row) => row.original_text.includes('breakfast sausage'))?.status).not.toBe('matched');
    expect(rows.find((row) => row.original_text.includes('burrito-size tortillas'))?.status).not.toBe('matched');
  }, 180000);

  it('hydrates a saved AI contribution into the independent SHISO review instead of starting from a blank review', () => {
    const recipe = liveRecipe();
    const { toolContext } = liveToolContext(recipe);
    const session = (toolContext as unknown as { session: AdvancedNutritionSession | null }).session;
    expect(session).not.toBeNull();
    const base = createShisoNutritionReviewController(recipe, session!)!;
    const salt = base.getSnapshot()!.rows.find((row) => row.original_text.includes('pinches salt'));
    expect(salt).toBeTruthy();
    const lineRef = salt!.line_ref;
    const savedBlock = {
      schema: 5,
      basis: 'total',
      servings: 4,
      status: 'partial',
      computed_at: '2026-12-13T00:00:00.000Z',
      ingredient_digest: `sha256:${'0'.repeat(64)}`,
      dv_standard: 'fda_adult_4plus_2020',
      sources: ['ai_estimate'],
      source_releases: {},
      nutrient_scope: ['calories'],
      nutrients: {},
      ingredients: [],
      unresolved: [],
      ai_contributions: [{
        line_ref: lineRef,
        ingredient: salt!.original_text,
        quantity_basis: 'Two pinches of table salt, estimated as 0.8 g total.',
        weight_grams: 0.8,
        disposition: 'edible',
        exclusion_role: 'none',
        exclusion_assumption: '',
        classification: 'ai_estimate',
        nutrients: { calories: { amount: 0, unit: 'kcal' } },
        unknown_nutrients: [],
        assumptions: ['Two pinches of table salt estimated at 0.4 g each.'],
        confidence: 'medium',
        sources: [],
      }],
    };
    const hydrated = createShisoNutritionReviewController(recipe, session!, undefined, savedBlock as never);
    expect(hydrated).not.toBeNull();
    const snapshot = hydrated!.getSnapshot()!;
    const coverage = deriveNutritionCoverage(snapshot.rows, snapshot.aiContributions);
    const hydratedSalt = coverage.lines.find((line) => line.line_ref === lineRef);
    expect(hydratedSalt?.contribution?.classification).toBe('ai_estimate');
    expect(hydratedSalt?.resolved).toBe(true);
    expect(snapshot.aiContributions).toHaveLength(1);
  }, 180000);
});
