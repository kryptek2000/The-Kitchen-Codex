import { describe, expect, it, vi } from 'vitest';
import {
  SHISO_DECISION_SCHEMA,
  SHISO_TOOL_NAMES,
  type ShisoRecipeDraftOutcome,
} from '../../src/core/shiso/protocol';
import { parseShisoDecision } from '../../server/shiso/conversationTurn';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  classifyContextualCreationSaveIntent,
  classifySaveIntent,
} from '../../src/core/shiso/saveAuthorization';
import {
  classifyCreationMessage,
} from '../../src/core/shiso/creationIntent';
import { classifyImageOperationRequest } from '../../src/core/shiso/imageGenerationAuthorization';

const DRAFT = {
  title: 'Cooked Shrimp, Avocado & Cucumber Sushi Rolls',
  description: 'Makes 2 rolls; serves 4.',
  servings: 4,
  prepTime: '25 mins',
  cookTime: '20 mins',
  totalTime: '45 mins',
  cuisine: 'Japanese',
  course: 'Main',
  difficulty: 'Medium' as const,
  tags: ['sushi', 'shrimp'],
  ingredients: [
    { amount: 1, unit: 'cup', name: 'short-grain sushi rice' },
    { amount: 8, name: 'cooked large shrimp', preparation: 'tails removed and sliced lengthwise' },
    { amount: 1, unit: 'tsp', name: 'toasted sesame seeds', optional: true },
  ],
  steps: [
    { text: 'Rinse the rice until the water runs mostly clear.' },
    { text: 'Cook the rice, season with vinegar, and roll with the fillings.', timerMinutes: 15 },
  ],
};

const baseContext = (overrides: Partial<ShisoToolContext> = {}): ShisoToolContext => ({
  session: null,
  recipe: null,
  nutrition: null,
  ...overrides,
});

