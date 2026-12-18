// @vitest-environment jsdom
/**
 * RGI-01 — Reliability and honest-result UI regressions for Recipe Grabber.
 */

import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RecipeGrabberWorkspace } from '../../src/components/RecipeGrabberModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';

function baseRecipe(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Crispy Cheese Balls',
    description: 'Golden cheese balls with a melting centre.',
    cuisine: 'American',
    category: 'Appetizer',
    difficulty: 'Easy',
    prepTime: '10 mins',
    cookTime: '4 mins',
    totalTime: '44 mins',
    servings: 12,
    yieldLabel: '12 cheese balls',
    rating: 0,
    source: 'RecipeTin Eats',
    sourceUrl: 'https://example.com/cheese-balls',
    image: '',
    tags: ['food/recipes'],
    ingredients: [
      { original: '3 tbsp plain flour', name: 'plain flour' },
      { original: '1 large egg', name: 'egg' },
    ],
    instructions: [
      { stepNumber: 1, text: 'Mix everything into a sticky dough.' },
      { stepNumber: 2, text: 'Roll into balls and fry until golden.' },
    ],
    callouts: [],
    notes: 'Freshly shredded cheese melts best.',
    rawMarkdown: '',
    extractionStatus: 'complete',
    extractionIssues: [],
    ...overrides,
  };
}

function choiceRecipe(overrides: Record<string, unknown> = {}) {
  return baseRecipe({
    title: 'Shakshuka',
    yieldLabel: '3 to 6 servings',
    servings: undefined,
    ingredients: [
      { original: '1/4 cup olive oil', name: 'olive oil' },
      { original: '6 eggs', name: 'eggs' },
    ],
    ingredientChoices: [
      {
        label: 'Cheese',
        options: [
          {
            label: 'Cheese option 1 – best',
            ingredients: [
              { original: '125g mozzarella cheese', name: 'mozzarella cheese' },
              { original: '50g aged cheddar cheese', name: 'aged cheddar cheese' },
            ],
          },
          {
            label: 'Cheese option 2 – handy',
            ingredients: [
              { original: '175g shredded cheese blend', name: 'shredded cheese blend' },
            ],
          },
        ],
      },
    ],
    ...overrides,
  });
}

function ok(recipe: Record<string, unknown>) {
  return { ok: true, status: 200, data: { success: true, status: 'complete', recipe } };
}

function makeNetwork(postImpl: (...args: any[]) => Promise<any>): NetworkAdapter & {
  post: ReturnType<typeof vi.fn>;
} {
  const post = vi.fn(postImpl);
  return {
    request: vi.fn(),
    get: vi.fn(),
    post,
    postBytes: vi.fn(),
    getBytes: vi.fn(),
  } as unknown as NetworkAdapter & { post: ReturnType<typeof vi.fn> };
}

function baseProps(network: NetworkAdapter, overrides: Record<string, unknown> = {}) {
  return {
    onClose: vi.fn(),
    onSaveRecipe: vi.fn(async () => {}),
    onOpenInEditor: vi.fn(),
    network,
    ...overrides,
  };
}

