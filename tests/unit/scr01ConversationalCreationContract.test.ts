import { describe, expect, it, vi } from 'vitest';
import {
  SHISO_DECISION_SCHEMA,
  SHISO_TOOL_NAMES,
  type ShisoRecipeDraftOutcome,
} from '../../src/core/shiso/protocol';
import { parseShisoDecision } from '../../server/shiso/conversationTurn';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  classifyCreationSaveConfirmation,
  classifyCreationSaveOffer,
  classifySaveIntent,
} from '../../src/core/shiso/saveAuthorization';
import {
  classifyCreationMessage,
} from '../../src/core/shiso/creationIntent';
import { classifyImageOperationRequest } from '../../src/core/shiso/imageGenerationAuthorization';
import { createTaskIdentityFromDish } from '../../src/core/shiso/creationTaskIdentity';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';
import {
  diffDraftAgainstProposal,
  draftMatchesProposal,
  extractConversationalRecipeProposal,
  materializeConversationalRecipeProposal,
  reconcileProviderDraftWithProposal,
  summarizeConversationalConversionReview,
} from '../../src/application/shisoConversationalProposal';

const SUSHI_PROPOSAL = `Here is a complete Cooked Shrimp, Avocado & Cucumber Sushi Rolls recipe.

Yield: 2 rolls, about 16 pieces (serves 4)

Ingredients
- 1 cup short-grain sushi rice
- 8 cooked large shrimp, tails removed and sliced lengthwise
- 1 tsp toasted sesame seeds (optional)

Instructions
1. Rinse the rice until the water runs mostly clear.
2. Cook the rice, season with vinegar, and roll with the fillings.`;

const REALISTIC_SUSHI_PROPOSAL = `Here is a complete Cooked Shrimp, Avocado & Cucumber Sushi Rolls recipe.

Yield: 2 rolls (about 16 pieces), serves 4

## Ingredients

#### For the sushi rice
- 1 cup short-grain sushi rice
- 1 1/4 cups water
- 1 tbsp rice vinegar
- 1 tsp sugar
- 1/2 tsp fine salt

#### For the rolls
- 2 nori sheets
- 8 cooked large shrimp, tails removed and sliced lengthwise
- 1/2 ripe avocado, thinly sliced
- 1/2 English cucumber, cut into long thin strips

#### Optional garnish
- 1 tsp toasted sesame seeds (optional)

Equipment: bamboo mat and sharp knife

## Method
1. Rinse the rice until the water runs mostly clear. Drain well.
2. Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.
3. Warm the vinegar, sugar and salt until dissolved, then fold through the rice and cool to room temperature.
4. Lay a nori sheet on a bamboo mat and spread half the rice evenly, leaving a 2 cm border at the far edge.
5. Arrange half the shrimp, avocado and cucumber across the lower third. Roll firmly with the mat, then cut into 8 pieces. Repeat with the remaining nori and filling.
6. Scatter with sesame seeds if using and serve.`;

