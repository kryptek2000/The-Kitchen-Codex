import { resolveShisoBoundRecipe, shisoAllowsAmbientRecipe } from '../../src/core/shiso/recipeBinding';
import { describe, expect, it } from 'vitest';
import { answerCreationConversation, answerCreationQuestion, classifyCreationMessage, isNutritionOperationRequest } from '../../src/core/shiso/creationIntent';
import { classifyImageFollowUpRequest, referencesImageFollowUpTarget } from '../../src/core/shiso/imageGenerationAuthorization';

describe('Create with SHISO intent classification', () => {
  it('treats an image-bearing recipe creation request as a creation request', () => {
    expect(classifyCreationMessage('Generate a recipe for Mango Habanero Wings, with recipe image.', false)).toEqual({
      kind: 'create',
      imageRequested: true,
    });
    expect(classifyCreationMessage('Create a mango habanero wings recipe with a photo.', true)).toEqual({
      kind: 'refine',
      imageRequested: true,
    });
  });

  it('answers an image-work question without requesting generation', () => {
    expect(classifyCreationMessage("why didnt you create the image too like I requested?", true)).toEqual({
      kind: 'question',
      imageRequested: false,
    });
    expect(classifyCreationMessage('Why is the image still missing?', true)).toEqual({
      kind: 'question',
      imageRequested: false,
    });
  });

  it('treats image status and resume as non-mutating conversation', () => {
    expect(classifyCreationMessage('image???', true)).toEqual({ kind: 'question', imageRequested: false });
    expect(classifyCreationMessage('What happened to the image?', true)).toEqual({ kind: 'question', imageRequested: false });
    expect(classifyCreationMessage('resume', true)).toEqual({ kind: 'resume', imageRequested: false });
    expect(classifyCreationMessage('try again', false)).toEqual({ kind: 'resume', imageRequested: false });
  });

  it.each([
    'Can I use chicken thighs?',
    'Could I substitute butter for oil?',
    'Would it work with almond milk?',
    'Should I add more salt?',
    'What if I used fresh tomatoes?',
  ])('treats an advice/permission question as non-mutating conversation: %s', (message) => {
    for (const hasTask of [false, true]) {
      const result = classifyCreationMessage(message, hasTask);
      expect(result.kind === 'refine' || result.kind === 'create').toBe(false);
      expect(result.imageRequested).toBe(false);
    }
  });

  it('keeps explicitly phrased refinement questions as refinement', () => {
    expect(classifyCreationMessage('Can you make it spicier?', true)).toEqual({ kind: 'refine', imageRequested: false });
    expect(classifyCreationMessage('Could you add more garlic?', true)).toEqual({ kind: 'refine', imageRequested: false });
    expect(classifyCreationMessage('Would you make it serve six?', true)).toEqual({ kind: 'refine', imageRequested: false });
  });

  it('treats acknowledgments, greetings and ordinary discussion as conversation', () => {
    expect(classifyCreationMessage('thank you', true)).toEqual({ kind: 'conversation', imageRequested: false });
    expect(classifyCreationMessage('thanks', false)).toEqual({ kind: 'conversation', imageRequested: false });
    expect(classifyCreationMessage('hello', false)).toEqual({ kind: 'conversation', imageRequested: false });
    expect(classifyCreationMessage('I love it', true)).toEqual({ kind: 'conversation', imageRequested: false });
    expect(classifyCreationMessage('sounds good', true)).toEqual({ kind: 'conversation', imageRequested: false });
  });

  it('keeps explicit recipe creation and image requests out of the nutrition boundary', () => {
    expect(classifyCreationMessage('Create a recipe for Lemon-Garlic Chickpeas.', true)).toEqual({
      kind: 'create',
      imageRequested: false,
    });
    expect(classifyCreationMessage('Make another recipe for tomato soup.', true)).toEqual({
      kind: 'create',
      imageRequested: false,
    });
    expect(classifyCreationMessage('Add mushrooms to this recipe.', true)).toEqual({
      kind: 'refine',
      imageRequested: false,
    });
  });

  it('routes nutrition operations to the existing nutrition capabilities, never recipe generation', () => {
    for (const message of [
      'generate nutrition, apply, and save',
      'Generate nutrition for the active recipe.',
      'Generate the nutrition for this recipe and apply it.',
      'Analyze the nutrition and save the changes.',
      'Complete the nutrition and apply the review.',
      'Fix the nutrition for this recipe.',
      'Apply the nutrition review and save it.',
      'Update the calories and protein for this recipe.',
    ]) {
      expect(isNutritionOperationRequest(message), message).toBe(true);
      expect(classifyCreationMessage(message, false), message).toEqual({
        kind: 'conversation',
        imageRequested: false,
      });
      expect(classifyCreationMessage(message, true), message).toEqual({
        kind: 'conversation',
        imageRequested: false,
      });
    }
    for (const message of [
      'Generate a recipe for Mango Habanero Wings, with recipe image.',
      'Create a high-protein chicken recipe.',
      'Create a high-protein chicken dish.',
      'Make a smoothie high in protein.',
      'Generate a recipe with nutrition facts.',
      'Make another recipe for tomato soup.',
      'Generate an image for this recipe.',
      'Make it spicier and add an image.',
      'Can you make it spicier?',
    ]) {
      expect(isNutritionOperationRequest(message), message).toBe(false);
    }
  });

  it('keeps nutrient-described food creation as creation when no nutrition object is requested', () => {
    for (const message of [
      'Create a high-protein chicken dish.',
      'Make a smoothie high in protein.',
      'Generate a recipe with nutrition facts.',
    ]) {
      expect(isNutritionOperationRequest(message), message).toBe(false);
      expect(classifyCreationMessage(message, false), message).toEqual({
        kind: 'create',
        imageRequested: false,
      });
    }
    expect(isNutritionOperationRequest('Generate a breakdown of the nutrition for this recipe.')).toBe(true);
    expect(classifyCreationMessage('Generate a breakdown of the nutrition for this recipe.', false)).toEqual({
      kind: 'conversation',
      imageRequested: false,
    });
  });

  it('keeps explicit image-only requests separate from recipe refinement', () => {
    expect(classifyCreationMessage('Generate an image for this recipe.', true)).toEqual({
      kind: 'image_request',
      imageRequested: true,
    });
    expect(classifyCreationMessage('Add a photo of the finished dish.', true)).toEqual({
      kind: 'image_request',
      imageRequested: true,
    });
    expect(classifyCreationMessage('Make it spicier and add an image.', true)).toEqual({
      kind: 'refine',
      imageRequested: true,
    });
    expect(classifyCreationMessage('Can you make it spicier?', true)).toEqual({
      kind: 'refine',
      imageRequested: false,
    });
  });

  it('answers the exact owner question truthfully without replacing the draft', () => {
    const answer = answerCreationQuestion("why didnt you create the image too like I requested?", {
      title: 'Mango Habanero Wings',
      servings: 4,
      ingredientNames: ['chicken wings', 'mango', 'habanero'],
      stepCount: 5,
      imageRequested: true,
      draftSaved: false,
      imagePendingConfirmation: false,
      imagePreviewReady: false,
      imageSaved: false,
    });
    expect(answer).toContain('Mango Habanero Wings');
    expect(answer).toContain('kept that request');
    expect(answer).toContain('not been saved');
    expect(answer).not.toMatch(/chickpea|crispy lemon/i);
  });
});

