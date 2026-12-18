// @vitest-environment jsdom
/**
 * UI-01 — Signature Edition Recipe Grabber focused regressions.
 *
 * Exercises the real full-page import/review workspace with synthetic fixture
 * recipes: URL, pasted-text and HTML payloads, sample links, extraction
 * progress/errors, WAF fallback, recipe presentation, live metadata/image
 * edits, canonical Markdown preview, editor handoff, explicit session-bound
 * save, duplicate-submit prevention and stale async/request invalidation.
 */

import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { RecipeGrabberWorkspace } from '../../src/components/RecipeGrabberModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { AssetAdapter } from '../../src/application/adapters/AssetAdapter';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ObsidianRecipe } from '../../src/types';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function fixtureRecipe(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Coconut Curry Noodles',
    description: 'Silky coconut broth with lemongrass, lime and herbs.',
    cuisine: 'Thai',
    category: 'Main Course',
    difficulty: 'Medium',
    prepTime: '15 mins',
    cookTime: '25 mins',
    totalTime: '40 mins',
    servings: 4,
    calories: '420',
    rating: 4,
    ratingSource: 'imported',
    source: 'Saffron & Lime Test Kitchen',
    sourceUrl: 'https://example.com/coconut-curry',
    image: 'https://example.com/curry.jpg',
    tags: ['food/recipes', 'thai', 'noodles'],
    ingredients: [
      { original: '8 oz rice noodles', name: 'rice noodles' },
      { original: '1 can coconut milk', name: 'coconut milk' },
      { original: '2 tbsp red curry paste', name: 'red curry paste' },
    ],
    instructions: [
      { stepNumber: 1, text: 'Soak the rice noodles in warm water.' },
      { stepNumber: 2, text: 'Simmer coconut milk with curry paste.' },
    ],
    callouts: [{ type: 'tip', title: 'Texture', content: 'Toss noodles right before serving.' }],
    notes: 'Finish with lime and fresh herbs.',
    rawMarkdown: '',
    ...overrides,
  };
}

function ok(recipe = fixtureRecipe()) {
  return { ok: true, status: 200, data: { success: true, recipe } };
}

function makeNetwork(postImpl?: (...args: any[]) => Promise<any>): NetworkAdapter & {
  post: ReturnType<typeof vi.fn>;
} {
  const post = vi.fn(postImpl ?? (async () => ok()));
  return {
    request: vi.fn(),
    get: vi.fn(),
    post,
    postBytes: vi.fn(),
    getBytes: vi.fn(),
  } as unknown as NetworkAdapter & { post: ReturnType<typeof vi.fn> };
}

function makeAsset(): {
  asset: AssetAdapter;
  writes: Array<{ path: string; bytes: Uint8Array }>;
  files: Map<string, Uint8Array>;
} {
  const writes: Array<{ path: string; bytes: Uint8Array }> = [];
  const files = new Map<string, Uint8Array>();
  return {
    writes,
    files,
    asset: {
      write: vi.fn(async (path: string, bytes: Uint8Array) => {
        writes.push({ path, bytes: bytes.slice() });
        files.set(path, bytes.slice());
      }),
      read: vi.fn(async (path: string) => files.get(path) ?? new Uint8Array()),
      exists: vi.fn(async (path: string) => files.has(path)),
      delete: vi.fn(async (path: string) => {
        files.delete(path);
      }),
    } as unknown as AssetAdapter,
  };
}

function makeRunner(asset?: AssetAdapter) {
  const resolvedAsset = asset ?? makeAsset().asset;
  return vi.fn(async (operation: any) =>
    operation({
      asset: resolvedAsset,
      downloadRemoteImage: {
        downloadRemoteImage: async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }),
      },
    }),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function baseRenderProps(overrides: Record<string, unknown> = {}) {
  return {
    onClose: vi.fn(),
    onSaveRecipe: vi.fn(async () => {}),
    onOpenInEditor: vi.fn(),
    network: makeNetwork(),
    ...overrides,
  };
}

