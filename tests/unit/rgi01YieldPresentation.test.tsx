// @vitest-environment jsdom
/**
 * RGI-01-F1 A1 — preserved yields in Recipe Detail and Recipe Card.
 */

import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { RecipeCard } from '../../src/components/RecipeCard';
import { RecipeDetailView } from '../../src/components/RecipeDetailView';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import { createVoiceCache } from '../../src/application/voiceCache';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';

function network(): NetworkAdapter {
  return { request: vi.fn(), get: vi.fn(), post: vi.fn() } as unknown as NetworkAdapter;
}

function detailProps(recipe: ObsidianRecipe) {
  return {
    recipe,
    allRecipes: [recipe],
    allNotes: [],
    onBack: vi.fn(),
    onStartCooking: vi.fn(),
    onEditRecipe: vi.fn(),
    onAddToMealPlan: vi.fn(),
    onAddToShoppingList: vi.fn(),
    onStartTimer: vi.fn(),
    onUpdateNutrition: vi.fn(),
    network: network(),
    voiceService: createVoiceCache(network()),
  };
}

function reopenedRecipe(
  yieldLine: string,
  options: { staleServings?: boolean } = {}
): ObsidianRecipe {
  const markdown = `---
title: JB's Crispy Cheese Balls
${options.staleServings ? 'servings: 12\n' : ''}${yieldLine}
---

# JB's Crispy Cheese Balls

## Ingredients
- 125g mozzarella cheese
- 1 large egg

## Instructions
1. Mix and fry until golden.
`;
  const recipe = parseObsidianRecipeMarkdown(
    markdown,
    'Crispy Cheese Balls.md',
    'Crispy Cheese Balls.md'
  );
  if (!recipe) throw new Error('fixture did not parse');
  return recipe;
}

beforeAll(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RGI-01-F1 A1 — yield fidelity in reopened recipe surfaces', () => {
  it('shows 12 cheese balls in Recipe Detail instead of 12 people and hides serving scaling', () => {
    const recipe = reopenedRecipe('yield: "12 cheese balls"', { staleServings: true });
    expect(recipe.servings).toBeUndefined();
    expect(recipe.yieldLabel).toBe('12 cheese balls');

    render(<RecipeDetailView {...detailProps(recipe)} />);

    expect(screen.getAllByText('12 cheese balls').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Yield')).toBeTruthy();
    expect(screen.queryByText('12 people')).toBeNull();
    expect(screen.queryByTitle('Increase servings')).toBeNull();
    expect(screen.queryByTitle('Decrease servings')).toBeNull();
    expect(screen.queryByText(/Scaled from/)).toBeNull();
  });

  it('shows a range yield in Recipe Detail without fabricating an exact serving count', () => {
    const recipe = reopenedRecipe('yield: "3 to 6 servings"');
    expect(recipe.servings).toBeUndefined();
    expect(recipe.yieldLabel).toBe('3 to 6 servings');

    render(<RecipeDetailView {...detailProps(recipe)} />);

    expect(screen.getAllByText('3 to 6 servings').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Yield')).toBeTruthy();
    expect(screen.queryByText('3 people')).toBeNull();
    expect(screen.queryByTitle('Increase servings')).toBeNull();
  });

  it('shows the authored yield in Recipe Card rather than labeling an item count as Serves', () => {
    const recipe = reopenedRecipe('yield: "12 cheese balls"', { staleServings: true });
    render(
      <RecipeCard
        recipe={recipe}
        onSelectRecipe={vi.fn()}
        onStartCooking={vi.fn()}
        onToggleFavorite={vi.fn()}
        onAddToMealPlan={vi.fn()}
      />
    );

    expect(screen.getByText('Yield')).toBeTruthy();
    expect(screen.getByText('12 cheese balls')).toBeTruthy();
    expect(screen.queryByText('Serves')).toBeNull();
  });

  it('preserves normal serving counts and ingredient scaling for person-serving recipes', () => {
    const recipe = parseObsidianRecipeMarkdown(
      `---
title: Simple Soup
servings: 4
---

# Simple Soup

## Ingredients
- 4 cups broth
- 1 onion

## Instructions
1. Simmer.
`,
      'Simple Soup.md',
      'Simple Soup.md'
    )!;
    expect(recipe.servings).toBe(4);
    expect(recipe.yieldLabel).toBeUndefined();

    render(<RecipeDetailView {...detailProps(recipe)} />);
    expect(screen.getByText('4 people')).toBeTruthy();
    const increase = screen.getByTitle('Increase servings');
    fireEvent.click(increase);
    expect(screen.getByText('5 people')).toBeTruthy();
    expect(screen.getByText('Scaled from 4 to 5 servings')).toBeTruthy();
    expect(screen.getByText('5 cups broth')).toBeTruthy();
  });
});
