// @vitest-environment jsdom
/**
 * CKI-02 — Premium Vault Intelligence Workspace focused regressions.
 *
 * Exercises the four real workspace sections (Overview, Relationships,
 * Recovery, Images), their derived collection data, direct reuse of the
 * read-only CKI-01 investigation capability, canonical recovery save wiring and
 * collection-wide image inventory safeguards. Synthetic fixtures only.
 */

import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { VaultIntelligenceWorkspace } from '../../src/components/VaultIntelligenceModal';
import { createShisoVaultCapability, type ShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { summarizeVaultHealth } from '../../src/utils/vaultIntelligence';
import { buildVaultIntelligenceOverview } from '../../src/utils/vaultIntelligenceWorkspace';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { AssetAdapter } from '../../src/application/adapters/AssetAdapter';
import type { ObsidianRecipe, RecoveredRecipeMetadata } from '../../src/types';

const VALID_PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function ingredient(original: string, name: string) {
  return { original, name } as ObsidianRecipe['ingredients'][number];
}

function step(text: string) {
  return { stepNumber: 1, text };
}

function makeRecipe(overrides: Partial<ObsidianRecipe> & {
  id: string;
  title: string;
  ingredients?: ObsidianRecipe['ingredients'];
}): ObsidianRecipe {
  const { ingredients = [], instructions = [step('Cook gently.')], ...rest } = overrides;
  return {
    id: overrides.id,
    fileName: `${overrides.title}.md`,
    filePath: `Recipes/${overrides.title}.md`,
    rawMarkdown: `---\ntitle: ${overrides.title}\n---\n# ${overrides.title}`,
    title: overrides.title,
    tags: ['food/recipes', 'dinner', 'weeknight'],
    category: 'Main Course',
    cuisine: 'American',
    prepTime: '10 mins',
    cookTime: '20 mins',
    totalTime: '30 mins',
    servings: 4,
    calories: 300,
    nutrition: { calories: 1200, protein: 30, carbohydrates: 40, fat: 12, servings: 4 },
    difficulty: 'Easy',
    rating: 4,
    image: undefined,
    ingredients,
    instructions,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    ...rest,
  } as ObsidianRecipe;
}

function fixtureRecipes(): ObsidianRecipe[] {
  return [
    makeRecipe({
      id: 'chicken-tacos',
      title: 'Chicken Tacos',
      cuisine: 'Mexican',
      image: 'Assets/tacos.jpg',
      ingredients: [
        ingredient('2 cups chicken breast', 'chicken breast'),
        ingredient('1 cup bell pepper', 'bell pepper'),
        ingredient('1 lime', 'lime'),
        ingredient('12 corn tortillas', 'corn tortillas'),
        ingredient('1 tsp salt', 'salt'),
      ],
    }),
    makeRecipe({
      id: 'chicken-fajitas',
      title: 'Chicken Fajitas',
      cuisine: 'Mexican',
      calories: undefined,
      nutrition: undefined,
      image: 'https://example.com/fajitas.jpg',
      ingredients: [
        ingredient('2 cups chicken breast', 'chicken breast'),
        ingredient('1 cup bell pepper', 'bell pepper'),
        ingredient('1 lime', 'lime'),
        ingredient('8 flour tortillas', 'flour tortillas'),
        ingredient('1 tsp salt', 'salt'),
      ],
    }),
    makeRecipe({
      id: 'greek-salad',
      title: 'Greek Salad',
      category: 'Salads & Bowls',
      cuisine: 'Mediterranean',
      image: 'https://example.com/greek-salad.jpg',
      ingredients: [
        ingredient('2 cups romaine', 'romaine'),
        ingredient('1 cucumber', 'cucumber'),
        ingredient('1 cup tomato', 'tomato'),
        ingredient('1/2 cup feta', 'feta'),
      ],
    }),
    makeRecipe({
      id: 'cobb-salad',
      title: 'Cobb Salad',
      category: 'Salads & Bowls',
      cuisine: 'American',
      calories: undefined,
      nutrition: undefined,
      image: 'Assets/cobb.jpg',
      ingredients: [
        ingredient('2 cups romaine', 'romaine'),
        ingredient('1 cup tomato', 'tomato'),
        ingredient('2 eggs', 'eggs'),
        ingredient('1 cup chicken breast', 'chicken breast'),
      ],
    }),
    makeRecipe({
      id: 'roast-chicken',
      title: 'Lemon Herb Roast Chicken',
      cuisine: 'American',
      image: 'https://example.com/roast-chicken.jpg',
      ingredients: [
        ingredient('1 whole chicken', 'whole chicken'),
        ingredient('2 tbsp olive oil', 'olive oil'),
        ingredient('1 lemon', 'lemon'),
        ingredient('2 sprigs rosemary', 'rosemary'),
      ],
    }),
    makeRecipe({
      id: 'tomato-pasta',
      title: 'Tomato Basil Pasta',
      category: 'Pasta',
      cuisine: 'Italian',
      prepTime: '10 mins',
      cookTime: undefined,
      totalTime: undefined,
      servings: undefined,
      calories: undefined,
      nutrition: undefined,
      difficulty: 'Easy',
      image: undefined,
      ingredients: [
        ingredient('12 oz spaghetti', 'spaghetti'),
        ingredient('2 cups tomato', 'tomato'),
        ingredient('1/2 cup basil', 'basil'),
      ],
    }),
    makeRecipe({
      id: 'beef-stew',
      title: 'Beef Stew',
      category: 'Stew',
      cuisine: '',
      prepTime: undefined,
      cookTime: undefined,
      totalTime: undefined,
      servings: undefined,
      calories: undefined,
      nutrition: undefined,
      difficulty: undefined,
      tags: ['food/recipes'],
      image: 'ftp://invalid.example/stew.jpg',
      ingredients: [
        ingredient('2 lb beef chuck', 'beef chuck'),
        ingredient('3 potatoes', 'potatoes'),
        ingredient('2 carrots', 'carrots'),
        ingredient('1 onion', 'onion'),
      ],
    }),
    makeRecipe({
      id: 'tomato-soup',
      title: 'Roasted Tomato Soup',
      category: '',
      cuisine: 'General',
      prepTime: '15 mins',
      cookTime: undefined,
      totalTime: undefined,
      servings: undefined,
      calories: undefined,
      nutrition: undefined,
      difficulty: undefined,
      tags: ['food/recipes'],
      image: 'ftp://invalid.example/soup.jpg',
      ingredients: [
        ingredient('2 lb tomatoes', 'tomatoes'),
        ingredient('1 onion', 'onion'),
        ingredient('2 cups stock', 'stock'),
      ],
    }),
  ];
}

function delayedRecoveryNetwork(): {
  network: NetworkAdapter;
  post: ReturnType<typeof vi.fn>;
  resolvers: Array<(recovered: RecoveredRecipeMetadata) => void>;
} {
  const resolvers: Array<(recovered: RecoveredRecipeMetadata) => void> = [];
  const post = vi.fn((path: string) => {
    if (path === '/api/recover-metadata') {
      return new Promise((resolve) => {
        resolvers.push((recovered) => {
          resolve({ status: 200, ok: true, data: { recovered } });
        });
      });
    }
    return Promise.resolve({ status: 200, ok: true, data: { ok: true } });
  });
  return {
    network: {
      post,
      get: vi.fn(async () => ({ status: 200, ok: true, data: { ok: true } })),
      request: vi.fn(async () => ({ status: 200, ok: true, data: { ok: true } })),
    } as unknown as NetworkAdapter,
    post,
    resolvers,
  };
}

function makeNetwork(recovered?: RecoveredRecipeMetadata): NetworkAdapter & {
  post: ReturnType<typeof vi.fn>;
} {
  const post = vi.fn(async (path: string) => {
    if (path === '/api/recover-metadata') {
      return { status: 200, ok: true, data: { recovered } };
    }
    return { status: 200, ok: true, data: { ok: true } };
  });
  return {
    post,
    get: vi.fn(async () => ({ status: 200, ok: true, data: { ok: true } })),
    request: vi.fn(async () => ({ status: 200, ok: true, data: { ok: true } })),
  } as unknown as NetworkAdapter & { post: ReturnType<typeof vi.fn> };
}

describe('CKI-02 — Overview collection intelligence and navigation', () => {
  it('derives actual collection statistics, cuisine/category distributions and metadata gaps', () => {
    const recipes = fixtureRecipes();
    render(
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={recipes}
        onSaveRecipe={vi.fn()}
        network={makeNetwork()}
      />,
    );

    const summary = summarizeVaultHealth(recipes);
    const overview = buildVaultIntelligenceOverview(recipes);

    expect(screen.getByTestId('vi-stat-recipes').textContent).toBe(String(recipes.length));
    expect(screen.getByTestId('vi-stat-health-score').textContent).toBe(`${summary.averageHealthScore}%`);
    expect(screen.getByTestId('vi-stat-ingredients').textContent).toBe(String(overview.distinctIngredients));
    expect(screen.getByTestId('vi-stat-needs-recovery').textContent).toBe(String(overview.needsRecoveryCount));
    expect(overview.needsRecoveryCount).toBe(summary.legacyCount + summary.incompleteCount);
    expect(overview.needsRecoveryCount).toBeGreaterThan(0);

    const cuisineDistribution = screen.getByTestId('vi-cuisine-distribution');
    expect(cuisineDistribution.textContent).toContain('Mexican');
    expect(cuisineDistribution.textContent).toContain('Mediterranean');
    expect(cuisineDistribution.textContent).toContain('Unknown cuisine');
    expect(overview.unknownCuisineCount).toBe(2);
    const categoryDistribution = screen.getByTestId('vi-category-distribution');
    expect(categoryDistribution.textContent).toContain('Main Course');
    expect(categoryDistribution.textContent).toContain('Salads & Bowls');
    expect(categoryDistribution.textContent).toContain('Unclassified category');
    expect(overview.unclassifiedCategoryCount).toBe(1);

    const unknownSummary = screen.getByTestId('vi-unknown-metadata-summary');
    expect(unknownSummary.textContent).toContain('Unknown cuisine: 2 recipes');
    expect(unknownSummary.textContent).toContain('Unclassified category: 1 recipe');

    const gaps = screen.getByTestId('vi-metadata-gaps');
    expect(gaps.textContent).toContain('Cook time');
    expect(gaps.textContent).toContain('Servings');
    expect(overview.metadataGaps.some((gap) => gap.field === 'servings')).toBe(true);
    expect(screen.getByTestId('vi-missing-metadata-summary').textContent).toMatch(/recipe/i);
  });

  it('navigates from health, missing-field and per-recipe findings into the matching Recovery view', () => {
    const recipes = fixtureRecipes();
    render(
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={recipes}
        onSaveRecipe={vi.fn()}
        network={makeNetwork()}
      />,
    );

    fireEvent.click(document.getElementById('vi-status-incomplete')!);
    expect(document.getElementById('vi-panel-recovery')).toBeTruthy();
    expect(document.getElementById('vi-health-filter-incomplete')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('vi-recovery-recipe-tomato-pasta')).toBeTruthy();
    expect(document.getElementById('vi-recovery-recipe-beef-stew')).toBeNull();

    // Return to Overview and follow a missing-field finding.
    fireEvent.click(document.getElementById('vi-tab-overview')!);
    fireEvent.click(document.getElementById('vi-missing-field-servings')!);
    expect(document.getElementById('vi-panel-recovery')).toBeTruthy();
    expect(screen.getByTestId('vi-active-missing-filter').textContent).toContain('Servings');
    const reports = summarizeVaultHealth(recipes).reports;
    const expectedCount = reports.filter((report) => report.missingFields.includes('servings')).length;
    expect(screen.getByText(new RegExp(`${expectedCount} of ${reports.length} recipes shown`))).toBeTruthy();

    // Clear field filter and follow a per-recipe finding.
    fireEvent.click(document.getElementById('vi-tab-overview')!);
    fireEvent.click(document.getElementById('vi-attention-recipe-beef-stew')!);
    expect(document.getElementById('vi-panel-recovery')).toBeTruthy();
    expect(document.getElementById('vi-recovery-recipe-beef-stew')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('vi-recovery-missing-fields')?.textContent).toContain('Servings');
  });
});

describe('CKI-02 — Relationships reuse CKI-01 directly and stay read-only', () => {
  it('runs similar and shared investigations without chat/network writes and opens recipes only on explicit action', async () => {
    const recipes = fixtureRecipes();
    const base = createShisoVaultCapability({
      getRecipes: () => recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'cki02-relationship-fixture', source: 'personal' }),
    });
    const investigateSpy = vi.fn(base.investigateRecipes!);
    const selectSpy = vi.fn(base.selectRecipe);
    const capability: ShisoVaultCapability = {
      ...base,
      selectRecipe: selectSpy,
      investigateRecipes: investigateSpy,
    };
    const network = makeNetwork();
    const onOpenRecipe = vi.fn();
    const onSaveRecipe = vi.fn();

    render(
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={recipes}
        onSaveRecipe={onSaveRecipe}
        network={network}
        vaultCapabilities={capability}
        onOpenRecipe={onOpenRecipe}
      />,
    );

    await waitFor(() => expect(screen.queryByText(/Inspecting images/i)).toBeNull(), { timeout: 5000 });
    fireEvent.click(document.getElementById('vi-tab-relationships')!);
    expect(document.getElementById('vi-panel-relationships')).toBeTruthy();

    // Source recipe changes directly invoke the read-only CKI-01 capability.
    const sourceSelect = document.getElementById('vi-relationship-source') as HTMLSelectElement;
    fireEvent.change(sourceSelect, { target: { value: 'greek-salad' } });
    expect(investigateSpy).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'similar', source_recipe_id: 'greek-salad' }),
    );
    expect(investigateSpy).toHaveBeenCalledWith(expect.objectContaining({ mode: 'shared' }));
    expect(selectSpy).not.toHaveBeenCalled();
    expect(network.post).not.toHaveBeenCalled();
    expect(onSaveRecipe).not.toHaveBeenCalled();

    const coverage = screen.getByTestId('vi-similar-coverage');
    expect(coverage.textContent).toContain('Complete Vault scan');
    expect(coverage.textContent).toContain(`Reviewed ${recipes.length} of ${recipes.length} recipes`);

    const sourceCard = screen.getByTestId('vi-relationship-source-card');
    expect(sourceCard.textContent).toContain('Greek Salad');

    const cobb = screen.getByTestId('vi-similar-cobb-salad');
    expect(cobb.textContent).toContain('Same type · Salad');
    expect(cobb.textContent).toContain('romaine');
    expect(cobb.textContent).toContain('tomato');

    const sharedGroups = screen.getByTestId('vi-shared-groups');
    expect(sharedGroups.textContent).toContain('chicken breast');
    expect(sharedGroups.textContent).toContain('romaine');
    expect(sharedGroups.textContent).not.toContain('salt');
    expect(screen.getByTestId('vi-shared-pairs').textContent).toContain('chicken breast');

    // No recipe opens merely by rendering/investigating.
    expect(onOpenRecipe).not.toHaveBeenCalled();
    fireEvent.click(document.getElementById('vi-open-similar-cobb-salad')!);
    expect(onOpenRecipe).toHaveBeenCalledTimes(1);
    expect(onOpenRecipe).toHaveBeenCalledWith('cobb-salad');
    expect(network.post).not.toHaveBeenCalled();
    expect(onSaveRecipe).not.toHaveBeenCalled();
    expect(selectSpy).not.toHaveBeenCalled();
  });
});