async function importUrl(url = 'https://example.com/coconut-curry') {
  fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), { target: { value: url } });
  fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
  await waitFor(() => expect(document.getElementById('save-grabbed-recipe-btn')).toBeTruthy());
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('UI-01 — Import stage and extraction flows', () => {
  it('imports a website URL into a reviewed recipe with real imagery, source attribution and canonical previews', async () => {
    const pending = deferred<any>();
    const network = makeNetwork(() => pending.promise);
    const props = baseRenderProps({ network });
    render(<RecipeGrabberWorkspace {...props} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Recipe Grabber' })).toBeTruthy();
    expect(document.getElementById('recipe-grabber-workspace')?.closest('main')).toBeNull();
    expect(document.querySelectorAll('.kc-rg-step')[0]?.getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('button', { name: /Grab & Import Recipe/i })).toHaveProperty('disabled', true);

    // Sample links remain available and fill the URL field without auto-importing.
    fireEvent.click(screen.getByRole('button', { name: /Use sample recipe: Serious Eats Crispy Potatoes/i }));
    expect((screen.getByLabelText(/Recipe Webpage Link/i) as HTMLInputElement).value).toBe(
      'https://www.seriouseats.com/the-best-crispy-roast-potatoes-recipe',
    );
    expect(network.post).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'https://example.com/coconut-curry' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));

    // Progress is explicit and controls stay locked while extraction is in flight.
    expect(screen.getByRole('status').textContent).toMatch(/extracting recipe data/i);
    expect(screen.getByRole('button', { name: /Extracting recipe/i })).toHaveProperty('disabled', true);
    await waitFor(() => expect(network.post).toHaveBeenCalledTimes(1));
    expect(network.post.mock.calls[0][0]).toBe('/api/grab-recipe');
    expect(network.post.mock.calls[0][1]).toMatchObject({
      url: 'https://example.com/coconut-curry',
      rawText: undefined,
      html: undefined,
    });

    pending.resolve(ok());
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Coconut Curry Noodles' })).toBeTruthy(),
    );

    // Review is presented as a recipe page, not a configuration dialog.
    expect(document.querySelectorAll('.kc-rg-step')[1]?.getAttribute('aria-current')).toBe('step');
    const photo = screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i });
    expect(photo.getAttribute('src')).toBe('https://example.com/curry.jpg');
    expect(photo.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.getByText('Silky coconut broth with lemongrass, lime and herbs.')).toBeTruthy();
    expect(screen.getByText('8 oz rice noodles')).toBeTruthy();
    expect(screen.getByText('Soak the rice noodles in warm water.')).toBeTruthy();
    expect(screen.getByText('Toss noodles right before serving.')).toBeTruthy();
    expect(screen.getByText('Finish with lime and fresh herbs.')).toBeTruthy();
    expect(screen.getByText('Saffron & Lime Test Kitchen')).toBeTruthy();
    expect(screen.getByRole('link', { name: /View original source/i }).getAttribute('href')).toBe(
      'https://example.com/coconut-curry',
    );
    expect(screen.getByRole('button', { name: /Save Note to Vault/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Open in Editor/i })).toBeTruthy();

    // Markdown source preview uses canonical serialization.
    fireEvent.click(screen.getByRole('tab', { name: /Obsidian Markdown \(\.md\)/i }));
    const markdown = screen.getByTestId('rg-markdown-preview').textContent || '';
    expect(markdown).toContain('title: Coconut Curry Noodles');
    expect(markdown).toContain('cuisine: Thai');
    expect(markdown).toContain('image: https://example.com/curry.jpg');
    expect(markdown).toContain('tags:');
    expect(markdown).toMatch(/8 oz rice noodles/);
    expect(markdown).toMatch(/Soak the rice noodles/);
    expect(markdown).toMatch(/source: Saffron & Lime Test Kitchen/);

    fireEvent.click(screen.getByRole('tab', { name: /Visual Recipe Note/i }));
    expect(screen.getByRole('img', { name: /Coconut Curry Noodles recipe photograph/i })).toBeTruthy();
  });

  it('imports pasted recipe text and pasted HTML through the matching payload field', async () => {
    const network = makeNetwork(async () => ok(fixtureRecipe({ title: 'Pasted Herb Omelette' })));
    render(<RecipeGrabberWorkspace {...baseRenderProps({ network })} />);

    fireEvent.click(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i }));
    const textarea = screen.getByLabelText(/Paste Raw Recipe Text or HTML/i) as HTMLTextAreaElement;
    expect(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: /Parse & Import Recipe/i })).toHaveProperty('disabled', true);

    const plainText = 'Pasted Herb Omelette\n2 eggs, 1 tbsp chives\nInstructions:\n1. Whisk and cook.';
    fireEvent.change(textarea, { target: { value: plainText } });
    fireEvent.click(screen.getByRole('button', { name: /Parse & Import Recipe/i }));
    await waitFor(() => expect(document.getElementById('save-grabbed-recipe-btn')).toBeTruthy());
    expect(network.post.mock.calls[0][1]).toMatchObject({
      url: undefined,
      rawText: plainText,
      html: undefined,
    });

    // Reset keeps the paste mode and allows an HTML fixture next.
    fireEvent.click(screen.getByRole('button', { name: /Grab another/i }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i })).toBeTruthy());
    const html = '<html><body><div class="recipe">Pasted HTML Recipe</div></body></html>';
    fireEvent.change(screen.getByLabelText(/Paste Raw Recipe Text or HTML/i), {
      target: { value: html },
    });
    fireEvent.click(screen.getByRole('button', { name: /Parse & Import Recipe/i }));
    await waitFor(() => expect(document.getElementById('save-grabbed-recipe-btn')).toBeTruthy());
    expect(network.post.mock.calls[1][1]).toMatchObject({
      url: undefined,
      rawText: undefined,
      html,
    });
  });

  it('shows extraction errors, a WAF blocked-site fallback and preserves keyboard tabs', async () => {
    const network = makeNetwork(async () => ({
      ok: false,
      status: 403,
      data: {
        success: false,
        code: 'WAF_PROTECTION_BLOCKED',
        error: 'WAF_PROTECTION_BLOCKED',
        message: 'Blocked by bot protection.',
      },
    }));
    render(<RecipeGrabberWorkspace {...baseRenderProps({ network })} />);

    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'https://blocked.example/recipe' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('WAF / Bot Protection Blocked Fetch');
    expect(alert.textContent).toContain('Blocked by bot protection.');
    const openSite = screen.getByRole('link', { name: /Open Site in New Tab/i });
    expect(openSite.getAttribute('href')).toBe('https://blocked.example/recipe');
    expect(openSite.getAttribute('target')).toBe('_blank');
    expect(openSite.getAttribute('rel')).toBe('noopener noreferrer');

    const switchButton = screen.getByRole('button', { name: /Switch to Paste Recipe Text \/ HTML/i });
    fireEvent.click(switchButton);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText(/Paste Raw Recipe Text or HTML/i)).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i }).getAttribute('aria-selected')).toBe('true');

    // Arrow-key navigation moves between the two source tabs.
    fireEvent.keyDown(screen.getByRole('tab', { name: /Paste Recipe Text \/ HTML/i }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: /Website URL/i }).getAttribute('aria-selected')).toBe('true');

    // A non-WAF failure keeps the user on the source form with a truthful error.
    network.post.mockResolvedValueOnce({
      ok: false,
      status: 500,
      data: { success: false, error: 'Could not read this recipe page.' },
    });
    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'https://example.com/broken' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    const errorAlert = await screen.findByRole('alert');
    expect(errorAlert.textContent).toContain('Extraction Error');
    expect(errorAlert.textContent).toContain('Could not read this recipe page.');
    expect(screen.queryByRole('heading', { level: 2, name: 'Coconut Curry Noodles' })).toBeNull();
  });

  it('safely renders a blocked-site error without an unsafe outbound link', async () => {
    const network = makeNetwork(async () => ({
      ok: false,
      status: 403,
      data: { success: false, code: 'WAF_PROTECTION_BLOCKED', message: 'Blocked.' },
    }));
    render(<RecipeGrabberWorkspace {...baseRenderProps({ network })} />);
    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'https://blocked.example/recipe' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    await waitFor(() => expect(network.post).toHaveBeenCalledTimes(1));
    const firstAlert = await screen.findByRole('alert');
    expect(firstAlert.textContent).toContain('WAF / Bot Protection Blocked Fetch');
    expect(screen.getByRole('link', { name: /Open Site in New Tab/i })).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'javascript:alert(1)' },
    });
    const form = screen.getByLabelText(/Recipe Webpage Link/i).closest('form')!;
    fireEvent.submit(form);
    await waitFor(() => expect(network.post).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Open Site in New Tab/i })).toBeNull());
  });

  it('pre-fills a handoff URL and invalidates stale extraction results when the handoff changes', async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    const network = makeNetwork(async () => ok());
    network.post.mockImplementationOnce(() => first.promise);
    network.post.mockImplementationOnce(() => second.promise);

    const props = baseRenderProps({ network, initialUrl: 'https://first.example/recipe' });
    const { rerender } = render(<RecipeGrabberWorkspace {...props} />);
    expect((screen.getByLabelText(/Recipe Webpage Link/i) as HTMLInputElement).value).toBe(
      'https://first.example/recipe',
    );

    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    await waitFor(() => expect(network.post).toHaveBeenCalledTimes(1));

    // A new handoff replaces the first request before it resolves.
    rerender(
      <RecipeGrabberWorkspace
        {...props}
        initialUrl="https://second.example/recipe"
      />,
    );
    expect((screen.getByLabelText(/Recipe Webpage Link/i) as HTMLInputElement).value).toBe(
      'https://second.example/recipe',
    );
    expect(screen.queryByRole('status')).toBeNull();

    first.resolve(ok(fixtureRecipe({ title: 'Stale First Recipe' })));
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByRole('heading', { level: 2, name: 'Stale First Recipe' })).toBeNull();
    expect((screen.getByLabelText(/Recipe Webpage Link/i) as HTMLInputElement).value).toBe(
      'https://second.example/recipe',
    );

    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    await waitFor(() => expect(network.post).toHaveBeenCalledTimes(2));
    expect(network.post.mock.calls[1][1]).toMatchObject({ url: 'https://second.example/recipe' });
    second.resolve(ok(fixtureRecipe({ title: 'Fresh Second Recipe' })));
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: 'Fresh Second Recipe' })).toBeTruthy(),
    );
  });

  it('ignores a late extraction result after unmount without calling close', async () => {
    const pending = deferred<any>();
    const network = makeNetwork(() => pending.promise);
    const props = baseRenderProps({ network });
    const { unmount } = render(<RecipeGrabberWorkspace {...props} />);
    fireEvent.change(screen.getByLabelText(/Recipe Webpage Link/i), {
      target: { value: 'https://example.com/coconut-curry' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Grab & Import Recipe/i }));
    unmount();
    pending.resolve(ok());
    await Promise.resolve();
    await Promise.resolve();
    expect(props.onClose).not.toHaveBeenCalled();
  });
});

