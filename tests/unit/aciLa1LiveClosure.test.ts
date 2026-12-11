import { beforeAll, describe, expect, it } from 'vitest';

import {
  buildShisoPrompt,
  buildShisoSystemPrompt,
  buildTemporalContext,
  SHISO_KITCHEN_MODULE,
} from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { initialShisoConversation, runShisoConversationTurn } from '../../src/application/shisoConversation';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  buildConversationIndex,
  createConversationRecord,
} from '../../src/application/shisoConversationIndex';
import { shisoConversationStorageKey } from '../../src/application/shisoConversationPersistence';
import { projectIngredientAlternatives } from '../../src/core/nutritionV2/matching/query';
import { classifyAuthoredAlternatives } from '../../src/core/nutritionV2/authoredAlternatives';
import { projectCulinaryIngredient } from '../../src/core/nutritionV2/phase4/ingredientInvestigation';
import { withholdNonDeterministicAdaptations } from '../../src/core/nutritionV2/aiAdvanced';
import { validateAiNutrientContributions } from '../../src/core/nutritionV2/aiContribution';
import {
  aggregateShoppingFromMealPlan,
  applyMealPlanEdits,
  categorizeShoppingIngredient,
  mealPlanRevision,
  resolveMealPlanSlotRecipe,
} from '../../src/core/shiso/kitchen';
import { parseMealPlanFromMarkdown, serializeMealPlanToMarkdown } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';

function bodyFor(userMessage: string) {
  const body = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: userMessage,
    history: [],
    context: {
      recipe: null,
      nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
      recipeKey: null,
      sessionIdentity: null,
    },
    model_invocations_used: 0,
    tool_calls_used: 0,
  });
  if (body === null) throw new Error('test turn was rejected');
  return body;
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

describe('ACI-LA1 — trusted temporal context', () => {
  it('renders the current local weekday, date, time, offset and planner semantics', () => {
    const prompt = buildShisoPrompt(bodyFor('Shiso plan a meal for me tonight for 4.'), {
      now: new Date('2026-12-12T00:30:00.000Z'),
      timeZone: 'America/New_York',
    });
    expect(prompt).toContain('Friday, 2026-12-11 19:30:00 -05:00');
    expect(prompt).toContain('Timezone: America/New_York (-05:00)');
    expect(prompt).toContain("'Tonight' means the current local calendar day's dinner");
    expect(prompt).toContain("Do not ask the user what weekday it is when this context is present");
    expect(prompt).toContain('outside the planner');
    expect(prompt).toContain('revision hashes');
    expect(prompt).toContain('tool names');
  });

  it('keeps local calendar boundaries correct across UTC midnight', () => {
    const lateFriday = buildTemporalContext(new Date('2026-12-12T03:30:00.000Z'), 'America/Los_Angeles');
    expect(lateFriday).toContain('Friday, 2026-12-11 19:30:00 -08:00');
    const saturday = buildTemporalContext(new Date('2026-12-12T08:30:00.000Z'), 'America/Los_Angeles');
    expect(saturday).toContain('Saturday, 2026-12-12 00:30:00 -08:00');
  });
});