describe('CKI-02 — Recovery preserves analysis, field review and canonical saving', () => {
  it('shows missing metadata, confidence, default field selection and saves only accepted fields through the callback', async () => {
    const recipes = fixtureRecipes();
    const recovered: RecoveredRecipeMetadata = {
      cookTime: {
        value: '25 mins',
        confidence: 'high',
        source: 'instructions_explicit',
        explanation: 'Simmering step gives 25 minutes.',
      },
      servings: {
        value: 4,
        confidence: 'high',
        source: 'body_parsed',
        explanation: 'Four servings are listed.',
      },
      cuisine: {
        value: 'French',
        confidence: 'low',
        source: 'culinary_inference',
        explanation: 'A low-confidence cuisine guess.',
      },
      calories: {
        value: 320,
        confidence: 'low',
        source: 'culinary_inference',
        explanation: 'A low-confidence calorie estimate.',
      },
    };
    const network = makeNetwork(recovered);
    const onSaveRecipe = vi.fn(async (_recipe: ObsidianRecipe) => {});

    render(
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={recipes}
        initialSelectedRecipeId="tomato-pasta"
        onSaveRecipe={onSaveRecipe}
        network={network}
      />,
    );

    expect(document.getElementById('vi-panel-recovery')).toBeTruthy();
    expect(document.getElementById('vi-tab-recovery')?.getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('vi-recovery-missing-fields')?.textContent).toContain('Cook time');
    expect(document.getElementById('vi-recovery-missing-fields')?.textContent).toContain('Servings');

    fireEvent.click(document.getElementById('vi-analyze-recipe')!);
    await waitFor(() => expect(screen.getByTestId('vi-accept-cookTime')).toBeTruthy());
    expect(network.post).toHaveBeenCalledTimes(1);
    expect(network.post).toHaveBeenCalledWith('/api/recover-metadata', expect.any(Object), expect.anything());
    expect(screen.getByTestId('vi-accept-cookTime').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('vi-accept-servings').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('vi-accept-cuisine').getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('vi-accept-calories').getAttribute('aria-checked')).toBe('false');
    expect(screen.getAllByText('High confidence').length).toBe(2);
    expect(screen.getAllByText('Estimated').length).toBe(2);
    expect(screen.getByText('Simmering step gives 25 minutes.')).toBeTruthy();
    expect(onSaveRecipe).not.toHaveBeenCalled();

    // Uncheck cook time; accept only the remaining default (servings).
    fireEvent.click(screen.getByTestId('vi-accept-cookTime'));
    expect(screen.getByTestId('vi-accept-cookTime').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(document.getElementById('vi-save-recovered-fields')!);
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1));

    const saved = onSaveRecipe.mock.calls[0]![0] as ObsidianRecipe;
    expect(saved.id).toBe('tomato-pasta');
    expect(saved.servings).toBe(4);
    expect(saved.cookTime).toBeUndefined();
    expect(saved.cuisine).toBe('Italian');
    expect(saved.rawMarkdown).not.toContain('French');
    expect(document.getElementById('vi-panel-recovery')).toBeTruthy();
  });
});