describe('SCR-01 — conversational creation contract', () => {
  it('adds one closed unsaved-draft capability and publishes its GeneratedRecipeDraft schema', () => {
    expect(SHISO_TOOL_NAMES).toContain('create_recipe_draft');
    expect(SHISO_TOOL_NAMES).toHaveLength(36);
    const schema = JSON.stringify(SHISO_DECISION_SCHEMA);
    for (const field of ['create_recipe_draft', 'draft', 'ingredients', 'steps', 'timerMinutes', 'preparation', 'additionalProperties']) {
      expect(schema).toContain(field);
    }
    expect(schema).not.toMatch(/"tool":"(?:write_vault|save_recipe|save_created_recipe)"/);
  });

  it('normalizes a valid tool draft and never accepts unknown nested fields', () => {
    const parsed = parseShisoDecision({
      kind: 'tool_request',
      tool: 'create_recipe_draft',
      args: { tool: 'create_recipe_draft', draft: DRAFT },
    });
    expect(parsed).toMatchObject({
      kind: 'tool_request',
      tool: 'create_recipe_draft',
      args: { tool: 'create_recipe_draft', draft: DRAFT },
    });
    const invalid = parseShisoDecision({
      kind: 'tool_request',
      tool: 'create_recipe_draft',
      args: { tool: 'create_recipe_draft', draft: { ...DRAFT, ingredients: [{ ...DRAFT.ingredients[0], hidden: true }] } },
    });
    expect(invalid).toEqual({ kind: 'tool_request', tool: 'create_recipe_draft', args: { tool: 'create_recipe_draft' } });
  });

  it('fails closed without an application draft owner and executes through the owner when mounted', async () => {
    const missing = await executeShisoTool(
      { tool: 'create_recipe_draft', draft: DRAFT },
      baseContext(),
    );
    expect(missing).toMatchObject({ ok: false, tool: 'create_recipe_draft', code: 'no_edit_owner' });

    const invalid = await executeShisoTool(
      { tool: 'create_recipe_draft' },
      baseContext({ createRecipeDraft: vi.fn() }),
    );
    expect(invalid).toMatchObject({ ok: false, tool: 'create_recipe_draft', code: 'invalid_arguments' });

    const outcome: ShisoRecipeDraftOutcome = {
      ok: true,
      created: true,
      updated: false,
      saved: false,
      title: DRAFT.title,
      servings: 4,
      ingredient_count: 3,
      step_count: 2,
      image_requested: true,
      message: 'Created the validated editable draft.',
    };
    const createRecipeDraft = vi.fn(async () => outcome);
    const observed = await executeShisoTool(
      { tool: 'create_recipe_draft', draft: DRAFT },
      baseContext({
        createRecipeDraft,
        turnProvider: { providerId: 'chatgpt-plan', model: 'gpt-plan-test' },
        turnImageRequested: true,
        turnSaveAuthorized: false,
      }),
    );
    expect(observed).toMatchObject({
      ok: true,
      tool: 'create_recipe_draft',
      data: {
        created: true,
        updated: false,
        saved: false,
        title: DRAFT.title,
        image_requested: true,
      },
    });
    expect(createRecipeDraft).toHaveBeenCalledWith(expect.objectContaining({
      draft: expect.objectContaining({ title: DRAFT.title, servings: 4 }),
      provider: { providerId: 'chatgpt-plan', model: 'gpt-plan-test' },
      imageRequested: true,
      saveAuthorized: false,
    }));

    const prohibited = await executeShisoTool(
      { tool: 'create_recipe_draft', draft: DRAFT },
      baseContext({
        createRecipeDraft,
        turnSaveAuthorized: true,
        turnRestrictions: {
          version: 'shiso_turn_restrictions_v1',
          readOnly: true,
          prohibitWorkingReviewMutation: true,
          prohibitRecipeMutation: true,
          prohibitApply: true,
          prohibitSave: true,
          prohibitVaultAccess: false,
          restricted: true,
        },
      }),
    );
    expect(prohibited).toMatchObject({ ok: false, code: 'operation_prohibited' });
  });

  it('recognizes explicit compound save requests while keeping bare affirmations unauthorized', () => {
    for (const phrase of [
      'Save that one to my Vault.',
      'Add a picture and save it.',
      'Make it a recipe and save it.',
      'and save to vault',
      'Looks good. Save it.',
    ]) {
      expect(classifySaveIntent(phrase).authorized, phrase).toBe(true);
    }
    for (const phrase of ['yes', 'ok', 'sure', 'go ahead', 'do it', 'get it done', "don't save it", 'Add a picture but do not save it.']) {
      expect(classifySaveIntent(phrase).authorized, phrase).toBe(false);
    }
  });

  it('authorizes a contextual confirmation only for an explicit immediately preceding draft/save offer', () => {
    expect(classifyContextualCreationSaveIntent('Go ahead.', {
      hasActiveDraft: true,
      previousAssistantText: 'The draft is ready. Would you like me to save it to your Vault?',
    }).authorized).toBe(true);
    expect(classifyContextualCreationSaveIntent('Get it done.', {
      hasActiveDraft: false,
      previousAssistantText: 'I can turn that into a validated draft and save it to your Vault. Would you like me to proceed?',
    }).authorized).toBe(true);
    expect(classifyContextualCreationSaveIntent('Go ahead.', {
      hasActiveDraft: true,
      previousAssistantText: 'Here is the recipe.',
    }).authorized).toBe(false);
    expect(classifyContextualCreationSaveIntent('Go ahead.', {
      hasActiveDraft: false,
      previousAssistantText: 'I can turn that into a recipe draft. Would you like me to proceed?',
    }).authorized).toBe(false);
    expect(classifyContextualCreationSaveIntent('Go ahead.', {
      hasActiveDraft: true,
      previousAssistantText: 'Would you like me to save it?',
    }).authorized).toBe(true);
    expect(classifyContextualCreationSaveIntent('Do not save it.', {
      hasActiveDraft: true,
      previousAssistantText: 'Would you like me to save it?',
    }).authorized).toBe(false);
  });

  it('does not misclassify recipe creation or serving changes as image requests', () => {
    expect(classifyCreationMessage('That looks good. Make it a recipe.', false)).toEqual({ kind: 'conversation', imageRequested: false });
    expect(classifyCreationMessage('Make it a recipe.', false)).toEqual({ kind: 'create', imageRequested: false });
    expect(classifyCreationMessage('Make it for six instead.', false)).toEqual({ kind: 'create', imageRequested: false });
    expect(classifyCreationMessage('Make it for six instead.', true)).toEqual({ kind: 'refine', imageRequested: false });
    expect(classifyImageOperationRequest('Make it a recipe.').authorized).toBe(false);
    expect(classifyImageOperationRequest('Make it for six instead.').authorized).toBe(false);
    expect(classifyCreationMessage('Add a picture and save it.', false)).toEqual({ kind: 'image_request', imageRequested: true });
    expect(classifyCreationMessage('Looks good, generate recipe with image', false)).toEqual({ kind: 'create', imageRequested: true });
  });
});
