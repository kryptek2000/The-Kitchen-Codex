// @vitest-environment jsdom
/**
 * TKC-UI-03-F1 — Owner acceptance polish regressions.
 *
 * Covers the shared filter drawer sort-authority fix and long disposable
 * metadata fidelity in the Recipe Index. Browser-only CSS focus and overflow
 * proofs live in the F1 disposable browser verification evidence.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import App from '../../src/App';
import { DataviewTableView } from '../../src/components/DataviewTableView';
import type { ObsidianRecipe } from '../../src/types';

function recipe(overrides: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  return {
    id: overrides.id ?? 'f1-recipe',
    fileName: overrides.fileName ?? 'f1-recipe.md',
    filePath: overrides.filePath ?? 'f1-recipe.md',
    rawMarkdown: '# Recipe',
    title: overrides.title ?? 'Fixture Recipe',
    tags: overrides.tags ?? ['food/recipes'],
    category: overrides.category ?? 'Main Course',
    cuisine: overrides.cuisine ?? 'American',
    difficulty: overrides.difficulty ?? 'Easy',
    rating: overrides.rating ?? 0,
    ingredients: overrides.ingredients ?? [],
    instructions: overrides.instructions ?? [],
    callouts: overrides.callouts ?? [],
    dataviewFields: overrides.dataviewFields ?? {},
    wikilinks: overrides.wikilinks ?? [],
    ...overrides,
  } as ObsidianRecipe;
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '#/');
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, '', '#/');
  vi.restoreAllMocks();
});

describe('UI-03-F1 — shared filter drawer sort authority', () => {
  it('hides Sort By only on Recipe Index and retains the working drawer sort in Vault views', async () => {
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');

    // Recipe Index: shared filter drawer omits only Sort By.
    fireEvent.click(document.getElementById('nav-dataview-table')!);
    await waitFor(() => expect(document.querySelectorAll('[id^="dataview-row-"]').length).toBe(9));
    fireEvent.click(document.getElementById('recipe-index-toggle-filters-btn')!);
    await waitFor(() => expect(document.getElementById('recipe-filter-drawer')).toBeTruthy());

    expect(document.getElementById('filter-sort-select')).toBeNull();
    expect(
      [...document.querySelectorAll('#recipe-filter-drawer label')].some((label) =>
        /sort by/i.test(label.textContent || ''),
      ),
    ).toBe(false);
    expect(document.getElementById('filter-cuisine-select')).toBeTruthy();
    expect(document.getElementById('filter-category-select')).toBeTruthy();
    expect(document.getElementById('filter-time-select')).toBeTruthy();
    expect(document.getElementById('filter-difficulty-select')).toBeTruthy();
    expect(document.getElementById('filter-favorite-toggle-btn')).toBeTruthy();
    expect(document.querySelector('#recipe-filter-drawer .grid')?.className).toContain(
      'lg:grid-cols-5',
    );

    // Other Vault views keep the existing drawer Sort By authority.
    fireEvent.click(document.getElementById('nav-recipe-vault')!);
    await waitFor(() => expect(document.getElementById('create-new-recipe-btn')).toBeTruthy());
    const sortSelect = (await waitFor(() => {
      const el = document.getElementById('filter-sort-select');
      expect(el).toBeTruthy();
      return el as HTMLSelectElement;
    })) as HTMLSelectElement;
    expect(sortSelect.value).toBe('title');
    expect(document.querySelector('#recipe-filter-drawer .grid')?.className).toContain(
      'lg:grid-cols-6',
    );

    fireEvent.change(sortSelect, { target: { value: 'cookTime' } });
    await waitFor(() => expect(sortSelect.value).toBe('cookTime'));
    expect(
      document.getElementById('featured-title-starter:signature-pan-seared-lemon-herb-salmon')
        ?.textContent,
    ).toContain('Pan-Seared Lemon Herb Salmon');
  }, 20000);
});

describe('UI-03-F1 — long metadata fixtures remain faithful and sort honestly', () => {
  it('keeps long titles, categories, tags and descriptive yields intact while sorting durations with missing values last', () => {
    const longTitle =
      'Slow-Roasted Heirloom Tomato and Charred Lemon Herb Chicken with Garlic Butter Pan Jus';
    const longCategory = 'Weeknight Family-Style Main Course';
    const longCuisine = 'Mediterranean-Inspired Coastal Californian';
    const longTags = [
      'weeknight-family-dinner',
      'heirloom-tomato-season',
      'cast-iron-skillet',
      'make-ahead-freezer-friendly',
    ];
    const recipes = [
      recipe({
        id: 'long-descriptive',
        title: longTitle,
        category: longCategory,
        cuisine: longCuisine,
        tags: longTags,
        yieldLabel: '3 to 6 servings',
        cookTime: '2 hrs',
        rating: 4,
        ratingSource: 'imported',
      }),
      recipe({
        id: 'numeric-fast',
        title: 'Quick Herb Chicken',
        yieldLabel: '12 cheese balls',
        cookTime: '15 mins',
        rating: 0,
      }),
      recipe({
        id: 'numeric-hour',
        title: 'Slow Braise',
        servings: 6,
        cookTime: '1 hr 30 mins',
        rating: 3,
        ratingSource: 'personal',
      }),
      recipe({
        id: 'unrecognized-time',
        title: 'Mystery Method',
        cookTime: 'until golden',
        yieldLabel: '1 platter',
      }),
      recipe({
        id: 'missing-time',
        title: 'Missing Duration',
        cookTime: undefined,
        yieldLabel: undefined,
      }),
    ];
    render(
      <DataviewTableView
        recipes={recipes}
        totalRecipeCount={recipes.length}
        onSelectRecipe={vi.fn()}
        onStartCooking={vi.fn()}
      />,
    );

    const longRow = document.getElementById('dataview-row-long-descriptive')!;
    expect(within(longRow).getByRole('button', { name: `Open recipe: ${longTitle}` }).textContent).toBe(
      longTitle,
    );
    expect(within(longRow).getByText(longCategory)).toBeTruthy();
    expect(within(longRow).getByText(longCuisine)).toBeTruthy();
    expect(within(longRow).getByText('#weeknight-family-dinner')).toBeTruthy();
    expect(within(longRow).getByText('#heirloom-tomato-season')).toBeTruthy();
    expect(within(longRow).getByText('+2')).toBeTruthy();
    expect(within(longRow).getByText('3 to 6 servings')).toBeTruthy();
    expect(within(longRow).getByText('Imported rating')).toBeTruthy();

    const numericYieldRow = document.getElementById('dataview-row-numeric-fast')!;
    expect(within(numericYieldRow).getByText('12 cheese balls')).toBeTruthy();
    expect(within(numericYieldRow).getByText('Not rated')).toBeTruthy();
    expect(within(document.getElementById('dataview-row-missing-time')!).getAllByText('—').length).toBeGreaterThanOrEqual(2);

    const cookHeader = document.querySelector('th[data-sort-field="cookTime"]') as HTMLElement;
    fireEvent.click(within(cookHeader).getByRole('button', { name: 'Sort by Cook' }));
    expect(cookHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(
      [...document.querySelectorAll('tbody tr[id^="dataview-row-"]')].map((row) => row.id),
    ).toEqual([
      'dataview-row-numeric-fast',
      'dataview-row-numeric-hour',
      'dataview-row-long-descriptive',
      'dataview-row-unrecognized-time',
      'dataview-row-missing-time',
    ]);
    expect(
      within(document.getElementById('dataview-row-unrecognized-time')!).getByText('until golden'),
    ).toBeTruthy();

    fireEvent.click(within(cookHeader).getByRole('button', { name: 'Sort by Cook' }));
    expect(cookHeader.getAttribute('aria-sort')).toBe('descending');
    expect(
      [...document.querySelectorAll('tbody tr[id^="dataview-row-"]')].map((row) => row.id),
    ).toEqual([
      'dataview-row-long-descriptive',
      'dataview-row-numeric-hour',
      'dataview-row-numeric-fast',
      'dataview-row-unrecognized-time',
      'dataview-row-missing-time',
    ]);
  });
});
