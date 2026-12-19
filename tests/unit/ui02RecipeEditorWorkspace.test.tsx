// @vitest-environment jsdom
/**
 * UI-02 — Signature Edition Recipe Editor & Creation Workspace regressions.
 *
 * Covers the unified full-page creation/editing presentation, canonical
 * save/reopen round trips, RGI-01 importer handoff fidelity (selected
 * alternatives, descriptive/range yields, total time, source), lossless mode
 * switching, cancellation, save-error draft retention and authored Markdown
 * preservation. Synthetic recipes only.
 */

import React, { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RecipeEditorModal, RecipeEditorWorkspace } from '../../src/components/RecipeEditorModal';
import { RecipeGrabberWorkspace } from '../../src/components/RecipeGrabberModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';

function network(): NetworkAdapter & { post: ReturnType<typeof vi.fn> } {
  const post = vi.fn(async () => ({ ok: true, status: 200, data: {} }));
  return {
    request: vi.fn(async () => ({ ok: true, status: 200, data: {} })),
    get: vi.fn(async () => ({ ok: false, status: 404, data: {} })),
    post,
    postBytes: vi.fn(),
    getBytes: vi.fn(),
  } as unknown as NetworkAdapter & { post: ReturnType<typeof vi.fn> };
}

const RECIPE_MARKDOWN = `---
title: Blue Cheese Smashburgers
tags:
  - food/recipes
  - dinner
cuisine: American
category: Main Course
prep_time: 10 mins
cook_time: 8 mins
total_time: 24 mins
servings: 4
difficulty: Easy
rating: 4
rating_source: imported
isFavorite: true
custom_flag: keep-me
source: Hearth & Pan Test Kitchen
image: Assets/burger.jpg
nutrition:
  calories: 2000
  protein: 100
  carbohydrates: 120
  fat: 80
  fiber: 20
  sodium: 3200
  servings: 4
  source: database
  confidence: high
  confidenceNote: Fixture provenance.
codex_nutrition:
  schema: future_unknown
  note: preserve opaque block
---

# Blue Cheese Smashburgers

Intro prose that should survive.

> [!warning] Pan heat
> Get the skillet properly hot before cooking.

## Ingredients
- [ ] 454 g ground beef
- [ ] 4 brioche buns

## Instructions
1. Sear the patties for 3 minutes.
2. Toast the buns.

## Notes & Variations
Keep the cheese cold.

## Secret Section
Custom body content that must survive.
`;

function existingRecipe(): ObsidianRecipe {
  return parseObsidianRecipeMarkdown(
    RECIPE_MARKDOWN,
    'Blue Cheese Smashburgers.md',
    'Recipes/Blue Cheese Smashburgers.md'
  );
}

