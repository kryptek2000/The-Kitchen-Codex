import { describe, expect, it } from 'vitest';
import { classifyImageGenerationIntent } from '../../src/core/shiso/imageGenerationAuthorization';

describe('SHISO image-generation user authorization', () => {
  it.each([
    'SHISO, generate an image for this recipe.',
    'Please create a photo of this dish.',
    'Can you make a picture for the selected recipe?',
    'I want an image for this recipe.',
    'Add an image to this recipe.',
    'Illustrate this recipe.',
    'Show me a photo of this dish.',
  ])('permits explicit request: %s', (message) => {
    expect(classifyImageGenerationIntent(message)).toEqual({
      authorized: true,
      reason: 'explicit_image_request',
    });
  });

  it.each([
    'Which recipes in my Vault have no images?',
    'Show me recipes with missing images.',
    'Can you show me which recipes are missing a photo?',
    'I want to know which recipes have no photo.',
    'Show me a list of recipes missing a photo.',
    'Please list recipes without a photo.',
    'Tell me about this recipe.',
    'What image would suit this recipe?',
    'Do you think this recipe needs an image?',
    'How do I generate an image for a recipe?',
    'What is the image status of my recipes?',
  ])('does not authorize: %s', (message) => {
    expect(classifyImageGenerationIntent(message).authorized).toBe(false);
  });
});