describe('CKI-02 — Recovery evidence binds to its originating recipe and Vault session', () => {
  it('discards a delayed Recipe A response after selecting Recipe B and never saves it against Recipe B', async () => {
    const recipes = fixtureRecipes();
    const { network, resolvers } = delayedRecoveryNetwork();
    const onSaveRecipe = vi.fn(async (_recipe: ObsidianRecipe) => {});

    render(
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={recipes}
        initialSection="recovery"
        initialSelectedRecipeId="tomato-pasta"
        onSaveRecipe={onSaveRecipe}
        network={network}
      />,
    );

    fireEvent.click(document.getElementById('vi-analyze-recipe')!);
    await waitFor(() => expect(resolvers.length).toBe(1));

    // Select Recipe B while Recipe A's analysis is still pending.
    fireEvent.click(document.getElementById('vi-recovery-recipe-beef-stew')!);
    await waitFor(() =>
      expect(document.getElementById('vi-recovery-recipe-beef-stew')?.getAttribute('aria-pressed')).toBe('true'),
    );
    expect(document.getElementById('vi-recovery-missing-fields')?.textContent).toContain('Prep time');
    expect((document.getElementById('vi-analyze-recipe') as HTMLButtonElement).disabled).toBe(false);

    // Resolve Recipe A's response: it must not populate Recipe B's review/save UI.
    await act(async () => {
      resolvers[0]!({
        cookTime: { value: '25 mins', confidence: 'high', source: 'instructions_explicit', explanation: 'Recipe A cook time.' },
        servings: { value: 4, confidence: 'high', source: 'body_parsed', explanation: 'Recipe A servings.' },
      });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('vi-accept-cookTime')).toBeNull();
    expect(screen.queryByTestId('vi-save-recovered-fields')).toBeNull();
    expect(screen.queryByText('Recovered metadata fields')).toBeNull();
    expect(onSaveRecipe).not.toHaveBeenCalled();

    // Returning to Recipe A must not resurrect the stale response either.
    fireEvent.click(document.getElementById('vi-recovery-recipe-tomato-pasta')!);
    await waitFor(() =>
      expect(document.getElementById('vi-recovery-recipe-tomato-pasta')?.getAttribute('aria-pressed')).toBe('true'),
    );
    expect(screen.queryByTestId('vi-accept-cookTime')).toBeNull();
    expect(screen.queryByTestId('vi-save-recovered-fields')).toBeNull();

    // A fresh analysis for Recipe B binds its own evidence and can be saved.
    fireEvent.click(document.getElementById('vi-recovery-recipe-beef-stew')!);
    fireEvent.click(document.getElementById('vi-analyze-recipe')!);
    await waitFor(() => expect(resolvers.length).toBe(2));
    await act(async () => {
      resolvers[1]!({
        servings: { value: 8, confidence: 'high', source: 'body_parsed', explanation: 'Recipe B servings.' },
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('vi-accept-servings')).toBeTruthy());
    expect(screen.getByText('Recipe B servings.')).toBeTruthy();
    fireEvent.click(document.getElementById('vi-save-recovered-fields')!);
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1));

    const saved = onSaveRecipe.mock.calls[0]![0] as ObsidianRecipe;
    expect(saved.id).toBe('beef-stew');
    expect(saved.servings).toBe(8);
    expect(saved.cookTime).toBeUndefined();
    expect(saved.rawMarkdown).not.toContain('Recipe A');
  });

  it('binds recovery evidence to the live Vault session and discards it when the session changes', async () => {
    const recipes = fixtureRecipes();
    const { network, resolvers } = delayedRecoveryNetwork();
    const onSaveRecipe = vi.fn();
    const capabilityForSession = (vaultId: string, lifecycleId: string): ShisoVaultCapability =>
      createShisoVaultCapability({
        getRecipes: () => recipes,
        getNoteCount: () => 0,
        getIdentity: () => ({ id: vaultId, source: 'personal' }),
        getLifecycleId: () => lifecycleId,
      });
    const viewFor = (capability: ShisoVaultCapability) => (
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={recipes}
        initialSection="recovery"
        initialSelectedRecipeId="tomato-pasta"
        onSaveRecipe={onSaveRecipe}
        network={network}
        vaultCapabilities={capability}
      />
    );

    const { rerender } = render(viewFor(capabilityForSession('vault-session-a', 'vault-session-a:transition:0')));
    fireEvent.click(document.getElementById('vi-analyze-recipe')!);
    await waitFor(() => expect(resolvers.length).toBe(1));

    // Swap the live Vault session while the same recipe id remains selected.
    rerender(viewFor(capabilityForSession('vault-session-b', 'vault-session-b:transition:0')));
    expect((document.getElementById('vi-analyze-recipe') as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      resolvers[0]!({
        cookTime: { value: '25 mins', confidence: 'high', source: 'instructions_explicit', explanation: 'Old Vault evidence.' },
      });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('vi-accept-cookTime')).toBeNull();
    expect(screen.queryByTestId('vi-save-recovered-fields')).toBeNull();
    expect(onSaveRecipe).not.toHaveBeenCalled();

    // Evidence accepted in the new session is cleared if the session changes again.
    fireEvent.click(document.getElementById('vi-analyze-recipe')!);
    await waitFor(() => expect(resolvers.length).toBe(2));
    await act(async () => {
      resolvers[1]!({
        servings: { value: 4, confidence: 'high', source: 'body_parsed', explanation: 'New Vault evidence.' },
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('vi-accept-servings')).toBeTruthy());
    rerender(viewFor(capabilityForSession('vault-session-c', 'vault-session-c:transition:0')));
    await waitFor(() => expect(screen.queryByTestId('vi-accept-servings')).toBeNull());
    expect(screen.queryByTestId('vi-save-recovered-fields')).toBeNull();
    expect(onSaveRecipe).not.toHaveBeenCalled();
  });
});

describe('CKI-02 — Images collection inventory distinguishes health and never auto-generates', () => {
  it('shows missing, healthy, broken and unverifiable references; healthy images have no Generate action', async () => {
    const imageRecipes: ObsidianRecipe[] = [
      makeRecipe({ id: 'missing-image', title: 'Missing Image Soup', image: undefined }),
      makeRecipe({ id: 'valid-local', title: 'Valid Local Salad', image: 'Assets/valid.png' }),
      makeRecipe({ id: 'valid-remote', title: 'Valid Remote Bowl', image: 'https://example.com/photo.jpg' }),
      makeRecipe({ id: 'broken-local', title: 'Broken Local Pie', image: 'Assets/missing.png' }),
      makeRecipe({ id: 'invalid-remote', title: 'Invalid Remote Stew', image: 'ftp://example.com/bad.jpg' }),
      makeRecipe({ id: 'locked-local', title: 'Locked Local Curry', image: 'Assets/locked.png' }),
    ];
    const asset = {
      write: vi.fn(async () => {}),
      exists: vi.fn(async (path: string) => path !== 'Assets/missing.png'),
      read: vi.fn(async (path: string) => {
        if (path === 'Assets/locked.png') throw new Error('read denied');
        return VALID_PNG;
      }),
      delete: vi.fn(async () => {}),
    } as unknown as AssetAdapter;
    const network = makeNetwork();
    const onSaveRecipe = vi.fn();
    const imageRecovery = {
      vaultSessionId: 'vault-session-cki02',
      asset,
      computeContentHash: async () => 'a'.repeat(64),
      saveImage: async () => ({
        imagePath: 'Assets/generated.png',
        provider: 'gemini-image',
        model: 'm',
        generatedAt: '2026-12-18T00:00:00.000Z',
      }),
    };

    render(
      <VaultIntelligenceWorkspace
        onClose={() => {}}
        recipes={imageRecipes}
        initialSection="images"
        initialSelectedRecipeId="valid-local"
        onSaveRecipe={onSaveRecipe}
        network={network}
        imageRecovery={imageRecovery}
      />,
    );

    await waitFor(
      () => expect(screen.queryByText(/Inspecting collection images/i)).toBeNull(),
      { timeout: 5000 },
    );

    const summary = screen.getByTestId('vi-image-summary');
    expect(document.getElementById('vi-image-filter-missing')?.textContent).toContain('1');
    expect(document.getElementById('vi-image-filter-healthy')?.textContent).toContain('2');
    expect(document.getElementById('vi-image-filter-broken')?.textContent).toContain('2');
    expect(document.getElementById('vi-image-filter-unverifiable')?.textContent).toContain('1');
    expect(summary.textContent).toContain('Missing');
    expect(summary.textContent).toContain('Healthy');
    expect(summary.textContent).toContain('Broken');
    expect(summary.textContent).toContain('Unverifiable');

    const missingRow = document.getElementById('vi-image-recipe-missing-image')!;
    const validRow = document.getElementById('vi-image-recipe-valid-local')!;
    const remoteRow = document.getElementById('vi-image-recipe-valid-remote')!;
    const brokenRow = document.getElementById('vi-image-recipe-broken-local')!;
    const invalidRow = document.getElementById('vi-image-recipe-invalid-remote')!;
    const lockedRow = document.getElementById('vi-image-recipe-locked-local')!;
    expect(missingRow.textContent).toContain('Missing image');
    expect(validRow.textContent).toContain('Healthy local image');
    expect(remoteRow.textContent).toContain('Healthy remote reference');
    expect(brokenRow.textContent).toContain('Broken local image');
    expect(invalidRow.textContent).toContain('Invalid remote reference');
    expect(lockedRow.textContent).toContain('Unverifiable local image');

    // Healthy selected image: no Generate action, no network/generation/save.
    const detail = screen.getByTestId('vi-image-detail');
    expect(detail.textContent).toContain('Healthy local image');
    expect(within(detail).queryByTestId('generate-image')).toBeNull();
    expect(network.post).not.toHaveBeenCalled();
    expect(onSaveRecipe).not.toHaveBeenCalled();
    expect((asset.write as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();

    // Filtering by Broken narrows the list to broken local + invalid remote.
    fireEvent.click(document.getElementById('vi-image-filter-broken')!);
    expect(document.getElementById('vi-image-filter-broken')?.getAttribute('aria-pressed')).toBe('true');
    expect(document.getElementById('vi-image-recipe-broken-local')).toBeTruthy();
    expect(document.getElementById('vi-image-recipe-invalid-remote')).toBeTruthy();
    expect(document.getElementById('vi-image-recipe-valid-local')).toBeNull();
    expect(document.getElementById('vi-image-recipe-missing-image')).toBeNull();

    // Selecting a broken local image reveals the existing explicit Generate action
    // but still starts no generation and writes nothing on selection.
    fireEvent.click(document.getElementById('vi-image-recipe-broken-local')!);
    await waitFor(() => expect(within(screen.getByTestId('vi-image-detail')).getByTestId('generate-image')).toBeTruthy());
    expect(network.post).not.toHaveBeenCalled();
    expect(onSaveRecipe).not.toHaveBeenCalled();
    expect((asset.write as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });
});
