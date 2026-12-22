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

function context(kitchen?: ShisoKitchenCapability): ShisoToolContext {
  return { session: null, recipe: null, nutrition: null, ...(kitchen ? { kitchen } : {}) } as ShisoToolContext;
}

function capability(overrides: Partial<ShisoKitchenCapability> = {}): ShisoKitchenCapability {
  return {
    getContext: vi.fn(() => ({
      plan_revision: 'plan-1',
      shopping_revision: 'shop-1',
      meal_plan: [],
      recipes: [
        { id: 'Recipes/Pasta.md', title: 'Pasta', servings: 2, tags: [] },
        { id: 'Recipes/Roast.md', title: 'Roast', servings: 2, tags: [] },
      ],
      recipe_count: 2,
      shopping: [],
      cooking: null,
      timers: [
        { id: 't-pasta', label: 'Pasta sauce', recipe_title: 'Pasta', total_seconds: 600, remaining_seconds: 300, running: true },
      ],
      vault: { connected: true, writable: true },
    })),
    updateMealPlan: vi.fn(),
    prepareShoppingList: vi.fn(),
    startCooking: vi.fn(),
    manageTimer: vi.fn(async () => ({ ok: true as const, summary: 'No active kitchen timers.', action: 'list' as const, timers: [] })),
    ...overrides,
  } as ShisoKitchenCapability;
}

