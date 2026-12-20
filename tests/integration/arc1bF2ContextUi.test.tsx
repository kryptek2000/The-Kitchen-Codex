// @vitest-environment jsdom
/**
 * ARC-1B-F2 reproduction fixtures D-E.
 *
 * D: late first Vault tool use must not rebind to a transitioned lifecycle.
 * E: a successful older Create Save must not discard newer enabled form edits.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ShisoModal } from '../../src/components/ShisoModal';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { ShisoVaultCapability, ShisoVaultSearchResult } from '../../src/application/shisoVaultCapabilities';
import { loadShisoConversation } from '../../src/application/shisoConversationPersistence';
import type { ObsidianRecipe } from '../../src/types';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

const roots: string[] = [];
afterEach(async () => {
  cleanup();
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function memorySettings(): SettingsAdapter {
  const values = new Map<string, unknown>();
  return {
    get: async <T,>(key: string) => values.get(key) as T | undefined,
    set: async <T,>(key: string, value: T) => { values.set(key, value); },
    remove: async (key: string) => { values.delete(key); },
  };
}

function reply(text: string) {
  return {
    status: 200,
    ok: true,
    data: { ok: true, kind: 'reply', text, proposals: [], model_invocations_used: 1, tool_calls_used: 0 },
  };
}

function generic(path: string) {
  return {
    status: 200,
    ok: true,
    data: path === '/api/providers'
      ? { providers: [] }
      : { ok: true, access: 'entitled', available: true },
  };
}

function OpenGlobal() {
  const shiso = useShiso();
  const open = shiso.open;
  useEffect(() => { open('global'); }, [open]);
  return null;
}

function OpenCreate() {
  const shiso = useShiso();
  const open = shiso.open;
  useEffect(() => { open('create'); }, [open]);
  return null;
}

describe('ARC-1B-F2 context reproduction', () => {
  it.each([
    ['after the replacement Vault commits', 'vault-b:transition:0'],
    ['while the replacement Vault transition is pending', 'vault-b:transition:1'],
  ])('D: a late first Vault tool does not read the Vault %s', async (_label, transitionedLifecycle) => {
    const lifecycle = { current: 'vault-a:transition:0' };
    const search = vi.fn((request: { query: string; field?: 'all' | 'title' | 'ingredient' | 'category' | 'metadata'; limit?: number }): ShisoVaultSearchResult => ({
      query: request.query,
      field: request.field ?? 'all',
      results: [{
        id: 'a-recipe',
        title: 'Vault A Recipe',
        category: 'Dinner',
        cuisine: '',
        tags: [],
        servings: 2,
        difficulty: 'Easy',
        matched_fields: ['title'],
          ingredient_preview: [],
      }],
      total_matches: 1,
      truncated: false,
    }));
    const capability: ShisoVaultCapability = {
      getStatus: () => ({
        vault_id: lifecycle.current.startsWith('vault-a') ? 'vault-a' : 'vault-b',
        source: 'personal',
        recipe_count: 1,
        note_count: 0,
        connected: true,
        lifecycle_id: lifecycle.current,
      }),
      searchRecipes: search,
      getRecipe: () => null,
      selectRecipe: () => null,
      getSelectedRecipe: () => null,
    };
    const held = deferred<unknown>();
    const heldStarted = deferred<void>();
    const settings = memorySettings();
    let phase = 0;
    const network = {
      post: async (path: string) => {
        if (path !== '/api/shiso/turn') return generic(path);
        if (phase === 0) {
          phase = 1;
          heldStarted.resolve();
          return held.promise;
        }
        if (phase === 1) {
          phase = 2;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'search_vault_recipes',
              args: { tool: 'search_vault_recipes', query: 'Vault A Recipe', field: 'title', limit: 10 },
              model_invocations_used: 1,
              tool_calls_used: 1,
            },
          };
        }
        return reply('stale vault answer');
      },
      get: async (path: string) => generic(path),
      request: async (request: { path: string }) => generic(request.path),
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <OpenGlobal />
        <ShisoModal
          isOpen
          onClose={() => {}}
          network={network}
          settings={settings}
          recipe={null}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
          vaultCapabilities={capability}
        />
      </ShisoEntryProvider>,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Find the recipe in my Vault.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await heldStarted.promise;

    lifecycle.current = transitionedLifecycle;
    held.resolve({
      status: 200,
      ok: true,
      data: {
        ok: true,
        kind: 'tool_request',
        tool: 'search_vault_recipes',
        args: { tool: 'search_vault_recipes', query: 'Vault A Recipe', field: 'title', limit: 10 },
        model_invocations_used: 1,
        tool_calls_used: 1,
      },
    });

    await screen.findByText(/live Vault changed/i, {}, { timeout: 10000 });
    expect(search).not.toHaveBeenCalled();
    expect(screen.queryByText('stale vault answer')).toBeNull();
    expect(screen.queryByText('Vault A Recipe')).toBeNull();
    const persisted = await loadShisoConversation(settings, 'global');
    expect(persisted?.entries.some((entry) => entry.text.includes('stale vault answer')) ?? false).toBe(false);
  }, 30000);

  it('E: older Save preserves all newer fields and the follow-up explicitly creates a separate recipe', async () => {
    const saveStarted = deferred<void>();
    const saveGate = deferred<ObsidianRecipe | void>();
    const savedDrafts: Array<{
      title: string;
      description?: string;
      servings?: number;
      ingredients: string[];
      steps: string[];
    }> = [];
    const root = await mkdtemp(join('/tmp/opencode', 'arc1b-f3-create-'));
    roots.push(root);
    const network = {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          return {
            status: 200,
            ok: true,
            data: {
              draft: {
                title: 'Original Title',
                description: 'Original description',
                servings: 2,
                ingredients: [{ name: 'water', amount: 1, unit: 'cup' }],
                steps: [{ text: 'Stir.' }],
              },
              provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' },
            },
          };
        }
        return generic(path);
      },
      get: async (path: string) => generic(path),
      request: async (request: { path: string }) => generic(request.path),
    } as unknown as NetworkAdapter;

    const recipeFor = (draft: {
      title: string;
      description?: string;
      servings?: number;
      ingredients: Array<{ amount?: number; unit?: string; name: string }>;
      steps: Array<{ text: string }>;
    }, filePath: string): ObsidianRecipe => ({
      id: `saved-${draft.title}`,
      fileName: filePath.split('/').pop()!,
      filePath,
      rawMarkdown: '',
      title: draft.title,
      tags: [],
      category: '',
      cuisine: '',
      servings: draft.servings,
      description: draft.description,
      ingredients: draft.ingredients.map((ingredient) => ({
        name: ingredient.name,
        amount: ingredient.amount,
        unit: ingredient.unit,
        original: [ingredient.amount, ingredient.unit, ingredient.name].filter(Boolean).join(' '),
      })),
      instructions: draft.steps.map((step, index) => ({ stepNumber: index + 1, text: step.text })),
      callouts: [],
      wikilinks: [],
      dataviewFields: {},
    } as ObsidianRecipe);

    render(
      <ShisoEntryProvider>
        <OpenCreate />
        <ShisoModal
          isOpen
          onClose={() => {}}
          network={network}
          settings={memorySettings()}
          recipe={null}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
          onSaveCreatedDraft={async (draft) => {
            const filePath = join(root, `${draft.title}.md`);
            const markdown = [
              '---', `title: "${draft.title}"`, `servings: ${draft.servings ?? ''}`, '---', '',
              draft.description ?? '', '',
              ...draft.ingredients.map((ingredient) => `- ${[ingredient.amount, ingredient.unit, ingredient.name].filter(Boolean).join(' ')}`),
              '',
              ...draft.steps.map((step) => `1. ${step.text}`),
              '',
            ].join('\n');
            await writeFile(filePath, markdown, 'utf8');
            savedDrafts.push({
              title: draft.title,
              description: draft.description,
              servings: draft.servings,
              ingredients: draft.ingredients.map((ingredient) => ingredient.name),
              steps: draft.steps.map((step) => step.text),
            });
            if (savedDrafts.length === 1) {
              saveStarted.resolve();
              return saveGate.promise;
            }
            return recipeFor(draft, filePath);
          }}
        />
      </ShisoEntryProvider>,
    );

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Create a recipe for Original Title.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByTestId('shiso-created-recipe-draft')).toBeTruthy();

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await saveStarted.promise;
    fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
    await screen.findByTestId('shiso-recipe-editor');

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Newer Title' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Newer description' } });
    fireEvent.change(screen.getByLabelText('Servings'), { target: { value: '6' } });
    fireEvent.change(screen.getByLabelText(/Ingredients · one per line/), {
      target: { value: '2 cups water\n1 tsp salt' },
    });
    fireEvent.change(screen.getByLabelText(/Instructions · one step per line/), {
      target: { value: 'Boil the water.\nSeason and serve.' },
    });

    saveGate.resolve(recipeFor({
      title: 'Original Title',
      description: 'Original description',
      servings: 2,
      ingredients: [{ name: 'water', amount: 1, unit: 'cup' }],
      steps: [{ text: 'Stir.' }],
    }, join(root, 'Original Title.md')));

    await waitFor(() => expect(screen.getByDisplayValue('Newer Title')).toBeTruthy());
    expect(screen.getByDisplayValue('Newer description')).toBeTruthy();
    expect(screen.getByDisplayValue('6')).toBeTruthy();
    expect((screen.getByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value).toContain('2 cups water');
    expect((screen.getByLabelText(/Instructions · one step per line/) as HTMLTextAreaElement).value).toContain('Boil the water.');
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    expect(savedDrafts).toHaveLength(1);
    expect(savedDrafts[0]).toMatchObject({ title: 'Original Title', servings: 2 });
    expect(await readdir(root)).toEqual(['Original Title.md']);
    const originalBytes = await readFile(join(root, 'Original Title.md'), 'utf8');
    expect(originalBytes).toContain('Original Title');
    expect(originalBytes).toContain('Original description');
    expect(originalBytes).toContain('servings: 2');
    expect(originalBytes).not.toContain('Newer Title');
    expect(originalBytes).not.toContain('Newer description');

    expect(screen.getByTestId('shiso-created-save').textContent).toContain('Save as New Recipe');
    expect(document.body.textContent).toContain('Saving this draft will create a separate recipe.');
    expect(document.body.textContent).toContain('open it from your Recipe Vault and use Edit.');

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(savedDrafts).toHaveLength(2));
    expect(savedDrafts[1]).toMatchObject({
      title: 'Newer Title',
      description: 'Newer description',
      servings: 6,
      ingredients: ['water', 'salt'],
      steps: ['Boil the water.', 'Season and serve.'],
    });
    const newerBytes = await readFile(join(root, 'Newer Title.md'), 'utf8');
    expect(newerBytes).toContain('Newer Title');
    expect(newerBytes).toContain('Newer description');
    expect(newerBytes).toContain('servings: 6');
    expect(await readFile(join(root, 'Original Title.md'), 'utf8')).toBe(originalBytes);
  }, 30000);

  it('D: a pure Chat turn remains valid across a Vault lifecycle change', async () => {
    const lifecycle = { current: 'vault-a:transition:0' };
    const search = vi.fn();
    const capability: ShisoVaultCapability = {
      getStatus: () => ({
        vault_id: 'vault-a',
        source: 'personal',
        recipe_count: 0,
        note_count: 0,
        connected: true,
        lifecycle_id: lifecycle.current,
      }),
      searchRecipes: search as never,
      getRecipe: () => null,
      selectRecipe: () => null,
      getSelectedRecipe: () => null,
    };
    const held = deferred<unknown>();
    const heldStarted = deferred<void>();
    let phase = 0;
    const network = {
      post: async (path: string) => {
        if (path !== '/api/shiso/turn') return generic(path);
        if (phase === 0) {
          phase = 1;
          heldStarted.resolve();
          return held.promise;
        }
        return reply('pure chat answer');
      },
      get: async (path: string) => generic(path),
      request: async (request: { path: string }) => generic(request.path),
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <OpenGlobal />
        <ShisoModal
          isOpen
          onClose={() => {}}
          network={network}
          settings={memorySettings()}
          recipe={null}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
          vaultCapabilities={capability}
        />
      </ShisoEntryProvider>,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Tell me a cooking tip.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await heldStarted.promise;
    lifecycle.current = 'vault-b:transition:0';
    held.resolve({
      status: 200,
      ok: true,
      data: {
        ok: true,
        kind: 'reply',
        text: 'pure chat answer',
        proposals: [],
        model_invocations_used: 1,
        tool_calls_used: 0,
      },
    });
    expect(await screen.findByText('pure chat answer', {}, { timeout: 10000 })).toBeTruthy();
    expect(screen.queryByText(/live Vault changed/i)).toBeNull();
    expect(search).not.toHaveBeenCalled();
  }, 30000);
});