async function importUrl(url = 'https://example.com/recipe') {
  fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RGI-01 — Recipe Grabber wording and honest review states', () => {
  it('uses natural Recipe Markdown wording and removes internal import-route jargon', async () => {
    const network = makeNetwork(async () => ok(baseRecipe()));
    render(<RecipeGrabberWorkspace {...baseProps(network)} />);

    expect(screen.queryByText(/internal import route/i)).toBeNull();
    expect(screen.queryByText(/protected import route/i)).toBeNull();
    expect(screen.queryByText(/Obsidian-ready/i)).toBeNull();

    await importUrl();
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Crispy Cheese Balls' })).toBeTruthy(),
    );

    expect(screen.getByRole('tab', { name: /Recipe Markdown \(\.md\)/i })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Obsidian Markdown/i })).toBeNull();
    expect(screen.queryByText(/canonical Obsidian/i)).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /Recipe Markdown \(\.md\)/i }));
    expect(screen.getByText('Recipe Markdown', { selector: 'p' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Obsidian Markdown|canonical Obsidian|Obsidian-ready|protected import route/i);
  });

  it('requires an explicit ingredient alternative choice before preview, save or Editor handoff', async () => {
    const network = makeNetwork(async () => ok(choiceRecipe()));
    const onSaveRecipe = vi.fn(async (_recipe: ObsidianRecipe) => {});
    render(<RecipeGrabberWorkspace {...baseProps(network, { onSaveRecipe })} />);
    await importUrl();

    await waitFor(() => expect(screen.getByText('3 to 6 servings')).toBeTruthy());
    const saveButton = screen.getByRole('button', { name: /Save Note to Vault/i });
    const editorButton = screen.getByRole('button', { name: /Open in Editor/i });
    expect(saveButton).toHaveProperty('disabled', true);
    expect(editorButton).toHaveProperty('disabled', true);

    const ingredientsList = () => document.querySelector('.kc-rg-ingredients')?.textContent || '';
    expect(ingredientsList()).toContain('1/4 cup olive oil');
    expect(ingredientsList()).toContain('6 eggs');
    expect(ingredientsList()).not.toContain('125g mozzarella');
    expect(ingredientsList()).not.toContain('175g shredded cheese');

    expect(screen.getByTestId('rg-choice-group-0').textContent).toContain('Cheese option 1 – best');
    expect(screen.getByTestId('rg-choice-group-0').textContent).toContain('Cheese option 2 – handy');
    expect(screen.getByText(/Choose one option to unlock Save/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /Cheese option 1/i }));
    expect(saveButton).toHaveProperty('disabled', false);
    expect(editorButton).toHaveProperty('disabled', false);
    expect(ingredientsList()).toContain('125g mozzarella cheese');
    expect(ingredientsList()).toContain('50g aged cheddar cheese');
    expect(ingredientsList()).not.toContain('175g shredded cheese blend');

    fireEvent.click(screen.getByRole('tab', { name: /Recipe Markdown \(\.md\)/i }));
    const markdown = screen.getByTestId('rg-markdown-preview').textContent || '';
    expect(markdown).toMatch(/yield:.*3 to 6 servings/);
    expect(markdown).not.toMatch(/^servings:\s*\d/m);
    expect(markdown).toContain('125g mozzarella cheese');
    expect(markdown).not.toContain('175g shredded cheese blend');

    fireEvent.click(saveButton);
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1));
    const saved = onSaveRecipe.mock.calls[0][0];
    expect(saved.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '1/4 cup olive oil',
      '6 eggs',
      '125g mozzarella cheese',
      '50g aged cheddar cheese',
    ]);
    expect(saved.ingredients.map((ingredient) => ingredient.original)).not.toContain(
      '175g shredded cheese blend',
    );
    expect(saved.yieldLabel).toBe('3 to 6 servings');
    expect(saved.servings).toBeUndefined();
    expect(saved.rawMarkdown).toContain('3 to 6 servings');
    expect(saved.rawMarkdown).not.toMatch(/^servings:\s*\d/m);
    expect(saved.rawMarkdown).not.toContain('175g shredded cheese blend');
  });

  it('hands only the selected alternative to the Editor', async () => {
    const network = makeNetwork(async () => ok(choiceRecipe()));
    const onOpenInEditor = vi.fn();
    render(<RecipeGrabberWorkspace {...baseProps(network, { onOpenInEditor })} />);
    await importUrl();
    await waitFor(() => expect(screen.getByRole('radio', { name: /Cheese option 2/i })).toBeTruthy());

    fireEvent.click(screen.getByRole('radio', { name: /Cheese option 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open in Editor/i }));
    await waitFor(() => expect(onOpenInEditor).toHaveBeenCalledTimes(1));

    const draft = onOpenInEditor.mock.calls[0][0] as ObsidianRecipe;
    expect(draft.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '1/4 cup olive oil',
      '6 eggs',
      '175g shredded cheese blend',
    ]);
    expect(draft.ingredients.map((ingredient) => ingredient.original)).not.toContain(
      '125g mozzarella cheese',
    );
  });

  it('keeps Save disabled for an incomplete import, preserves recovered content and offers Editor completion', async () => {
    const incomplete = baseRecipe({
      extractionStatus: 'incomplete',
      extractionIssues: ['No cooking instructions were extracted.'],
      instructions: [],
    });
    const network = makeNetwork(async () => ({
      ok: true,
      status: 200,
      data: {
        success: false,
        status: 'incomplete',
        code: 'INCOMPLETE_EXTRACTION',
        message: 'Review the recovered recipe.',
        issues: ['No cooking instructions were extracted.'],
        recipe: incomplete,
      },
    }));
    const onSaveRecipe = vi.fn(async () => {});
    const onOpenInEditor = vi.fn();
    render(<RecipeGrabberWorkspace {...baseProps(network, { onSaveRecipe, onOpenInEditor })} />);
    await importUrl();

    const banner = await screen.findByTestId('rg-incomplete-review');
    expect(banner.textContent).toContain('This recipe needs review before saving');
    expect(banner.textContent).toContain('No cooking instructions were extracted.');
    expect(screen.getByText('3 tbsp plain flour')).toBeTruthy();
    expect(screen.queryByText('Mix everything into a sticky dough.')).toBeNull();
    expect(screen.getByText('No cooking steps were extracted.')).toBeTruthy();

    const saveButton = screen.getByRole('button', { name: /Save Note to Vault/i });
    expect(saveButton).toHaveProperty('disabled', true);
    fireEvent.click(saveButton);
    expect(onSaveRecipe).not.toHaveBeenCalled();

    const completeButton = screen.getByRole('button', { name: /Complete in Editor/i });
    expect(completeButton).toHaveProperty('disabled', false);
    fireEvent.click(completeButton);
    await waitFor(() => expect(onOpenInEditor).toHaveBeenCalledTimes(1));
    const draft = onOpenInEditor.mock.calls[0][0] as ObsidianRecipe;
    expect(draft.ingredients).toHaveLength(2);
    expect(draft.instructions).toHaveLength(0);
  });

  it('offers a paste-text fallback from an incomplete review and preserves the URL context', async () => {
    const network = makeNetwork(async () => ({
      ok: true,
      status: 200,
      data: {
        success: false,
        status: 'incomplete',
        code: 'INCOMPLETE_EXTRACTION',
        issues: ['No ingredients were extracted.'],
        recipe: baseRecipe({
          extractionStatus: 'incomplete',
          extractionIssues: ['No ingredients were extracted.'],
          ingredients: [],
        }),
      },
    }));
    render(<RecipeGrabberWorkspace {...baseProps(network)} />);
    await importUrl('https://example.com/partial');

    fireEvent.click(await screen.findByRole('button', { name: /Paste Recipe Text \/ HTML Instead/i }));
    expect(screen.getByLabelText(/Paste Raw Recipe Text or HTML/i)).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i }).getAttribute('aria-selected')).toBe('true');
    expect(document.getElementById('recipe-grabber-workspace')?.getAttribute('data-stage')).toBe('import');
  });

  it('distinguishes timeout/access/extraction errors and provides the paste fallback action', async () => {
    const network = makeNetwork(async () => ({
      ok: false,
      status: 504,
      data: {
        success: false,
        code: 'FETCH_TIMEOUT',
        error: 'The recipe website took too long to respond. Please try pasting the recipe text directly.',
      },
    }));
    render(<RecipeGrabberWorkspace {...baseProps(network)} />);
    await importUrl('https://example.com/slow');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Website Timed Out');
    expect(alert.textContent).toContain('took too long to respond');
    fireEvent.click(screen.getByRole('button', { name: /Switch to Paste Recipe Text \/ HTML/i }));
    expect(screen.getByLabelText(/Paste Raw Recipe Text or HTML/i)).toBeTruthy();
  });
});