describe('UI-01 — Review, editing, previews and image handling', () => {
  it('updates the recipe page and saved Markdown as metadata and image references are edited', async () => {
    const network = makeNetwork(async () => ok());
    render(<RecipeGrabberWorkspace {...baseRenderProps({ network })} />);
    await importUrl();

    fireEvent.change(screen.getByLabelText('Recipe Title'), {
      target: { value: 'Lemongrass Coconut Curry' },
    });
    fireEvent.change(screen.getByLabelText('Cuisine'), { target: { value: 'Northern Thai' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'Dinner' } });
    fireEvent.change(screen.getByLabelText('Servings'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText('Prep Time'), { target: { value: '20 mins' } });
    fireEvent.change(screen.getByLabelText('Cook Time'), { target: { value: '30 mins' } });
    fireEvent.change(screen.getByLabelText('Difficulty'), { target: { value: 'Hard' } });
    fireEvent.change(screen.getByLabelText(/Image URL or Vault asset reference/i), {
      target: { value: 'https://example.com/new-curry.jpg' },
    });

    expect(screen.getByRole('heading', { level: 2, name: 'Lemongrass Coconut Curry' })).toBeTruthy();
    expect(screen.getByRole('img', { name: /Lemongrass Coconut Curry recipe photograph/i }).getAttribute('src')).toBe(
      'https://example.com/new-curry.jpg',
    );
    expect(screen.getByText('20 mins')).toBeTruthy();
    expect(screen.getByText('30 mins')).toBeTruthy();
    expect(screen.getByText('6 servings')).toBeTruthy();
    expect(document.querySelector('.kc-rg-recipe-kicker')?.textContent).toContain('Northern Thai');
    expect(document.querySelector('.kc-rg-recipe-kicker')?.textContent).toContain('Dinner');
    expect(document.querySelector('.kc-rg-recipe-kicker')?.textContent).toContain('Hard');

    fireEvent.click(screen.getByRole('tab', { name: /Obsidian Markdown \(\.md\)/i }));
    const markdown = screen.getByTestId('rg-markdown-preview').textContent || '';
    expect(markdown).toContain('title: Lemongrass Coconut Curry');
    expect(markdown).toContain('cuisine: Northern Thai');
    expect(markdown).toContain('category: Dinner');
    expect(markdown).toContain('difficulty: Hard');
    expect(markdown).toContain('prep_time: 20 mins');
    expect(markdown).toContain('cook_time: 30 mins');
    expect(markdown).toContain('servings: 6');
    expect(markdown).toContain('image: https://example.com/new-curry.jpg');
    expect(markdown).not.toContain('https://example.com/curry.jpg');

    // Keyboard arrow navigation between preview tabs.
    fireEvent.keyDown(screen.getByRole('tab', { name: /Obsidian Markdown \(\.md\)/i }), { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: /Visual Recipe Note/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('heading', { level: 2, name: 'Lemongrass Coconut Curry' })).toBeTruthy();
  });

  it('presents a truthful no-photo state and keeps the optional asset checkbox hidden for missing imagery', async () => {
    const network = makeNetwork(async () =>
      ok(fixtureRecipe({ title: 'Herb Garden Soup', image: '', source: 'Pasted Kitchen Notes', sourceUrl: undefined })),
    );
    render(<RecipeGrabberWorkspace {...baseRenderProps({ network })} />);
    await importUrl('https://example.com/soup');

    expect(screen.getByText('No photograph was included')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect((screen.getByLabelText(/Image URL or Vault asset reference/i) as HTMLInputElement).value).toBe('');
    expect(screen.queryByLabelText(/Download & store image/i)).toBeNull();
    expect(screen.getByText('Pasted Kitchen Notes')).toBeTruthy();
  });

  it('hides the source link when imported attribution is not a safe http(s) URL', async () => {
    const network = makeNetwork(async () =>
      ok(fixtureRecipe({ source: 'Local Notes', sourceUrl: 'javascript:alert(1)', image: '' })),
    );
    render(<RecipeGrabberWorkspace {...baseRenderProps({ network })} />);
    await importUrl('https://example.com/safe');
    expect(screen.getByText('Local Notes')).toBeTruthy();
    // The safe original page URL remains the source link, never the unsafe attribution value.
    const sourceLink = screen.getByRole('link', { name: /View original source/i });
    expect(sourceLink.getAttribute('href')).toBe('https://example.com/safe');
  });
});

describe('UI-01 — Explicit save, editor handoff and async race guards', () => {
  it('saves exactly once under duplicate clicks, preserves metadata and uses the session-bound asset runner', async () => {
    const { asset, writes } = makeAsset();
    const runner = makeRunner(asset);
    const saveDeferred = deferred<void>();
    const onSaveRecipe = vi.fn((_recipe: ObsidianRecipe) => saveDeferred.promise);
    const onOpenInEditor = vi.fn();
    const onClose = vi.fn();
    const network = makeNetwork(async () => ok());
    render(
      <RecipeGrabberWorkspace
        {...baseRenderProps({ network, onSaveRecipe, onOpenInEditor, onClose, runSessionAsset: runner })}
      />,
    );
    await importUrl();

    const saveButton = screen.getByRole('button', { name: /Save Note to Vault/i });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    fireEvent.click(screen.getByRole('button', { name: /Open in Editor/i }));
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(onOpenInEditor).not.toHaveBeenCalled();
    expect(writes).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Saving note/i })).toHaveProperty('disabled', true);

    const saved = onSaveRecipe.mock.calls[0][0] as ObsidianRecipe;
    expect(saved.title).toBe('Coconut Curry Noodles');
    expect(saved.description).toBe('Silky coconut broth with lemongrass, lime and herbs.');
    expect(saved.rating).toBe(4);
    expect(saved.ratingSource).toBe('imported');
    expect(saved.image).toBe(writes[0].path);
    expect(saved.source).toBe('Saffron & Lime Test Kitchen');

    saveDeferred.resolve();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSaveRecipe).toHaveBeenCalledTimes(1);
  });

  it('opens the canonical imported draft in the editor and closes the workspace once', async () => {
    const { asset, writes } = makeAsset();
    const runner = makeRunner(asset);
    const onOpenInEditor = vi.fn();
    const onClose = vi.fn();
    const network = makeNetwork(async () => ok());
    render(
      <RecipeGrabberWorkspace
        {...baseRenderProps({ network, onOpenInEditor, onClose, runSessionAsset: runner })}
      />,
    );
    await importUrl();
    fireEvent.change(screen.getByLabelText('Recipe Title'), { target: { value: 'Editor Draft Curry' } });
    fireEvent.click(screen.getByRole('button', { name: /Open in Editor/i }));

    await waitFor(() => expect(onOpenInEditor).toHaveBeenCalledTimes(1));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
    const draft = onOpenInEditor.mock.calls[0][0] as ObsidianRecipe;
    expect(draft.title).toBe('Editor Draft Curry');
    expect(draft.image).toBe(writes[0].path);
    expect(draft.ingredients).toHaveLength(3);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens the editor without requiring an asset write when downloaded storage is unchecked', async () => {
    const runner = makeRunner();
    const onOpenInEditor = vi.fn();
    const onClose = vi.fn();
    const network = makeNetwork(async () => ok());
    render(
      <RecipeGrabberWorkspace
        {...baseRenderProps({ network, onOpenInEditor, onClose, runSessionAsset: runner })}
      />,
    );
    await importUrl();
    fireEvent.click(screen.getByLabelText(/Download & store image/i));
    fireEvent.click(screen.getByRole('button', { name: /Open in Editor/i }));
    await waitFor(() => expect(onOpenInEditor).toHaveBeenCalledTimes(1));
    expect(runner).not.toHaveBeenCalled();
    expect((onOpenInEditor.mock.calls[0][0] as ObsidianRecipe).image).toBe(
      'https://example.com/curry.jpg',
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('saves an unchecked remote image reference without requiring a Vault asset write', async () => {
    const runner = makeRunner();
    const onSaveRecipe = vi.fn(async (_recipe: ObsidianRecipe) => {});
    const onClose = vi.fn();
    const network = makeNetwork(async () => ok());
    render(
      <RecipeGrabberWorkspace
        {...baseRenderProps({ network, onSaveRecipe, onClose, runSessionAsset: runner })}
      />,
    );
    await importUrl();
    fireEvent.click(screen.getByLabelText(/Download & store image/i));
    fireEvent.click(screen.getByRole('button', { name: /Save Note to Vault/i }));
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1));
    expect(runner).not.toHaveBeenCalled();
    const saved = onSaveRecipe.mock.calls[0][0] as ObsidianRecipe;
    expect(saved.image).toBe('https://example.com/curry.jpg');
    expect(saved.rating).toBe(4);
    expect(saved.description).toContain('Silky coconut broth');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('does not call close after a save settles when the workspace was already left', async () => {
    const { asset } = makeAsset();
    const runner = makeRunner(asset);
    const saveDeferred = deferred<void>();
    const onSaveRecipe = vi.fn(() => saveDeferred.promise);
    const onClose = vi.fn();
    const network = makeNetwork(async () => ok());
    const { unmount } = render(
      <RecipeGrabberWorkspace
        {...baseRenderProps({ network, onSaveRecipe, onClose, runSessionAsset: runner })}
      />,
    );
    await importUrl();
    fireEvent.click(screen.getByRole('button', { name: /Save Note to Vault/i }));
    await waitFor(() => expect(onSaveRecipe).toHaveBeenCalledTimes(1));
    unmount();
    saveDeferred.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('keeps the review open and surfaces a save validation failure', async () => {
    const { asset } = makeAsset();
    const runner = makeRunner(asset);
    const onSaveRecipe = vi.fn(async () => {});
    const onClose = vi.fn();
    const network = makeNetwork(async () => ok());
    render(
      <RecipeGrabberWorkspace
        {...baseRenderProps({ network, onSaveRecipe, onClose, runSessionAsset: runner })}
      />,
    );
    await importUrl();
    fireEvent.change(screen.getByLabelText(/Image URL or Vault asset reference/i), {
      target: { value: 'Assets/missing-photo.png' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save Note to Vault/i }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/not present in the active Vault/i);
    expect(onSaveRecipe).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