function rgiRecipe(overrides: Record<string, unknown> = {}) {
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
  return rgiRecipe({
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

function makeGrabNetwork(recipe: Record<string, unknown>) {
  const post = vi.fn(async (path: string) => {
    if (path === '/api/grab-recipe') {
      return { ok: true, status: 200, data: { success: true, status: 'complete', recipe } };
    }
    return { ok: false, status: 404, data: {} };
  });
  return {
    request: vi.fn(),
    get: vi.fn(),
    post,
    postBytes: vi.fn(),
    getBytes: vi.fn(),
  } as unknown as NetworkAdapter & { post: ReturnType<typeof vi.fn> };
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('UI-02 — unified Signature Edition workspace', () => {
  it('renders creation and editing with contextual headings, natural Save wording and the full section set', () => {
    const created = render(
      <RecipeEditorModal
        network={network()}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Create New Recipe' })).toBeTruthy();
    expect(screen.getByText('Back to Vault')).toBeTruthy();
    expect(document.getElementById('recipe-editor-workspace')?.getAttribute('data-context')).toBe('create');
    expect(screen.getByText('Save Note to Vault')).toBeTruthy();
    expect(screen.queryByText('Save Obsidian Note')).toBeNull();
    expect(screen.getByRole('tab', { name: /Visual Editor/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Recipe Markdown/i })).toBeTruthy();

    for (const heading of [
      'Recipe information',
      'Ingredients',
      'Instructions',
      'Notes & callouts',
      'Recipe image',
      'Nutrition & macros',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: heading })).toBeTruthy();
    }

    // Every legacy authoring capability remains reachable.
    expect(screen.getByLabelText('Recipe Title')).toBeTruthy();
    expect(screen.getByLabelText('Recipe File Name')).toBeTruthy();
    expect(screen.getByLabelText('Tags (comma separated)')).toBeTruthy();
    expect(screen.getByLabelText('Cuisine')).toBeTruthy();
    expect(screen.getByLabelText('Category')).toBeTruthy();
    expect(screen.getByLabelText('Prep Time')).toBeTruthy();
    expect(screen.getByLabelText('Cook Time')).toBeTruthy();
    expect(screen.getByLabelText('Total Time')).toBeTruthy();
    expect(screen.getByLabelText('Yield')).toBeTruthy();
    expect(screen.getByLabelText('Difficulty')).toBeTruthy();
    expect(screen.getByLabelText('Rating')).toBeTruthy();
    expect(screen.getByLabelText('Source attribution')).toBeTruthy();
    expect(screen.getByLabelText(/Ingredients \(one per line/i)).toBeTruthy();
    expect(screen.getByLabelText(/Instructions \(one step per line\)/i)).toBeTruthy();
    expect(screen.getByLabelText(/Notes, Pairings/i)).toBeTruthy();
    expect(screen.getByText('Auto-Fill Missing Fields')).toBeTruthy();
    expect(screen.getByText('Calculate Basic Nutrition')).toBeTruthy();
    expect(screen.getByTestId('find-representative-image')).toBeTruthy();
    expect(screen.getByTestId('generate-image-ai')).toBeTruthy();
    created.unmount();

    render(
      <RecipeEditorModal
        initialRecipe={existingRecipe()}
        network={network()}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Recipe' })).toBeTruthy();
    expect(screen.getByText('Back to Recipe')).toBeTruthy();
    expect(document.getElementById('recipe-editor-workspace')?.getAttribute('data-context')).toBe('edit');
    expect((screen.getByLabelText('Yield') as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText('Total Time') as HTMLInputElement).value).toBe('24 mins');
    expect((screen.getByLabelText('Source attribution') as HTMLInputElement).value).toBe(
      'Hearth & Pan Test Kitchen'
    );
  });

  it('creates, saves and reopens a new recipe with metadata, timers, wikilinks, callouts and nutrition', async () => {
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    const onClose = vi.fn();
    const view = render(
      <RecipeEditorModal network={network()} onSave={onSave} onClose={onClose} />
    );

    fireEvent.change(screen.getByPlaceholderText(/Sourdough Rosemary Focaccia/i), {
      target: { value: 'Charred Lemon Linguine' },
    });
    expect((screen.getByLabelText('Recipe File Name') as HTMLInputElement).value).toBe(
      'Charred Lemon Linguine.md'
    );
    fireEvent.change(screen.getByLabelText('Tags (comma separated)'), {
      target: { value: 'food/recipes, pasta, summer' },
    });
    fireEvent.change(screen.getByLabelText('Cuisine'), { target: { value: 'Italian' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Pasta' } });
    fireEvent.change(screen.getByLabelText('Prep Time'), { target: { value: '10 mins' } });
    fireEvent.change(screen.getByLabelText('Cook Time'), { target: { value: '15 mins' } });
    fireEvent.change(screen.getByLabelText('Total Time'), { target: { value: '25 mins' } });
    fireEvent.change(screen.getByLabelText('Yield'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Difficulty'), { target: { value: 'Medium' } });
    fireEvent.change(screen.getByLabelText('Rating'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('Source attribution'), {
      target: { value: 'Family weeknight notes' },
    });
    fireEvent.change(screen.getByLabelText('Introduction'), {
      target: { value: 'Bright, peppery pasta for warm evenings.' },
    });
    fireEvent.change(screen.getByPlaceholderText(/- \[ \] 2 tbsp/), {
      target: {
        value:
          '- [ ] 200 g [[Linguine|linguine]]\n- [ ] 1 [[Lemon]]\n- [ ] 2 tbsp [[Olive Oil|olive oil]]',
      },
    });
    fireEvent.change(screen.getByPlaceholderText(/1\. Prep ingredients/), {
      target: {
        value: '1. Boil the linguine for 9 minutes.\n2. Char the lemon in a hot pan for 3 mins.',
      },
    });
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Serve immediately with torn basil.' },
    });
    fireEvent.change(screen.getByPlaceholderText("Callout Title (e.g. Chef's Tip)"), {
      target: { value: 'Pasta water' },
    });
    fireEvent.change(screen.getByPlaceholderText('Callout content or secret...'), {
      target: { value: 'Reserve a mug of starchy water for the sauce.' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. 520'), { target: { value: '420' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 32'), { target: { value: '16' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 45'), { target: { value: '62' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 18'), { target: { value: '12' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 6'), { target: { value: '4' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. 580'), { target: { value: '380' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as ObsidianRecipe;

    expect(saved.title).toBe('Charred Lemon Linguine');
    expect(saved.fileName).toBe('Charred Lemon Linguine.md');
    expect(saved.filePath).toBe('Charred Lemon Linguine.md');
    expect(saved.tags).toEqual(['food/recipes', 'pasta', 'summer']);
    expect(saved.cuisine).toBe('Italian');
    expect(saved.category).toBe('Pasta');
    expect(saved.prepTime).toBe('10 mins');
    expect(saved.cookTime).toBe('15 mins');
    expect(saved.totalTime).toBe('25 mins');
    expect(saved.servings).toBe(2);
    expect(saved.yieldLabel).toBeUndefined();
    expect(saved.difficulty).toBe('Medium');
    expect(saved.source).toBe('Family weeknight notes');
    expect(saved.description).toBe('Bright, peppery pasta for warm evenings.');
    expect(saved.rating).toBe(4);
    expect(saved.ingredients.map((item) => item.original)).toEqual([
      '200 g [[Linguine|linguine]]',
      '1 [[Lemon]]',
      '2 tbsp [[Olive Oil|olive oil]]',
    ]);
    expect(saved.instructions[0].timerMinutes).toBe(9);
    expect(saved.instructions[1].timerMinutes).toBe(3);
    expect(saved.callouts).toEqual([
      { type: 'tip', title: 'Pasta water', content: 'Reserve a mug of starchy water for the sauce.' },
    ]);
    expect(saved.nutrition).toMatchObject({
      calories: 840,
      protein: 32,
      carbohydrates: 124,
      fat: 24,
      fiber: 8,
      sodium: 760,
      servings: 2,
      source: 'user_defined',
      confidence: 'medium',
    });
    expect(saved.rawMarkdown).toContain('total_time: 25 mins');
    expect(saved.rawMarkdown).toContain('source: Family weeknight notes');
    expect(saved.rawMarkdown).toContain('[[Olive Oil|olive oil]]');
    expect(saved.rawMarkdown).toContain('> [!tip] Pasta water');

    // Reopen through the canonical parser and the same editor.
    const reopened = parseObsidianRecipeMarkdown(
      saved.rawMarkdown,
      saved.fileName,
      saved.filePath
    );
    view.unmount();
    render(
      <RecipeEditorModal
        initialRecipe={reopened}
        network={network()}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect((screen.getByLabelText('Recipe Title') as HTMLInputElement).value).toBe(
      'Charred Lemon Linguine'
    );
    expect((screen.getByLabelText('Total Time') as HTMLInputElement).value).toBe('25 mins');
    expect((screen.getByLabelText('Yield') as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText('Source attribution') as HTMLInputElement).value).toBe(
      'Family weeknight notes'
    );
    expect((screen.getByLabelText('Rating') as HTMLSelectElement).value).toBe('4');
    expect((screen.getByPlaceholderText(/Storage tips/) as HTMLTextAreaElement).value).toBe(
      'Serve immediately with torn basil.'
    );
    expect((screen.getByPlaceholderText('e.g. 520') as HTMLInputElement).value).toBe('420');
  });

  it('edits an existing recipe and preserves unknown frontmatter, custom body, favorite, nutrition, callouts and image', async () => {
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    const initial = existingRecipe();
    render(
      <RecipeEditorModal
        initialRecipe={initial}
        network={network()}
        onSave={onSave}
        onClose={vi.fn()}
      />
    );

    expect((screen.getByLabelText('Recipe Title') as HTMLInputElement).value).toBe(
      'Blue Cheese Smashburgers'
    );
    // Existing callouts are visible and editable.
    expect(
      (screen.getByPlaceholderText("Callout Title (e.g. Chef's Tip)") as HTMLInputElement).value
    ).toBe('Pan heat');
    expect(
      (screen.getByPlaceholderText('Callout content or secret...') as HTMLInputElement).value
    ).toBe('Get the skillet properly hot before cooking.');

    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Blue Cheese Smashburgers, Revised' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Keep the cheese cold until serving.' },
    });
    fireEvent.change(screen.getByPlaceholderText('Callout content or secret...'), {
      target: { value: 'Heat the skillet until the oil shimmers.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as ObsidianRecipe;

    expect(saved.title).toBe('Blue Cheese Smashburgers, Revised');
    expect(saved.isFavorite).toBe(true);
    expect(saved.rating).toBe(4);
    expect(saved.ratingSource).toBe('imported');
    expect(saved.frontmatter?.['custom_flag']).toBe('keep-me');
    expect(saved.frontmatter?.['codex_nutrition']).toEqual({
      schema: 'future_unknown',
      note: 'preserve opaque block',
    });
    expect(saved.rawMarkdown).toContain('custom_flag: keep-me');
    expect(saved.rawMarkdown).toContain('## Secret Section');
    expect(saved.rawMarkdown).toContain('Custom body content that must survive.');
    expect(saved.rawMarkdown).toContain('Intro prose that should survive.');
    expect(saved.rawMarkdown).toContain('Keep the cheese cold until serving.');
    expect(saved.rawMarkdown).toContain('Heat the skillet until the oil shimmers.');
    expect(saved.rawMarkdown).toContain('> [!warning] Pan heat');
    expect(saved.rawMarkdown).not.toContain('Get the skillet properly hot before cooking.');
    expect(saved.image).toBe('Assets/burger.jpg');
    expect(saved.nutrition).toMatchObject({
      calories: 2000,
      protein: 100,
      carbohydrates: 120,
      fat: 80,
      fiber: 20,
      sodium: 3200,
      servings: 4,
      source: 'database',
      confidence: 'high',
      confidenceNote: 'Fixture provenance.',
    });
    const reopened = parseObsidianRecipeMarkdown(saved.rawMarkdown, saved.fileName, saved.filePath);
    expect(reopened.title).toBe('Blue Cheese Smashburgers, Revised');
    expect(reopened.isFavorite).toBe(true);
    expect(reopened.frontmatter?.['custom_flag']).toBe('keep-me');
    expect(reopened.callouts[0]).toMatchObject({
      type: 'warning',
      title: 'Pan heat',
      content: 'Heat the skillet until the oil shimmers.',
    });
    expect(reopened.nutrition?.source).toBe('database');
  });

  it('preserves AI-generated draft provenance and existing metadata through an unrelated edit', async () => {
    const generatedDraft = parseObsidianRecipeMarkdown(
      `---
title: Shiso Generated Stew
description: A generated draft awaiting review.
total_time: 45 mins
rating: 0
tags:
  - food/recipes
codex_generated: true
codex_generated_provider: openai
codex_generated_model: gpt-6
codex_generated_at: "2026-12-19T00:00:00.000Z"
---

# Shiso Generated Stew

A generated draft awaiting review.

## Ingredients
- 2 cups stock
- 1 carrot

## Instructions
1. Simmer gently for 20 mins.

## Notes & Variations
Generated note.
`,
      'Shiso Generated Stew.md',
      'Shiso Generated Stew.md'
    );
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    render(
      <RecipeEditorModal
        initialRecipe={generatedDraft}
        network={network()}
        onSave={onSave}
        onClose={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Shiso Generated Stew, Reviewed' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as ObsidianRecipe;
    expect(saved.title).toBe('Shiso Generated Stew, Reviewed');
    expect(saved.totalTime).toBe('45 mins');
    expect(saved.description).toBe('A generated draft awaiting review.');
    expect(saved.frontmatter).toMatchObject({
      codex_generated: true,
      codex_generated_provider: 'openai',
      codex_generated_model: 'gpt-6',
      codex_generated_at: '2026-12-19T00:00:00.000Z',
    });
    expect(saved.rawMarkdown).toContain('codex_generated: true');
    expect(saved.rawMarkdown).toContain('codex_generated_provider: openai');
    expect(saved.rawMarkdown).toContain('total_time: 45 mins');
    expect(saved.rawMarkdown).not.toContain('Generated note.\nGenerated note.');
  });

  it('preserves RGI-01 yield labels, total time, source and selected ingredient alternatives through visual save/reopen', async () => {
    const importedDraft = parseObsidianRecipeMarkdown(
      `---
title: Crispy Cheese Balls
description: Golden cheese balls with a melting centre.
tags:
  - food/recipes
cuisine: American
category: Appetizer
prep_time: 10 mins
cook_time: 4 mins
total_time: 44 mins
yield: 12 cheese balls
difficulty: Easy
source: RecipeTin Eats
notes: Freshly shredded cheese melts best.
---

# Crispy Cheese Balls

Golden cheese balls with a melting centre.

## Ingredients
- [ ] 3 tbsp plain flour
- [ ] 1 large egg
- [ ] 125g mozzarella cheese
- [ ] 50g aged cheddar cheese

## Instructions
1. Mix everything into a sticky dough.
2. Roll into balls and fry until golden.
`,
      'Crispy Cheese Balls.md',
      'Crispy Cheese Balls.md'
    );
    expect(importedDraft.yieldLabel).toBe('12 cheese balls');
    expect(importedDraft.servings).toBeUndefined();

    for (const draft of [
      importedDraft,
      parseObsidianRecipeMarkdown(
        `---
title: Shakshuka
yield: 3 to 6 servings
total_time: 35 mins
source: Test Kitchen
---

# Shakshuka

## Ingredients
- [ ] 1/4 cup olive oil
- [ ] 6 eggs
- [ ] 125g mozzarella cheese
- [ ] 50g aged cheddar cheese
`,
        'Shakshuka.md',
        'Shakshuka.md'
      ),
    ]) {
      const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
      const view = render(
        <RecipeEditorModal
          initialRecipe={draft}
          network={network()}
          onSave={onSave}
          onClose={vi.fn()}
        />
      );
      const yieldField = screen.getByLabelText('Yield') as HTMLInputElement;
      expect(yieldField.value).toBe(draft.yieldLabel);
      expect(yieldField.value).not.toMatch(/^\d+$/);
      expect(screen.queryByText(/12 people|3 people/)).toBeNull();
      expect((screen.getByLabelText('Total Time') as HTMLInputElement).value).toBe(draft.totalTime);
      expect((screen.getByLabelText('Source attribution') as HTMLInputElement).value).toBe(draft.source);

      // Edit an unrelated field and add one more selected ingredient line; the
      // chosen alternatives, descriptive yield and authored total remain.
      fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
        target: { value: 'Editor note' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      const saved = onSave.mock.calls[0][0] as ObsidianRecipe;
      expect(saved.yieldLabel).toBe(draft.yieldLabel);
      expect(saved.servings).toBeUndefined();
      expect(saved.totalTime).toBe(draft.totalTime);
      expect(saved.source).toBe(draft.source);
      expect(saved.ingredients.map((item) => item.original)).toEqual(
        draft.ingredients.map((item) => item.original)
      );
      expect(saved.rawMarkdown).toContain(`yield: ${draft.yieldLabel}`);
      expect(saved.rawMarkdown).not.toMatch(/^servings:\s*\d/m);
      const reopened = parseObsidianRecipeMarkdown(saved.rawMarkdown, saved.fileName, saved.filePath);
      expect(reopened.yieldLabel).toBe(draft.yieldLabel);
      expect(reopened.servings).toBeUndefined();
      expect(reopened.totalTime).toBe(draft.totalTime);
      expect(reopened.source).toBe(draft.source);
      view.unmount();
    }
  });

  it('hands a Recipe Grabber draft with an explicit alternative into the editor and preserves the selected choice on save', async () => {
    const grabNetwork = makeGrabNetwork(choiceRecipe());
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    let captured: ObsidianRecipe | null = null;

    function HandoffHarness() {
      const [draft, setDraft] = useState<ObsidianRecipe | null>(null);
      if (draft) {
        return (
          <RecipeEditorModal
            initialRecipe={draft}
            network={network()}
            onSave={onSave}
            onClose={vi.fn()}
          />
        );
      }
      return (
        <RecipeGrabberWorkspace
          network={grabNetwork}
          onClose={vi.fn()}
          onSaveRecipe={vi.fn()}
          onOpenInEditor={(recipe) => setDraft(recipe)}
        />
      );
    }

    render(<HandoffHarness />);
    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'https://example.com/shakshuka' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    await waitFor(() =>
      expect(screen.getByRole('radio', { name: /Cheese option 2/i })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole('radio', { name: /Cheese option 2/i }));
    fireEvent.click(screen.getByRole('button', { name: /Open in Editor/i }));

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: 'Edit Recipe' })).toBeTruthy()
    );
    expect((screen.getByLabelText('Yield') as HTMLInputElement).value).toBe('3 to 6 servings');
    expect((screen.getByLabelText('Total Time') as HTMLInputElement).value).toBe('44 mins');
    expect((screen.getByLabelText('Source attribution') as HTMLInputElement).value).toBe(
      'RecipeTin Eats'
    );
    const ingredientArea = screen.getByLabelText(
      /Ingredients \(one per line/i
    ) as HTMLTextAreaElement;
    expect(ingredientArea.value).toContain('175g shredded cheese blend');
    expect(ingredientArea.value).not.toContain('125g mozzarella');
    expect(ingredientArea.value).not.toContain('50g aged cheddar');

    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Editor note' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    captured = onSave.mock.calls[0][0] as ObsidianRecipe;
    expect(captured.ingredients.map((item) => item.original)).toEqual([
      '1/4 cup olive oil',
      '6 eggs',
      '175g shredded cheese blend',
    ]);
    expect(captured.ingredients.map((item) => item.original)).not.toContain('125g mozzarella cheese');
    expect(captured.yieldLabel).toBe('3 to 6 servings');
    expect(captured.servings).toBeUndefined();
    expect(captured.totalTime).toBe('44 mins');
    expect(captured.source).toBe('RecipeTin Eats');
    expect(captured.rawMarkdown).toContain('yield: 3 to 6 servings');
    expect(captured.rawMarkdown).not.toMatch(/^servings:\s*\d/m);
    expect(captured.rawMarkdown).not.toContain('125g mozzarella cheese');
    const reopened = parseObsidianRecipeMarkdown(
      captured.rawMarkdown,
      captured.fileName,
      captured.filePath
    );
    expect(reopened.yieldLabel).toBe('3 to 6 servings');
    expect(reopened.servings).toBeUndefined();
    expect(reopened.totalTime).toBe('44 mins');
    expect(reopened.source).toBe('RecipeTin Eats');
  });

  it('switches between Visual Editor and Recipe Markdown without losing authored changes in either direction', async () => {
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    render(
      <RecipeEditorModal
        initialRecipe={existingRecipe()}
        network={network()}
        onSave={onSave}
        onClose={vi.fn()}
      />
    );

    // Visual edit -> Markdown reflects the change.
    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Visual First Title' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Visual first note' },
    });
    fireEvent.click(screen.getByRole('tab', { name: /Recipe Markdown/i }));
    const rawArea = document.getElementById('raw-markdown-editor') as HTMLTextAreaElement;
    expect(rawArea).toBeTruthy();
    expect(rawArea.value).toContain('title: Visual First Title');
    expect(rawArea.value).toContain('Visual first note');
    expect(screen.getByText(/Direct Obsidian Markdown/)).toBeTruthy();

    // Raw edit -> Visual reflects the edited title, yield, total time, source,
    // custom frontmatter and body; unknown content is not discarded.
    const editedRaw = rawArea.value
      .replace('title: Visual First Title', 'title: Markdown Hydrated Title')
      .replace('custom_flag: keep-me', 'custom_flag: keep-me\nraw_only_flag: preserved-in-visual')
      .replace('total_time: 24 mins', 'total_time: 31 mins')
      .replace('servings: 4\n', 'yield: "3 to 6 servings"\n')
      .replace('source: Hearth & Pan Test Kitchen', 'source: Raw Edited Source')
      .replace('Visual first note', 'Raw edited note')
      .replace(
        'Custom body content that must survive.',
        'Raw edited custom body must survive.'
      );
    fireEvent.change(rawArea, { target: { value: editedRaw } });
    fireEvent.click(screen.getByRole('tab', { name: /Visual Editor/i }));

    expect((screen.getByLabelText('Recipe Title') as HTMLInputElement).value).toBe(
      'Markdown Hydrated Title'
    );
    expect((screen.getByLabelText('Yield') as HTMLInputElement).value).toBe('3 to 6 servings');
    expect((screen.getByLabelText('Total Time') as HTMLInputElement).value).toBe('31 mins');
    expect((screen.getByLabelText('Source attribution') as HTMLInputElement).value).toBe(
      'Raw Edited Source'
    );
    expect((screen.getByPlaceholderText(/Storage tips/) as HTMLTextAreaElement).value).toBe(
      'Raw edited note'
    );

    // Visual edit after hydration -> Markdown retains both sides + unknown content.
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Visual after raw' },
    });
    fireEvent.click(screen.getByRole('tab', { name: /Recipe Markdown/i }));
    const rawAfterRoundTrip = (document.getElementById('raw-markdown-editor') as HTMLTextAreaElement)
      .value;
    expect(rawAfterRoundTrip).toContain('title: Markdown Hydrated Title');
    expect(rawAfterRoundTrip).toContain('total_time: 31 mins');
    expect(rawAfterRoundTrip).toContain('yield: 3 to 6 servings');
    expect(rawAfterRoundTrip).not.toMatch(/^servings:\s*\d/m);
    expect(rawAfterRoundTrip).toContain('source: Raw Edited Source');
    expect(rawAfterRoundTrip).toContain('raw_only_flag: preserved-in-visual');
    expect(rawAfterRoundTrip).toContain('Visual after raw');
    expect(rawAfterRoundTrip).toContain('Raw edited custom body must survive.');

    // Save from the round-tripped Markdown view and verify canonical persistence.
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const saved = onSave.mock.calls[0][0] as ObsidianRecipe;
    expect(saved.title).toBe('Markdown Hydrated Title');
    expect(saved.yieldLabel).toBe('3 to 6 servings');
    expect(saved.servings).toBeUndefined();
    expect(saved.totalTime).toBe('31 mins');
    expect(saved.source).toBe('Raw Edited Source');
    expect(saved.frontmatter?.['custom_flag']).toBe('keep-me');
    expect(saved.frontmatter?.['raw_only_flag']).toBe('preserved-in-visual');
    expect(saved.rawMarkdown).toContain('Raw edited custom body must survive.');
    expect(saved.rawMarkdown).toContain('Visual after raw');
    expect(saved.isFavorite).toBe(true);
  });

  it('Cancel and Back return without writing, and a failed save keeps the working draft for retry', async () => {
    const onSave = vi.fn(async (_recipe: ObsidianRecipe) => {});
    const onClose = vi.fn();
    const view = render(
      <RecipeEditorModal network={network()} onSave={onSave} onClose={onClose} />
    );
    fireEvent.change(screen.getByLabelText('Recipe Title'), { target: { value: 'Unsaved Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    view.unmount();

    const onCloseBack = vi.fn();
    const backView = render(
      <RecipeEditorModal network={network()} onSave={onSave} onClose={onCloseBack} />
    );
    fireEvent.change(screen.getByLabelText('Recipe Title'), { target: { value: 'Back Draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Vault' }));
    expect(onCloseBack).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
    backView.unmount();

    let shouldFail = true;
    const retrySave = vi.fn(async (_recipe: ObsidianRecipe) => {
      if (shouldFail) throw new Error('simulated canonical write failure');
    });
    render(
      <RecipeEditorModal network={network()} onSave={retrySave} onClose={vi.fn()} />
    );
    fireEvent.change(screen.getByLabelText('Recipe Title'), { target: { value: 'Draft Survivor' } });
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Keep this draft on failure' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() =>
      expect(screen.getAllByText(/simulated canonical write failure/i).length).toBeGreaterThan(0)
    );
    expect((screen.getByLabelText('Recipe Title') as HTMLInputElement).value).toBe('Draft Survivor');
    expect((screen.getByPlaceholderText(/Storage tips/) as HTMLTextAreaElement).value).toBe(
      'Keep this draft on failure'
    );
    shouldFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => expect(retrySave).toHaveBeenCalledTimes(2));
    const saved = retrySave.mock.calls[1][0] as ObsidianRecipe;
    expect(saved.title).toBe('Draft Survivor');
    expect(saved.notes).toBe('Keep this draft on failure');
  });
});
