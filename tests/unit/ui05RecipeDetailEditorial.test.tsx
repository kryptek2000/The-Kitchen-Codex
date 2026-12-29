// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { RecipeDetailView } from '../../src/components/RecipeDetailView';
import type { ObsidianRecipe } from '../../src/types';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import { createVoiceCache } from '../../src/application/voiceCache';

afterEach(() => cleanup());
const network = { request: vi.fn(), get: vi.fn(), post: vi.fn() } as unknown as NetworkAdapter;

function recipe(overrides: Record<string, unknown> = {}): ObsidianRecipe {
  return {
    id: 'ui05.md', fileName: 'ui05.md', filePath: 'ui05.md', rawMarkdown: '',
    title: 'Thai Green Coconut Curry', tags: ['food/recipes', 'thai'],
    category: 'Main Course', cuisine: 'Thai', difficulty: 'Medium',
    prepTime: '15 mins', cookTime: '30 mins', servings: 4, rating: 4,
    image: 'https://example.test/curry.jpg',
    ingredients: [{ original: '1 cup coconut milk', name: 'coconut milk' }],
    instructions: [{ stepNumber: 1, text: 'Simmer gently.' }],
    callouts: [], notes: '', dataviewFields: {}, wikilinks: [],
    ...overrides,
  } as unknown as ObsidianRecipe;
}

function renderDetail(overrides: Record<string, unknown> = {}) {
  return render(
    <RecipeDetailView
      recipe={recipe(overrides)}
      allRecipes={[]} allNotes={[]}
      onBack={vi.fn()} onStartCooking={vi.fn()} onEditRecipe={vi.fn()}
      onAddToMealPlan={vi.fn()} onAddToShoppingList={vi.fn()} onStartTimer={vi.fn()}
      onToggleFavorite={vi.fn()} onRateRecipe={vi.fn()}
      network={network} voiceService={createVoiceCache(network)}
    />,
  );
}

describe('UI-05 Signature editorial recipe detail', () => {
  it('opens the accessible full-image viewer, closes on Escape and restores focus', async () => {
    renderDetail();
    const trigger = screen.getByRole('button', { name: /Enlarge photograph for Thai Green Coconut Curry/ });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: /Enlarged photograph/ });
    expect(dialog).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close enlarged photograph' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Enlarged photograph/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('renders compact no-photograph state and keeps favorite control available', () => {
    renderDetail({ image: undefined });
    expect(screen.getByText('No photograph saved.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Add to favorites/ })).toBeTruthy();
    expect(screen.getByText('Start Cooking Mode')).toBeTruthy();
  });
});
