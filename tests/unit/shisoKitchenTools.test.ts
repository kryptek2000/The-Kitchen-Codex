import { describe, expect, it, vi } from 'vitest';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import type { ShisoKitchenCapability } from '../../src/application/shisoKitchen';
import {
  SHISO_DECISION_SCHEMA,
  SHISO_TOOL_NAMES,
} from '../../src/core/shiso/protocol';
import {
  buildShisoSystemPrompt,
  parseShisoDecision,
  SHISO_KITCHEN_MODULE,
} from '../../server/shiso/conversationTurn';
import { unrestrictedKitchenAuthorization } from '../../src/core/shiso/kitchenAuthorization';

const granted = () => unrestrictedKitchenAuthorization();

function context(kitchen?: ShisoKitchenCapability): ShisoToolContext {
  return {
    session: null,
    recipe: null,
    nutrition: null,
    ...(kitchen ? { kitchen } : {}),
  } as ShisoToolContext;
}

function capability(overrides: Partial<ShisoKitchenCapability> = {}): ShisoKitchenCapability {
  return {
    getContext: vi.fn(() => ({
      plan_revision: 'plan-1',
      shopping_revision: 'shop-1',
      meal_plan: [],
      recipes: [],
      recipe_count: 0,
      shopping: [],
      cooking: null,
      timers: [],
      vault: { connected: true, writable: true },
    })),
    updateMealPlan: vi.fn(async () => ({
      ok: true as const,
      summary: 'Applied 1 planner edit. Saved to the Meal Plan note.',
      applied: [{ day: 'Monday' as const, meal: 'dinner' as const, action: 'set' as const, recipe_title: 'Chicken' }],
      failed: [],
      meal_plan: [],
      plan_revision: 'plan-2',
      shopping_revision: 'shop-1',
      partial: false,
      shopping_needs_refresh: false,
      superseded: false,
      persisted: true,
      persistence: 'vault' as const,
    })),
    prepareShoppingList: vi.fn(async () => ({
      ok: true as const,
      summary: 'Prepared the shopping list: 2 new items.',
      added: [{ text: '2 cups chicken broth', category: 'Planned Meals · Pantry & Grains' }],
      combined: [],
      preserved_categories: 1,
      skipped: [],
      ambiguous: [],
      shopping: [],
      shopping_revision: 'shop-2',
      plan_revision: 'plan-2',
      partial: false,
      shopping_needs_refresh: false,
      superseded: false,
      persisted: true,
      persistence: 'vault' as const,
    })),
    startCooking: vi.fn(async () => ({
      ok: true as const,
      summary: 'Opened Cooking Mode for "Chicken" at 2 servings.',
      opened: true as const,
      recipe_id: 'chicken',
      recipe_title: 'Chicken',
      servings: 2,
    })),
    manageTimer: vi.fn(async () => ({
      ok: true as const,
      summary: 'Started a 10-minute timer: "Roast".',
      action: 'start' as const,
      timer: {
        id: 'timer-1',
        label: 'Roast',
        recipe_title: 'Chicken',
        total_seconds: 600,
        remaining_seconds: 600,
        running: true,
        ends_at: 123,
      },
    })),
    ...overrides,
  };
}

