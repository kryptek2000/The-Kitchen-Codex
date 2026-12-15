/**
 * NUT-INTEL-01-LA1 — SHISO canonical nutrition totals.
 *
 * OFFLINE. The saved block is a synthetic owner-equivalent fixture, not the
 * owner's personal recipe. It pins the blocked behavior: SHISO could confirm
 * coverage/save but had no canonical nutrient totals to report.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import { buildSavedNutritionObservation } from '../../src/application/shisoNutritionObservation';
import type { CodexNutritionV1 } from '../../src/core/nutritionV2/schema';
import { DV_STANDARD_ID } from '../../src/core/nutritionV2/dailyValues';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { recipeIdentityOf } from '../../src/core/shiso/saveAuthorization';
import {
  parseObsidianRecipeMarkdown,
  serializeRecipeToObsidianMarkdown,
} from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';

const DIGEST = `sha256:${'b'.repeat(64)}`;
const LINES = [
  '1 cup sliced strawberries',
  '4 cups baby spinach',
  '50 g feta cheese',
  '100 g pecans',
  '2 tbsp honey',
  '2 tbsp balsamic vinegar',
  '1 cup blueberries',
];
const adapted = adaptRecipe({ ingredients: LINES.map((name) => ({ name })) });
if (!adapted.ok) throw new Error('fixture did not adapt');
const REFS = adapted.recipe.adapted.map((entry) => entry.line_ref);

beforeAll(async () => { await hydrateAiSelections({ get: async () => null }); });

function block(): CodexNutritionV1 {
  const nutrition = (amount: number, unit: 'kcal' | 'g' | 'mg') => ({
    amount,
    unit,
    status: 'complete' as const,
    coverage: 1,
    covered_ingredient_count: 7,
    measurable_ingredient_count: 7,
  });
  return {
    schema: 1,
    basis: 'total',
    servings: 4,
    status: 'complete',
    computed_at: '2026-12-05T20:00:00.000Z',
    ingredient_digest: DIGEST,
    dv_standard: DV_STANDARD_ID,
    sources: ['usda_fdc'],
    source_releases: { usda_fdc: '2026-04' },
    nutrient_scope: ['calories', 'protein', 'carbohydrates', 'fat', 'fiber', 'sodium'],
    nutrients: {
      calories: nutrition(1667, 'kcal'),
      protein: nutrition(31.1, 'g'),
      carbohydrates: nutrition(194.4, 'g'),
      fat: nutrition(87.8, 'g'),
      fiber: nutrition(23.9, 'g'),
      sodium: nutrition(953, 'mg'),
    },
    ingredients: REFS.map((line_ref) => ({
      line_ref,
      source: 'usda_fdc' as const,
      source_food_id: '1000',
      source_release: '2026-04',
      match_status: 'confirmed' as const,
      resolved: true,
      user_confirmed: true,
    })),
    unresolved: [],
  };
}

function savedRecipe(): Partial<ObsidianRecipe> {
  const codex = block();
  return {
    id: 'strawberry-spinach',
    fileName: 'Strawberry-Spinach-Salad.md',
    filePath: 'Recipes/Strawberry-Spinach-Salad.md',
    rawMarkdown: '',
    title: '15-Minute Strawberry Spinach Salad',
    tags: ['food/recipes'],
    category: 'Salad',
    cuisine: 'American',
    difficulty: 'Easy',
    rating: 0,
    servings: 4,
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
    ingredients: LINES.map((line) => ({
      original: line,
      name: line,
    })),
    instructions: [{ stepNumber: 1, text: 'Toss.' }],
    codexNutrition: codex,
    frontmatter: { codex_nutrition: codex },
  };
}

function context(overrides: Partial<ShisoToolContext> = {}): ShisoToolContext {
  const recipe = savedRecipe();
  return {
    session: null,
    recipe: {
      identity: recipeIdentityOf(recipe),
      title: recipe.title!,
      servings: 4,
      ingredients: REFS.map((line_ref, index) => ({
        text: LINES[index],
        name: LINES[index],
        line_ref,
      })),
      instructions: [{ text: 'Toss.' }],
    },
    nutrition: null,
    getSavedNutritionRecipe: () => recipe,
    getSavedNutritionRecipeIdentity: () => recipeIdentityOf(recipe),
    ...overrides,
  } as ShisoToolContext;
}

describe('NUT-INTEL-01-LA1 — SHISO canonical saved totals', () => {
  it('reproduces the blocked behavior: saved nutrition is readable without an open Advanced review', async () => {
    const observation = await executeShisoTool({ tool: 'get_nutrition_review' }, context());
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.data['saved_nutrition']).toBeDefined();
    const saved = observation.data['saved_nutrition'] as Record<string, unknown>;
    expect(saved['state']).toBe('saved');
    expect((saved['servings'] as Record<string, unknown>)['base']).toBe(4);
    expect(saved['coverage']).toMatchObject({ source_backed: 7, ai_estimated: 0 });
    const totals = saved['totals'] as Record<string, unknown>;
    const entire = totals['entire_recipe'] as Record<string, unknown>;
    const perServing = totals['per_serving'] as Record<string, unknown>;
    expect(entire['calories']).toBe(1667);
    // Canonical tool observations keep exact precision; the compact
    // conversational block is rounded separately below.
    expect(perServing['calories']).toBeCloseTo(416.75, 5);
    expect(perServing['protein']).toBeCloseTo(7.775, 5);
    expect(perServing['carbohydrates']).toBeCloseTo(48.6, 5);
    expect(perServing['fat']).toBeCloseTo(21.95, 5);
    expect(perServing['fiber']).toBeCloseTo(5.975, 5);
    expect(perServing['sodium']).toBeCloseTo(238.25, 5);
    // Presentation projection is rounded without altering the canonical total.
    const display = observation.data['display_totals'] as Record<string, unknown>;
    expect((display['per_serving'] as Record<string, unknown>)['calories']).toBe(417);

    const current = await executeShisoTool({ tool: 'get_current_recipe' }, context());
    expect(current.ok).toBe(true);
    if (!current.ok) return;
    const compact = current.data['nutrition'] as Record<string, unknown>;
    expect(compact['state']).toBe('saved');
    expect((compact['per_serving'] as Record<string, unknown>)['calories']).toBe(417);
  });

  it('returns the newly saved totals from save_working_recipe in the same turn', async () => {
    let saved: Partial<ObsidianRecipe> | null = null;
    const ctx = context({
      saveWorkingRecipe: async () => {
        saved = savedRecipe();
        return { ok: true, saved: true, message: 'Saved.' };
      },
      getSavedNutritionRecipe: () => saved,
    });
    const observation = await executeShisoTool({ tool: 'save_working_recipe' }, ctx);
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    expect(observation.data['saved_nutrition']).toBeDefined();
    const savedObservation = observation.data['saved_nutrition'] as Record<string, unknown>;
    expect(savedObservation['state']).toBe('saved');
    expect((savedObservation['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({
      calories: 1667,
      protein: 31.1,
      carbohydrates: 194.4,
      fat: 87.8,
      fiber: 23.9,
      sodium: 953,
    });

    // The SAME context's turn-start nutrition snapshot is still absent; the live
    // saved owner must now answer the follow-up question with the new values.
    const question = await executeShisoTool({ tool: 'get_nutrition_review' }, ctx);
    expect(question.ok).toBe(true);
    if (!question.ok) return;
    const answered = question.data['saved_nutrition'] as Record<string, unknown>;
    expect(answered['state']).toBe('saved');
    expect(
      ((answered['totals'] as Record<string, unknown>)['per_serving'] as Record<string, unknown>)['calories'],
    ).toBeCloseTo(416.75, 5);
  });

  it('distinguishes an applied working copy from a calculated-only review', async () => {
    const preview = {
      calculation_schema: 1,
      calculation_version: 'test',
      bundle_release: '2026-04',
      catalog_digest: 'catalog',
      nutrient_map_version: 'map',
      servings: 4,
      ingredient_digest: DIGEST,
      nutrient_scope: ['calories', 'protein'],
      basis: 'total',
      status: 'complete',
      totals: {
        calories: { amount: 1400, unit: 'kcal', coverage: 1, covered_ingredient_count: 7, measurable_ingredient_count: 7, status: 'complete' },
        protein: { amount: 28, unit: 'g', coverage: 1, covered_ingredient_count: 7, measurable_ingredient_count: 7, status: 'complete' },
      },
      ingredients: REFS.map((line_ref) => ({ line_ref, original_text: line_ref, outcome: 'calculated' })),
      unresolved: [],
      advisory_only: true,
      application_authorized: false,
    };
    const rows = REFS.map((line_ref) => ({ line_ref, original_text: line_ref, status: 'matched' }));
    const applied = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({
        nutrition: {
          rows: rows as never,
          summary: '7 of 7',
          unsaved: true,
          workingCopyApplied: true,
          preview: preview as never,
        },
      }),
    );
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.data['nutrition_state']).toBe('working_applied');
    const active = applied.data['active_nutrition'] as Record<string, unknown>;
    expect(active['state']).toBe('working_applied');
    expect((active['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({ calories: 1400 });
    const committed = applied.data['saved_nutrition'] as Record<string, unknown>;
    expect(committed['state']).toBe('saved');
    // B1: the committed observation must remain the OLD saved block while the
    // applied working copy reports the new values.
    expect((committed['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({ calories: 1667 });

    const noSaved = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({
        nutrition: {
          rows: rows as never,
          summary: '7 of 7',
          unsaved: true,
          workingCopyApplied: true,
          preview: preview as never,
        },
        getSavedNutritionRecipe: () => null,
      }),
    );
    expect(noSaved.ok).toBe(true);
    if (!noSaved.ok) return;
    expect(noSaved.data['saved_nutrition']).toBeNull();
    expect((noSaved.data['active_nutrition'] as Record<string, unknown>)['state']).toBe('working_applied');

    const calculated = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({
        nutrition: {
          rows: rows as never,
          summary: '7 of 7',
          unsaved: true,
          workingCopyApplied: false,
          preview: preview as never,
        },
      }),
    );
    expect(calculated.ok).toBe(true);
    if (!calculated.ok) return;
    expect(calculated.data['nutrition_state']).toBe('saved');
    const working = calculated.data['working_review'] as Record<string, unknown>;
    expect(working['state']).toBe('working_unsaved');
  });

  it('does not publish a failed save as committed nutrition', async () => {
    const preview = {
      calculation_schema: 1,
      calculation_version: 'test',
      bundle_release: '2026-04',
      catalog_digest: 'catalog',
      nutrient_map_version: 'map',
      servings: 4,
      ingredient_digest: DIGEST,
      nutrient_scope: ['calories'],
      basis: 'total',
      status: 'complete',
      totals: {
        calories: { amount: 1400, unit: 'kcal', coverage: 1, covered_ingredient_count: 7, measurable_ingredient_count: 7, status: 'complete' },
      },
      ingredients: REFS.map((line_ref) => ({ line_ref, original_text: line_ref, outcome: 'calculated' })),
      unresolved: [],
      advisory_only: true,
      application_authorized: false,
    };
    const rows = REFS.map((line_ref) => ({ line_ref, original_text: line_ref, status: 'matched' }));
    const ctx = context({
      nutrition: {
        rows: rows as never,
        summary: '7 of 7',
        unsaved: true,
        workingCopyApplied: true,
        preview: preview as never,
      },
      saveWorkingRecipe: async () => ({
        ok: false,
        saved: false,
        reason_code: 'write_failed',
        message: 'The recipe could not be saved to the vault.',
      }),
    });
    const save = await executeShisoTool({ tool: 'save_working_recipe' }, ctx);
    expect(save.ok).toBe(false);
    if (save.ok) return;
    expect((save as { code?: string }).code).toBe('save_unavailable');

    const review = await executeShisoTool({ tool: 'get_nutrition_review' }, ctx);
    expect(review.ok).toBe(true);
    if (!review.ok) return;
    const saved = review.data['saved_nutrition'] as Record<string, unknown>;
    expect(saved['state']).toBe('saved');
    expect((saved['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({ calories: 1667 });
    expect((review.data['active_nutrition'] as Record<string, unknown>)['state']).toBe('working_applied');
  });

  it('preserves partial, missing and stale saved values without promoting them to complete', async () => {
    const partial = block();
    partial.status = 'partial';
    delete partial.nutrients.protein;
    partial.ingredients = partial.ingredients.filter((entry) => entry.line_ref !== REFS[6]);
    partial.unresolved = [{ line_ref: REFS[6], reason: 'no_mass' }];
    const recipe = savedRecipe();
    recipe.codexNutrition = partial;
    recipe.frontmatter = { codex_nutrition: partial };
    const observation = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({ getSavedNutritionRecipe: () => recipe }),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    const saved = observation.data['saved_nutrition'] as Record<string, unknown>;
    expect(saved['state']).toBe('saved');
    expect(saved['complete']).toBe(false);
    expect(saved['totals_complete']).toBe(false);
    const totals = saved['totals'] as Record<string, unknown>;
    expect((totals['entire_recipe'] as Record<string, unknown>)['protein']).toBeNull();
    const nutrients = saved['nutrients'] as Record<string, unknown>;
    const protein = (nutrients['entire_recipe'] as Array<Record<string, unknown>>).find((entry) => entry['id'] === 'protein');
    expect(protein?.['coverage']).toBe('missing');
    expect((saved['coverage'] as Record<string, unknown>)['unresolved']).toBe(1);
    expect((saved['unresolved_lines'] as Array<Record<string, unknown>>)[0]).toMatchObject({
      line_ref: REFS[6],
      label: LINES[6],
      reason: 'no_mass',
    });

    recipe.servings = 2;
    const baseContext = context({ getSavedNutritionRecipe: () => recipe });
    const staleContext: ShisoToolContext = {
      ...baseContext,
      recipe: {
        ...baseContext.recipe!,
        servings: 2,
      },
    };
    const staleObservation = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      staleContext,
    );
    expect(staleObservation.ok).toBe(true);
    if (!staleObservation.ok) return;
    const stale = staleObservation.data['saved_nutrition'] as Record<string, unknown>;
    expect(stale['state']).toBe('saved_stale');
    expect(stale['current']).toBe(false);
    expect((stale['servings'] as Record<string, unknown>)['base']).toBe(4);
    expect((stale['servings'] as Record<string, unknown>)['current_recipe']).toBe(2);
    expect(
      ((stale['totals'] as Record<string, unknown>)['per_serving'] as Record<string, unknown>)['calories'],
    ).toBeCloseTo(416.75, 5);
    expect(String((stale['notes'] as string[]).join(' '))).toMatch(/stale/i);
  });

  it('reads the same canonical totals back from serialized Markdown', () => {
    const markdown = serializeRecipeToObsidianMarkdown(savedRecipe() as ObsidianRecipe);
    const reopened = parseObsidianRecipeMarkdown(
      markdown,
      'Strawberry-Spinach-Salad.md',
      'Recipes/Strawberry-Spinach-Salad.md',
    );
    expect(reopened.codexNutrition).toBeDefined();
    const observation = buildSavedNutritionObservation(reopened, 4);
    expect(observation).not.toBeNull();
    if (observation === null) return;
    expect(observation.state).toBe('saved');
    expect(observation.totals.entire_recipe.calories).toBe(1667);
    expect(observation.totals.per_serving.calories).toBeCloseTo(416.75, 5);
    expect(observation.totals.per_serving.protein).toBeCloseTo(7.775, 5);
    expect(observation.coverage.unresolved).toBe(0);
  });

  it('keeps saved nutrition for the same recipe identity across an ingredient revision', async () => {
    const recipe = savedRecipe();
    const correctedRefs = REFS.map((line_ref, index) =>
      index === 0 ? `${line_ref}:corrected` : line_ref,
    );
    const observation = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({
        recipe: {
          identity: recipeIdentityOf(recipe),
          title: recipe.title!,
          servings: 4,
          ingredients: LINES.map((line, index) => ({
            text: line,
            name: line,
            line_ref: correctedRefs[index],
          })),
          instructions: [{ text: 'Toss.' }],
        },
      }),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    const saved = observation.data['saved_nutrition'] as Record<string, unknown>;
    expect(saved['state']).toBe('saved_stale');
    expect(saved['current']).toBe(false);
    expect((saved['totals'] as Record<string, unknown>)['entire_recipe']).toMatchObject({ calories: 1667 });
  });

  it('never exposes another recipe identity through the saved-nutrition port', async () => {
    const other = savedRecipe();
    other.id = 'a-different-recipe';
    other.fileName = 'A-Different-Recipe.md';
    other.filePath = 'Recipes/A-Different-Recipe.md';
    other.title = 'A Different Recipe';
    other.ingredients = [
      { original: '1 cup rice', name: 'rice' },
    ];
    const observation = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({
        getSavedNutritionRecipe: () => other,
        getSavedNutritionRecipeIdentity: () => recipeIdentityOf(other),
      }),
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) return;
    const saved = observation.data['saved_nutrition'] as Record<string, unknown> | undefined;
    expect(saved?.['available']).not.toBe(true);
    expect(saved?.['totals']).toBeUndefined();
  });
  it('advertises and reads saved nutrition without an open review or a mutation', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const network = {
      request: async () => ({ status: 200, ok: true, data: {} }),
      get: async () => ({ status: 200, ok: true, data: {} }),
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: {} };
        calls.push(JSON.parse(JSON.stringify(body ?? {})) as Record<string, unknown>);
        if (calls.length === 1) {
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'get_nutrition_review',
              args: { tool: 'get_nutrition_review' },
              model_invocations_used: 1,
              tool_calls_used: 1,
            },
          };
        }
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'The saved review is partial and has two unresolved lines.', proposals: [], model_invocations_used: 2, tool_calls_used: 1 } };
      },
    } as unknown as NetworkAdapter;
    const recipe = savedRecipe();
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe: { title: recipe.title!, servings: 4, ingredientCount: LINES.length, stepCount: 1 },
          nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
          recipeKey: recipeIdentityOf(recipe),
          sessionIdentity: 'session-r1',
        },
        toolContext: context(),
      },
      initialShisoConversation(),
      'Inspect the nutrition information for this recipe. Do not modify or save anything.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['get_nutrition_review']);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.['available_tools']).toContain('get_nutrition_review');
    expect((calls[1]?.['observation'] as Record<string, unknown>)?.['tool']).toBe('get_nutrition_review');
    const observation = calls[1]?.['observation'] as Record<string, unknown>;
    expect((observation['data'] as Record<string, unknown>)['nutrition_state']).toBe('saved');
  });

  it('reports a missing saved nutrition report truthfully without creating one', async () => {
    const missing = await executeShisoTool(
      { tool: 'get_nutrition_review' },
      context({ getSavedNutritionRecipe: () => null }),
    );
    expect(missing.ok).toBe(true);
    if (!missing.ok) return;
    expect(missing.data['nutrition_state']).toBe('none');
    expect(missing.data['saved_nutrition']).toBeNull();
    expect(missing.data['working_review']).toBeNull();
  });


});
