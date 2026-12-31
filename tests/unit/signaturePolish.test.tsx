// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { SideNav } from '../../src/components/SideNav';
import { FeaturedRecipe } from '../../src/components/FeaturedRecipe';
import { RecipeDetailView } from '../../src/components/RecipeDetailView';
import type { ObsidianRecipe } from '../../src/types';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import { createVoiceCache } from '../../src/application/voiceCache';
import { resolveRecipeNutritionPresentation, type NutritionPresentation } from '../../src/core/nutritionV2/phase5c';
import {
  formatCaloriesDisplay,
  presentRecipeTags,
  resolveRecipeCaloriePresentation,
} from '../../src/utils/recipePresentation';

afterEach(() => cleanup());

const network = { request: vi.fn(), get: vi.fn(), post: vi.fn() } as unknown as NetworkAdapter;

function recipe(overrides: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  return {
    id: 'polish.md', fileName: 'polish.md', filePath: 'polish.md', rawMarkdown: '',
    title: 'Strawberry Spinach Salad', tags: ['food/recipes', 'cuisine/american', 'salad', 'salads', 'vegetarian', 'healthy'],
    category: 'Salads', cuisine: 'American', prepTime: '15 mins', cookTime: '—', servings: 4,
    ingredients: [{ original: '1 cup spinach', name: 'spinach' }],
    instructions: [{ stepNumber: 1, text: 'Toss and serve.' }],
    callouts: [], notes: '', dataviewFields: {}, wikilinks: [],
    ...overrides,
  } as unknown as ObsidianRecipe;
}

function renderDetail(overrides: Partial<ObsidianRecipe> = {}) {
  return render(
    <RecipeDetailView
      recipe={recipe(overrides)}
      allRecipes={[]} allNotes={[]}
      onBack={vi.fn()} onStartCooking={vi.fn()} onEditRecipe={vi.fn()}
      onAddToMealPlan={vi.fn()} onAddToShoppingList={vi.fn()} onStartTimer={vi.fn()}
      onRateRecipe={vi.fn()} onUpdateNutrition={vi.fn()}
      network={network} voiceService={createVoiceCache(network)}
    />,
  );
}

describe('Signature polish — sidebar consistency', () => {
  it('keeps Vault Intelligence on one line with aligned theme-accent badge', () => {
    render(
      <SideNav
        activeTab="grid"
        setActiveTab={vi.fn()}
        vaultStatus={{ isConnected: false, vaultPath: '', accessType: 'starter_vault' }}
        recipeCount={1}
        noteCount={0}
        onReconnectVault={vi.fn()}
        onOpenConnectVaultModal={vi.fn()}
        onOpenNewRecipeModal={vi.fn()}
        onOpenRecipeGrabber={vi.fn()}
        onOpenVaultIntelligence={vi.fn()}
        legacyRecipeCount={3}
        onShisoOpen={vi.fn()}
        onFavorites={vi.fn()}
      />
    );
    const vaultIntelligence = document.getElementById('nav-vault-intelligence')!;
    expect(vaultIntelligence.className).toContain('whitespace-nowrap');
    expect(vaultIntelligence.className).toContain('min-h-[44px]');
    expect(vaultIntelligence.className).toContain('w-full');
    const label = vaultIntelligence.querySelector('span.flex-1')!;
    expect(label.textContent).toBe('Vault Intelligence');
    expect(label.className).toContain('whitespace-nowrap');
    const badge = [...vaultIntelligence.querySelectorAll('span')].find((el) => el.textContent === '3')!;
    expect(badge.className).toContain('bg-[var(--accent,#F59E0B)]');
    expect(badge.className).toContain('text-[var(--accent-contrast,#0C0C0C)]');
    expect(badge.className).not.toContain('purple');
    const vaultRow = document.getElementById('nav-recipe-vault')!;
    expect(vaultRow.className).toContain('min-h-[44px]');
    expect(vaultRow.className).toContain('w-full');
  });
});