describe('ACI-LA1 — legitimate kitchen recovery read', () => {
  it('refreshes stale live context and completes the plan + shopping task without requiring "finish"', async () => {
    const recipe = {
      id: 'recipe-low-carb-chicken',
      title: 'Low Carb Chicken',
      servings: 4,
      category: 'Dinner',
      tags: ['low-carb'],
    };
    const oldContext = {
      plan_revision: 'plan-old',
      shopping_revision: 'shop-1',
      recipes: [recipe],
      recipe_count: 1,
      meal_plan: [],
      shopping: [],
      cooking: null,
      timers: [],
      vault: { connected: true, writable: true },
    };
    const freshContext = { ...oldContext, plan_revision: 'plan-new' };
    let reads = 0;
    let updateCalls = 0;
    let shoppingCalls = 0;
    const kitchen = {
      getContext: () => (reads++ === 0 ? oldContext : freshContext),
      updateMealPlan: async (args: { expectedRevision: string }) => {
        updateCalls += 1;
        expect(args.expectedRevision).toBe('plan-new');
        return {
          ok: true,
          summary: 'Applied 1 planner edit. Saved to the Meal Plan note.',
          applied: [{ day: 'Friday', meal: 'dinner', action: 'set', recipe_id: recipe.id, recipe_title: recipe.title, servings: 4 }],
          failed: [],
          meal_plan: [],
          plan_revision: 'plan-next',
          shopping_revision: 'shop-1',
          partial: false,
          shopping_needs_refresh: true,
          superseded: false,
          persisted: true,
          persistence: 'vault',
        };
      },
      prepareShoppingList: async (args: { expectedPlanRevision: string; expectedShoppingRevision: string }) => {
        shoppingCalls += 1;
        expect(args.expectedPlanRevision).toBe('plan-next');
        expect(args.expectedShoppingRevision).toBe('shop-1');
        return {
          ok: true,
          summary: 'Prepared the shopping list: 4 new items.',
          added: [],
          combined: [],
          preserved_categories: 0,
          skipped: [],
          ambiguous: [],
          shopping: [],
          shopping_revision: 'shop-2',
          plan_revision: 'plan-next',
          partial: false,
          superseded: false,
          persisted: true,
          persistence: 'vault',
        };
      },
    } as never;

    let turn = 0;
    const network = {
      post: async (path: string) => {
        if (path !== '/api/shiso/turn') return { status: 404, ok: false, data: {} };
        turn += 1;
        if (turn === 1) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        if (turn === 2) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'propose_kitchen_task', args: { tool: 'propose_kitchen_task', expected_plan_revision: 'plan-old', expected_shopping_revision: 'shop-1', plan_edits: [{ day: 'Friday', meal: 'dinner', recipe_id: recipe.id, servings: 4 }], shopping: {} }, model_invocations_used: 2, tool_calls_used: 2 } };
        }
        if (turn === 3) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' }, model_invocations_used: 3, tool_calls_used: 3 } };
        }
        if (turn === 4) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'propose_kitchen_task', args: { tool: 'propose_kitchen_task', expected_plan_revision: 'plan-new', expected_shopping_revision: 'shop-1', plan_edits: [{ day: 'Friday', meal: 'dinner', recipe_id: recipe.id, servings: 4 }], shopping: {} }, model_invocations_used: 4, tool_calls_used: 4 } };
        }
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Friday dinner is planned and the shopping list is prepared.', proposals: [], model_invocations_used: 5, tool_calls_used: 4 } };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;

    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe: null,
          nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
          recipeKey: null,
          sessionIdentity: null,
        },
        toolContext: { kitchen } as never,
        authorizeKitchenTask: () => false,
        confirmKitchenTask: async () => true,
      },
      initialShisoConversation(),
      'Plan a low-carb dinner for Friday and prepare the shopping list.',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('Friday dinner is planned');
    expect(reads).toBe(4);
    expect(updateCalls).toBe(1);
    expect(shoppingCalls).toBe(1);
    expect(outcome.toolsUsed).toContain('get_kitchen_context');
    expect(outcome.toolsUsed).toContain('propose_kitchen_task');
  });
});

describe('ACI-LA1 — recovery prose', () => {
  it('stops after two fresh kitchen-context refreshes instead of looping', async () => {
    let reads = 0;
    const context = {
      plan_revision: 'plan-1',
      shopping_revision: 'shop-1',
      recipes: [],
      recipe_count: 0,
      meal_plan: [],
      shopping: [],
      cooking: null,
      timers: [],
      vault: { connected: true, writable: true },
    };
    let turn = 0;
    const network = {
      post: async (path: string) => {
        if (path !== '/api/shiso/turn') return { status: 404, ok: false, data: {} };
        turn += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'tool_request',
            tool: 'get_kitchen_context',
            args: { tool: 'get_kitchen_context' },
            model_invocations_used: turn,
            tool_calls_used: turn,
          },
        };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe: null,
          nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
          recipeKey: null,
          sessionIdentity: null,
        },
        toolContext: { kitchen: { getContext: () => { reads += 1; return context; } } } as never,
      },
      initialShisoConversation(),
      'What is in my kitchen?',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('refreshed repeatedly');
    expect(reads).toBe(3);
  });

  it('renders natural capability labels instead of raw tool names in recovery prose', async () => {
    const context = {
      plan_revision: 'plan-hash-1',
      shopping_revision: 'shop-hash-1',
      recipes: [],
      recipe_count: 0,
      meal_plan: [],
      shopping: [],
      cooking: null,
      timers: [],
      vault: { connected: true, writable: true },
    };
    let turn = 0;
    const network = {
      post: async (path: string) => {
        if (path !== '/api/shiso/turn') return { status: 404, ok: false, data: {} };
        turn += 1;
        if (turn === 1) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        return { status: 503, ok: false, data: { ok: false, message: 'Temporary failure' } };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe: null,
          nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
          recipeKey: null,
          sessionIdentity: null,
        },
        toolContext: { kitchen: { getContext: () => context } } as never,
      },
      initialShisoConversation(),
      'What is in my kitchen?',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('kitchen check');
    expect(outcome.message).not.toContain('get_kitchen_context');
    expect(outcome.message).not.toContain('plan_revision');
    expect(outcome.message).not.toContain('plan-hash-1');
  });
});

