import { describe, expect, it } from 'vitest';

import {
  approvalTitle,
  kitchenReceiptTitle,
  recipeDisplayPath,
} from '../../src/components/ShisoModal';
import type { ShisoKitchenTaskReceipt } from '../../src/application/shisoKitchenTask';
import type { ShisoKitchenTask } from '../../src/core/shiso/protocol';

function task(overrides: Partial<ShisoKitchenTask> = {}): ShisoKitchenTask {
  return {
    plan_revision: 'p1',
    shopping_revision: 's1',
    plan_edits: [],
    timers: [],
    ...overrides,
  } as ShisoKitchenTask;
}

const planEdit = { day: 'Monday' as const, meal: 'dinner' as const, recipe_id: 'Recipes/Pasta.md', recipe_title: 'Pasta', servings: 2 };

function receipt(overrides: Partial<ShisoKitchenTaskReceipt> = {}): ShisoKitchenTaskReceipt {
  return {
    ok: true,
    authorization: 'owner_approval',
    summary: '',
    receipts: [],
    ...overrides,
  };
}

describe('ACI-06-F1 — approval presentation', () => {
  it('keeps folder/path identity only when it distinguishes the recipe', () => {
    expect(recipeDisplayPath('Recipes/Pasta.md', 'Pasta')).toBeNull();
    expect(recipeDisplayPath('Pasta.md', 'Pasta')).toBeNull();
    expect(recipeDisplayPath('Recipes/Weekend/Pasta.md', 'Pasta')).toBe('Weekend/Pasta.md');
    expect(recipeDisplayPath('Recipes/Custom Name.md', 'Pasta')).toBe('Custom Name.md');
    expect(recipeDisplayPath('Recipes/Weekend/Pasta.md', '')).toBe('Weekend/Pasta.md');
    expect(recipeDisplayPath('', 'Pasta')).toBeNull();
  });

  it('uses context-appropriate approval language', () => {
    expect(approvalTitle(task({ plan_edits: [planEdit] }))).toBe('Review the meal plan.');
    expect(approvalTitle(task({ shopping: {} }))).toBe('Review the shopping changes.');
    expect(approvalTitle(task({ cooking: { recipe_id: 'Recipes/Pasta.md', recipe_title: 'Pasta', servings: 2 } }))).toBe('Ready to cook?');
    expect(approvalTitle(task({ timers: [{ action: 'start', label: 'Sear', minutes: 5 }] }))).toBe('Review the timer changes.');
    expect(approvalTitle(task({ plan_edits: [{ day: 'Monday', meal: 'dinner', remove: true }] }))).toBe('This removes a planned meal.');
    expect(approvalTitle(task({ plan_edits: [planEdit], shopping: {} }))).toBe('Ready to make these changes?');
  });

  it('names the actual completed outcome, not a generic change message', () => {
    expect(kitchenReceiptTitle(receipt({
      receipts: [{ tool: 'propose_kitchen_task', operation: 'meal_plan', persisted: true, partial: true, summary: 'Applied to a superseded snapshot.' }],
    }))).toBe('Your kitchen task is partially complete.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [{ tool: 'propose_kitchen_task', operation: 'meal_plan', persisted: true, summary: 'Applied the plan.' }],
    }))).toBe('Your meal plan is ready.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [{ tool: 'propose_kitchen_task', operation: 'shopping', persisted: true, summary: 'Prepared the list.' }],
    }))).toBe('Shopping list updated.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [{ tool: 'propose_kitchen_task', operation: 'cooking', summary: 'Opened Cooking Mode.' }],
    }))).toBe('Cooking Mode is ready.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [{ tool: 'propose_kitchen_task', operation: 'timer', summary: 'Started the timer.' }],
    }))).toBe('Your timer is set.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [
        { tool: 'propose_kitchen_task', operation: 'timer', summary: 'Started one.' },
        { tool: 'propose_kitchen_task', operation: 'timer', summary: 'Started two.' },
      ],
    }))).toBe('Your timers are set.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [
        { tool: 'propose_kitchen_task', operation: 'meal_plan', persisted: true, summary: 'Applied the plan.' },
        { tool: 'propose_kitchen_task', operation: 'shopping', persisted: true, summary: 'Prepared the list.' },
      ],
    }))).toBe('Your plan and shopping list are ready.');
    expect(kitchenReceiptTitle(receipt({
      receipts: [{ tool: 'propose_kitchen_task', operation: 'meal_plan', persisted: false, summary: 'Applied in the app; Vault save failed.' }],
    }))).toBe('Your kitchen task ran. Check the save status below.');
    expect(kitchenReceiptTitle(receipt({
      ok: false,
      receipts: [{ tool: 'propose_kitchen_task', operation: 'meal_plan', summary: 'Applied the plan.' }],
    }))).toBe('Your kitchen task is partially complete.');
  });
});