describe('Signature polish — readable tags', () => {
  it('presents readable labels without hashtags or metadata/plural duplicates', () => {
    const r = recipe();
    const presented = presentRecipeTags(r, 5);
    expect(presented.tags.map((tag) => tag.label)).toEqual(['Vegetarian', 'Healthy']);
    expect(r.tags).toEqual(['food/recipes', 'cuisine/american', 'salad', 'salads', 'vegetarian', 'healthy']);
  });

  it('renders readable tags in Featured Recipe and Recipe Detail', () => {
    const featured = render(
      <FeaturedRecipe
        recipe={recipe()}
        onSelectRecipe={vi.fn()} onStartCooking={vi.fn()}
        onToggleFavorite={vi.fn()} onAddToMealPlan={vi.fn()}
      />
    );
    expect(screen.getByText('Vegetarian')).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.queryByText('#vegetarian')).toBeNull();
    expect(featured.getByTestId('featured-tags').textContent).not.toContain('Salad');
    cleanup();
    renderDetail();
    expect(screen.getByText('Vegetarian')).toBeTruthy();
    expect(screen.getByText('Healthy')).toBeTruthy();
    expect(screen.queryByText('#vegetarian')).toBeNull();
  });
});

describe('Signature polish — calorie presentation', () => {
  it('formats whole calories with thousands separators and preserves zero vs missing', () => {
    expect(formatCaloriesDisplay(1666.943513)).toBe('1,667');
    expect(formatCaloriesDisplay('1666.943513')).toBe('1,667');
    expect(formatCaloriesDisplay(0)).toBe('0');
    expect(formatCaloriesDisplay(undefined)).toBeNull();
    expect(formatCaloriesDisplay('')).toBeNull();
  });

  it('reports complete, zero, missing and partial subtotal calorie states with serving basis', () => {
    const complete = resolveRecipeNutritionPresentation(recipe({ nutrition: { calories: 1666.943513, servings: 4 } as never }));
    const completeCalories = resolveRecipeCaloriePresentation(complete, 4);
    expect(completeCalories).toMatchObject({
      state: 'complete', formatted: '1,667', zero: false, label: 'Calories', basisLabel: 'Total for 4 servings',
    });
    const zeroCalories = resolveRecipeCaloriePresentation(
      resolveRecipeNutritionPresentation(recipe({ nutrition: { calories: 0, servings: 4 } as never })), 4,
    );
    expect(zeroCalories).toMatchObject({ state: 'complete', formatted: '0', zero: true });
    const missing = resolveRecipeCaloriePresentation(resolveRecipeNutritionPresentation(recipe()), 4);
    expect(missing).toMatchObject({ state: 'missing', formatted: null, zero: false });
    const partialLegacy = resolveRecipeCaloriePresentation(
      resolveRecipeNutritionPresentation(recipe({
        nutrition: {
          calories: 300,
          servings: 4,
          source: 'offline_heuristic',
          confidenceNote: 'Partial estimate: recipe totals are unknown.',
        } as never,
      })),
      4,
    );
    expect(partialLegacy).toMatchObject({
      state: 'partial', formatted: '300', label: 'Calories · subtotal', basisLabel: 'Subtotal for 4 servings',
    });
    const partialAdvancedPresentation = {
      advanced_preferred: true,
      advanced_complete: false,
      advanced_verification_required: false,
      stale_reasons: [],
      advanced_servings: 4,
      advanced_calories_total: 1000,
      advanced: {
        schema: 5,
        servings: 4,
        status: 'partial',
        nutrients: {
          calories: { amount: 1000, unit: 'kcal', status: 'partial' },
        },
      },
      legacy_nutrition: undefined,
      legacy_calories: undefined,
    } as unknown as NutritionPresentation;
    const partialAdvanced = resolveRecipeCaloriePresentation(partialAdvancedPresentation, 2);
    expect(partialAdvanced).toMatchObject({
      state: 'partial', formatted: '500', label: 'Calories · subtotal', basisLabel: 'Subtotal for 2 servings',
    });
    // Verification-required or ingredient-stale Advanced blocks withhold totals
    // just like the Nutrition & Macros panel; they never leak a stale subtotal.
    expect(resolveRecipeCaloriePresentation({
      ...partialAdvancedPresentation,
      advanced_verification_required: true,
    }, 4).state).toBe('missing');
    expect(resolveRecipeCaloriePresentation({
      ...partialAdvancedPresentation,
      stale_reasons: ['ingredients_changed'],
    }, 4).state).toBe('missing');
  });

  it('renders the same formatted calories and serving basis in Recipe Detail summary and Nutrition & Macros', () => {
    const { container } = renderDetail({ nutrition: { calories: 1666.943513, protein: 20, carbohydrates: 30, fat: 10, servings: 4 } as never });
    const text = container.textContent ?? '';
    expect(text).not.toContain('1666.943513');
    expect(text).toContain('1,667 kcal');
    expect(text).toContain('Total for 4 servings');
  });
});