describe('ACI-LA1 — authored primary alternatives', () => {
  const guanciale = '150 g guanciale, cut into 1/4-inch lardons (or thick-cut pancetta)';

  it('recognizes the parenthetical substitute as a primary branch', () => {
    expect(classifyAuthoredAlternatives(guanciale)).toMatchObject({ equal: false, primaryIndex: 0 });
    expect(classifyAuthoredAlternatives('150 g guanciale or thick-cut pancetta')).toMatchObject({ equal: true, primaryIndex: null });
    expect(projectIngredientAlternatives(guanciale)).toMatchObject({
      primary_index: 0,
      alternatives: [expect.stringContaining('guanciale'), expect.stringContaining('pancetta')],
    });
  });

  it('marks the authored parenthetical as primary, not as an equal-choice blocker', () => {
    const primary = projectCulinaryIngredient(guanciale);
    expect(primary.primary_index).toBe(0);
    expect(primary.equal_choice).toBe(false);
    expect(primary.choice_required).toBe(false);
    const equal = projectCulinaryIngredient('150 g guanciale or thick-cut pancetta');
    expect(equal.primary_index).toBeNull();
    expect(equal.equal_choice).toBe(true);
    expect(equal.choice_required).toBe(true);
  });

  it('does not withhold a primary-branch interpretation from AI resolution', () => {
    const interpretation = {
      line_ref: 'line-guanciale',
      alternatives: [{ normalized_name: 'guanciale' }, { normalized_name: 'thick-cut pancetta' }],
      ambiguity: { ambiguous: false, reasons: [] },
    } as never;
    const outcome = {
      suggestions: [{ line_ref: 'line-guanciale' }],
      contradicted: [],
      inadaptable: [],
    } as never;
    const primary = withholdNonDeterministicAdaptations({
      interpretations: [interpretation],
      outcome,
      authoredTextByLineRef: new Map([['line-guanciale', guanciale]]),
    });
    expect(primary.withheld).toEqual([]);
    expect(primary.suggestions).toHaveLength(1);
    const conservative = withholdNonDeterministicAdaptations({ interpretations: [interpretation], outcome });
    expect(conservative.withheld).toMatchObject([{ line_ref: 'line-guanciale', reason: 'alternatives' }]);
  });

  it('defaults an AI estimate to the primary branch but rejects a blend', () => {
    const binding = {
      recipe_digest: 'la1-guanciale',
      line_refs: ['line-guanciale'],
      line_text_by_ref: { 'line-guanciale': guanciale },
    };
    const base = {
      line_ref: 'line-guanciale',
      ingredient: guanciale,
      quantity_basis: 'Whole authored line; guanciale is the primary food',
      weight_grams: 150,
      disposition: 'edible',
      exclusion_role: 'none',
      exclusion_assumption: '',
      classification: 'ai_estimate',
      confidence: 'medium',
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 800, unit: 'kcal' }, fat: { amount: 60, unit: 'g' } },
      unknown_nutrients: ['protein'],
      assumptions: ['Estimated from the primary guanciale branch; the parenthetical pancetta is not included.'],
      sources: [],
    };
    const primary = validateAiNutrientContributions([base], binding, { enforceStructuredEstimateBasis: true });
    expect(primary.ok).toBe(true);

    const substitute = validateAiNutrientContributions([{
      ...base,
      quantity_basis: 'Use thick-cut pancetta instead of guanciale',
      selected_alternative: 'thick-cut pancetta',
    }], binding, { enforceStructuredEstimateBasis: true });
    expect(substitute.ok).toBe(true);

    const blend = validateAiNutrientContributions([{
      ...base,
      quantity_basis: 'Guanciale and thick-cut pancetta added together',
      selected_alternative: 'guanciale and thick-cut pancetta',
    }], binding, { enforceStructuredEstimateBasis: true });
    expect(blend.ok).toBe(false);
    if (!blend.ok) expect((blend as { code: string }).code).toBe('ambiguous_alternative');
  });

  it('still requires a choice for a genuine equal alternative', () => {
    const equalLine = '150 g guanciale or thick-cut pancetta';
    const binding = {
      recipe_digest: 'la1-equal',
      line_refs: ['line-equal'],
      line_text_by_ref: { 'line-equal': equalLine },
    };
    const row = {
      line_ref: 'line-equal',
      ingredient: equalLine,
      quantity_basis: 'Whole authored line; one of the alternatives',
      weight_grams: 150,
      disposition: 'edible',
      exclusion_role: 'none',
      exclusion_assumption: '',
      classification: 'ai_estimate',
      confidence: 'medium',
      nutrient_basis: 'whole_line',
      nutrients: { calories: { amount: 800, unit: 'kcal' } },
      unknown_nutrients: ['protein'],
      assumptions: ['Estimated.'],
      sources: [],
    };
    const checked = validateAiNutrientContributions([row], binding, { enforceStructuredEstimateBasis: true });
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect((checked as { code: string }).code).toBe('alternative_binding_required');
  });
});