describe('ACI-05 — SHISO kitchen tools', () => {
  it('adds exactly five kitchen capabilities to the closed 30-tool vocabulary', () => {
    expect(SHISO_TOOL_NAMES).toHaveLength(30);
    for (const tool of ['get_kitchen_context', 'update_meal_plan', 'prepare_shopping_list', 'start_cooking_mode', 'manage_timer']) {
      expect(SHISO_TOOL_NAMES).toContain(tool);
    }
    const schema = JSON.stringify(SHISO_DECISION_SCHEMA);
    for (const field of ['expected_revision', 'plan_edits', 'already_have', 'extra_items', 'timer_id', 'semantic_key']) {
      expect(schema).toContain(field);
    }
  });

  it('parses a bounded plan batch and refuses unknown arguments', () => {
    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'update_meal_plan',
      args: {
        expected_revision: 'abc',
        plan_edits: [
          { day: 'Monday', meal: 'dinner', recipe_id: 'chicken', servings: 2 },
          { day: 'Tuesday', meal: 'dinner', recipe_title: 'Pasta' },
        ],
      },
    });
    expect(decision?.kind).toBe('tool_request');
    if (decision?.kind !== 'tool_request') return;
    const args = decision.args as Extract<typeof decision.args, { tool: 'update_meal_plan' }>;
    expect(args.expected_revision).toBe('abc');
    expect(args.plan_edits).toHaveLength(2);
    expect(args.plan_edits[1]).toMatchObject({ day: 'Tuesday', meal: 'dinner', recipe_title: 'Pasta' });

    const malformed = parseShisoDecision({
      kind: 'tool_request',
      tool: 'update_meal_plan',
      args: { expected_revision: 'abc', plan_edits: [], save: true },
    });
    expect(malformed?.kind).toBe('tool_request');
    if (malformed?.kind !== 'tool_request') return;
    const salvaged = malformed.args as Extract<typeof malformed.args, { tool: 'update_meal_plan' }>;
    expect(salvaged.expected_revision).toBe('');
    expect(salvaged.plan_edits).toEqual([]);
  });

  it('bounds kitchen plan and timer arguments without widening scope', () => {
    const plan = (args: Record<string, unknown>) => {
      const decision = parseShisoDecision({ kind: 'tool_request', tool: 'update_meal_plan', args });
      if (decision?.kind !== 'tool_request') throw new Error('expected tool_request');
      return decision.args as Extract<typeof decision.args, { tool: 'update_meal_plan' }>;
    };
    expect(plan({ expected_revision: 'r', plan_edits: [{ day: 'Funday', meal: 'dinner', recipe_title: 'X' }] }).plan_edits).toEqual([]);
    expect(plan({ expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'brunch', recipe_title: 'X' }] }).plan_edits).toEqual([]);
    expect(plan({ expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'a', recipe_title: 'A' }] }).plan_edits).toEqual([]);
    expect(plan({ expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'A', remove: true }] }).plan_edits).toEqual([]);
    expect(plan({ expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'A', remove: 'yes' }] }).plan_edits).toEqual([]);
    expect(plan({ expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'X', servings: 0 }] }).plan_edits).toEqual([]);
    expect(plan({
      expected_revision: 'r',
      plan_edits: Array.from({ length: 15 }, (_, index) => ({ day: 'Monday', meal: 'dinner', recipe_title: `Dish ${index}` })),
    }).plan_edits).toEqual([]);
    expect(plan({ expected_revision: 'r'.repeat(81), plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'X' }] })).toEqual({ tool: 'update_meal_plan', expected_revision: '', plan_edits: [] });
    const cooking = parseShisoDecision({ kind: 'tool_request', tool: 'start_cooking_mode', args: { recipe_title: 'x'.repeat(201) } });
    expect(cooking?.kind).toBe('tool_request');
    if (cooking?.kind === 'tool_request') expect(cooking.args).toEqual({ tool: 'start_cooking_mode' });

    const timer = (args: Record<string, unknown>) => {
      const decision = parseShisoDecision({ kind: 'tool_request', tool: 'manage_timer', args });
      if (decision?.kind !== 'tool_request') throw new Error('expected tool_request');
      return decision.args as Extract<typeof decision.args, { tool: 'manage_timer' }>;
    };
    const refused = { tool: 'manage_timer', action: 'start', label: '', minutes: 0 } as const;
    expect(timer({ action: 'list', timer_id: 't1' })).toEqual(refused);
    expect(timer({ action: 'start', label: 'Roast', minutes: 25, timer_id: 't1' })).toEqual(refused);
    expect(timer({ action: 'start', label: 'Roast', minutes: 0 })).toEqual(refused);
    expect(timer({ action: 'start', label: 'Roast', minutes: 2000 })).toEqual(refused);
    expect(timer({ action: 'start', label: 'x'.repeat(121), minutes: 5 })).toEqual(refused);
    expect(timer({ action: 'pause', timer_id: 't1', minutes: 5 })).toEqual(refused);
    expect(timer({ action: 'cancel', timer_id: 't1' })).toEqual({ tool: 'manage_timer', action: 'cancel', timer_id: 't1' });
    expect(plan({ expected_plan_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'X' }] }).expected_revision).toBe('r');
    expect(plan({ expected_revision: 'r', expected_plan_revision: 'other', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'X' }] })).toEqual({ tool: 'update_meal_plan', expected_revision: '', plan_edits: [] });
  });

  it('bounds shopping arguments and refuses unknown nested keys', () => {
    const shopping = (args: Record<string, unknown>) => {
      const decision = parseShisoDecision({ kind: 'tool_request', tool: 'prepare_shopping_list', args });
      if (decision?.kind !== 'tool_request') throw new Error('expected tool_request');
      return decision.args;
    };
    const refused = { tool: 'prepare_shopping_list', expected_plan_revision: '', expected_shopping_revision: '' };
    const base = { expected_plan_revision: 'p', expected_shopping_revision: 's' };
    expect(shopping({ ...base, extra: true })).toEqual(refused);
    expect(shopping({ ...base, already_have: Array.from({ length: 25 }, (_, index) => `term ${index}`) })).toEqual(refused);
    expect(shopping({ ...base, already_have: ['x'.repeat(121)] })).toEqual(refused);
    expect(shopping({ ...base, extra_items: Array.from({ length: 13 }, (_, index) => ({ text: `item ${index}` })) })).toEqual(refused);
    expect(shopping({ ...base, extra_items: [{ text: 'x', extra: true }] })).toEqual(refused);
    expect(shopping({ ...base, extra_items: [{ text: 'x'.repeat(241) }] })).toEqual(refused);
    expect(shopping({ ...base, extra_items: [{ text: 'coffee', category: 'Other' }] })).toMatchObject({
      tool: 'prepare_shopping_list',
      expected_plan_revision: 'p',
      expected_shopping_revision: 's',
      extra_items: [{ text: 'coffee', category: 'Other' }],
    });
  });

  it('salvages malformed requests for every kitchen tool without widening action', () => {
    const salvage = (tool: string, args: Record<string, unknown>) => {
      const decision = parseShisoDecision({ kind: 'tool_request', tool, args });
      if (decision?.kind !== 'tool_request') throw new Error('expected tool_request');
      return decision.args;
    };
    expect(salvage('get_kitchen_context', { extra: true })).toEqual({ tool: 'get_kitchen_context' });
    expect(salvage('update_meal_plan', { expected_revision: 'r', plan_edits: [], extra: true })).toMatchObject({ tool: 'update_meal_plan', expected_revision: '', plan_edits: [] });
    expect(salvage('prepare_shopping_list', { extra: true })).toEqual({ tool: 'prepare_shopping_list', expected_plan_revision: '', expected_shopping_revision: '' });
    expect(salvage('start_cooking_mode', { extra: true })).toEqual({ tool: 'start_cooking_mode' });
    expect(salvage('start_cooking_mode', { recipe_id: 'a', recipe_title: 'A' })).toEqual({ tool: 'start_cooking_mode' });
    expect(salvage('manage_timer', { extra: true })).toEqual({ tool: 'manage_timer', action: 'start', label: '', minutes: 0 });
  });

  it('executes the kitchen context read and plan update through the capability', async () => {
    const kitchen = capability();
    const contextObservation = await executeShisoTool({ tool: 'get_kitchen_context' }, context(kitchen));
    expect(contextObservation.ok).toBe(true);
    if (!contextObservation.ok) return;
    expect(contextObservation.data['plan_revision']).toBe('plan-1');
    expect(kitchen.getContext).toHaveBeenCalledTimes(1);

    const update = await executeShisoTool({
      tool: 'update_meal_plan',
      expected_revision: 'plan-1',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, context(kitchen), undefined, granted());
    expect(update.ok).toBe(true);
    if (!update.ok) return;
    expect(update.data['plan_revision']).toBe('plan-2');
    expect(kitchen.updateMealPlan).toHaveBeenCalledWith({
      expectedRevision: 'plan-1',
      edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, undefined);
  });

  it('maps stale and missing-target failures precisely', async () => {
    const kitchen = capability({
      updateMealPlan: vi.fn(async () => ({
        ok: false as const,
        code: 'stale_meal_plan' as const,
        message: 'The meal plan changed.',
        plan_revision: 'new-plan',
      })),
      startCooking: vi.fn(async () => ({
        ok: false as const,
        code: 'recipe_not_found' as const,
        message: 'No saved recipe matches.',
      })),
    });
    const stale = await executeShisoTool({
      tool: 'update_meal_plan',
      expected_revision: 'old',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, context(kitchen), undefined, granted());
    expect(stale.ok).toBe(false);
    const staleFailure = stale as Extract<typeof stale, { ok: false }>;
    expect(staleFailure.code).toBe('stale_meal_plan');

    const missing = await executeShisoTool({
      tool: 'start_cooking_mode',
      recipe_id: 'missing',
    }, context(kitchen), undefined, granted());
    expect(missing.ok).toBe(false);
    const missingFailure = missing as Extract<typeof missing, { ok: false }>;
    expect(missingFailure.code).toBe('recipe_not_found');
  });

  it('executes shopping and timer calls with exact arguments', async () => {
    const kitchen = capability();
    const shopping = await executeShisoTool({
      tool: 'prepare_shopping_list',
      expected_plan_revision: 'plan-1',
      expected_shopping_revision: 'shop-1',
      already_have: ['salt'],
      extra_items: [{ text: 'coffee', category: 'Other' }],
    }, context(kitchen), undefined, granted());
    expect(shopping.ok).toBe(true);
    expect(kitchen.prepareShoppingList).toHaveBeenCalledWith({
      expectedPlanRevision: 'plan-1',
      expectedShoppingRevision: 'shop-1',
      alreadyHave: ['salt'],
      extraItems: [{ text: 'coffee', category: 'Other' }],
    }, undefined);

    const timer = await executeShisoTool({
      tool: 'manage_timer',
      action: 'start',
      label: 'Roast',
      minutes: 10,
      recipe_title: 'Chicken',
      semantic_key: 'chicken::step:2',
    }, context(kitchen), undefined, granted());
    expect(timer.ok).toBe(true);
    expect(kitchen.manageTimer).toHaveBeenCalledWith({
      action: 'start',
      label: 'Roast',
      minutes: 10,
      recipeTitle: 'Chicken',
      semanticKey: 'chicken::step:2',
    }, undefined);
  });

  it('refuses every material kitchen mutation without a user-derived grant', async () => {
    const kitchen = capability();
    const update = await executeShisoTool({
      tool: 'update_meal_plan',
      expected_revision: 'plan-1',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, context(kitchen));
    expect(update).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });
    expect(kitchen.updateMealPlan).not.toHaveBeenCalled();

    const shopping = await executeShisoTool({
      tool: 'prepare_shopping_list',
      expected_plan_revision: 'plan-1',
      expected_shopping_revision: 'shop-1',
    }, context(kitchen));
    expect(shopping).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });
    expect(kitchen.prepareShoppingList).not.toHaveBeenCalled();

    const cooking = await executeShisoTool({ tool: 'start_cooking_mode', recipe_id: 'chicken' }, context(kitchen));
    expect(cooking).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });
    expect(kitchen.startCooking).not.toHaveBeenCalled();

    const timer = await executeShisoTool({ tool: 'manage_timer', action: 'start', label: 'Roast', minutes: 25 }, context(kitchen));
    expect(timer).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });
    expect(kitchen.manageTimer).not.toHaveBeenCalled();
  });

  it('enforces day, shopping, cooking and timer target scope', async () => {
    const kitchen = capability();
    const mondayOnly = {
      ...granted(),
      plan: { slots: new Map([['Monday|dinner', { allowSet: true, allowRemove: false }]]) },
    };
    const outsideDay = await executeShisoTool({
      tool: 'update_meal_plan',
      expected_revision: 'plan-1',
      plan_edits: [{ day: 'Tuesday', meal: 'dinner', recipe_id: 'chicken' }],
    }, context(kitchen), undefined, mondayOnly);
    expect(outsideDay).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });
    expect(kitchen.updateMealPlan).not.toHaveBeenCalled();

    const noShopping = { ...granted(), shopping: undefined };
    const shopping = await executeShisoTool({
      tool: 'prepare_shopping_list',
      expected_plan_revision: 'plan-1',
      expected_shopping_revision: 'shop-1',
    }, context(kitchen), undefined, noShopping);
    expect(shopping).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });

    const cookingChicken = {
      ...granted(),
      cooking: { anyRecipe: false, recipeIds: new Set(['Recipes/Chicken.md']), recipeTitles: new Set(['chicken']) },
    };
    const wrongCooking = await executeShisoTool({ tool: 'start_cooking_mode', recipe_id: 'Recipes/Pasta.md' }, context(kitchen), undefined, cookingChicken);
    expect(wrongCooking).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });

    const timerOne = { ...granted(), timers: { start: false, pause: new Set<string>(), resume: new Set<string>(), cancel: new Set(['t1']) } };
    const wrongTimer = await executeShisoTool({ tool: 'manage_timer', action: 'cancel', timer_id: 't2' }, context(kitchen), undefined, timerOne);
    expect(wrongTimer).toMatchObject({ ok: false, code: 'kitchen_not_authorized' });
    expect(kitchen.manageTimer).not.toHaveBeenCalled();
  });

  it('does not start a kitchen mutation when the caller is already cancelled', async () => {
    const kitchen = capability();
    const controller = new AbortController();
    controller.abort();
    const observation = await executeShisoTool({
      tool: 'update_meal_plan',
      expected_revision: 'plan-1',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_id: 'chicken' }],
    }, context(kitchen), controller.signal);
    expect(observation.ok).toBe(false);
    const failed = observation as Extract<typeof observation, { ok: false }>;
    expect(failed.code).toBe('invalid_request');
    expect(kitchen.updateMealPlan).not.toHaveBeenCalled();
  });

  it('reports unavailable kitchen owners honestly', async () => {
    const observation = await executeShisoTool({ tool: 'get_kitchen_context' }, context());
    expect(observation.ok).toBe(false);
    const failed = observation as Extract<typeof observation, { ok: false }>;
    expect(failed.code).toBe('kitchen_unavailable');
  });

  it('fails closed for every kitchen mutation when the owner is absent', async () => {
    const plan = await executeShisoTool({ tool: 'update_meal_plan', expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'X' }] }, context());
    expect(plan).toMatchObject({ ok: false, code: 'kitchen_unavailable' });
    const shopping = await executeShisoTool({ tool: 'prepare_shopping_list', expected_plan_revision: 'p', expected_shopping_revision: 's' }, context());
    expect(shopping).toMatchObject({ ok: false, code: 'kitchen_unavailable' });
    const cooking = await executeShisoTool({ tool: 'start_cooking_mode', recipe_title: 'X' }, context());
    expect(cooking).toMatchObject({ ok: false, code: 'cooking_unavailable' });
    const timer = await executeShisoTool({ tool: 'manage_timer', action: 'list' }, context());
    expect(timer).toMatchObject({ ok: false, code: 'timer_unavailable' });
  });

  it('turns a rejected kitchen capability into an honest failure and passes the signal', async () => {
    const kitchen = capability({
      updateMealPlan: vi.fn(async () => { throw new Error('owner crashed'); }),
      manageTimer: vi.fn(async () => { throw new Error('timer crashed'); }),
    });
    const controller = new AbortController();
    const update = await executeShisoTool({ tool: 'update_meal_plan', expected_revision: 'r', plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'X' }] }, context(kitchen), controller.signal, granted());
    expect(update).toMatchObject({ ok: false, code: 'kitchen_unavailable' });
    expect(kitchen.updateMealPlan).toHaveBeenCalledWith(expect.anything(), controller.signal);
    const timer = await executeShisoTool({ tool: 'manage_timer', action: 'list' }, context(kitchen));
    expect(timer).toMatchObject({ ok: false, code: 'timer_unavailable' });
  });

  it('loads the agentic kitchen module only after a kitchen observation', () => {
    const base = {
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Plan my week.',
      history: [],
      context: {
        recipe: null,
        nutrition: {
          available: false,
          summary: null,
          unresolvedCount: 0,
          needsAmountCount: 0,
          needsMatchCount: 0,
          unsavedWorkingReview: false,
        },
        recipeKey: null,
        sessionIdentity: null,
      },
      model_invocations_used: 0,
      tool_calls_used: 0,
    };
    expect(buildShisoSystemPrompt(base as never, 'craft')).not.toContain(SHISO_KITCHEN_MODULE);
    const withKitchen = {
      ...base,
      observation: { ok: true, tool: 'get_kitchen_context', summary: 'Read kitchen state', data: {} },
    } as never;
    expect(buildShisoSystemPrompt(withKitchen, 'craft')).toContain('AGENTIC KITCHEN MODULE');
    expect(buildShisoSystemPrompt(withKitchen, 'craft')).toContain('Never claim a timer, Cooking Mode, planner change or shopping save without the matching application receipt.');
    expect(buildShisoSystemPrompt(withKitchen, 'craft')).toContain('Cancel a timer only when the user asked to stop or replace it');
    const prompt = buildShisoSystemPrompt(withKitchen, 'craft');
    expect(prompt).toContain('Name the actual planned dinners by day and dish');
    expect(prompt).toContain('Start a timed step only when that step is actually beginning.');
    expect(prompt).toContain('explicitly tell the user the shopping list is stale');
    expect(prompt).toContain('returns superseded=true');
    expect(prompt).toContain('natural user-facing prose');
    expect(prompt).toContain('call prepare_shopping_list as well only when the user asked for shopping preparation');
    expect(prompt).toContain('when the request includes shopping, prepare_shopping_list once');
  });
});
