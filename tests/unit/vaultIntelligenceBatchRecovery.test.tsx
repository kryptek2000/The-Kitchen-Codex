// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VaultIntelligenceModal } from '../../src/components/VaultIntelligenceModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe, RecoveredRecipeMetadata } from '../../src/types';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function legacyRecipe(): ObsidianRecipe {
  return {
    id: 'smoked-chicken',
    fileName: 'Smoked Chicken Dinner.md',
    filePath: 'Smoked Chicken Dinner.md',
    rawMarkdown: '---\ntitle: Smoked Chicken Dinner\n---\n# Smoked Chicken Dinner',
    title: 'Smoked Chicken Dinner',
    tags: ['food/recipes'],
    category: '',
    cuisine: '',
    ingredients: [{ original: '1 whole chicken', name: 'whole chicken' }],
    instructions: [{ stepNumber: 1, text: 'Smoke for 4 hours.' }],
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
  } as ObsidianRecipe;
}

function network(): NetworkAdapter {
  const recovered: RecoveredRecipeMetadata = {
    cookTime: { value: '4 hrs', confidence: 'high', source: 'instructions_explicit', explanation: 'explicit active smoke' },
    servings: { value: 4, confidence: 'high', source: 'body_parsed', explanation: 'explicit yield' },
    category: { value: 'Baking & Breads', confidence: 'low', source: 'culinary_inference', explanation: 'guess' },
    cuisine: { value: 'French', confidence: 'low', source: 'culinary_inference', explanation: 'guess' },
    suggestedTags: { value: ['food/recipes', 'baking', 'bread'], confidence: 'low', source: 'culinary_inference', explanation: 'guess' },
    calories: { value: 3, confidence: 'low', source: 'culinary_inference', explanation: 'guess' },
  };
  return {
    post: async (path: string) => {
      if (path === '/api/recover-metadata') return { status: 200, ok: true, data: { recovered } };
      return { status: 200, ok: true, data: { ok: true } };
    },
    get: async () => ({ status: 200, ok: true, data: { ok: true } }),
    request: async () => ({ status: 200, ok: true, data: { ok: true } }),
  } as unknown as NetworkAdapter;
}

describe('Vault Intelligence bulk recovery safety', () => {
  it('applies only high-confidence supported fields and leaves speculative metadata untouched', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const onSaveRecipe = vi.fn(async (_recipe: ObsidianRecipe) => {});
    render(
      <VaultIntelligenceModal
        isOpen
        onClose={() => {}}
        recipes={[legacyRecipe()]}
        onSaveRecipe={onSaveRecipe}
        network={network()}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: /Auto-Recover Missing/i }));
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1), { timeout: 10000 });

    const saved = onSaveRecipe.mock.calls[0][0];
    expect(saved.cookTime).toBe('4 hrs');
    expect(saved.servings).toBe(4);
    expect(saved.category).toBe('');
    expect(saved.cuisine).toBe('');
    expect(saved.tags).toEqual(['food/recipes']);
    expect(saved.calories).toBeUndefined();
    expect(saved.nutrition).toBeUndefined();
    expect(saved.rawMarkdown).not.toContain('baking');
    expect(saved.rawMarkdown).not.toContain('bread');
  });
});