describe('ACI-LA1 — dietary adaptation retention', () => {
  it('carries the dietary rule in the kitchen prompt instead of leaving it to transient prose', () => {
    const base = bodyFor('Plan a low-FODMAP dinner for Friday.');
    const withKitchen = {
      ...base,
      observation: { ok: true, tool: 'get_kitchen_context', summary: 'Read kitchen state', data: {} },
    } as never;
    const prompt = buildShisoSystemPrompt(withKitchen, 'craft');
    expect(prompt).toContain('An authored dietary requirement or adaptation belongs in the plan choices and the associated culinary context');
    expect(SHISO_KITCHEN_MODULE).toContain('state how the selected dishes satisfy it');
  });

  it('retains the adapted recipe identity through Meal Plan persistence and the Cooking Mode target', () => {
    const adapted = {
      id: 'Recipes/Low-FODMAP Chickpea Stew.md',
      title: 'Low-FODMAP Chickpea Stew',
      servings: 4,
      tags: ['low-fodmap'],
    } as ObsidianRecipe;
    const current = [{ dayName: 'Friday' }];
    const result = applyMealPlanEdits(
      current,
      [{ day: 'Friday', meal: 'dinner', recipe_id: adapted.id, recipe_title: adapted.title, servings: 4 }],
      [adapted],
      mealPlanRevision(current),
    );
    expect(result.failed).toEqual([]);
    const saved = serializeMealPlanToMarkdown(result.plan);
    expect(saved).toContain('[[Low-FODMAP Chickpea Stew]]');
    const parsed = parseMealPlanFromMarkdown(saved);
    const dinner = parsed.find((day) => day.dayName === 'Friday')?.dinner;
    expect(dinner).toMatchObject({ recipeId: adapted.id, recipeTitle: adapted.title, servings: 4 });
    // Cooking Mode receives the same canonical plan target, not a title invented in prose.
    expect(resolveMealPlanSlotRecipe([adapted], dinner)?.id).toBe(adapted.id);
  });
});

