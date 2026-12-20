// @vitest-environment jsdom
/**
 * UI-03 — Signature Edition Recipe Index regressions.
 *
 * Covers the shared App navigation/search/filter authority, numeric duration
 * and value sorting with honest missing/unrecognized values, descriptive yield
 * preservation, rating provenance/unrated states, recipe opening and Cooking
 * Mode actions, shared image-safety boundaries, keyboard sort controls and the
 * single-DOM responsive presentation contract. Synthetic fixtures only.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import App from '../../src/App';
import { DataviewTableView } from '../../src/components/DataviewTableView';
import { VaultAssetScopeProvider } from '../../src/hooks/VaultAssetScopeContext';
import { createVaultAssetScope, type VaultAssetScope } from '../../src/utils/vaultAssets';
import { sortRecipeIndexRecipes } from '../../src/utils/recipeIndex';
import type { ObsidianRecipe } from '../../src/types';

function recipe(overrides: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  return {
    id: overrides.id ?? 'recipe',
    fileName: overrides.fileName ?? `${overrides.id ?? 'recipe'}.md`,
    filePath: overrides.filePath ?? `${overrides.id ?? 'recipe'}.md`,
    rawMarkdown: overrides.rawMarkdown ?? '# Recipe',
    title: overrides.title ?? 'Fixture Recipe',
    tags: overrides.tags ?? ['food/recipes'],
    category: overrides.category ?? 'Main Course',
    cuisine: overrides.cuisine ?? 'American',
    difficulty: overrides.difficulty ?? 'Easy',
    rating: overrides.rating ?? 0,
    ingredients: overrides.ingredients ?? [{ original: '1 cup water', name: 'water' }],
    instructions: overrides.instructions ?? [{ stepNumber: 1, text: 'Cook.' }],
    callouts: overrides.callouts ?? [],
    dataviewFields: overrides.dataviewFields ?? {},
    wikilinks: overrides.wikilinks ?? [],
    ...overrides,
  } as ObsidianRecipe;
}

function renderIndex(
  recipes: ObsidianRecipe[],
  overrides: Partial<React.ComponentProps<typeof DataviewTableView>> = {},
) {
  const onSelectRecipe = vi.fn();
  const onStartCooking = vi.fn();
  render(
    <DataviewTableView
      recipes={recipes}
      totalRecipeCount={recipes.length}
      onSelectRecipe={onSelectRecipe}
      onStartCooking={onStartCooking}
      {...overrides}
    />,
  );
  return { onSelectRecipe, onStartCooking };
}

function rowIds(): string[] {
  return [...document.querySelectorAll('tbody tr[id^="dataview-row-"]')].map((row) =>
    (row.id || '').replace(/^dataview-row-/, ''),
  );
}

function rowTitles(): string[] {
  return [...document.querySelectorAll('tbody tr[id^="dataview-row-"]')].map(
    (row) => row.querySelector('button[id^="dataview-open-btn-"]')?.textContent?.trim() || '',
  );
}

function rowCount(): number {
  return document.querySelectorAll('[id^="dataview-row-"]').length;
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

describe('UI-03 — Recipe Index App integration', () => {
  it('renames desktop and mobile destinations to Recipe Index while preserving the internal dataview route', async () => {
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');

    const sidebarDestination = document.getElementById('nav-dataview-table') as HTMLButtonElement;
    expect(sidebarDestination).toBeTruthy();
    expect(sidebarDestination.textContent).toContain('Recipe Index');
    expect(sidebarDestination.textContent).not.toContain('Dataview Table');

    const moreButton = screen.getByText('More').closest('button') as HTMLButtonElement;
    fireEvent.click(moreButton);
    const moreDialog = document.querySelector(
      'dialog[aria-labelledby="more-dialog-title"]',
    ) as HTMLElement;
    expect(moreDialog).toBeTruthy();
    expect(moreDialog.textContent).toContain('Recipe Index');
    expect(document.body.textContent).not.toContain('Dataview Table');

    const mobileDestination = [...moreDialog.querySelectorAll('button')].find(
      (button) => (button.textContent || '').trim() === 'Recipe Index',
    );
    expect(mobileDestination).toBeTruthy();
    fireEvent.click(mobileDestination as HTMLButtonElement);

    await waitFor(() => expect(rowCount()).toBe(9));
    expect(screen.getByRole('heading', { level: 1, name: 'Recipe Index' })).toBeTruthy();
    expect(document.getElementById('obsidian-dataview-table-view')).toBeTruthy();
    expect(document.getElementById('nav-dataview-table')?.getAttribute('aria-current')).toBe('page');
    expect(document.getElementById('recipe-index-count')?.textContent).toContain('9 recipes');
  });

  it('shows shared search and active filters in Recipe Index, preserves them across navigation, and clears them', async () => {
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');
    fireEvent.click(document.getElementById('nav-dataview-table')!);
    await waitFor(() => expect(rowCount()).toBe(9));

    const count = () => document.getElementById('recipe-index-count')?.textContent || '';
    const searchInput = document.getElementById('recipe-index-search-input') as HTMLInputElement;
    expect(searchInput).toBeTruthy();
    expect(count()).toContain('9 recipes');

    fireEvent.change(searchInput, { target: { value: 'curry' } });
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(count()).toContain('Showing 1 of 9 recipes');
    expect(screen.getByTestId('recipe-index-active-filters').textContent).toContain('Search: curry');
    expect(screen.getByText('Thai Green Coconut Curry')).toBeTruthy();

    fireEvent.click(document.getElementById('recipe-index-clear-search')!);
    await waitFor(() => expect(rowCount()).toBe(9));
    expect(count()).toContain('9 recipes');
    expect(screen.queryByTestId('recipe-index-active-filters')).toBeNull();

    // Shared filter drawer authority remains attached to the Recipe Index.
    fireEvent.click(document.getElementById('recipe-index-toggle-filters-btn')!);
    await waitFor(() => expect(document.getElementById('recipe-filter-drawer')).toBeTruthy());
    expect(
      document.getElementById('recipe-index-toggle-filters-btn')?.getAttribute('aria-expanded'),
    ).toBe('true');
    fireEvent.change(document.getElementById('filter-cuisine-select')!, {
      target: { value: 'Thai' },
    });
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(screen.getByTestId('recipe-index-active-filters').textContent).toContain(
      'Cuisine: Thai',
    );
    expect(count()).toContain('Showing 1 of 9 recipes');

    // Navigate away through the shared shell and back: the manual filter persists.
    fireEvent.click(document.getElementById('nav-recipe-vault')!);
    await waitFor(() => expect(screen.getByText('Thai Green Coconut Curry')).toBeTruthy());
    expect((document.getElementById('filter-cuisine-select') as HTMLSelectElement).value).toBe('Thai');
    fireEvent.click(document.getElementById('nav-dataview-table')!);
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(screen.getByTestId('recipe-index-active-filters').textContent).toContain(
      'Cuisine: Thai',
    );

    // Removing an individual active filter updates the same authority.
    fireEvent.click(screen.getByRole('button', { name: /Remove Cuisine: Thai filter/i }));
    await waitFor(() => expect(rowCount()).toBe(9));
    expect((document.getElementById('filter-cuisine-select') as HTMLSelectElement).value).toBe('');

    // Clear-all returns to the unfiltered collection.
    const currentSearchInput = document.getElementById('recipe-index-search-input') as HTMLInputElement;
    fireEvent.change(currentSearchInput, { target: { value: 'curry' } });
    await waitFor(() => expect(rowCount()).toBe(1));
    fireEvent.click(document.getElementById('recipe-index-clear-all')!);
    await waitFor(() => expect(rowCount()).toBe(9));
    expect((document.getElementById('recipe-index-search-input') as HTMLInputElement).value).toBe('');
    expect(screen.queryByTestId('recipe-index-active-filters')).toBeNull();
  }, 20000);
});

describe('UI-03 — sorting, honest metadata and rating provenance', () => {
  it('sorts prep and cook durations numerically, keeps missing/unrecognized values last, and is stable for ties', () => {
    const recipes = [
      recipe({ id: 'slow', title: 'Slow Braise', cookTime: '2 hrs', prepTime: '20 mins' }),
      recipe({ id: 'quick', title: 'Quick Saute', cookTime: '15 mins', prepTime: '5 mins' }),
      recipe({ id: 'medium', title: 'Medium Roast', cookTime: '1 hr 30 mins', prepTime: '1 hr' }),
      recipe({ id: 'unknown-duration', title: 'Mystery Method', cookTime: 'until golden', prepTime: 'overnight' }),
      recipe({ id: 'missing', title: 'Missing Times', cookTime: undefined, prepTime: undefined }),
    ];
    renderIndex(recipes);

    const cookHeader = document.querySelector('th[data-sort-field="cookTime"]') as HTMLElement;
    expect(cookHeader.getAttribute('aria-sort')).toBe('none');
    fireEvent.click(within(cookHeader).getByRole('button', { name: 'Sort by Cook' }));
    expect(cookHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(rowIds()).toEqual(['quick', 'medium', 'slow', 'unknown-duration', 'missing']);
    expect(rowTitles()).toEqual([
      'Quick Saute',
      'Medium Roast',
      'Slow Braise',
      'Mystery Method',
      'Missing Times',
    ]);

    // Unrecognized text remains visible verbatim; missing stays an honest dash.
    expect(
      within(document.getElementById('dataview-row-unknown-duration')!).getByText('until golden'),
    ).toBeTruthy();
    expect(
      within(document.getElementById('dataview-row-missing')!).getAllByText('—').length,
    ).toBeGreaterThanOrEqual(2);

    fireEvent.click(within(cookHeader).getByRole('button', { name: 'Sort by Cook' }));
    expect(cookHeader.getAttribute('aria-sort')).toBe('descending');
    expect(rowIds()).toEqual(['slow', 'medium', 'quick', 'unknown-duration', 'missing']);

    const prepHeader = document.querySelector('th[data-sort-field="prepTime"]') as HTMLElement;
    fireEvent.click(within(prepHeader).getByRole('button', { name: 'Sort by Prep' }));
    expect(prepHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(rowIds()).toEqual(['quick', 'slow', 'medium', 'unknown-duration', 'missing']);

    // Ties keep the caller's original order in both directions.
    const tied = [
      recipe({ id: 'tie-a', title: 'Tie A', rating: 4, cookTime: '20 mins' }),
      recipe({ id: 'tie-b', title: 'Tie B', rating: 4, cookTime: '20 mins' }),
    ];
    expect(sortRecipeIndexRecipes(tied, 'rating', 'asc').map((item) => item.id)).toEqual([
      'tie-a',
      'tie-b',
    ]);
    expect(sortRecipeIndexRecipes(tied, 'rating', 'desc').map((item) => item.id)).toEqual([
      'tie-a',
      'tie-b',
    ]);
    expect(sortRecipeIndexRecipes(tied, 'cookTime', 'asc').map((item) => item.id)).toEqual([
      'tie-a',
      'tie-b',
    ]);
  });

  it('sorts numeric servings and ratings numerically while preserving descriptive yields, unrated states and provenance', () => {
    const recipes = [
      recipe({ id: 'a-twelve', title: 'Alpha Twelve', servings: 12, rating: 5, ratingSource: 'personal' }),
      recipe({ id: 'b-four', title: 'Bravo Four', servings: 4, rating: 3, ratingSource: 'imported' }),
      recipe({ id: 'c-two', title: 'Charlie Two', servings: 2, rating: 0 }),
      recipe({ id: 'd-cheese', title: 'Delta Cheese', yieldLabel: '12 cheese balls', rating: 1, ratingSource: 'imported' }),
      recipe({ id: 'e-range', title: 'Echo Range', yieldLabel: '3 to 6 servings', rating: 4 }),
      recipe({ id: 'f-missing', title: 'Foxtrot Missing', rating: 0 }),
    ];
    renderIndex(recipes);

    const yieldHeader = document.querySelector('th[data-sort-field="yield"]') as HTMLElement;
    fireEvent.click(within(yieldHeader).getByRole('button', { name: 'Sort by Yield' }));
    expect(yieldHeader.getAttribute('aria-sort')).toBe('ascending');
    const ascYield = rowIds();
    expect(ascYield.slice(0, 3)).toEqual(['c-two', 'b-four', 'a-twelve']);
    expect(new Set(ascYield.slice(3, 5))).toEqual(new Set(['d-cheese', 'e-range']));
    expect(ascYield[5]).toBe('f-missing');
    expect(within(document.getElementById('dataview-row-d-cheese')!).getByText('12 cheese balls')).toBeTruthy();
    expect(within(document.getElementById('dataview-row-e-range')!).getByText('3 to 6 servings')).toBeTruthy();
    expect(within(document.getElementById('dataview-row-f-missing')!).getAllByText('—').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(within(yieldHeader).getByRole('button', { name: 'Sort by Yield' }));
    expect(yieldHeader.getAttribute('aria-sort')).toBe('descending');
    const descYield = rowIds();
    expect(descYield.slice(0, 3)).toEqual(['a-twelve', 'b-four', 'c-two']);
    expect(new Set(descYield.slice(3, 5))).toEqual(new Set(['d-cheese', 'e-range']));
    expect(descYield[5]).toBe('f-missing');

    const ratingHeader = document.querySelector('th[data-sort-field="rating"]') as HTMLElement;
    fireEvent.click(within(ratingHeader).getByRole('button', { name: 'Sort by Rating' }));
    expect(ratingHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(rowIds()).toEqual(['d-cheese', 'b-four', 'e-range', 'a-twelve', 'c-two', 'f-missing']);
    expect(within(document.getElementById('dataview-row-a-twelve')!).getByText('Personal rating')).toBeTruthy();
    expect(within(document.getElementById('dataview-row-b-four')!).getByText('Imported rating')).toBeTruthy();
    expect(within(document.getElementById('dataview-row-e-range')!).getByText('Your rating')).toBeTruthy();
    expect(within(document.getElementById('dataview-row-c-two')!).getByText('Not rated')).toBeTruthy();
    expect(document.getElementById('dataview-row-c-two')?.querySelectorAll('.kc-ri-star--on').length).toBe(0);

    fireEvent.click(within(ratingHeader).getByRole('button', { name: 'Sort by Rating' }));
    expect(ratingHeader.getAttribute('aria-sort')).toBe('descending');
    expect(rowIds()).toEqual(['a-twelve', 'e-range', 'b-four', 'd-cheese', 'c-two', 'f-missing']);
  });

  it('preserves recipe opening and direct Cooking Mode actions without double-invoking', () => {
    const target = recipe({ id: 'action-recipe', title: 'Action Recipe' });
    const { onSelectRecipe, onStartCooking } = renderIndex([target]);

    fireEvent.click(document.getElementById('dataview-open-btn-action-recipe')!);
    expect(onSelectRecipe).toHaveBeenCalledTimes(1);
    expect(onSelectRecipe).toHaveBeenCalledWith(target);
    expect(onStartCooking).not.toHaveBeenCalled();

    onSelectRecipe.mockClear();
    fireEvent.click(document.getElementById('dataview-cook-btn-action-recipe')!);
    expect(onStartCooking).toHaveBeenCalledTimes(1);
    expect(onStartCooking).toHaveBeenCalledWith(target);
    expect(onSelectRecipe).not.toHaveBeenCalled();

    fireEvent.click(document.getElementById('dataview-row-action-recipe')!);
    expect(onSelectRecipe).toHaveBeenCalledTimes(1);
    expect(onSelectRecipe).toHaveBeenCalledWith(target);
  });
});

describe('UI-03 — shared image safety and Vault asset resolution', () => {
  it('canonicalizes safe remote and approved Starter photos and withholds unsafe references', () => {
    const safeRemote = recipe({
      id: 'remote-photo',
      title: 'Remote Photo',
      image: "HTTPS://Example.COM:443/Curry Photo/chef's.jpg",
    });
    const starterPhoto = recipe({
      id: 'starter-photo',
      title: 'Starter Photo',
      image: '/app-images/starter/thai-green-coconut-curry.jpg',
    });
    const unsafeValues = [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'blob:https://foreign.example/not-owned',
      '/app-images/starter/not-approved.jpg',
    ];
    renderIndex([
      safeRemote,
      starterPhoto,
      ...unsafeValues.map((image, index) =>
        recipe({ id: `unsafe-${index}`, title: `Unsafe ${index}`, image }),
      ),
    ]);

    const remoteImage = document.querySelector('#dataview-row-remote-photo img') as HTMLImageElement;
    expect(remoteImage).toBeTruthy();
    expect(remoteImage.getAttribute('src')).toBe('https://example.com/Curry%20Photo/chef%27s.jpg');
    expect(remoteImage.getAttribute('referrerpolicy')).toBe('no-referrer');

    const starterImage = document.querySelector('#dataview-row-starter-photo img') as HTMLImageElement;
    expect(starterImage).toBeTruthy();
    expect(starterImage.getAttribute('src')).toBe('/app-images/starter/thai-green-coconut-curry.jpg');

    unsafeValues.forEach((value, index) => {
      const row = document.getElementById(`dataview-row-unsafe-${index}`)!;
      expect(row.querySelector('img')).toBeNull();
      expect(within(row).getByRole('img', { name: `No photograph for Unsafe ${index}` })).toBeTruthy();
      expect(row.innerHTML).not.toContain('javascript:');
      expect(row.innerHTML).not.toContain('not-approved.jpg');
    });
  });

  it('resolves an authorized active-scope Vault asset to its owned object URL', async () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let scope: VaultAssetScope | null = null;
    try {
      const createdUrls: string[] = [];
      (URL as any).createObjectURL = vi.fn(() => {
        const url = `blob:http://127.0.0.1/ui03-${createdUrls.length + 1}`;
        createdUrls.push(url);
        return url;
      });
      (URL as any).revokeObjectURL = vi.fn();

      scope = createVaultAssetScope(301, { active: true });
      scope.registerAsset("Assets/chef's curry.jpg", new Blob(['curry'], { type: 'image/jpeg' }));
      const ownedUrl = scope.get("Assets/chef's curry.jpg")?.blobUrl;
      expect(ownedUrl).toBeTruthy();

      render(
        <VaultAssetScopeProvider scope={scope}>
          <DataviewTableView
            recipes={[recipe({ id: 'vault-photo', title: 'Vault Photo', image: "Assets/chef's curry.jpg" })]}
            onSelectRecipe={vi.fn()}
            onStartCooking={vi.fn()}
          />
        </VaultAssetScopeProvider>,
      );

      await waitFor(() => {
        const img = document.querySelector('#dataview-row-vault-photo img') as HTMLImageElement | null;
        expect(img?.getAttribute('src')).toBe(ownedUrl);
      });
    } finally {
      scope?.deactivate();
      (URL as any).createObjectURL = originalCreateObjectUrl;
      (URL as any).revokeObjectURL = originalRevokeObjectUrl;
    }
  });
});

describe('UI-03 — keyboard and responsive controls', () => {
  it('uses keyboard-operable table heading buttons, synchronized mobile sort controls and single-row responsive labels', () => {
    const target = recipe({ id: 'keyboard-recipe', title: 'Keyboard Recipe' });
    renderIndex([target]);

    const titleHeader = document.querySelector('th[data-sort-field="title"]') as HTMLElement;
    expect(titleHeader.getAttribute('aria-sort')).toBe('ascending');
    const titleButton = titleHeader.querySelector('button') as HTMLButtonElement;
    expect(titleButton.tagName).toBe('BUTTON');
    expect(titleButton.getAttribute('type')).toBe('button');
    expect(titleButton.getAttribute('aria-label')).toBe('Sort by Recipe');
    expect(titleButton.getAttribute('tabindex')).not.toBe('-1');
    titleButton.focus();
    expect(document.activeElement).toBe(titleButton);
    fireEvent.click(titleButton);
    expect(titleHeader.getAttribute('aria-sort')).toBe('descending');

    const cookHeader = document.querySelector('th[data-sort-field="cookTime"]') as HTMLElement;
    fireEvent.click(within(cookHeader).getByRole('button', { name: 'Sort by Cook' }));
    expect(cookHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(titleHeader.getAttribute('aria-sort')).toBe('none');

    const sortSelect = document.getElementById('recipe-index-sort-select') as HTMLSelectElement;
    expect(sortSelect).toBeTruthy();
    fireEvent.change(sortSelect, { target: { value: 'rating' } });
    expect(document.querySelector('th[data-sort-field="rating"]')?.getAttribute('aria-sort')).toBe(
      'ascending',
    );
    const directionButton = document.getElementById('recipe-index-sort-direction') as HTMLButtonElement;
    expect(directionButton.getAttribute('aria-label')).toBe('Sort direction: ascending');
    fireEvent.click(directionButton);
    expect(directionButton.getAttribute('aria-label')).toBe('Sort direction: descending');

    expect(document.querySelector('.kc-ri-workspace')).toBeTruthy();
    expect(document.querySelector('.kc-ri-table-scroll')).toBeTruthy();
    expect(document.querySelector('.kc-ri-mobile-sort')).toBeTruthy();
    expect(rowCount()).toBe(1);
    const row = document.getElementById('dataview-row-keyboard-recipe')!;
    const labels = [...row.querySelectorAll('td[data-label]')].map((cell) =>
      cell.getAttribute('data-label'),
    );
    expect(labels).toEqual(
      expect.arrayContaining([
        'Recipe',
        'Cuisine',
        'Category',
        'Prep',
        'Cook',
        'Yield',
        'Rating',
        'Tags',
        'Actions',
      ]),
    );
  });
});
