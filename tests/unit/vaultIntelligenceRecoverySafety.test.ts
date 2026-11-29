import { describe, expect, it } from 'vitest';
import {
  assessRecipeHealth,
  defaultAcceptedRecoveredFields,
  selectBatchAcceptedRecoveredFields,
} from '../../src/utils/vaultIntelligence';
import type { ObsidianRecipe, RecoveredRecipeMetadata } from '../../src/types';
import { recoverMetadataAlgorithmically } from '../../server/metadataRecovery';
import { SMOKED_CHICKEN_REQUEST } from '../fixtures/smokedChicken';

function recipe(overrides: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  return {
    id: 'r1',
    fileName: 'r1.md',
    filePath: 'Recipes/r1.md',
    rawMarkdown: '---\ntitle: Test\n---\n# Test',
    title: 'Test',
    tags: ['food/recipes', 'dinner'],
    category: 'Main Course',
    cuisine: 'American',
    prepTime: '10 mins',
    cookTime: '20 mins',
    totalTime: '30 mins',
    servings: 4,
    calories: 300,
    nutrition: { calories: 1200, protein: 40, carbohydrates: 50, fat: 20, servings: 4 },
    difficulty: 'Easy',
    ingredients: [{ original: '1 cup rice', name: 'rice' }],
    instructions: [{ stepNumber: 1, text: 'Cook.' }],
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
    ...overrides,
  } as ObsidianRecipe;
}

const recovered: RecoveredRecipeMetadata = {
  prepTime: { value: '5 mins', confidence: 'high', source: 'body_parsed', explanation: 'explicit' },
  cookTime: { value: '20 mins', confidence: 'high', source: 'instructions_explicit', explanation: 'explicit' },
  servings: { value: 4, confidence: 'high', source: 'body_parsed', explanation: 'explicit' },
  category: { value: 'Baking & Breads', confidence: 'low', source: 'culinary_inference', explanation: 'suggested' },
  cuisine: { value: 'French', confidence: 'low', source: 'culinary_inference', explanation: 'suggested' },
  suggestedTags: { value: ['food/recipes', 'baking', 'bread'], confidence: 'low', source: 'culinary_inference', explanation: 'suggested' },
  calories: { value: 3, confidence: 'low', source: 'culinary_inference', explanation: 'estimate' },
  nutrition: {
    value: { calories: 12, protein: 1, carbohydrates: 1, fat: 1, fiber: 0, sodium: 1, servings: 4 },
    confidence: 'low',
    source: 'culinary_inference',
    explanation: 'estimate',
  },
};

describe('Vault Intelligence recovery safety', () => {
  it('defaults only supported missing fields and leaves category/cuisine/tags/nutrition opt-in', () => {
    const accepted = defaultAcceptedRecoveredFields(recovered, ['prepTime', 'cookTime', 'servings', 'category', 'cuisine', 'suggestedTags', 'calories', 'nutrition']);
    expect(accepted.prepTime).toBe(true);
    expect(accepted.cookTime).toBe(true);
    expect(accepted.servings).toBe(true);
    expect(accepted.category).toBe(false);
    expect(accepted.cuisine).toBe(false);
    expect(accepted.suggestedTags).toBe(false);
    expect(accepted.calories).toBe(false);
    expect(accepted.nutrition).toBe(false);
  });

  it('bulk recovery applies only high-confidence explicit/body-parsed missing fields', () => {
    const fields = selectBatchAcceptedRecoveredFields(recovered, ['prepTime', 'cookTime', 'servings', 'category', 'cuisine', 'suggestedTags', 'calories', 'nutrition']);
    expect(fields).toEqual(['prepTime', 'cookTime', 'servings']);
    expect(fields).not.toContain('category');
    expect(fields).not.toContain('cuisine');
    expect(fields).not.toContain('suggestedTags');
    expect(fields).not.toContain('calories');
    expect(fields).not.toContain('nutrition');
  });

  it('does not apply a supported value when the recipe already has it', () => {
    const fields = selectBatchAcceptedRecoveredFields(recovered, ['category', 'cuisine', 'suggestedTags', 'calories', 'nutrition']);
    expect(fields).toEqual([]);
  });

  it('rejects a low-confidence or inference-only field even when it is missing', () => {
    const unsafe: RecoveredRecipeMetadata = {
      cookTime: { value: '4 hrs', confidence: 'medium', source: 'culinary_inference', explanation: 'guess' },
      servings: { value: 4, confidence: 'high', source: 'culinary_inference', explanation: 'guess' },
    };
    expect(selectBatchAcceptedRecoveredFields(unsafe, ['cookTime', 'servings'])).toEqual([]);
  });

  it('cannot bulk-persist the incorrect four-hour cook time from the owner sequence', () => {
    const recovered = recoverMetadataAlgorithmically(SMOKED_CHICKEN_REQUEST);
    expect(recovered.cookTime).toBeUndefined();
    const fields = selectBatchAcceptedRecoveredFields(recovered, ['prepTime', 'cookTime', 'totalTime', 'servings']);
    expect(fields).not.toContain('cookTime');
    expect(fields).not.toContain('totalTime');
  });

  it('treats a missing personal rating as optional rather than missing metadata', () => {
    const report = assessRecipeHealth(recipe({ rating: undefined }));
    expect(report.missingFields).not.toContain('rating');
    expect(report.status).toBe('complete');
  });
});