const REALISTIC_SUSHI_DRAFT = {
  title: 'Cooked Shrimp, Avocado & Cucumber Sushi Rolls',
  description: 'Makes 2 rolls (about 16 pieces); serves 4.',
  servings: 4,
  ingredients: [
    { amount: 1, unit: 'cup', name: 'short-grain sushi rice' },
    { amount: 1.25, unit: 'cup', name: 'water' },
    { amount: 1, unit: 'tbsp', name: 'rice vinegar' },
    { amount: 1, unit: 'tsp', name: 'sugar' },
    { amount: 0.5, unit: 'tsp', name: 'fine salt' },
    { amount: 2, name: 'nori sheets' },
    { amount: 8, name: 'cooked large shrimp', preparation: 'tails removed and sliced lengthwise' },
    { amount: 0.5, name: 'ripe avocado', preparation: 'thinly sliced' },
    { amount: 0.5, name: 'English cucumber', preparation: 'cut into long thin strips' },
    { amount: 1, unit: 'tsp', name: 'toasted sesame seeds', optional: true },
  ],
  steps: [
    { text: 'Rinse the rice until the water runs mostly clear. Drain well.' },
    { text: 'Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.' },
    { text: 'Warm the vinegar, sugar and salt until dissolved, then fold through the rice and cool to room temperature.' },
    { text: 'Lay a nori sheet on a bamboo mat and spread half the rice evenly, leaving a 2 cm border at the far edge.' },
    { text: 'Arrange half the shrimp, avocado and cucumber across the lower third. Roll firmly with the mat, then cut into 8 pieces. Repeat with the remaining nori and filling.' },
    { text: 'Scatter with sesame seeds if using and serve.' },
  ],
};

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
    expect(SHISO_TOOL_NAMES).toHaveLength(38);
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

  it('makes executor-bound creation save authority single-use for repeated or distinct calls', async () => {
    const outcome: ShisoRecipeDraftOutcome = {
      ok: true,
      created: true,
      updated: false,
      saved: true,
      title: DRAFT.title,
      servings: 4,
      ingredient_count: 3,
      step_count: 2,
      image_requested: false,
      message: 'Saved.',
    };
    const createRecipeDraft = vi.fn(async () => outcome);
    const consumeCreationSaveAuthorization = vi.fn(() => true);
    const ctx = baseContext({ createRecipeDraft, consumeCreationSaveAuthorization });
    const first = await executeShisoTool({ tool: 'create_recipe_draft', draft: DRAFT }, ctx);
    const second = await executeShisoTool({
      tool: 'create_recipe_draft',
      draft: { ...DRAFT, title: 'Another Draft' },
    }, ctx);
    expect(first).toMatchObject({ ok: true, tool: 'create_recipe_draft' });
    expect(second).toMatchObject({ ok: true, tool: 'create_recipe_draft' });
    expect(consumeCreationSaveAuthorization).toHaveBeenCalledTimes(1);
    expect(createRecipeDraft).toHaveBeenNthCalledWith(1, expect.objectContaining({ saveAuthorized: true }));
    expect(createRecipeDraft).toHaveBeenNthCalledWith(2, expect.objectContaining({ saveAuthorized: false }));

    // Legacy unbound boolean contexts are consumed at most once per object.
    const legacyCreate = vi.fn(async () => outcome);
    const legacyCtx = baseContext({ createRecipeDraft: legacyCreate, turnSaveAuthorized: true });
    await executeShisoTool({ tool: 'create_recipe_draft', draft: DRAFT }, legacyCtx);
    await executeShisoTool({ tool: 'create_recipe_draft', draft: DRAFT }, legacyCtx);
    expect(legacyCreate).toHaveBeenNthCalledWith(1, expect.objectContaining({ saveAuthorized: true }));
    expect(legacyCreate).toHaveBeenNthCalledWith(2, expect.objectContaining({ saveAuthorized: false }));
  });

  it('recognizes explicit compound save requests while rejecting conditional or ambiguous commands', () => {
    for (const phrase of [
      'Save that one to my Vault.',
      'Add a picture and save it.',
      'Make it a recipe and save it.',
      'and save to vault',
      'Looks good. Save it.',
    ]) {
      expect(classifySaveIntent(phrase).authorized, phrase).toBe(true);
    }
    for (const phrase of [
      'yes', 'ok', 'sure', 'go ahead', 'do it', 'get it done',
      "don't save it", 'Add a picture but do not save it.',
      'If it looks good, save it.', 'Save it if it looks good.',
      'Save it, unless I change my mind.', 'Save it or not.',
      'Maybe save it.', 'Could you save it?', 'Are you going to save it?',
    ]) {
      expect(classifySaveIntent(phrase).authorized, phrase).toBe(false);
    }
  });

  it('accepts only an unambiguous save-specific question as a pending offer basis', () => {
    for (const reply of [
      'I created the validated draft. Would you like me to save it to your Vault?',
      'Would you like me to save this draft?',
      'Should I save the recipe?',
      'Do you want me to save it?',
      'Should I save this recipe to your Vault?',
      'Would you like me to save the recipe to your Vault?',
    ]) {
      expect(classifyCreationSaveOffer(reply).offered, reply).toBe(true);
    }
    for (const reply of [
      'Should I save time?',
      'Do you want me to save time?',
      'Should I save money?',
      'Would you like me to save my progress?',
      'Should I save space?',
      'Should I save the date?',
      'You can save this later. Would you like me to make it spicier?',
      'I will not save this unless you ask. Would you like me to make it spicier?',
      'If you approve, I can save this later. Would you like me to make it spicier?',
      'I will not save this. Would you like me to save it?',
      'Would you like me to save it, or keep editing?',
      'Would you like me to save it later?',
      'Would you like me to make it spicier?',
      'Here is the recipe. Would you like me to save it? Anything else?',
    ]) {
      expect(classifyCreationSaveOffer(reply).offered, reply).toBe(false);
    }
  });

  it('accepts only a pure affirmative confirmation and rejects negation, conditions, ambiguity and extra instructions', () => {
    for (const reply of ['Go ahead.', 'yes', 'Yes please', 'Get it done.', 'Proceed.']) {
      expect(classifyCreationSaveConfirmation(reply).authorized, reply).toBe(true);
    }
    for (const reply of [
      'No.', 'Do not save it.', 'Maybe.', 'If you think so.', 'Yes, and make it spicier.',
      'Go ahead, but save it later.', 'Yes?', 'Go ahead and edit it.', 'Could you save it?',
      "I don't want to save it.", 'Yes, unless I change my mind.',
    ]) {
      expect(classifyCreationSaveConfirmation(reply).authorized, reply).toBe(false);
    }
  });

  it('binds the structured draft to the actual conversational proposal and fails closed on a mismatch', () => {
    const proposal = extractConversationalRecipeProposal(SUSHI_PROPOSAL);
    expect(proposal?.title).toBe('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    expect(proposal?.task.requestedDish).toBe('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    expect(proposal).not.toBeNull();
    if (proposal === null) return;

    const boundDraft = {
      ...DRAFT,
      // This unit fixture uses a shorter proposal; align its ingredient lines.
      ingredients: [
        { amount: 1, unit: 'cup', name: 'short-grain sushi rice' },
        { amount: 8, name: 'cooked large shrimp', preparation: 'tails removed and sliced lengthwise' },
        { amount: 1, unit: 'tsp', name: 'toasted sesame seeds', optional: true },
      ],
      steps: [
        { text: 'Rinse the rice until the water runs mostly clear.' },
        { text: 'Cook the rice, season with vinegar, and roll with the fillings.' },
      ],
    };
    expect(draftMatchesProposal(proposal, boundDraft)).toEqual({ ok: true });

    const cake = {
      title: 'Chocolate Cake',
      servings: 8,
      ingredients: [{ amount: 2, unit: 'cup', name: 'flour' }, { amount: 1, unit: 'cup', name: 'sugar' }],
      steps: [{ text: 'Bake the chocolate cake.' }],
    };
    expect(draftMatchesProposal(proposal, cake)).toMatchObject({ ok: false, reason: 'identity_conflict' });

    const missingIngredient = {
      ...boundDraft,
      ingredients: boundDraft.ingredients.slice(0, 2),
    };
    expect(draftMatchesProposal(proposal, missingIngredient)).toMatchObject({ ok: false, reason: 'content_conflict' });

    const scaled = {
      ...boundDraft,
      servings: 6,
      ingredients: boundDraft.ingredients.map((ingredient) => (
        ingredient.amount !== undefined ? { ...ingredient, amount: ingredient.amount * 1.5 } : ingredient
      )),
    };
    expect(draftMatchesProposal(proposal, scaled)).toEqual({ ok: true });

    expect(createTaskIdentityFromDish('Cooked Shrimp, Avocado & Cucumber Sushi Rolls')?.requestedDish)
      .toBe('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    expect(extractConversationalRecipeProposal('Would you like me to save it to your Vault?')).toBeNull();
  });

  it('parses realistic Markdown and bold subsection labels without treating headings or equipment as ingredients', () => {
    const boldVariant = REALISTIC_SUSHI_PROPOSAL
      .replace(/^## Ingredients$/m, '**Ingredients**')
      .replace(/^#### For the sushi rice$/m, '**For the sushi rice**')
      .replace(/^#### For the rolls$/m, '**For the rolls**')
      .replace(/^#### Optional garnish$/m, '**Optional garnish**')
      .replace(/^Equipment: /m, '**Equipment:** ')
      .replace(/^## Method$/m, '**Method**');
    for (const proposalText of [REALISTIC_SUSHI_PROPOSAL, boldVariant]) {
      const proposal = extractConversationalRecipeProposal(proposalText);
      expect(proposal).not.toBeNull();
      if (proposal === null) continue;
      expect(proposal.title).toBe('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
      expect(proposal.ingredientTokens).toHaveLength(10);
      expect(proposal.stepTokens).toHaveLength(6);
      const ingredientTokens = proposal.ingredientTokens.flat();
      for (const headingOrEquipmentToken of ['roll', 'garnish', 'equipment', 'bamboo', 'sharp', 'knife', 'method', 'optional']) {
        expect(ingredientTokens, `${proposalText.includes('**Method**') ? 'bold' : 'markdown'}:${headingOrEquipmentToken}`)
          .not.toContain(headingOrEquipmentToken);
      }
      expect(draftMatchesProposal(proposal, REALISTIC_SUSHI_DRAFT)).toEqual({ ok: true });
    }
  });

  it('extracts a structured proposal and materializes it as the source of truth over provider drift', () => {
    const proposal = extractConversationalRecipeProposal(REALISTIC_SUSHI_PROPOSAL);
    expect(proposal).not.toBeNull();
    if (proposal === null) return;
    expect(proposal.yieldText).toBe('2 rolls (about 16 pieces), serves 4');
    expect(proposal.servings).toBe(4);
    expect(proposal.ingredients).toHaveLength(10);
    expect(proposal.ingredients[0]).toMatchObject({
      amount: 1,
      unit: 'cup',
      name: 'short-grain sushi rice',
      optional: false,
    });
    expect(proposal.ingredients[1]).toMatchObject({
      amount: 1.25,
      unit: 'cup',
      name: 'water',
    });
    expect(proposal.ingredients[9]).toMatchObject({
      amount: 1,
      unit: 'tsp',
      name: 'toasted sesame seeds',
      optional: true,
    });
    expect(proposal.instructions).toHaveLength(6);
    expect(proposal.instructions[0]).toBe('Rinse the rice until the water runs mostly clear. Drain well.');

    const drifted: GeneratedRecipeDraft = {
      ...REALISTIC_SUSHI_DRAFT,
      description: 'Makes 3 rolls; serves 8.',
      servings: 8,
      ingredients: REALISTIC_SUSHI_DRAFT.ingredients.map((ingredient) => {
        if (ingredient.name === 'water') return { ...ingredient, amount: 2 };
        if (ingredient.name === 'rice vinegar') return { ...ingredient, unit: 'cup' };
        if (ingredient.name === 'toasted sesame seeds') return { ...ingredient, optional: false };
        return { ...ingredient };
      }),
      steps: REALISTIC_SUSHI_DRAFT.steps.map((step, index) => index === 0
        ? { text: 'Boil the rice in a large pot for 30 minutes.' }
        : { ...step }),
    };
    const reconciled = reconcileProviderDraftWithProposal(proposal, drifted);
    expect(reconciled.match).toEqual({ ok: true });
    expect(reconciled.draft).not.toBeNull();
    expect(reconciled.draft).toMatchObject({
      title: REALISTIC_SUSHI_DRAFT.title,
      description: '2 rolls (about 16 pieces), serves 4.',
      servings: 4,
    });
    expect(reconciled.draft?.ingredients).toHaveLength(10);
    expect(reconciled.draft?.ingredients).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'water', amount: 1.25, unit: 'cup' }),
      expect.objectContaining({ name: 'rice vinegar', amount: 1, unit: 'tbsp' }),
      expect.objectContaining({ name: 'toasted sesame seeds', amount: 1, unit: 'tsp', optional: true }),
    ]));
    expect(reconciled.draft?.steps[0]?.text).toBe('Rinse the rice until the water runs mostly clear. Drain well.');

    const kinds = reconciled.differences.map((difference) => difference.kind);
    expect(kinds).toEqual(expect.arrayContaining([
      'yield',
      'ingredient_quantity',
      'ingredient_unit',
      'ingredient_optionality',
      'instructions',
    ]));
    const summaries = reconciled.differences.map((difference) => difference.summary).join(' ');
    expect(summaries).toMatch(/water: quantity 2 instead of agreed 1\.25/);
    expect(summaries).toMatch(/rice vinegar: unit cup instead of agreed tbsp/);
    expect(summaries).toMatch(/toasted sesame seeds: optionality required instead of agreed optional/);
    expect(summaries).toMatch(/Instruction 1: draft text "Boil the rice/);
    expect(diffDraftAgainstProposal(proposal, drifted, reconciled.draft ?? undefined)).toEqual(reconciled.differences);
    expect(summarizeConversationalConversionReview(proposal.title, reconciled.differences))
      .toMatch(/conversion review.*quantities, units, optionality and instructions/i);
  });

  it('materializes unauthorized scaling as drift but applies an explicit owner serving change deterministically', () => {
    const proposal = extractConversationalRecipeProposal(SUSHI_PROPOSAL);
    expect(proposal).not.toBeNull();
    if (proposal === null) return;
    const scaledDraft: GeneratedRecipeDraft = {
      ...DRAFT,
      description: 'Makes 3 rolls; serves 6.',
      servings: 6,
      ingredients: DRAFT.ingredients.map((ingredient) => (
        ingredient.amount !== undefined ? { ...ingredient, amount: ingredient.amount * 1.5 } : { ...ingredient }
      )),
    };

    const unauthorized = reconcileProviderDraftWithProposal(proposal, scaledDraft);
    expect(unauthorized.match).toEqual({ ok: true });
    expect(unauthorized.draft?.servings).toBe(4);
    expect(unauthorized.draft?.description).toBe('2 rolls, about 16 pieces (serves 4).');
    expect(unauthorized.draft?.ingredients.find((ingredient) => ingredient.name === 'short-grain sushi rice')?.amount).toBe(1);
    expect(unauthorized.draft?.ingredients.find((ingredient) => ingredient.name === 'cooked large shrimp')?.amount).toBe(8);
    expect(unauthorized.differences.map((difference) => difference.kind)).toEqual(
      expect.arrayContaining(['yield', 'ingredient_quantity']),
    );

    const authorized = reconcileProviderDraftWithProposal(proposal, scaledDraft, { targetServings: 6 });
    expect(authorized.match).toEqual({ ok: true });
    expect(authorized.differences).toEqual([]);
    expect(authorized.draft?.servings).toBe(6);
    expect(authorized.draft?.description).toContain('2 rolls, about 16 pieces (serves 4).');
    expect(authorized.draft?.description).toContain('Scaled from 4 to 6 servings.');
    expect(authorized.draft?.ingredients.find((ingredient) => ingredient.name === 'short-grain sushi rice')?.amount).toBe(1.5);
    expect(authorized.draft?.ingredients.find((ingredient) => ingredient.name === 'cooked large shrimp')?.amount).toBe(12);
    expect(authorized.draft?.ingredients.find((ingredient) => ingredient.name === 'toasted sesame seeds')).toMatchObject({
      amount: 1.5,
      optional: true,
    });

    // Direct materialization without a provider draft still canonicalizes units
    // while preserving count units and unrepresentable range quantities.
    const materialized = materializeConversationalRecipeProposal({
      ...proposal,
      ingredients: proposal.ingredients.map((ingredient) => ({ ...ingredient })),
    });
    expect(materialized.ingredients[0]).toMatchObject({ amount: 1, unit: 'cup', name: 'short-grain sushi rice' });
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