describe('ACI-LA1 — shopping normalization and categorization', () => {
  it('categorizes the food head, not its preparation clause', () => {
    expect(categorizeShoppingIngredient('2 English cucumbers, thinly sliced')).toBe('Produce & Fresh Herbs');
    expect(categorizeShoppingIngredient('2 large eggs, lightly beaten')).toBe('Dairy & Eggs');
    expect(categorizeShoppingIngredient('salt and black pepper')).toBe('Spices & Baking');
    expect(categorizeShoppingIngredient('black pepper')).toBe('Spices & Baking');
    expect(categorizeShoppingIngredient('bell pepper')).toBe('Produce & Fresh Herbs');
    expect(categorizeShoppingIngredient('3 garlic cloves, minced')).toBe('Produce & Fresh Herbs');
    expect(categorizeShoppingIngredient('1/4 teaspoon ground cloves')).toBe('Spices & Baking');
  });

  it('pluralizes the food head without corrupting preparation words', () => {
    const recipe = {
      id: 'recipe-shopping-normalization',
      title: 'Shopping Normalization',
      servings: 2,
      ingredients: [
        { original: '2 large eggs, lightly beaten', amount: 2, name: 'large eggs, lightly beaten' },
        { original: '2 English cucumbers, thinly sliced', amount: 2, name: 'English cucumbers, thinly sliced' },
        { original: '1 teaspoon salt', amount: 1, unit: 'teaspoon', name: 'salt' },
        { original: '1/2 teaspoon black pepper', amount: 0.5, unit: 'teaspoon', name: 'black pepper' },
      ],
    } as unknown as ObsidianRecipe;
    const plan = [{ dayName: 'Friday', dinner: { recipeId: recipe.id, recipeTitle: recipe.title, servings: 2 } }];
    const aggregation = aggregateShoppingFromMealPlan(plan, [recipe]);
    const texts = aggregation.categories.flatMap((group) => group.items.map((item) => item.text));
    expect(texts.some((text) => /beatens|sliceds/i.test(text))).toBe(false);
    expect(texts.some((text) => /2 large eggs, lightly beaten/i.test(text))).toBe(true);
    expect(texts.some((text) => /2 English cucumbers, thinly sliced/i.test(text))).toBe(true);
    const cucumber = aggregation.categories.find((group) => group.items.some((item) => /cucumber/i.test(item.text)));
    expect(cucumber?.category).toBe('Planned Meals · Produce & Fresh Herbs');
    const seasoning = aggregation.categories.find((group) => group.items.some((item) => /salt|pepper/i.test(item.text)));
    expect(seasoning?.category).toBe('Planned Meals · Spices & Baking');
  });
});

describe('ACI-LA1 — conversation titles', () => {
  it('replaces a generic title with the known conversation subject', async () => {
    const data = new Map<string, unknown>();
    const settings = {
      get: async <T,>(key: string) => data.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { data.set(key, value); },
      remove: async (key: string) => { data.delete(key); },
      keys: () => [...data.keys()],
    } as SettingsAdapter & { keys: () => string[] };
    const created = await createConversationRecord(settings, 'global');
    await settings.set(shisoConversationStorageKey(created.key), {
      version: 1,
      conversationKey: created.key,
      messages: [{ role: 'user', text: 'Plan a low-carb dinner for Friday.' }],
      entries: [{ key: 'u1', role: 'user', text: 'Plan a low-carb dinner for Friday.', tools: [] }],
      findings: [],
      nextSeq: 1,
      updatedAt: '2026-12-11T12:00:00.000Z',
    });
    const index = await buildConversationIndex(settings);
    const meta = index.conversations.find((entry) => entry.key === created.key);
    expect(meta?.title).not.toBe('New conversation');
    expect(meta?.title).toContain('low-carb dinner');
  });

  it('preserves an explicit rename', async () => {
    const data = new Map<string, unknown>();
    const settings = {
      get: async <T,>(key: string) => data.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { data.set(key, value); },
      remove: async (key: string) => { data.delete(key); },
      keys: () => [...data.keys()],
    } as SettingsAdapter & { keys: () => string[] };
    const created = await createConversationRecord(settings, 'global');
    await settings.set(shisoConversationStorageKey(created.key), {
      version: 1,
      conversationKey: created.key,
      messages: [{ role: 'user', text: 'A different subject.' }],
      entries: [{ key: 'u1', role: 'user', text: 'A different subject.', tools: [] }],
      findings: [],
      nextSeq: 1,
      updatedAt: '2026-12-11T12:00:00.000Z',
    });
    await settings.set('tkc_shiso_conversation_index_v1', {
      version: 1,
      conversations: [{ key: created.key, title: 'Owner Rename', source: 'global', recipeIdentity: null, updatedAt: '2026-12-11T12:00:00.000Z', preview: '' }],
      indexedAt: '2026-12-11T12:00:00.000Z',
    });
    const index = await buildConversationIndex(settings);
    expect(index.conversations.find((entry) => entry.key === created.key)?.title).toBe('Owner Rename');
  });
});