describe('SHISO image follow-up references', () => {
  it.each([
    'generate one for it',
    'Generate one for it.',
    'make that one',
    'go ahead and generate it',
  ])('detects a bounded follow-up: %s', (message) => {
    expect(classifyImageFollowUpRequest(message)).toBe(true);
  });

  it('does not treat process questions or inventory questions as follow-ups', () => {
    expect(classifyImageFollowUpRequest("why didn't you generate one?")).toBe(false);
    expect(classifyImageFollowUpRequest('which recipes are missing an image?')).toBe(false);
    expect(classifyImageFollowUpRequest('how do I generate one?')).toBe(false);
  });

  it('recognizes the pronoun reference that requires an authoritative target', () => {
    expect(referencesImageFollowUpTarget('generate one for it')).toBe(true);
    expect(referencesImageFollowUpTarget('generate an image for that one')).toBe(true);
    expect(referencesImageFollowUpTarget('generate an image for this recipe')).toBe(false);
  });
});

describe('SHISO recipe binding policy', () => {
  it('never lets a global or creation conversation inherit an ambient recipe', () => {
    expect(shisoAllowsAmbientRecipe('global')).toBe(false);
    expect(shisoAllowsAmbientRecipe('create')).toBe(false);
    expect(resolveShisoBoundRecipe('global', null, { title: 'Breakfast Burritos' })).toBeNull();
    expect(resolveShisoBoundRecipe('create', null, { title: 'Breakfast Burritos' })).toBeNull();
  });

  it('retains an explicit conversation selection and recipe/nutrition context', () => {
    const explicit = { title: 'Mango Habanero Wings' };
    const ambient = { title: 'Breakfast Burritos' };
    expect(resolveShisoBoundRecipe('global', explicit, ambient)).toBe(explicit);
    expect(resolveShisoBoundRecipe('recipe', null, ambient)).toBe(ambient);
    expect(resolveShisoBoundRecipe('nutrition', null, ambient)).toBe(ambient);
  });
});


describe('SHISO Create-mode conversational answers', () => {
  const base = {
    title: 'Homestyle Chicken and Drop Dumplings',
    servings: 4,
    ingredientNames: ['chicken', 'dumplings'],
    stepCount: 5,
    imageRequested: true,
    imagePendingConfirmation: false,
    imagePreviewReady: false,
    imageSaved: true,
  };

  it('answers thanks naturally after completion without implying a new generation', () => {
    const answer = answerCreationConversation('thank you', { ...base, draftSaved: true });
    expect(answer).toContain("You're welcome");
    expect(answer).toContain('Homestyle Chicken and Drop Dumplings');
    expect(answer).toContain('saved');
    expect(answer).not.toMatch(/chickpea|lemon-garlic/i);
  });

  it('answers ordinary conversation before creation and during draft review', () => {
    const before = answerCreationConversation('hello', {
      ...base, title: 'recipe', ingredientNames: [], stepCount: 0, draftSaved: false, imageSaved: false,
    });
    expect(before).toMatch(/hello/i);
    const review = answerCreationConversation('thanks', {
      ...base, draftSaved: false, imageSaved: false,
    });
    expect(review).toContain('draft');
    expect(review).toContain('unsaved');
  });
});