describe('ACI-05-F2-R2 — kitchen task proposal boundary', () => {
  it('preserves the read-only task proposal boundary in the closed 36-tool vocabulary', () => {
    expect(SHISO_TOOL_NAMES).toHaveLength(38);
    expect(SHISO_TOOL_NAMES).toContain('investigate_vault_recipes');
    expect(SHISO_TOOL_NAMES).toContain('get_vault_index');
    expect(SHISO_TOOL_NAMES).toContain('localize_recipe_images');
    expect(SHISO_TOOL_NAMES).toContain('create_recipe_draft');
    for (const tool of ['get_kitchen_context', 'propose_kitchen_task', 'update_meal_plan', 'prepare_shopping_list', 'start_cooking_mode', 'manage_timer']) {
      expect(SHISO_TOOL_NAMES).toContain(tool);
    }
    const schema = JSON.stringify(SHISO_DECISION_SCHEMA);
    for (const field of ['expected_plan_revision', 'expected_shopping_revision', 'plan_edits', 'shopping', 'cooking', 'timers']) {
      expect(schema).toContain(field);
    }
  });

  it('parses and bounds a compound kitchen task proposal', () => {
    const decision = parseShisoDecision({
      kind: 'tool_request',
      tool: 'propose_kitchen_task',
      args: {
        expected_plan_revision: 'plan-1',
        expected_shopping_revision: 'shop-1',
        plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
        shopping: { extra_items: [{ text: 'milk' }] },
        cooking: { recipe_title: 'Pasta', servings: 2 },
        timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }],
      },
    });
    expect(decision?.kind).toBe('tool_request');
    if (decision?.kind !== 'tool_request') return;
    const args = decision.args as Extract<typeof decision.args, { tool: 'propose_kitchen_task' }>;
    expect(args.plan_edits).toHaveLength(1);
    expect(args.shopping?.extra_items?.[0]?.text).toBe('milk');
    expect(args.cooking?.recipe_title).toBe('Pasta');
    expect(args.timers?.[0]).toMatchObject({ action: 'start', label: 'Sear', minutes: 5 });

    const malformed = parseShisoDecision({
      kind: 'tool_request',
      tool: 'propose_kitchen_task',
      args: { expected_plan_revision: 'p', expected_shopping_revision: 's', plan_edits: [], extra: true },
    });
    expect(malformed?.kind).toBe('tool_request');
    if (malformed?.kind !== 'tool_request') return;
    expect(malformed.args).toEqual({ tool: 'propose_kitchen_task', expected_plan_revision: '', expected_shopping_revision: '' });
  });

  it('normalizes the exact task without mutating any owner', async () => {
    const kitchen = capability();
    const result = await executeShisoTool({
      tool: 'propose_kitchen_task',
      expected_plan_revision: 'plan-1',
      expected_shopping_revision: 'shop-1',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta', servings: 2 }],
      shopping: { extra_items: [{ text: 'milk' }] },
      cooking: { recipe_title: 'Pasta', servings: 2 },
      timers: [{ action: 'start', label: 'Sear', minutes: 5, recipe_title: 'Pasta' }],
    }, context(kitchen));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data['approval_required']).toBe(true);
    const task = result.data['kitchen_task'] as Record<string, unknown>;
    expect(task['plan_edits']).toEqual([{ day: 'Monday', meal: 'dinner', recipe_id: 'Recipes/Pasta.md', recipe_title: 'Pasta', servings: 2 }]);
    expect(task['cooking']).toEqual({ recipe_id: 'Recipes/Pasta.md', recipe_title: 'Pasta', servings: 2 });
    expect(kitchen.updateMealPlan).not.toHaveBeenCalled();
    expect(kitchen.prepareShoppingList).not.toHaveBeenCalled();
    expect(kitchen.startCooking).not.toHaveBeenCalled();
    expect(kitchen.manageTimer).not.toHaveBeenCalled();
  });

  it('refuses a stale or unresolved proposal before approval', async () => {
    const kitchen = capability();
    const stale = await executeShisoTool({
      tool: 'propose_kitchen_task',
      expected_plan_revision: 'old',
      expected_shopping_revision: 'shop-1',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }],
    }, context(kitchen));
    expect(stale).toMatchObject({ ok: false, code: 'stale_meal_plan' });

    const missing = await executeShisoTool({
      tool: 'propose_kitchen_task',
      expected_plan_revision: 'plan-1',
      expected_shopping_revision: 'shop-1',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Lasagna' }],
    }, context(kitchen));
    expect(missing).toMatchObject({ ok: false, code: 'invalid_request' });
  });

  it('refuses direct material mutations without an approved task', async () => {
    const kitchen = capability();
    for (const args of [
      { tool: 'update_meal_plan' as const, expected_revision: 'plan-1', plan_edits: [{ day: 'Monday' as const, meal: 'dinner' as const, recipe_id: 'Recipes/Pasta.md' }] },
      { tool: 'prepare_shopping_list' as const, expected_plan_revision: 'plan-1', expected_shopping_revision: 'shop-1' },
      { tool: 'start_cooking_mode' as const, recipe_id: 'Recipes/Pasta.md' },
      { tool: 'manage_timer' as const, action: 'start' as const, label: 'Sear', minutes: 5 },
    ]) {
      const result = await executeShisoTool(args as never, context(kitchen));
      expect(result).toMatchObject({ ok: false, code: 'kitchen_approval_required' });
    }
    expect(kitchen.updateMealPlan).not.toHaveBeenCalled();
    expect(kitchen.prepareShoppingList).not.toHaveBeenCalled();
    expect(kitchen.startCooking).not.toHaveBeenCalled();
    expect(kitchen.manageTimer).not.toHaveBeenCalled();
  });

  it('keeps read-only context and timer listing available', async () => {
    const kitchen = capability();
    const contextRead = await executeShisoTool({ tool: 'get_kitchen_context' }, context(kitchen));
    expect(contextRead.ok).toBe(true);
    const list = await executeShisoTool({ tool: 'manage_timer', action: 'list' }, context(kitchen));
    expect(list.ok).toBe(true);
    expect(kitchen.manageTimer).toHaveBeenCalledWith({ action: 'list' }, undefined);
  });

  it('fails closed when the kitchen owners or a valid task are absent', async () => {
    const missing = await executeShisoTool({
      tool: 'propose_kitchen_task',
      expected_plan_revision: 'p',
      expected_shopping_revision: 's',
      plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Pasta' }],
    }, context());
    expect(missing).toMatchObject({ ok: false, code: 'kitchen_unavailable' });
  });

  it('loads the agentic kitchen module only after a kitchen observation', () => {
    const base = {
      turn_version: 'shiso_turn_request_v1',
      user_message: 'Plan my week.',
      history: [],
      context: {
        recipe: null,
        nutrition: { available: false, summary: null, unresolvedCount: 0, needsAmountCount: 0, needsMatchCount: 0, unsavedWorkingReview: false },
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
    const prompt = buildShisoSystemPrompt(withKitchen, 'craft');
    expect(prompt).toContain('AGENTIC KITCHEN MODULE');
    expect(prompt).toContain('propose_kitchen_task');
    expect(prompt).toContain('active grant or asks for one exact approval');
    expect(prompt).toContain('one exact approval');
  });
});
