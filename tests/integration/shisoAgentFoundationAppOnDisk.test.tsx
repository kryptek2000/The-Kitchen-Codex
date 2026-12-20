// @vitest-environment jsdom
/**
 * F3 final closure: the real App, real SHISO conversation engine, the browser
 * Vault adapter, and a disposable on-disk Vault. No local save boolean stands
 * in for the production authorization path.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

import App from '../../src/App';
import { ShisoEntryProvider, useShiso, type ShisoEntryPoints } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { createBrowserAssetAdapter, createBrowserVaultAdapter } from '../../src/platform/browser';
import { loadVaultContent } from '../../src/application/vaultContent';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4';
import type { RuntimeBundleResult } from '../../src/core/nutritionV2/runtime';
import { USDA_ATTRIBUTION } from '../../src/core/nutritionV2/usda/types';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import { loadShisoConversation, resetShisoConversationPersistenceForTests } from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { assessRecipeImageHealth } from '../../src/core/recipeImage';
import { SHISO_KITCHEN_AUTHORITY_SETTING } from '../../src/core/shiso/kitchenAuthority';
import { SHISO_LIMITS } from '../../src/core/shiso/protocol';

const nutritionRecipeMarkdown = `---
title: "Nutrition Fixture"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Nutrition Fixture
## Ingredients
- 57 g unsalted butter
- 5 g salt
## Instructions
1. Mix and cook.
`;

const settingsValues = new Map<string, unknown>();
const settings: SettingsAdapter = {
  get: async <T = unknown>(key: string) => settingsValues.get(key) as T | undefined,
  set: async <T = unknown>(key: string, value: T) => { settingsValues.set(key, value); },
  remove: async (key: string) => { settingsValues.delete(key); },
};

class DiskFileHandle {
  readonly kind = 'file' as const;
  constructor(readonly name: string, private readonly path: string) {}

  async getFile() {
    return {
      text: async () => readFile(this.path, 'utf8'),
      arrayBuffer: async () => (await readFile(this.path)).buffer,
    };
  }

  async createWritable() {
    let pending = '';
    return {
      write: async (data: string | Uint8Array) => {
        pending = typeof data === 'string' ? data : new TextDecoder().decode(data);
      },
      close: async () => {
        if ([...failWriteSuffixes].some((suffix) => this.path.endsWith(suffix))) {
          throw new Error('forced write failure');
        }
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path, pending, 'utf8');
      },
      abort: async () => {},
    };
  }
}

class DiskDirectoryHandle {
  readonly kind = 'directory' as const;
  constructor(readonly name: string, private readonly path: string) {}

  async *values(): AsyncGenerator<DiskDirectoryHandle | DiskFileHandle> {
    for (const entry of await readdir(this.path, { withFileTypes: true })) {
      const child = join(this.path, entry.name);
      yield entry.isDirectory()
        ? new DiskDirectoryHandle(entry.name, child)
        : new DiskFileHandle(entry.name, child);
    }
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.path, name);
    try {
      const entries = await readdir(this.path, { withFileTypes: true });
      if (entries.some((entry) => entry.name === name && entry.isDirectory())) {
        throw new Error(`Expected file: ${name}`);
      }
      if (!entries.some((entry) => entry.name === name) && !options?.create) {
        const error = new Error(`Missing file: ${name}`);
        Object.defineProperty(error, 'name', { value: 'NotFoundError' });
        throw error;
      }
      if (options?.create) await writeFile(child, '', { flag: 'a' });
      return new DiskFileHandle(name, child);
    } catch (error) {
      if ((error as { name?: string }).name === 'NotFoundError') throw error;
      throw error;
    }
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.path, name);
    try {
      const existing = await stat(child);
      if (!existing.isDirectory()) throw new Error(`Expected directory: ${name}`);
      return new DiskDirectoryHandle(name, child);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT' || !options?.create) throw error;
      await mkdir(child, { recursive: true });
      return new DiskDirectoryHandle(name, child);
    }
  }

  async removeEntry(name: string) {
    await rm(join(this.path, name), { recursive: true, force: false });
  }

  async queryPermission() {
    return 'granted';
  }

  async requestPermission() {
    return 'granted';
  }
}

function scriptedNetwork(script: readonly unknown[], otherResponses: Readonly<Record<string, unknown>>): NetworkAdapter {
  let index = 0;
  const response = async (path: string) => {
    if (path === '/api/shiso/turn') {
      const data = script[Math.min(index, script.length - 1)];
      index += 1;
      return { status: 200, ok: true, data };
    }
    return { status: 200, ok: true, data: otherResponses[path] ?? { ok: true, access: 'entitled', available: true } };
  };
  return {
    post: response as NetworkAdapter['post'],
    get: response as NetworkAdapter['get'],
    request: async (request) => response(request.path) as never,
  };
}


function capturingNetwork(
  script: readonly unknown[],
  otherResponses: Readonly<Record<string, unknown>>,
): { readonly network: NetworkAdapter; readonly turns: Array<Record<string, unknown>> } {
  let index = 0;
  const turns: Array<Record<string, unknown>> = [];
  const response = async (path: string, body?: unknown) => {
    if (path === '/api/shiso/turn') {
      turns.push((body ?? {}) as Record<string, unknown>);
      const data = script[Math.min(index, script.length - 1)];
      index += 1;
      return { status: 200, ok: true, data };
    }
    return { status: 200, ok: true, data: otherResponses[path] ?? { ok: true, access: 'entitled', available: true } };
  };
  return {
    network: {
      post: response as NetworkAdapter['post'],
      get: response as NetworkAdapter['get'],
      request: async (request) => response(request.path, request.body) as never,
    },
    turns,
  };
}

function namedGlobalSelectionNetwork(): {
  readonly network: NetworkAdapter;
  readonly turns: Array<Record<string, unknown>>;
} {
  const turns: Array<Record<string, unknown>> = [];
  let step = 0;
  let selectedRecipeId = '';
  const respond = async (path: string, body?: unknown) => {
    if (path !== '/api/shiso/turn') {
      return {
        status: 200,
        ok: true,
        data: path === '/api/nutrition/product-access'
          ? { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' }
          : path === '/api/providers'
            ? { providers: [] }
            : { ok: true, access: 'entitled', available: true },
      };
    }
    const request = (body ?? {}) as Record<string, unknown>;
    turns.push(request);
    const observation = request['observation'] as Record<string, unknown> | undefined;
    if (step === 0) {
      step += 1;
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          kind: 'tool_request',
          tool: 'search_vault_recipes',
          args: { tool: 'search_vault_recipes', query: 'Braised', field: 'title', limit: 10 },
          model_invocations_used: 1,
          tool_calls_used: 1,
        },
      };
    }
    if (step === 1) {
      const results = ((observation?.['data'] as Record<string, unknown> | undefined)?.['results'] ?? []) as Array<Record<string, unknown>>;
      const selected = results.find((entry) => entry['title'] === 'Braised Beef Short Ribs');
      selectedRecipeId = typeof selected?.['id'] === 'string' ? selected['id'] : '';
      if (selectedRecipeId.length === 0) throw new Error('the selected recipe was not found in the search observation');
      step += 1;
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          kind: 'tool_request',
          tool: 'select_vault_recipe',
          args: { tool: 'select_vault_recipe', recipe_id: selectedRecipeId },
          model_invocations_used: 2,
          tool_calls_used: 2,
        },
      };
    }
    if (step === 2) {
      expect(observation?.['tool']).toBe('select_vault_recipe');
      expect(observation?.['ok']).toBe(true);
      expect(String(observation?.['summary'] ?? '')).toContain('Braised Beef Short Ribs');
      step += 1;
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          kind: 'tool_request',
          tool: 'get_vault_recipe',
          args: { tool: 'get_vault_recipe', recipe_id: selectedRecipeId },
          model_invocations_used: 3,
          tool_calls_used: 3,
        },
      };
    }
    if (step === 3) {
      expect(observation?.['tool']).toBe('get_vault_recipe');
      const ingredients = ((observation?.['data'] as Record<string, unknown> | undefined)?.['ingredients'] ?? []) as Array<Record<string, unknown>>;
      const oil = ingredients.find((entry) => String(entry['text'] ?? '').includes('olive oil'));
      const lineRef = typeof oil?.['line_ref'] === 'string' ? oil['line_ref'] : '';
      if (lineRef.length === 0) throw new Error('the olive oil ingredient was not present in the selected recipe observation');
      step += 1;
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          kind: 'tool_request',
          tool: 'apply_ingredient_edits',
          args: {
            tool: 'apply_ingredient_edits',
            edits: [{ line_ref: lineRef, new_amount: 3 }],
          },
          model_invocations_used: 4,
          tool_calls_used: 4,
        },
      };
    }
    expect(observation?.['tool']).toBe('apply_ingredient_edits');
    expect(observation?.['ok']).toBe(true);
    expect((observation?.['data'] as Record<string, unknown> | undefined)?.['applied_count']).toBe(1);
    step += 1;
    return {
      status: 200,
      ok: true,
      data: {
        ok: true,
        kind: 'reply',
        text: 'The selected recipe’s unsaved working copy now uses 3 tbsp olive oil. Nothing was saved to the Vault.',
        proposals: [],
        model_invocations_used: 5,
        tool_calls_used: 4,
      },
    };
  };
  return {
    network: {
      post: respond as NetworkAdapter['post'],
      get: respond as NetworkAdapter['get'],
      request: async (request) => respond(request.path, request.body) as never,
    },
    turns,
  };
}

function OpenGlobal() {
  const { open } = useShiso();
  useEffect(() => open('global'), [open]);
  return null;
}

function CaptureShiso({ onReady }: { readonly onReady: (value: ShisoEntryPoints) => void }) {
  const shiso = useShiso();
  useEffect(() => onReady(shiso), [onReady, shiso]);
  return null;
}

const roots: string[] = [];
const failWriteSuffixes = new Set<string>();

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

/**
 * ACI-06: a proposed kitchen task now uses the in-app contextual approval card
 * instead of a generic browser confirm. The task card renders after the
 * proposal observation and before the final reply.
 */
async function approvePendingKitchenTask(): Promise<void> {
  const approve = await screen.findByTestId('shiso-kitchen-approval-approve', {}, { timeout: 20000 });
  fireEvent.click(approve);
}

describe('SHISO agent foundation real App save closure', () => {
  beforeEach(() => {
    // The coordinated authority intentionally lives for the backing store's
    // lifetime. This harness clears its module-level SettingsAdapter between
    // cases, so the in-memory conversation scope must be cleared with it.
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    settingsValues.clear();
    failWriteSuffixes.clear();
    delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
    while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
  });

  it('runs conversation → USDA → Apply → explicit Save → on-disk reload through the real App', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-shiso-agent-app-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Nutrition Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, nutritionRecipeMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable SHISO Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const initial = await loadVaultContent(createBrowserVaultAdapter(root));
    const recipeId = initial.recipes[0]?.id;
    if (recipeId === undefined) throw new Error('fixture recipe was not scanned');

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 7002, dataType: 'foundation', description: 'Salt, table' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'Nutrition Fixture', field: 'title', limit: 20 } },
      { ok: true, kind: 'tool_request', tool: 'select_vault_recipe', args: { tool: 'select_vault_recipe', recipe_id: recipeId } },
      { ok: true, kind: 'tool_request', tool: 'load_usda_catalog', args: { tool: 'load_usda_catalog' } },
      { ok: true, kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' } },
      { ok: true, kind: 'reply', text: 'The authenticated nutrition review is ready.', proposals: [] },
      { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' } },
      { ok: true, kind: 'reply', text: 'Nutrition was applied to the unsaved working recipe.', proposals: [] },
      { ok: true, kind: 'tool_request', tool: 'save_working_recipe', args: { tool: 'save_working_recipe' } },
      { ok: true, kind: 'reply', text: 'The authorized nutrition correction was saved to the Vault.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [{ enabled: true, configured: true, available: true, capabilities: { structuredOutput: true } }] },
    });

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable SHISO Vault"/, {}, { timeout: 15000 });
    expect(screen.getByText('Nutrition Fixture')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string, reply: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      // This turn executes four authenticated tools before the provider reply.
      // The default one-second Testing Library window is not a completion
      // signal for that real work under parallel shard load.
      await screen.findByText(reply, {}, { timeout: 15000 });
    };

    await send('Analyze the complete nutrition for this recipe.', 'The authenticated nutrition review is ready.');
    await send('Apply the validated nutrition review.', 'Nutrition was applied to the unsaved working recipe.');
    fireEvent.change(composer, { target: { value: 'Save my changes.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/Saved "Nutrition Fixture"|The authorized nutrition correction was saved to the Vault/), { timeout: 20000 });
    expect(loader).toHaveBeenCalledTimes(1);

    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const saved = persisted.recipes.find((recipe) => recipe.title === 'Nutrition Fixture');
    expect(saved?.codexNutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
    expect((saved?.codexNutrition as { readonly ingredients?: readonly unknown[] } | undefined)?.ingredients).toHaveLength(2);
  }, 90000);

  it('persists standing-authority nutrition through the real App, honors do-not-save, and restores the prior value', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-shiso-authority-app-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Nutrition Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, nutritionRecipeMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable SHISO Authority Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 7002, dataType: 'foundation', description: 'Salt, table' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([
      { ok: true, kind: 'reply', text: 'No provider step was required.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable SHISO Authority Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nutrition Fixture' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    const authorityToggle = await screen.findByTestId('shiso-nutrition-authority-toggle') as HTMLInputElement;
    expect(authorityToggle.checked).toBe(false);
    fireEvent.click(authorityToggle);
    await waitFor(() => expect(authorityToggle.checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Fix the missing ingredients in this nutrition review.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Standing nutrition authority applied the reviewed result'));

    let persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((recipe) => recipe.title === 'Nutrition Fixture')?.codexNutrition)
      .toMatchObject({ status: 'complete', sources: ['usda_fdc'] });

    fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
    const restore = await screen.findByRole('button', { name: 'Restore previous nutrition' });
    fireEvent.click(restore);
    await screen.findByText(/Restored the previous nutrition values/);
    persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((recipe) => recipe.title === 'Nutrition Fixture')?.codexNutrition).toBeUndefined();

    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const noSaveComposer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const beforeNoSave = await readFile(recipePath, 'utf8');
    fireEvent.change(noSaveComposer, { target: { value: 'Complete the nutrition, but do not save.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Nothing was applied or saved'));
    expect(await readFile(recipePath, 'utf8')).toBe(beforeNoSave);
  }, 120000);

  it('persists an immediate authenticated Honey selection through the real App without a timing delay', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-shiso-execution-app-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Honey Selection Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Honey Selection Fixture"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 4', '---', '# Honey Selection Fixture',
      '## Ingredients', '- 1/4 cup honey (or brown sugar)', '## Instructions', '1. Stir.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable SHISO Execution Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([{
      fdcId: 169640,
      dataType: 'sr_legacy',
      description: 'Honey',
      portions: [{ amount: 1, measure: 'cup', gram_weight: 339, sequence: 1 }],
    }]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([
      { ok: true, kind: 'reply', text: 'Disposable test transport.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    let current: ShisoEntryPoints | null = null;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
        <CaptureShiso onReady={(value) => { current = value; }} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable SHISO Execution Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Honey Selection Fixture' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(current?.canApplyNutritionSourceSelection).toBe(true);
      expect(current?.canApplyNutritionReview).toBe(true);
      expect(current?.snapshot?.reviewRows.length).toBe(1);
    });

    const recipe = (await loadVaultContent(createBrowserVaultAdapter(root))).recipes.find((entry) => entry.title === 'Honey Selection Fixture');
    if (!recipe) throw new Error('disposable recipe was not loaded');
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('recipe adaptation failed');
    const lineRef = adaptation.recipe.adapted[0]!.line_ref;
    const portions = created.session.reviewPortions(169640);
    if (!portions.ok) throw new Error('Honey portions missing');
    const honeyCup = portions.review.candidates.find((candidate) => candidate.gram_weight === 339 && /cup/i.test(candidate.display_label));
    if (!honeyCup) throw new Error('Authenticated Honey cup portion missing');

    let selected!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionSourceSelection']>>;
    let applied!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionReview']>>;
    let saved!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      selected = await current!.applyNutritionSourceSelection({ lineRef, fdcId: 169640, portionIndex: honeyCup.index });
      applied = await current!.applyNutritionReview();
      saved = await current!.saveWorkingRecipe({ via: 'ui' });
    });
    expect(selected.ok).toBe(true);
    expect(selected).toMatchObject({ fdc_id: 169640, resolved_grams: 84.75 });
    expect(applied).toMatchObject({ ok: true, applied: true });
    expect(saved).toMatchObject({ ok: true, saved: true });

    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const nutrition = persisted.recipes.find((entry) => entry.title === 'Honey Selection Fixture')?.codexNutrition;
    expect(nutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
    const serialized = JSON.stringify(nutrition);
    expect(serialized).toContain('"source_food_id":"169640"');
    expect(serialized).toContain('"value":84.75');
  }, 120000);
  it('AUDIT Phase 1 Breakfast Burritos makes identity-first progress and asks one consolidated choice set', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-phase1-breakfast-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Breakfast Burritos Phase 1.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Breakfast Burritos Phase 1"', 'tags:', '  - food/recipes',
      'category: Breakfast', 'servings: 4', '---', '# Breakfast Burritos Phase 1',
      '## Ingredients',
      '- 2 cups chopped vegetables (such as red onion, bell pepper, mushrooms or broccoli)',
      '- 1 pound breakfast sausage or Italian sausage',
      '- 2 pinches salt',
      '- 2 teaspoons unsalted butter',
      '- 8 burrito-size tortillas',
      '- 2 cups shredded cheddar cheese (or Monterey Jack)',
      '- 8 large eggs',
      '- 1 cup milk',
      '## Instructions', '1. Cook the filling.', '2. Fill and roll the tortillas.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Phase 1 Breakfast Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 31, dataType: 'sr_legacy', description: 'Butter, without salt', portions: [{ amount: 1, measure: 'tsp', gram_weight: 4.7, sequence: 1 }] },
      { fdcId: 32, dataType: 'sr_legacy', description: 'Cheese, cheddar', portions: [{ amount: 1, measure: 'cup', gram_weight: 105, sequence: 1 }] },
      { fdcId: 33, dataType: 'sr_legacy', description: 'Tortilla, flour', portions: [{ amount: 1, measure: 'tortilla', gram_weight: 45, sequence: 1 }] },
      { fdcId: 34, dataType: 'sr_legacy', description: 'Sausage, turkey, breakfast links, mild, raw', portions: [{ amount: 1, measure: 'link', gram_weight: 28, sequence: 1 }] },
      { fdcId: 35, dataType: 'sr_legacy', description: 'Salt, table', portions: [{ amount: 1, measure: 'tsp', gram_weight: 6, sequence: 1 }] },
      { fdcId: 36, dataType: 'sr_legacy', description: 'Raw vegetable, NFS', portions: [{ amount: 1, measure: 'cup', gram_weight: 120, sequence: 1 }] },
      { fdcId: 37, dataType: 'sr_legacy', description: 'Egg, whole, raw', portions: [{ amount: 1, measure: 'egg', gram_weight: 50, sequence: 1 }] },
      { fdcId: 38, dataType: 'sr_legacy', description: 'Milk, whole', portions: [{ amount: 1, measure: 'cup', gram_weight: 244, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true, session: created.session, metadata: created.session.metadata(), attribution: USDA_ATTRIBUTION,
    }));
    const captured = capturingNetwork([
      { ok: true, kind: 'reply', text: 'No provider step was required.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Phase 1 Breakfast Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Breakfast Burritos Phase 1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, resolve the remaining nutrition for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/which did you actually use|authored amount is already stated|validated estimate|what gram weight|consolidated choice/i), { timeout: 20000 });
    expect(document.body.textContent).toMatch(/I selected .*(?:authenticated source| g\))/i);

    expect(captured.turns).toHaveLength(0);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === 'Breakfast Burritos Phase 1')?.codexNutrition).toBeUndefined();
  }, 120000);

  it('AUDIT Phase 1 reads complete paged instructions for a chef critique', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-phase1-chef-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Chef Pagination Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const steps = Array.from({ length: 25 }, (_, index) => `${index + 1}. Step ${index + 1}: ${index === 22 ? 'Final sear and rest before serving. ' + 'Detail '.repeat(120) : `Cook stage ${index + 1}.`}`).join('\n');
    const markdown = [
      '---', 'title: "Chef Pagination Fixture"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 2', '---', '# Chef Pagination Fixture',
      '## Ingredients', '- 2 cups chopped vegetables (such as red onion, bell pepper, mushrooms or broccoli)',
      '## Instructions', steps, '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Phase 1 Chef Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const bundle = buildMatchingBundle([{ fdcId: 1, dataType: 'sr_legacy', description: 'Raw vegetable, NFS', portions: [{ amount: 1, measure: 'cup', gram_weight: 120, sequence: 1 }] }]);
    const created = createAdvancedNutritionSession(bundle.manifest, bundle.records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true, session: created.session, metadata: created.session.metadata(), attribution: USDA_ATTRIBUTION,
    }));
    const captured = capturingNetwork([
      { ok: true, kind: 'tool_request', tool: 'get_current_recipe', args: { tool: 'get_current_recipe', instruction_offset: 0, instruction_limit: 20 } },
      { ok: true, kind: 'tool_request', tool: 'get_current_recipe', args: { tool: 'get_current_recipe', instruction_offset: 20, instruction_limit: 20 } },
      { ok: true, kind: 'reply', text: 'Executive critique: the final sear and rest in Step 23 is the critical finish; do not rush it.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Phase 1 Chef Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chef Pagination Fixture' }));
    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Give me an executive-chef critique of this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Step 23 is the critical finish'), { timeout: 20000 });

    const secondPageObservation = JSON.stringify(captured.turns[2]?.['observation'] ?? {});
    expect(secondPageObservation).toContain('Step 23');
    expect(secondPageObservation).toContain('Final sear and rest before serving');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === 'Chef Pagination Fixture')?.codexNutrition).toBeUndefined();
  }, 120000);

  it('AUDIT Phase 1 self-initializes, continues after a user choice, and persists the completed review without opening Advanced Nutrition', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-phase1-continuation-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Continuation Chicken Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Continuation Chicken Fixture"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 2', '---', '# Continuation Chicken Fixture',
      '## Ingredients', '- 2 cups shredded chicken breast or turkey breast',
      '## Instructions', '1. Warm and serve.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Phase 1 Continuation Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 41, dataType: 'sr_legacy', description: 'Chicken, breast, meat only, cooked, roasted', portions: [{ amount: 1, measure: 'cup', gram_weight: 140, sequence: 1 }] },
      { fdcId: 42, dataType: 'sr_legacy', description: 'Turkey, breast, meat only, cooked, roasted', portions: [{ amount: 1, measure: 'cup', gram_weight: 140, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true, session: created.session, metadata: created.session.metadata(), attribution: USDA_ATTRIBUTION,
    }));
    const captured = capturingNetwork([
      { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' } },
      { ok: true, kind: 'reply', text: 'Chicken breast was applied to the working recipe. It is not saved.', proposals: [] },
      { ok: true, kind: 'tool_request', tool: 'save_working_recipe', args: { tool: 'save_working_recipe' } },
      { ok: true, kind: 'reply', text: 'Chicken breast was applied and saved to the Vault.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Phase 1 Continuation Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Continuation Chicken Fixture' }));

    // Deliberately do NOT open Advanced Nutrition. Chat must initialize the
    // application-owned review, ask its one genuine choice, then continue.
    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, resolve the remaining nutrition for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.body.textContent).toMatch(/which did you actually use|chicken breast or turkey breast/i), { timeout: 20000 });
    expect(captured.turns).toHaveLength(0);

    fireEvent.change(composer, { target: { value: 'Use chicken breast. Apply the nutrition.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Nutrition was applied to the working recipe. It is not saved'), { timeout: 20000 });

    fireEvent.change(composer, { target: { value: 'Save my changes.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/Saved "Continuation Chicken Fixture"|saved to the Vault|canonical Vault save confirmed persistence|Chicken breast was applied and saved/i), { timeout: 20000 });

    expect(captured.turns.length).toBeGreaterThan(0);
    expect(JSON.stringify(captured.turns[0]?.['observation'] ?? {})).toContain('select_usda_nutrition_source');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const block = persisted.recipes.find((entry) => entry.title === 'Continuation Chicken Fixture')?.codexNutrition as any;
    expect(block).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
    expect(block.ingredients).toHaveLength(1);
    expect(block.ingredients[0]).toMatchObject({
      source_food_id: '41',
      match_status: 'confirmed',
      selection_origin: 'shiso_user_directed',
      amount: { value: 280, unit: 'g' },
    });
    // Assert the rejected food structurally: a raw substring match against the
    // whole block would also catch the ISO timestamp.
    expect((block.ingredients as Array<{ source_food_id?: string }>).map((entry) => entry.source_food_id)).not.toContain('42');
  }, 120000);

  it('AUDIT Phase 1 self-initializes nutrition from Chat and resolves defensible lines without opening Advanced Nutrition', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-live-selfinit-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Live Acceptance Breakfast.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Live Acceptance Breakfast"', 'tags:', '  - food/recipes',
      'category: Breakfast', 'servings: 4', '---', '# Live Acceptance Breakfast',
      '## Ingredients',
      '- 2 cups chopped vegetables (such as red onion, bell pepper, mushrooms or broccoli)',
      '- 1 pound breakfast sausage or Italian sausage',
      '- 2 pinches salt',
      '- 2 teaspoons unsalted butter',
      '- 8 burrito-size tortillas',
      '- 2 cups shredded cheddar cheese (or Monterey Jack)',
      '- 8 large eggs',
      '- 1 cup milk',
      '## Instructions', '1. Cook the filling.', '2. Fill and roll.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Live Acceptance Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 51, dataType: 'sr_legacy', description: 'Butter, without salt', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 14.2, sequence: 1 }, { amount: 1, measure: 'cup', gram_weight: 227, sequence: 2 }] },
      { fdcId: 52, dataType: 'sr_legacy', description: 'Cheese, cheddar', portions: [{ amount: 1, measure: 'slice', gram_weight: 17, sequence: 1 }, { amount: 1, measure: 'cup', gram_weight: 105, sequence: 2 }] },
      { fdcId: 53, dataType: 'sr_legacy', description: 'Egg, whole, raw', portions: [{ amount: 1, measure: 'egg', gram_weight: 50, sequence: 1 }] },
      { fdcId: 54, dataType: 'sr_legacy', description: 'Milk, whole', portions: [{ amount: 1, measure: 'cup', gram_weight: 244, sequence: 1 }] },
      { fdcId: 55, dataType: 'sr_legacy', description: 'Tortilla, flour', portions: [{ amount: 1, measure: 'tortilla', gram_weight: 45, sequence: 1 }] },
      { fdcId: 56, dataType: 'sr_legacy', description: 'Sausage, turkey, breakfast links, mild, raw', portions: [{ amount: 1, measure: 'link', gram_weight: 28, sequence: 1 }] },
      { fdcId: 57, dataType: 'sr_legacy', description: 'Salt, table', portions: [{ amount: 1, measure: 'tsp', gram_weight: 6, sequence: 1 }] },
      { fdcId: 58, dataType: 'sr_legacy', description: 'Raw vegetable, NFS', portions: [{ amount: 1, measure: 'cup', gram_weight: 120, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true, session: created.session, metadata: created.session.metadata(), attribution: USDA_ATTRIBUTION,
    }));
    const captured = capturingNetwork([
      { ok: true, kind: 'reply', text: 'No provider step was required.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Live Acceptance Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Live Acceptance Breakfast' }));

    // Deliberately do NOT open Advanced Nutrition.
    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "SHISO, investigate the unresolved nutrition for my Breakfast Burritos recipe. Use your available tools to identify the correct ingredients, find authenticated USDA sources, and resolve everything you can confidently resolve. Reject inappropriate food matches. Don't guess which ingredient alternatives I used. If you need information from me, ask one consolidated question covering all outstanding choices. Show me exactly what you've accomplished and what remains unresolved. Do not Apply or Save anything yet." } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/I selected .*authenticated source.*\(.*g\)|I selected .*\(.*g\).*before completing/i), { timeout: 25000 });
    await waitFor(() => expect(document.body.textContent).toMatch(/consolidated choice|which did you actually use|authored amount is already stated|validated estimate|what gram weight/i), { timeout: 15000 });

    expect(loader).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Advanced Nutrition' })).toBeNull();
    expect(captured.turns).toHaveLength(0);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === 'Live Acceptance Breakfast')?.codexNutrition).toBeUndefined();
  }, 120000);

  const BREAKFAST_LINES = [
    '2 cups chopped vegetables (such as red onion, bell pepper, mushrooms or broccoli)',
    '1 pound breakfast sausage or Italian sausage',
    '2 pinches salt',
    '2 teaspoons unsalted butter',
    '8 burrito-size tortillas',
    '2 cups shredded cheddar cheese (or Monterey Jack)',
    '8 large eggs',
    '1 cup milk',
  ];
  const BREAKFAST_INITIAL = "SHISO, investigate the unresolved nutrition for this recipe. Use authenticated USDA sources to resolve everything you confidently can. Ask one consolidated question about anything requiring my choice. Do not Apply or Save.";
  const BREAKFAST_ANSWERS = "Vegetables: 1 cup chopped red onion and 1 cup chopped bell pepper. Sausage: breakfast sausage. Cheese: sharp cheddar only. Salt: regular table salt. Tortillas: standard burrito-size flour tortillas. Estimate salt and tortilla weights only when defensible. Do not Apply or Save.";
  const BASE_BREAKFAST_RECORDS = [
    { fdcId: 51, dataType: 'sr_legacy', description: 'Butter, without salt', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 14.2, sequence: 1 }, { amount: 1, measure: 'cup', gram_weight: 227, sequence: 2 }] },
    { fdcId: 52, dataType: 'sr_legacy', description: 'Cheese, cheddar', portions: [{ amount: 1, measure: 'slice', gram_weight: 17, sequence: 1 }, { amount: 1, measure: 'cup', gram_weight: 105, sequence: 2 }] },
    { fdcId: 53, dataType: 'sr_legacy', description: 'Egg, whole, raw', portions: [{ amount: 1, measure: 'egg', gram_weight: 50, sequence: 1 }] },
    { fdcId: 54, dataType: 'sr_legacy', description: 'Milk, whole', portions: [{ amount: 1, measure: 'cup', gram_weight: 244, sequence: 1 }] },
    { fdcId: 55, dataType: 'sr_legacy', description: 'Tortilla, flour', portions: [{ amount: 1, measure: 'package', gram_weight: 407, sequence: 1 }] },
    { fdcId: 56, dataType: 'sr_legacy', description: 'Sausage, turkey, breakfast links, mild, raw', portions: [{ amount: 1, measure: 'link', gram_weight: 28, sequence: 1 }] },
    { fdcId: 57, dataType: 'sr_legacy', description: 'Salt, table', portions: [{ amount: 1, measure: 'tsp', gram_weight: 6, sequence: 1 }] },
    { fdcId: 58, dataType: 'sr_legacy', description: 'Raw vegetable, NFS', portions: [{ amount: 1, measure: 'cup', gram_weight: 120, sequence: 1 }] },
  ];

  async function setupBreakfastApp(
    title: string,
    recordSpecs: ReadonlyArray<unknown>,
    script: ReadonlyArray<unknown>,
  ) {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-continuation-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', `${title}.md`);
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, [
      '---', `title: "${title}"`, 'tags:', '  - food/recipes',
      'category: Breakfast', 'servings: 4', '---', `# ${title}`,
      '## Ingredients',
      ...BREAKFAST_LINES.map((line) => `- ${line}`),
      '## Instructions', '1. Cook the filling.', '2. Fill and roll.', '',
    ].join('\n'), 'utf8');
    const root = new DiskDirectoryHandle(`Disposable ${title} Vault`, rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const { manifest, records } = buildMatchingBundle(recordSpecs as never);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true, session: created.session, metadata: created.session.metadata(), attribution: USDA_ATTRIBUTION,
    }));
    const captured = capturingNetwork(script, {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(new RegExp(`Connected live to vault "Disposable ${title} Vault"`), {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: title }));
    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: BREAKFAST_INITIAL } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/I selected .*\(.*g\)|authenticated source.*\(.*g\)/i), { timeout: 25000 });
    return { composer, captured, root };
  }

  it('never saves a hidden working copy while another recipe is displayed', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-cross-recipe-save-'));
    roots.push(rootPath);
    const aPath = join(rootPath, 'Recipes', 'Working A.md');
    const bPath = join(rootPath, 'Recipes', 'Working B.md');
    await mkdir(dirname(aPath), { recursive: true });
    await writeFile(aPath, [
      '---', 'title: "Working A"', 'tags:', '  - food/recipes', 'servings: 2', '---',
      '# Working A', '## Ingredients', '- 57 g unsalted butter', '## Instructions', '1. Cook.', '',
    ].join('\n'), 'utf8');
    await writeFile(bPath, [
      '---', 'title: "Working B"', 'tags:', '  - food/recipes', 'servings: 2', '---',
      '# Working B', '## Ingredients', '- 1 cup rice', '## Instructions', '1. Cook.', '',
    ].join('\n'), 'utf8');
    const root = new DiskDirectoryHandle('Disposable Cross Recipe Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const network = scriptedNetwork([
      { ok: true, kind: 'reply', text: 'Ready.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Cross Recipe Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));

    // Create an unsaved working copy for Working A.
    fireEvent.click(await screen.findByRole('button', { name: 'Working A' }));
    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    let composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Change the 57 g unsalted butter to 60 g.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/60 g unsalted butter|Changed \*\*57 g unsalted butter\*\*/), { timeout: 20000 });
    fireEvent.click(screen.getByLabelText(/Close SHISO|Close Shiso/i));
    fireEvent.click(screen.getByRole('button', { name: /Back to Vault/i }));

    // Navigate to Working B while A's draft remains hidden, then ask SHISO to save.
    fireEvent.click(await screen.findByRole('button', { name: 'Working B' }));
    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Save my changes.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/different recipe|nothing was written/i), { timeout: 20000 });

    const after = await loadVaultContent(createBrowserVaultAdapter(root));
    const a = await readFile(aPath, 'utf8');
    const b = await readFile(bPath, 'utf8');
    expect(a).toContain('57 g unsalted butter');
    expect(a).not.toContain('60 g unsalted butter');
    expect(b).toContain('1 cup rice');
    expect(after.recipes.find((recipe) => recipe.title === 'Working A')?.codexNutrition).toBeUndefined();
  }, 120000);

  it('AUDIT continuation preserves five verified selections and processes the exact owner answers into concrete blockers', async () => {
    const title = 'Continuation Integrity Breakfast';
    const { composer, captured, root } = await setupBreakfastApp(title, BASE_BREAKFAST_RECORDS, [
      { ok: true, kind: 'reply', text: 'unused deterministic reply', proposals: [] },
    ]);
    const before = captured.turns.length;
    fireEvent.change(composer, { target: { value: BREAKFAST_ANSWERS } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('I processed your answers'), { timeout: 20000 });
    const body = document.body.textContent ?? '';
    expect(captured.turns.length).toBe(before);
    expect(body).toMatch(/Previously verified selections remain attached/i);
    expect(body).toMatch(/Butter, without salt/);
    expect(body).toMatch(/Cheese, cheddar/);
    expect(body).toMatch(/5 of 8 ingredient lines are source-backed/i);
    expect(body).toMatch(/multi-ingredient mixture/i);
    expect(body).toMatch(/No identity-compatible authenticated record/i);
    expect(body).toMatch(/pinches/i);
    expect(body).toMatch(/sharp cheddar only/i);
    expect(body).toMatch(/Nothing was applied or saved/i);
    expect(body).not.toMatch(/Open Advanced Nutrition/i);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === title)?.codexNutrition).toBeUndefined();
  }, 120000);

  it('AUDIT continuation executes supported volume and count selections without Apply or Save', async () => {
    const title = 'Continuation Supported Breakfast';
    const { composer, captured, root } = await setupBreakfastApp(title, [
      ...BASE_BREAKFAST_RECORDS.filter((record) => record.fdcId !== 55),
      { fdcId: 55, dataType: 'sr_legacy', description: 'Tortilla, flour, burrito-size', portions: [{ amount: 1, measure: 'piece', modifier: 'tortilla', gram_weight: 45, sequence: 1 }] },
      { fdcId: 59, dataType: 'sr_legacy', description: 'Cheese, cheddar, sharp', portions: [{ amount: 1, measure: 'cup', gram_weight: 113, sequence: 1 }] },
    ], [
      { ok: true, kind: 'reply', text: 'unused deterministic reply', proposals: [] },
    ]);
    const before = captured.turns.length;
    fireEvent.change(composer, { target: { value: BREAKFAST_ANSWERS } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Executed 3 supported selections'), { timeout: 20000 });
    const body = document.body.textContent ?? '';
    expect(captured.turns.length).toBe(before);
    expect(body).toMatch(/8 burrito-size tortillas.*360 g/i);
    expect(body).toMatch(/2 cups shredded cheddar cheese.*226 g/i);
    expect(body).toMatch(/6 of 8 ingredient lines are source-backed/i);
    expect(body).toMatch(/Previously verified selections remain attached/i);
    expect(body).toMatch(/Nothing was applied or saved/i);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === title)?.codexNutrition).toBeUndefined();
  }, 120000);

  it('AUDIT a repeated successful review read is served from cache and does not end the task', async () => {
    const title = 'Continuation Cache Breakfast';
    const { composer, captured } = await setupBreakfastApp(title, BASE_BREAKFAST_RECORDS, [
      { ok: true, kind: 'tool_request', tool: 'get_nutrition_review', args: { tool: 'get_nutrition_review', include_ingredients: true } },
      { ok: true, kind: 'tool_request', tool: 'get_nutrition_review', args: { tool: 'get_nutrition_review', include_ingredients: true } },
      { ok: true, kind: 'reply', text: 'Cache continuation completed.', proposals: [] },
    ]);
    const before = captured.turns.length;
    fireEvent.change(composer, { target: { value: 'Please continue the review.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Cache continuation completed.'), { timeout: 20000 });
    expect(captured.turns.length).toBe(before + 3);
    const second = captured.turns[before + 1]?.['observation'] as any;
    const third = captured.turns[before + 2]?.['observation'] as any;
    expect(second?.data?.resolved).toBe(4);
    expect(third?.data?.resolved).toBe(4);
    expect(JSON.stringify(third)).toContain('Butter, without salt');
    expect(JSON.stringify(third)).toContain('Cheese, cheddar');
    expect(document.body.textContent).not.toMatch(/already verified the same get_nutrition_review request/i);
  }, 120000);

  it('AUDIT multi-recipe culinary research completes with verified recipe facts and a final answer', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-multi-recipe-'));
    roots.push(rootPath);
    const mainPath = join(rootPath, 'Recipes', 'Main', 'Honey Glazed Salmon.md');
    const sidePath = join(rootPath, 'Recipes', 'Sides', 'Cucumber Salad with Sesame and Rice Vinegar.md');
    await mkdir(dirname(mainPath), { recursive: true });
    await mkdir(dirname(sidePath), { recursive: true });
    const mainMarkdown = [
      '---', 'title: "Honey Glazed Salmon"', 'tags:', '  - food/recipes', '  - main', '  - salmon',
      'category: Main Course', 'cuisine: American', 'servings: 2',
      'prepTime: 15 mins', 'cookTime: 20 mins', 'totalTime: 35 mins', '---',
      '# Honey Glazed Salmon', '## Ingredients',
      '- 2 salmon fillets (6 oz each)', '- 3 tbsp honey', '- 1 tbsp soy sauce',
      '## Instructions',
      '1. Heat the oven to 400°F.', '2. Whisk the glaze and brush it over the salmon.',
      '3. Roast until the salmon flakes, about 12 minutes.', '',
    ].join('\n');
    const sideMarkdown = [
      '---', 'title: "Cucumber Salad with Sesame and Rice Vinegar"', 'tags:', '  - food/recipes', '  - side', '  - salad',
      'category: Side Dish', 'cuisine: Asian', 'servings: 4',
      'prepTime: 10 mins', 'totalTime: 10 mins', '---',
      '# Cucumber Salad with Sesame and Rice Vinegar', '## Ingredients',
      '- 2 cucumbers, thinly sliced', '- 1 tbsp rice vinegar', '- 1 tsp sesame oil',
      '## Instructions',
      '1. Salt the cucumbers and drain for 10 minutes.', '2. Toss with rice vinegar and sesame oil.', '',
    ].join('\n');
    await writeFile(mainPath, mainMarkdown, 'utf8');
    await writeFile(sidePath, sideMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Multi Recipe Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const initial = await loadVaultContent(createBrowserVaultAdapter(root));
    const mainId = initial.recipes.find((recipe) => recipe.title === 'Honey Glazed Salmon')?.id;
    const sideId = initial.recipes.find((recipe) => recipe.title === 'Cucumber Salad with Sesame and Rice Vinegar')?.id;
    if (mainId === undefined || sideId === undefined) throw new Error('multi-recipe fixtures were not scanned');

    const finalAnswer = [
      'Pairing: Honey Glazed Salmon with Cucumber Salad.',
      'Cooking sequence: start the salmon glaze, roast the salmon, then toss the salad while it rests.',
      'Combined ingredients: 2 salmon fillets, 3 tbsp honey, 1 tbsp soy sauce, 2 cucumbers, 1 tbsp rice vinegar, 1 tsp sesame oil.',
      'Suggestions: add sesame seeds or scallions to the salad. These are culinary suggestions, not verified recipe facts.',
      'Unavailable: the Vault does not provide an exact weight beyond the authored salmon line.',
    ].join(' ');
    const captured = capturingNetwork([
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'main', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'side', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'get_vault_recipe', args: { tool: 'get_vault_recipe', recipe_id: sideId } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'salmon', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'get_vault_recipe', args: { tool: 'get_vault_recipe', recipe_id: mainId } },
      { ok: true, kind: 'reply', text: finalAnswer, proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Multi Recipe Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Search my Vault for a main dish and a side dish. Read both recipes. Explain why they pair, suggest realistic improvements, coordinate the cooking order, and give me a combined ingredient list with quantities. If something is unavailable, say so.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Pairing: Honey Glazed Salmon with Cucumber Salad.'), { timeout: 25000 });

    expect(captured.turns).toHaveLength(6);
    expect(captured.turns.every((turn) => !Object.prototype.hasOwnProperty.call(turn, 'finalize'))).toBe(true);
    const finalBody = captured.turns[5]!;
    expect(finalBody['finalize']).toBeUndefined();
    expect(finalBody['model_invocations_used']).toBe(5);
    expect(finalBody['model_invocations_used']).toBeLessThan(SHISO_LIMITS.maxModelInvocationsPerTurn - 1);
    expect(finalBody['tool_calls_used']).toBe(5);
    const evidence = String(finalBody['task_evidence'] ?? '');
    expect(evidence).toContain('Honey Glazed Salmon');
    expect(evidence).toContain('Cucumber Salad with Sesame and Rice Vinegar');
    expect(evidence).toContain('2 salmon fillets (6 oz each)');
    expect(evidence).toContain('1 tbsp rice vinegar');
    expect(evidence).toContain('Heat the oven to 400°F.');
    expect(evidence).toContain('Salt the cucumbers');
    const ledger = JSON.parse(evidence) as {
      readonly v?: number;
      readonly r?: ReadonlyArray<{ readonly t?: string; readonly id?: string }>;
    };
    expect(ledger.v).toBe(2);
    expect(ledger.r).toHaveLength(2);
    expect(ledger.r).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: mainId, t: 'Honey Glazed Salmon' }),
      expect.objectContaining({ id: sideId, t: 'Cucumber Salad with Sesame and Rice Vinegar' }),
    ]));
    expect(document.body.textContent).toContain('Combined ingredients: 2 salmon fillets');
    expect(document.body.textContent).toMatch(/Suggestions:/);
    expect(document.body.textContent).toMatch(/Unavailable:/);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === 'Honey Glazed Salmon')?.codexNutrition).toBeUndefined();
    expect(persisted.recipes.find((entry) => entry.title === 'Cucumber Salad with Sesame and Rice Vinegar')?.codexNutrition).toBeUndefined();
    expect(await readFile(mainPath, 'utf8')).toBe(mainMarkdown);
    expect(await readFile(sidePath, 'utf8')).toBe(sideMarkdown);
  }, 120000);

  it('AUDIT multi-recipe culinary research forces final synthesis on the ninth model decision', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-multi-recipe-budget-'));
    roots.push(rootPath);
    const mainPath = join(rootPath, 'Recipes', 'Main', 'Honey Glazed Salmon.md');
    const sidePath = join(rootPath, 'Recipes', 'Sides', 'Cucumber Salad with Sesame and Rice Vinegar.md');
    await mkdir(dirname(mainPath), { recursive: true });
    await mkdir(dirname(sidePath), { recursive: true });
    const mainMarkdown = [
      '---', 'title: "Honey Glazed Salmon"', 'tags:', '  - food/recipes', '  - main', '  - salmon',
      'category: Main Course', 'cuisine: American', 'servings: 2',
      'prepTime: 15 mins', 'cookTime: 20 mins', 'totalTime: 35 mins', '---',
      '# Honey Glazed Salmon', '## Ingredients',
      '- 2 salmon fillets (6 oz each)', '- 3 tbsp honey', '- 1 tbsp soy sauce',
      '## Instructions',
      '1. Heat the oven to 400°F.', '2. Whisk the glaze and brush it over the salmon.',
      '3. Roast until the salmon flakes, about 12 minutes.', '',
    ].join('\n');
    const sideMarkdown = [
      '---', 'title: "Cucumber Salad with Sesame and Rice Vinegar"', 'tags:', '  - food/recipes', '  - side', '  - salad',
      'category: Side Dish', 'cuisine: Asian', 'servings: 4',
      'prepTime: 10 mins', 'totalTime: 10 mins', '---',
      '# Cucumber Salad with Sesame and Rice Vinegar', '## Ingredients',
      '- 2 cucumbers, thinly sliced', '- 1 tbsp rice vinegar', '- 1 tsp sesame oil',
      '## Instructions',
      '1. Salt the cucumbers and drain for 10 minutes.', '2. Toss with rice vinegar and sesame oil.', '',
    ].join('\n');
    await writeFile(mainPath, mainMarkdown, 'utf8');
    await writeFile(sidePath, sideMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Multi Recipe Budget Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const initial = await loadVaultContent(createBrowserVaultAdapter(root));
    const mainId = initial.recipes.find((recipe) => recipe.title === 'Honey Glazed Salmon')?.id;
    const sideId = initial.recipes.find((recipe) => recipe.title === 'Cucumber Salad with Sesame and Rice Vinegar')?.id;
    if (mainId === undefined || sideId === undefined) throw new Error('multi-recipe fixtures were not scanned');

    const finalAnswer = [
      'Pairing: Honey Glazed Salmon with Cucumber Salad.',
      'Cooking sequence: start the salmon glaze, roast the salmon, then toss the salad while it rests.',
      'Combined ingredients: 2 salmon fillets, 3 tbsp honey, 1 tbsp soy sauce, 2 cucumbers, 1 tbsp rice vinegar, 1 tsp sesame oil.',
      'Suggestions: add sesame seeds or scallions to the salad. These are culinary suggestions, not verified recipe facts.',
      'Unavailable: the Vault does not provide an exact weight beyond the authored salmon line.',
    ].join(' ');
    const captured = capturingNetwork([
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'main', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'side', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'get_vault_recipe', args: { tool: 'get_vault_recipe', recipe_id: sideId } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'salmon', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'get_vault_recipe', args: { tool: 'get_vault_recipe', recipe_id: mainId } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'Cucumber Salad', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'not-present-a', limit: 10 } },
      { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'not-present-b', limit: 10 } },
      { ok: true, kind: 'reply', text: finalAnswer, proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Multi Recipe Budget Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Search my Vault for a main dish and a side dish. Read both recipes. Explain why they pair, suggest realistic improvements, coordinate the cooking order, and give me a combined ingredient list with quantities. If something is unavailable, say so.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toContain('Pairing: Honey Glazed Salmon with Cucumber Salad.'), { timeout: 25000 });

    expect(captured.turns).toHaveLength(SHISO_LIMITS.maxModelInvocationsPerTurn);
    expect(captured.turns.slice(0, -1).every((turn) => !Object.prototype.hasOwnProperty.call(turn, 'finalize'))).toBe(true);
    const finalBody = captured.turns[SHISO_LIMITS.maxModelInvocationsPerTurn - 1]!;
    expect(finalBody['finalize']).toBe(true);
    expect(finalBody['model_invocations_used']).toBe(SHISO_LIMITS.maxModelInvocationsPerTurn - 1);
    expect(finalBody['tool_calls_used']).toBe(SHISO_LIMITS.maxToolCallsPerTurn);
    const evidence = String(finalBody['task_evidence'] ?? '');
    expect(evidence).toContain('Honey Glazed Salmon');
    expect(evidence).toContain('Cucumber Salad with Sesame and Rice Vinegar');
    expect(evidence).toContain('2 salmon fillets (6 oz each)');
    expect(evidence).toContain('1 tbsp rice vinegar');
    expect(evidence).toContain('Heat the oven to 400°F.');
    expect(evidence).toContain('Salt the cucumbers');
    const ledger = JSON.parse(evidence) as {
      readonly v?: number;
      readonly r?: ReadonlyArray<{ readonly t?: string; readonly id?: string }>;
    };
    expect(ledger.v).toBe(2);
    expect(ledger.r).toHaveLength(2);
    expect(ledger.r).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: mainId, t: 'Honey Glazed Salmon' }),
      expect.objectContaining({ id: sideId, t: 'Cucumber Salad with Sesame and Rice Vinegar' }),
    ]));
    expect(document.body.textContent).toContain('Combined ingredients: 2 salmon fillets');
    expect(document.body.textContent).toMatch(/Suggestions:/);
    expect(document.body.textContent).toMatch(/Unavailable:/);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === 'Honey Glazed Salmon')?.codexNutrition).toBeUndefined();
    expect(persisted.recipes.find((entry) => entry.title === 'Cucumber Salad with Sesame and Rice Vinegar')?.codexNutrition).toBeUndefined();
    expect(await readFile(mainPath, 'utf8')).toBe(mainMarkdown);
    expect(await readFile(sidePath, 'utf8')).toBe(sideMarkdown);
  }, 120000);

  // Regression: selecting a recipe inside a named global conversation must not
  // switch the conversation key to unscoped "global" and abort the turn.
  it('REGRESSION: keeps a named global conversation active when select_vault_recipe binds the recipe', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-named-global-select-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Main', 'Braised Beef Short Ribs.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Braised Beef Short Ribs"', 'tags:', '  - food/recipes', '  - main',
      'category: Main Course', 'cuisine: French', 'servings: 4',
      'prepTime: 20 mins', 'cookTime: 150 mins', 'totalTime: 170 mins', '---',
      '# Braised Beef Short Ribs', '## Ingredients',
      '- 4 beef short ribs (about 3 lb)', '- 2 tbsp olive oil', '- 1 onion, diced',
      '- 2 carrots, diced', '- 2 cups red wine', '- 2 cups beef stock', '- 2 sprigs thyme',
      '## Instructions',
      '1. Season the ribs and brown them in olive oil.',
      '2. Sauté the onion and carrots until softened.',
      '3. Add wine and reduce by half.',
      '4. Add stock and thyme, cover, and braise at 325°F for 2 1/2 hours.',
      '5. Skim the fat and serve the ribs with the braising liquid.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Named Global Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const captured = namedGlobalSelectionNetwork();
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
    await screen.findByText(/Connected live to vault "Disposable Named Global Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }, { timeout: 15000 }));

    fireEvent.click(await screen.findByTestId('shiso-history-new', {}, { timeout: 15000 }));
    await waitFor(() => expect(settingsValues.get('tkc_shiso_active_conversation_v1')).toMatch(/^global:/));
    const activeKey = settingsValues.get('tkc_shiso_active_conversation_v1') as string;
    await waitFor(() => expect(screen.queryByTestId('shiso-conversation-restoring')).toBeNull());

    const composer = await screen.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
    fireEvent.change(composer, {
      target: { value: 'Search my Vault for Braised Beef Short Ribs, select it, read it, and change the olive oil to 3 tbsp in the unsaved working copy. Do not save.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(
      () => expect(document.body.textContent).toContain('unsaved working copy now uses 3 tbsp olive oil'),
      { timeout: 20000 },
    );
    expect(document.body.textContent).toContain('Search my Vault for Braised Beef Short Ribs');

    expect(captured.turns).toHaveLength(5);
    expect(
      captured.turns
        .map((turn) => (turn['observation'] as Record<string, unknown> | undefined)?.['tool'])
        .filter(Boolean),
    ).toEqual(['search_vault_recipes', 'select_vault_recipe', 'get_vault_recipe', 'apply_ingredient_edits']);
    expect(captured.turns[2]?.['observation']).toMatchObject({ tool: 'select_vault_recipe', ok: true });
    expect(captured.turns[3]?.['observation']).toMatchObject({ tool: 'get_vault_recipe', ok: true });
    expect(captured.turns[4]?.['observation']).toMatchObject({ tool: 'apply_ingredient_edits', ok: true });
    expect(JSON.stringify(captured.turns[4]?.['observation'])).toContain('3 tbsp olive oil');
    expect(settingsValues.get('tkc_shiso_active_conversation_v1')).toBe(activeKey);

    const stored = await loadShisoConversation(settings, activeKey);
    expect(stored?.messages.length).toBeGreaterThanOrEqual(2);
    expect(stored?.entries.some((entry) => entry.role === 'assistant')).toBe(true);

    const working = await screen.findByTestId('shiso-working-recipe', {}, { timeout: 15000 });
    expect(working.textContent).toContain('1 change');
    expect(document.body.textContent).toContain('3 tbsp olive oil');
    expect(await readFile(recipePath, 'utf8')).toBe(markdown);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((recipe) => recipe.title === 'Braised Beef Short Ribs')?.codexNutrition).toBeUndefined();
  }, 90000);

  it('F2-A invalidates SHISO inventory evidence after a non-SHISO Recipe Editor image save', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-f2a-editor-image-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Lemon Herb Trout.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Lemon Herb Trout"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 2', '---', '# Lemon Herb Trout',
      '## Ingredients', '- 2 trout fillets', '- 1 lemon',
      '## Instructions', '1. Roast until flaky.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const assetPath = join(rootPath, 'Assets', 'Trout.png');
    await mkdir(dirname(assetPath), { recursive: true });
    await writeFile(assetPath, png);
    const root = new DiskDirectoryHandle('Disposable F2A Editor Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const captured = capturingNetwork([
      { ok: true, kind: 'tool_request', tool: 'inventory_vault_images', args: { tool: 'inventory_vault_images', status: 'missing', offset: 0, limit: 20 } },
      { ok: true, kind: 'reply', text: 'Lemon Herb Trout is the only confirmed missing-image recipe.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
    await screen.findByText(/Connected live to vault "Disposable F2A Editor Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }, { timeout: 15000 }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Which recipes have no images?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/only confirmed missing-image recipe/i, {}, { timeout: 15000 });

    // Use the real non-SHISO editor while SHISO remains mounted.
    fireEvent.click(await screen.findByRole('button', { name: 'Details' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }, { timeout: 15000 }));
    const imageInput = await screen.findByPlaceholderText(/Assets\/filename\.jpg/, {}, { timeout: 15000 }) as HTMLInputElement;
    fireEvent.change(imageInput, { target: { value: 'Assets/Trout.png' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Note to Vault/i }));
    await waitFor(() => expect(screen.queryByPlaceholderText(/Assets\/filename\.jpg/)).toBeNull(), { timeout: 15000 });
    expect(await readFile(recipePath, 'utf8')).toContain('image: Assets/Trout.png');

    const turnsBefore = captured.turns.length;
    const nextComposer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(nextComposer, { target: { value: 'generate one for it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findAllByText(/image state changed/i, {}, { timeout: 15000 });
    expect(captured.turns.length).toBe(turnsBefore);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  }, 120000);

  it('F2-A invalidates SHISO inventory evidence after an external Markdown image change and rescan', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-f2a-external-image-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Lemon Herb Trout.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const before = [
      '---', 'title: "Lemon Herb Trout"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 2', '---', '# Lemon Herb Trout',
      '## Ingredients', '- 2 trout fillets', '- 1 lemon',
      '## Instructions', '1. Roast until flaky.', '',
    ].join('\n');
    await writeFile(recipePath, before, 'utf8');
    const root = new DiskDirectoryHandle('Disposable F2A External Image Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const captured = capturingNetwork([
      { ok: true, kind: 'tool_request', tool: 'inventory_vault_images', args: { tool: 'inventory_vault_images', status: 'missing', offset: 0, limit: 20 } },
      { ok: true, kind: 'reply', text: 'Lemon Herb Trout is the only confirmed missing-image recipe.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={captured.network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
    await screen.findByText(/Connected live to vault "Disposable F2A External Image Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }, { timeout: 15000 }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Which recipes have no images?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/only confirmed missing-image recipe/i, {}, { timeout: 15000 });

    // A non-SHISO surface changes the canonical Markdown image field. The
    // existing window-focus rescan is the application's external-change path.
    await writeFile(recipePath, before.replace('category: Dinner', 'category: Dinner\nimage: Assets/Trout.png'), 'utf8');
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1200));
    });

    const turnsBefore = captured.turns.length;
    const nextComposer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(nextComposer, { target: { value: 'generate one for it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findAllByText(/image state changed/i, {}, { timeout: 15000 });
    expect(captured.turns.length).toBe(turnsBefore);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  }, 120000);

  it('R2 image inventory returns exactly the two missing recipes from a disposable on-disk Vault', async () => {
    const rootPath = await mkdtemp(join('/tmp', 'tkc-image-inventory-'));
    roots.push(rootPath);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const makeMarkdown = (title: string, image?: string) => [
      '---', `title: "${title}"`, 'tags:', '  - food/recipes',
      ...(image ? [`image: ${image}`] : []), '---', `# ${title}`, '## Ingredients', '- 1 cup water', '## Instructions', '1. Stir.', '',
    ].join('\n');
    const recipes = [
      ['No Image One.md', makeMarkdown('No Image One')],
      ['No Image Two.md', makeMarkdown('No Image Two')],
      ['Valid Image.md', makeMarkdown('Valid Image', 'Assets/Valid.png')],
      ['Broken Image.md', makeMarkdown('Broken Image', 'Assets/Broken.png')],
    ] as const;
    for (const [name, markdown] of recipes) {
      const path = join(rootPath, 'Recipes', name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, markdown, 'utf8');
    }
    const assetPath = join(rootPath, 'Assets', 'Valid.png');
    await mkdir(dirname(assetPath), { recursive: true });
    await writeFile(assetPath, png);
    const root = new DiskDirectoryHandle('Disposable Image Inventory Vault', rootPath);
    const initial = await loadVaultContent(createBrowserVaultAdapter(root));
    const asset = createBrowserAssetAdapter(root);
    const capability = createShisoVaultCapability({
      getRecipes: () => initial.recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'vault-image-inventory', source: 'personal' }),
      assessImageHealth: (recipe) => assessRecipeImageHealth({ image: recipe.image }, { asset }),
    });
    const result = await capability.inventoryImages!({ status: 'missing', limit: 20 });
    expect(result.entries.map((entry) => entry.title)).toEqual(['No Image One', 'No Image Two']);
    expect(result.counts).toEqual({ missing: 2, broken: 1, valid: 1, external: 0, unknown: 0 });
  }, 90000);

  it('NUT-AUTH-02 regression: standing nutrition withholds a pending SHISO ingredient edit', async () => {
    window.localStorage.clear();
    settingsValues.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-auth-01-app-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Nutrition Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, nutritionRecipeMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable NUT-AUTH-01 Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([
      { ok: true, kind: 'reply', text: 'No provider step was required.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    let current: ShisoEntryPoints | null = null;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
        <CaptureShiso onReady={(value) => { current = value; }} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable NUT-AUTH-01 Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nutrition Fixture' }));

    const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
    const recipe = loaded.recipes.find((entry) => entry.title === 'Nutrition Fixture');
    if (!recipe) throw new Error('disposable recipe was not loaded');
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('recipe adaptation failed');
    const lineRef = adaptation.recipe.adapted[0]!.line_ref;

    let editResult: Awaited<ReturnType<ShisoEntryPoints['applyIngredientEdits']>> | null = null;
    await act(async () => {
      editResult = await current!.applyIngredientEdits([
        { line_ref: lineRef, new_amount: 60 },
      ]);
    });
    expect(editResult).toMatchObject({ ok: true, working_unsaved: true });
    expect(await readFile(recipePath, 'utf8')).toContain('57 g unsalted butter');

    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    const authorityToggle = await screen.findByTestId('shiso-nutrition-authority-toggle') as HTMLInputElement;
    expect(authorityToggle.checked).toBe(false);
    fireEvent.click(authorityToggle);
    await waitFor(() => expect(authorityToggle.checked).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Fix the missing ingredients in this nutrition review.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/Other recipe changes are pending|Review and save your recipe/i), { timeout: 30000 });

    const after = await readFile(recipePath, 'utf8');
    expect(after).toContain('57 g unsalted butter');
    expect(after).not.toContain('codex_nutrition:');
    await waitFor(() => expect(current?.workingRecipe?.unsaved).toBe(true));
    expect((current?.workingRecipe?.change_count ?? 0)).toBeGreaterThan(0);
    expect(current?.workingRecipe?.nutrition_unsaved).toBe(true);

    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const saved = persisted.recipes.find((entry) => entry.title === 'Nutrition Fixture');
    expect(saved?.ingredients[0]?.original).toBe('57 g unsalted butter');
    expect(saved?.codexNutrition).toBeUndefined();

    // An unrelated canonical write (favorite) must not clear the withheld
    // working copy. It writes the favorite only; the 60 g/working nutrition
    // draft remains reviewable.
    fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add to favorites' }));
    await waitFor(async () => {
      expect(await readFile(recipePath, 'utf8')).toContain('isFavorite: true');
    }, { timeout: 15000 });
    const afterFavorite = await readFile(recipePath, 'utf8');
    expect(afterFavorite).toContain('isFavorite: true');
    expect(afterFavorite).not.toContain('60 g unsalted butter');
    expect(afterFavorite).not.toContain('codex_nutrition:');
    expect(current?.workingRecipe?.unsaved).toBe(true);
    const favoriteReload = await loadVaultContent(createBrowserVaultAdapter(root));
    const favoriteRecipe = favoriteReload.recipes.find((entry) => entry.title === 'Nutrition Fixture');
    expect(favoriteRecipe?.isFavorite).toBe(true);
    expect(favoriteRecipe?.ingredients[0]?.original).toBe('57 g unsalted butter');
    expect(favoriteRecipe?.codexNutrition).toBeUndefined();

    // The withheld working copy is still available for the existing explicit
    // manual Save path; that Save intentionally writes the complete recipe.
    let manualSave!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      manualSave = await current!.saveWorkingRecipe({ via: 'ui' });
    });
    expect(manualSave).toMatchObject({ ok: true, saved: true });
    const afterManual = await readFile(recipePath, 'utf8');
    expect(afterManual).toContain('60 g unsalted butter');
    const reloaded = await loadVaultContent(createBrowserVaultAdapter(root));
    const manualRecipe = reloaded.recipes.find((entry) => entry.title === 'Nutrition Fixture');
    expect(manualRecipe?.ingredients[0]?.original).toBe('60 g unsalted butter');
    expect(manualRecipe?.isFavorite).toBe(true);
    expect(manualRecipe?.codexNutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
    await waitFor(() => expect(current?.workingRecipe).toBeNull());
  }, 120000);

  it('NUT-AUTH-02 regression: manual Save persists a pending SHISO ingredient edit', async () => {
    window.localStorage.clear();
    settingsValues.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-auth-01-manual-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Nutrition Fixture.md');
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, nutritionRecipeMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable NUT-AUTH-01 Manual Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([
      { ok: true, kind: 'reply', text: 'No provider step was required.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    let current: ShisoEntryPoints | null = null;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
        <CaptureShiso onReady={(value) => { current = value; }} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable NUT-AUTH-01 Manual Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Nutrition Fixture' }));

    const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
    const recipe = loaded.recipes.find((entry) => entry.title === 'Nutrition Fixture');
    if (!recipe) throw new Error('disposable recipe was not loaded');
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('recipe adaptation failed');
    const lineRef = adaptation.recipe.adapted[0]!.line_ref;

    await act(async () => {
      const edit = await current!.applyIngredientEdits([{ line_ref: lineRef, new_amount: 60 }]);
      expect(edit).toMatchObject({ ok: true, working_unsaved: true });
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    // Wait for the real reviewed result, not merely the bundle loader, before
    // invoking the same Apply owner the UI uses. Under parallel load the
    // calculator can still be resolving when the loader promise settles.
    await screen.findByText(/This reviewed result is eligible for Apply/, {}, { timeout: 15000 });

    let applied!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionReview']>>;
    await act(async () => {
      applied = await current!.applyNutritionReview();
    });
    expect(applied).toMatchObject({ ok: true, applied: true });
    const beforeSave = await readFile(recipePath, 'utf8');
    expect(beforeSave).toContain('57 g unsalted butter');
    expect(beforeSave).not.toContain('codex_nutrition:');

    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));
    let saved!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      saved = await current!.saveWorkingRecipe({ via: 'ui' });
    });
    expect(saved).toMatchObject({ ok: true, saved: true });

    const after = await readFile(recipePath, 'utf8');
    expect(after).toContain('60 g unsalted butter');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const savedRecipe = persisted.recipes.find((entry) => entry.title === 'Nutrition Fixture');
    expect(savedRecipe?.ingredients[0]?.original).toBe('60 g unsalted butter');
    expect(savedRecipe?.codexNutrition).toMatchObject({ status: 'complete', sources: ['usda_fdc'] });
  }, 120000);

});

describe('ACI-01-F2 — Chicken & Black Bean Soup targeted correction through the real App', () => {
  beforeEach(() => {
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    settingsValues.clear();
  });
  it('corrects 2 tsp lime juice with a compatible volume portion, preserves the review, saves and reopens', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci-f2-soup-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Chicken & Black Bean Soup.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Chicken & Black Bean Soup"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 4', '---', '# Chicken & Black Bean Soup',
      '## Ingredients',
      '- 2 cups shredded rotisserie chicken',
      '- 1 cup canned black beans',
      '- 2 tsp lime juice',
      '- 1 tsp salt',
      '## Instructions', '1. Simmer and serve.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-01-F2 Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 8101, dataType: 'foundation', description: 'Chicken, rotisserie', portions: [{ amount: 1, measure: 'cup', gram_weight: 135, sequence: 1 }] },
      { fdcId: 8102, dataType: 'foundation', description: 'Black beans, canned', portions: [{ amount: 1, measure: 'cup', gram_weight: 240, sequence: 1 }] },
      { fdcId: 8103, dataType: 'foundation', description: 'Lime juice, raw', portions: [
        { amount: 1, measure: 'fl oz', gram_weight: 30.8, sequence: 2 },
        { amount: 1, measure: 'yield', gram_weight: 44, sequence: 1 },
      ] },
      { fdcId: 8104, dataType: 'foundation', description: 'Salt, table', portions: [{ amount: 1, measure: 'tsp', gram_weight: 6, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([
      { ok: true, kind: 'reply', text: 'Disposable test transport.', proposals: [] },
    ], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    let current: ShisoEntryPoints | null = null;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
        <CaptureShiso onReady={(value) => { current = value; }} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-01-F2 Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chicken & Black Bean Soup' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(current?.canApplyNutritionSourceSelection).toBe(true);
      expect(current?.canApplyNutritionReview).toBe(true);
      expect(current?.snapshot?.reviewRows.length).toBe(4);
      expect(current?.getNutritionReviewState?.()?.state.rows.length).toBe(4);
    });

    const recipe = (await loadVaultContent(createBrowserVaultAdapter(root))).recipes.find((entry) => entry.title === 'Chicken & Black Bean Soup');
    if (!recipe) throw new Error('disposable soup recipe was not loaded');
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('soup recipe adaptation failed');
    const [chickenRef, beansRef, limeRef, saltRef] = adaptation.recipe.adapted.map((entry) => entry.line_ref);
    if (!chickenRef || !beansRef || !limeRef || !saltRef) throw new Error('soup line refs missing');

    let limeSelected!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionSourceSelection']>>;
    await act(async () => {
      for (const selection of [
        { lineRef: chickenRef, fdcId: 8101, portionIndex: 0 },
        { lineRef: beansRef, fdcId: 8102, portionIndex: 0 },
        { lineRef: limeRef, fdcId: 8103, portionIndex: 0 },
        { lineRef: saltRef, fdcId: 8104, portionIndex: 0 },
      ]) {
        const selected = await current!.applyNutritionSourceSelection(selection);
        expect(selected.ok).toBe(true);
        if (selection.lineRef === limeRef) limeSelected = selected;
      }
    });

    expect(limeSelected).toMatchObject({ ok: true, fdc_id: 8103 });
    expect(limeSelected.resolved_grams).toBeCloseTo(10.27, 1);

    let applied!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionReview']>>;
    let saved!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      applied = await current!.applyNutritionReview();
      saved = await current!.saveWorkingRecipe({ via: 'ui' });
    });
    expect(applied).toMatchObject({ ok: true, applied: true });
    expect(saved).toMatchObject({ ok: true, saved: true });

    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const nutrition = persisted.recipes.find((entry) => entry.title === 'Chicken & Black Bean Soup')?.codexNutrition as
      | { readonly status?: string; readonly ingredients?: ReadonlyArray<{ readonly line_ref?: string; readonly amount?: { readonly value?: number } }> }
      | undefined;
    expect(nutrition?.status).toBeTruthy();
    const lime = nutrition?.ingredients?.find((entry) => entry.line_ref === limeRef);
    expect(lime?.amount?.value).toBeCloseTo(10.27, 1);
    expect(JSON.stringify(nutrition)).not.toContain('"value":88');
  }, 120000);
});


describe('ACI-01-F2 — ten-line saved-review continuity', () => {
  beforeEach(() => {
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    settingsValues.clear();
  });
  it('corrects lime from a saved ten-line review while retaining nine unaffected lines and two AI contributions', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci-f2-ten-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Chicken & Black Bean Soup.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const lines = [
      '2 tbsp olive oil',
      '1 cup diced onion',
      '1 tbsp minced garlic',
      '2 cups shredded rotisserie chicken',
      '1 cup canned black beans, drained',
      '4 cups chicken broth',
      '2 tsp ground cumin',
      '2 tsp lime juice',
      '1 pinch saffron threads',
      '1 tbsp chopped parsley',
    ];
    const markdown = [
      '---', 'title: "Chicken & Black Bean Soup"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 4', '---', '# Chicken & Black Bean Soup',
      '## Ingredients', ...lines.map((line) => `- ${line}`),
      '## Instructions', '1. Simmer and serve.', '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable Ten-Line Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 9301, dataType: 'foundation', description: 'Oil, olive', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 14, sequence: 1 }] },
      { fdcId: 9302, dataType: 'foundation', description: 'Onion, raw', portions: [{ amount: 1, measure: 'cup', gram_weight: 160, sequence: 1 }] },
      { fdcId: 9303, dataType: 'foundation', description: 'Garlic, raw', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 9, sequence: 1 }] },
      { fdcId: 9304, dataType: 'foundation', description: 'Chicken, rotisserie', portions: [{ amount: 1, measure: 'cup', gram_weight: 135, sequence: 1 }] },
      { fdcId: 9305, dataType: 'foundation', description: 'Black beans, canned', portions: [{ amount: 1, measure: 'cup', gram_weight: 240, sequence: 1 }] },
      { fdcId: 9306, dataType: 'foundation', description: 'Chicken broth', portions: [{ amount: 1, measure: 'cup', gram_weight: 240, sequence: 1 }] },
      { fdcId: 9307, dataType: 'foundation', description: 'Cumin, ground', portions: [{ amount: 1, measure: 'tsp', gram_weight: 2.1, sequence: 1 }] },
      { fdcId: 9308, dataType: 'foundation', description: 'Lime juice, raw', portions: [
        { amount: 1, measure: 'tsp', gram_weight: 44, sequence: 1 },
        { amount: 1, measure: 'fl oz', gram_weight: 30.8, sequence: 2 },
      ] },
      { fdcId: 9309, dataType: 'foundation', description: 'Saffron' },
      { fdcId: 9310, dataType: 'foundation', description: 'Parsley, fresh' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const network = scriptedNetwork([{ ok: true, kind: 'reply', text: 'Disposable test transport.', proposals: [] }], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    let current: ShisoEntryPoints | null = null;
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
        <CaptureShiso onReady={(value) => { current = value; }} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable Ten-Line Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chicken & Black Bean Soup' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(current?.snapshot?.reviewRows.length).toBe(10));

    const recipe = (await loadVaultContent(createBrowserVaultAdapter(root))).recipes.find((entry) => entry.title === 'Chicken & Black Bean Soup');
    if (!recipe) throw new Error('ten-line soup recipe missing');
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('ten-line soup adaptation failed');
    const refs = adaptation.recipe.adapted.map((entry) => entry.line_ref);
    const limeRef = refs[7]!;
    const fdcIds = [9301, 9302, 9303, 9304, 9305, 9306, 9307, 9308, 9309, 9310];
    let limeWrongSelection!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionSourceSelection']>>;
    await act(async () => {
      for (let index = 0; index < refs.length - 2; index += 1) {
        const selected = await current!.applyNutritionSourceSelection({
          lineRef: refs[index]!,
          fdcId: fdcIds[index]!,
          portionIndex: 0,
        });
        expect(selected.ok).toBe(true);
        if (index === 7) limeWrongSelection = selected;
      }
    });
    expect(limeWrongSelection.resolved_grams).toBeCloseTo(88, 1);

    const contributions = [8, 9].map((index) => ({
      line_ref: refs[index]!,
      ingredient: lines[index]!,
      quantity_basis: 'authored',
      disposition: 'edible' as const,
      exclusion_role: 'none' as const,
      exclusion_assumption: '',
      classification: 'ai_estimate' as const,
      nutrients: { calories: { amount: 10, unit: 'kcal' as const } },
      unknown_nutrients: [],
      assumptions: ['disposable test contribution'],
      confidence: 'medium' as const,
      sources: [],
    }));
    expect(current!.acceptAiNutrition(contributions)).toBe(true);
    await waitFor(() => expect(current!.getNutritionReviewState?.()?.state.aiNutrition?.contributions.length).toBe(2));
    expect(current!.getNutritionReviewState?.()?.state.aiNutrition?.contributions.length).toBe(2);

    let applied!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionReview']>>;
    let saved!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      applied = await current!.applyNutritionReview();
      saved = await current!.saveWorkingRecipe({ via: 'ui' });
    });
    expect(applied).toMatchObject({ ok: true, applied: true });
    expect(saved).toMatchObject({ ok: true, saved: true });
    const first = await loadVaultContent(createBrowserVaultAdapter(root));
    const firstNutrition = first.recipes.find((entry) => entry.title === 'Chicken & Black Bean Soup')?.codexNutrition as any;
    expect(firstNutrition?.status).toBeTruthy();
    expect(firstNutrition?.ai_contributions).toHaveLength(2);
    expect(firstNutrition?.unresolved).toHaveLength(0);

    const corrected = await current!.applyNutritionSourceSelection({ lineRef: limeRef, fdcId: 9308, portionIndex: 1 });
    expect(corrected.ok).toBe(true);
    expect(corrected.resolved_grams).toBeCloseTo(10.27, 1);
    expect(current!.getNutritionReviewState?.()?.state.aiNutrition?.contributions.length).toBe(2);
    await act(async () => {
      applied = await current!.applyNutritionReview();
      saved = await current!.saveWorkingRecipe({ via: 'ui' });
    });
    expect(applied).toMatchObject({ ok: true, applied: true });
    expect(saved).toMatchObject({ ok: true, saved: true });
    const reopened = await loadVaultContent(createBrowserVaultAdapter(root));
    const nutrition = reopened.recipes.find((entry) => entry.title === 'Chicken & Black Bean Soup')?.codexNutrition as any;
    const lime = nutrition?.ingredients?.find((entry: any) => entry.line_ref === limeRef);
    expect(nutrition?.status).toBeTruthy();
    expect(nutrition?.ai_contributions).toHaveLength(2);
    expect(nutrition?.unresolved).toHaveLength(0);
    expect(lime?.amount?.value).toBeCloseTo(10.27, 1);
    expect(JSON.stringify(nutrition)).not.toContain('"value":88');
  }, 120000);

  it('runs the mandu flagship in one Chat conversation and persists the refined draft', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci02-mandu-app-'));
    roots.push(rootPath);
    const placeholderPath = join(rootPath, 'Recipes', 'Dinner', 'Placeholder.md');
    await mkdir(dirname(placeholderPath), { recursive: true });
    await writeFile(placeholderPath, `---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n`, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-02 Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const manduFour = {
      title: 'Pork and Cabbage Mandu',
      description: 'Juicy Korean dumplings with pork, cabbage and a gentle chilli warmth.',
      servings: 4,
      ingredients: [
        { amount: 500, unit: 'g', name: 'ground pork' },
        { amount: 300, unit: 'g', name: 'napa cabbage', preparation: 'finely chopped and salted' },
        { amount: 2, unit: 'tbsp', name: 'gochugaru' },
        { amount: 2, unit: 'tbsp', name: 'soy sauce' },
        { amount: 1, unit: 'tbsp', name: 'toasted sesame oil' },
        { amount: 1, unit: 'tbsp', name: 'ginger', preparation: 'grated' },
        { amount: 3, unit: 'clove', name: 'garlic', preparation: 'grated' },
        { amount: 30, name: 'dumpling wrappers' },
      ],
      steps: [
        { text: 'Salt the cabbage and squeeze out excess water.' },
        { text: 'Mix the pork, cabbage, aromatics and seasonings until sticky.' },
        { text: 'Fill and pleat the wrappers.' },
        { text: 'Steam for 8–10 minutes and serve hot.' },
      ],
    };
    const manduSix = {
      ...manduFour,
      servings: 6,
      ingredients: [
        { amount: 750, unit: 'g', name: 'ground pork' },
        { amount: 450, unit: 'g', name: 'napa cabbage', preparation: 'finely chopped and salted' },
        { amount: 1, unit: 'tbsp', name: 'gochugaru' },
        { amount: 1, unit: 'tbsp', name: 'gochujang' },
        { amount: 3, unit: 'tbsp', name: 'soy sauce' },
        { amount: 1.5, unit: 'tbsp', name: 'toasted sesame oil' },
        { amount: 1.5, unit: 'tbsp', name: 'ginger', preparation: 'grated' },
        { amount: 4, unit: 'clove', name: 'garlic', preparation: 'grated' },
        { amount: 45, name: 'dumpling wrappers' },
      ],
      steps: [
        { text: 'Salt the cabbage and squeeze out excess water.' },
        { text: 'Mix the pork, cabbage, gochugaru, gochujang and aromatics until sticky.' },
        { text: 'Fill and pleat the wrappers.' },
        { text: 'Steam for 8–10 minutes and serve hot with a chilli dipping sauce.' },
      ],
    };

    let generateCall = 0;
    const turnReplies = [
      { ok: true, kind: 'reply', text: 'A great mandu filling balances juicy pork, sweet cabbage, aromatics and enough fat to stay tender.', proposals: [] },
      { ok: true, kind: 'reply', text: 'This is a protein-forward dumpling; cabbage keeps it fresh, but I would not claim exact nutrition totals without calculation.', proposals: [] },
      { ok: true, kind: 'reply', text: 'The recipe is persisted; the saved Markdown is the authority.', proposals: [] },
    ];
    const base = scriptedNetwork(turnReplies, {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [{ enabled: true, configured: true, available: true, capabilities: { structuredOutput: true } }] },
    });
    const network = {
      ...base,
      post: async (path: string, body?: unknown) => {
        if (path === '/api/recipes/generate') {
          const draft = generateCall++ === 0 ? manduFour : manduSix;
          return {
            status: 200,
            ok: true,
            data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-mandu' } },
          };
        }
        return (base as NetworkAdapter).post(path, body);
      },
    } as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-02 Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    };

    await send('What makes a great mandu filling?');
    await screen.findByText(/balances juicy pork/i);
    expect(screen.queryByText('Create with Shiso')).toBeNull();

    await send('Create a pork and cabbage mandu recipe for four people.');
    await screen.findByTestId('shiso-created-recipe-draft');
    const draftText = () => screen.getByTestId('shiso-created-recipe-draft').textContent ?? '';
    expect(draftText()).toContain('Pork and Cabbage Mandu');

    await send('Make it for six people and noticeably spicier, keeping the filling juicy.');
    await waitFor(() => expect(draftText()).toContain('Serves 6'));
    expect(draftText()).toMatch(/gochujang|gochugaru/i);

    await send('How does this fit nutritionally?');
    await screen.findByText(/protein-forward dumpling/i);

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(document.body.textContent).toMatch(/saved successfully to the Vault/i), { timeout: 30000 });

    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const saved = persisted.recipes.find((recipe) => recipe.title === 'Pork and Cabbage Mandu');
    expect(saved).toBeDefined();
    expect(saved?.servings).toBe(6);
    expect(saved?.ingredients.some((ingredient) => /gochujang|gochugaru/i.test(ingredient.original))).toBe(true);
    expect(saved?.instructions.length).toBeGreaterThanOrEqual(4);
  }, 120000);


  it('calculates nutrition in unified Chat without claiming Apply or persistence', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci02-unified-nutrition-'));
    roots.push(rootPath);
    const placeholderPath = join(rootPath, 'Recipes', 'Dinner', 'Placeholder.md');
    await mkdir(dirname(placeholderPath), { recursive: true });
    await writeFile(placeholderPath, `---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n`, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-02 Nutrition Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 7002, dataType: 'foundation', description: 'Salt, table' },
    ]);
    const createdSession = createAdvancedNutritionSession(manifest, records);
    if (!createdSession.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: createdSession.session,
      metadata: createdSession.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));

    const draft = {
      title: 'Buttered Toast',
      servings: 2,
      ingredients: [
        { amount: 57, unit: 'g', name: 'unsalted butter' },
        { amount: 5, unit: 'g', name: 'salt' },
      ],
      steps: [{ text: 'Toast the bread.' }, { text: 'Butter and season.' }],
    };
    let generateCalls = 0;
    const turnScript: Array<Record<string, unknown>> = [];
    let turnIndex = 0;
    const network = {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          generateCalls += 1;
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-toast' } } };
        }
        if (path === '/api/shiso/turn') {
          const data = turnScript[turnIndex] ?? { ok: true, kind: 'reply', text: 'Done.', proposals: [] };
          turnIndex += 1;
          return { status: 200, ok: true, data };
        }
        if (path === '/api/nutrition/product-access') {
          return { status: 200, ok: true, data: { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' } };
        }
        if (path === '/api/providers') {
          return { status: 200, ok: true, data: { providers: [{ enabled: true, configured: true, available: true, capabilities: { structuredOutput: true } }] } };
        }
        return { status: 200, ok: true, data: { ok: true, access: 'entitled', available: true } };
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async () => ({ status: 200, ok: true, data: {} }),
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-02 Nutrition Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    };

    await send('Create a recipe for buttered toast with unsalted butter and salt.');
    await screen.findByTestId('shiso-created-recipe-draft');
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(document.body.textContent).toMatch(/saved successfully to the Vault/i), { timeout: 30000 });
    expect(generateCalls).toBe(1);

    const afterCreate = await loadVaultContent(createBrowserVaultAdapter(root));
    const saved = afterCreate.recipes.find((recipe) => recipe.title === 'Buttered Toast');
    if (!saved) throw new Error('created recipe was not persisted');

    turnScript.push(
      { ok: true, kind: 'tool_request', tool: 'select_vault_recipe', args: { tool: 'select_vault_recipe', recipe_id: saved.id } },
      { ok: true, kind: 'tool_request', tool: 'load_usda_catalog', args: { tool: 'load_usda_catalog' } },
      { ok: true, kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' } },
      { ok: true, kind: 'reply', text: 'The authenticated nutrition review is ready.', proposals: [] },
    );
    await send('Calculate the nutrition for this recipe.');
    await screen.findByText('The authenticated nutrition review is ready.', {}, { timeout: 30000 });
    const afterCalculation = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(afterCalculation.recipes.find((recipe) => recipe.title === 'Buttered Toast')?.codexNutrition).toBeUndefined();

    turnScript.push(
      { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' } },
      { ok: true, kind: 'reply', text: 'Nutrition was applied to the unsaved working recipe.', proposals: [] },
    );
    await send('Apply the validated nutrition review.');
    await screen.findByText(/Advanced Nutrition editing is not enabled/i, {}, { timeout: 30000 });

    // Calculation is not Apply and not persistence. The independent Chat
    // review was prepared, but the deployment entitlement state in this fixture
    // does not authorize Advanced Apply; the Vault must remain unchanged. The
    // existing real-App card test separately proves canonical Apply/Save/reopen.
    const afterApply = await loadVaultContent(createBrowserVaultAdapter(root));
    const stillUnapplied = afterApply.recipes.find((recipe) => recipe.title === 'Buttered Toast');
    expect(stillUnapplied?.codexNutrition).toBeUndefined();
  }, 120000);

  it('scales a saved chicken soup through the trusted executor, honors a non-linear chilli override, and saves with readback', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci03-scale-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Chicken Soup.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Chicken Soup"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 4', '---', '# Chicken Soup',
      '## Ingredients',
      '- 1 tbsp olive oil',
      '- 1 onion, diced',
      '- 2 cups chicken stock',
      '- 2 cups shredded chicken',
      '- 2 tsp chilli flakes',
      '## Instructions',
      '1. Soften the onion in the oil.',
      '2. Add the stock and chicken and simmer for 20 minutes.',
      '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-03 Scale Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    let recipeId = '';
    let stockRef = '';
    let chilliRef = '';
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return {
            status: 200,
            ok: true,
            data: path === '/api/nutrition/product-access'
              ? { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' }
              : path === '/api/providers'
                ? { providers: [] }
                : { ok: true, access: 'entitled', available: true },
          };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const observationData = observation?.['data'] as Record<string, unknown> | undefined;
        switch (step) {
          case 0:
            step += 1;
            return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'search_vault_recipes', args: { tool: 'search_vault_recipes', query: 'Chicken Soup', field: 'title', limit: 10 }, model_invocations_used: 1, tool_calls_used: 1 } };
          case 1: {
            const results = (observationData?.['results'] ?? []) as Array<Record<string, unknown>>;
            recipeId = typeof results[0]?.['id'] === 'string' ? String(results[0]['id']) : '';
            expect(recipeId.length).toBeGreaterThan(0);
            step += 1;
            return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'select_vault_recipe', args: { tool: 'select_vault_recipe', recipe_id: recipeId }, model_invocations_used: 2, tool_calls_used: 2 } };
          }
          case 2:
            step += 1;
            return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_current_recipe', args: { tool: 'get_current_recipe' }, model_invocations_used: 3, tool_calls_used: 3 } };
          case 3: {
            const ingredients = (observationData?.['ingredients'] ?? []) as Array<Record<string, unknown>>;
            stockRef = String(ingredients.find((entry) => String(entry['text'] ?? '').includes('chicken stock'))?.['line_ref'] ?? '');
            chilliRef = String(ingredients.find((entry) => String(entry['text'] ?? '').includes('chilli flakes'))?.['line_ref'] ?? '');
            expect(stockRef.length).toBeGreaterThan(0);
            expect(chilliRef.length).toBeGreaterThan(0);
            step += 1;
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'scale_recipe',
                args: {
                  tool: 'scale_recipe',
                  target_servings: 6,
                  adjustments: [{ line_ref: chilliRef, new_amount: 2 }],
                  instruction_edits: [{ step_index: 1, new_text: 'Add the stock and chicken and simmer for 25 minutes, until the chicken is tender.' }],
                },
                model_invocations_used: 4,
                tool_calls_used: 4,
              },
            };
          }
          case 4:
            expect(observation?.['tool']).toBe('scale_recipe');
            expect(observation?.['ok']).toBe(true);
            expect((observationData?.['serving_change'] as Record<string, unknown>)?.['from']).toBe(4);
            expect((observationData?.['serving_change'] as Record<string, unknown>)?.['to']).toBe(6);
            expect((observationData?.['applied'] as unknown[]).length).toBeGreaterThanOrEqual(4);
            step += 1;
            return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Scaled the soup to six servings, kept the chilli at 2 tsp so it is proportionally spicier, and updated the simmer step. The scaled recipe is unsaved.', proposals: [], model_invocations_used: 5, tool_calls_used: 4 } };
          case 5:
            step += 1;
            return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'save_working_recipe', args: { tool: 'save_working_recipe' }, model_invocations_used: 6, tool_calls_used: 5 } };
          default:
            expect(observation?.['tool']).toBe('save_working_recipe');
            expect(observation?.['ok']).toBe(true);
            return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'The scaled six-serving soup was saved and verified.', proposals: [], model_invocations_used: 7, tool_calls_used: 5 } };
        }
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-03 Scale Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chicken Soup' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    };

    await send('Scale my saved Chicken Soup from four to six servings and make it spicier, then wait for my confirmation before saving.');
    await screen.findByText(/Scaled the soup to six servings/i, {}, { timeout: 30000 });
    const unsaved = await readFile(recipePath, 'utf8');
    expect(unsaved).toContain('servings: 4');
    expect(unsaved).toContain('2 cups chicken stock');

    await send('Save my changes.');
    await screen.findByText(/saved and verified/i, {}, { timeout: 30000 });
    const saved = await readFile(recipePath, 'utf8');
    expect(saved).toContain('servings: 6');
    expect(saved).toContain('3 cups chicken stock');
    expect(saved).toContain('2 tsp chilli flakes');
    expect(saved).toContain('25 minutes');
    const reopened = await loadVaultContent(createBrowserVaultAdapter(root));
    const recipe = reopened.recipes.find((entry) => entry.title === 'Chicken Soup');
    expect(recipe?.servings).toBe(6);
    expect(recipe?.ingredients.find((entry) => entry.original.includes('chicken stock'))?.original).toContain('3 cups');
  }, 120000);

  it('undoes a scale with serving and instruction changes as one coherent recipe operation', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci03-scale-undo-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Chicken Soup.md');
    await mkdir(dirname(recipePath), { recursive: true });
    const markdown = [
      '---', 'title: "Chicken Soup"', 'tags:', '  - food/recipes',
      'category: Dinner', 'servings: 4', '---', '# Chicken Soup',
      '## Ingredients',
      '- 1 tbsp olive oil',
      '- 2 cups chicken stock',
      '- 2 tsp chilli flakes',
      '## Instructions',
      '1. Soften the onion in the oil.',
      '2. Add the stock and simmer for 20 minutes.',
      '',
    ].join('\n');
    await writeFile(recipePath, markdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-03 Scale Undo Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const network = scriptedNetwork([{ ok: true, kind: 'reply', text: 'No provider step required.', proposals: [] }], {
      '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
      '/api/providers': { providers: [] },
    });
    let current: ShisoEntryPoints | null = null;
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
        <CaptureShiso onReady={(value) => { current = value; }} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-03 Scale Undo Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chicken Soup' }));

    const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
    const recipe = loaded.recipes.find((entry) => entry.title === 'Chicken Soup');
    if (!recipe) throw new Error('recipe missing');
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('adaptation failed');
    const chilliRef = adaptation.recipe.adapted[2]!.line_ref;
    await act(async () => {
      const result = await current!.scaleRecipe({
        targetServings: 6,
        adjustments: [{ line_ref: chilliRef, new_amount: 4 }],
        instructionEdits: [{ step_index: 1, new_text: 'Add the stock and simmer for 25 minutes.' }],
      });
      expect(result).toMatchObject({ ok: true, serving_change: { from: 4, to: 6 } });
    });
    await waitFor(() => expect(current?.workingRecipe?.unsaved).toBe(true));
    fireEvent.click(screen.getByTestId('shiso-banner-undo'));
    await waitFor(() => expect(current?.workingRecipe).toBeNull());
    const restored = await readFile(recipePath, 'utf8');
    expect(restored).toContain('servings: 4');
    expect(restored).toContain('2 tsp chilli flakes');
    expect(restored).toContain('20 minutes');
    expect(restored).not.toContain('6 servings');
  }, 120000);

  it('analyzes and applies nutrition to an unsaved generated draft, then saves it with canonical nutrition readback', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci03-draft-nutrition-'));
    roots.push(rootPath);
    const placeholderPath = join(rootPath, 'Recipes', 'Dinner', 'Placeholder.md');
    await mkdir(dirname(placeholderPath), { recursive: true });
    await writeFile(placeholderPath, '---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n', 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-03 Draft Nutrition Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 8801, dataType: 'foundation', description: 'Chicken broth', portions: [{ amount: 1, measure: 'cup', gram_weight: 240, sequence: 1 }] },
      { fdcId: 8802, dataType: 'foundation', description: 'Rice, white, cooked', portions: [{ amount: 1, measure: 'cup', gram_weight: 158, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));

    const draft = {
      title: 'Draft Chicken Rice Bowl',
      description: 'A simple draft for nutrition.',
      servings: 2,
      ingredients: [
        { amount: 2, unit: 'cups', name: 'chicken broth' },
        { amount: 1, unit: 'cup', name: 'white rice', preparation: 'cooked' },
      ],
      steps: [
        { text: 'Warm the broth.' },
        { text: 'Fold in the rice and serve.' },
      ],
    };
    let turnStep = 0;
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path === '/api/recipes/generate') {
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-draft' } } };
        }
        if (path === '/api/nutrition/product-access') {
          return { status: 200, ok: true, data: { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' } };
        }
        if (path === '/api/providers') {
          return { status: 200, ok: true, data: { providers: [] } };
        }
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: { ok: true, access: 'entitled', available: true } };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const observationData = observation?.['data'] as Record<string, unknown> | undefined;
        if (turnStep === 0) {
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        if (turnStep === 1) {
          expect(observation?.['tool']).toBe('run_nutrition_analysis');
          expect(observation?.['ok']).toBe(true);
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' }, model_invocations_used: 2, tool_calls_used: 2 } };
        }
        if (turnStep === 2) {
          expect(observation?.['tool']).toBe('apply_nutrition_review');
          expect(observation?.['ok']).toBe(true);
          expect((observationData?.['working_unsaved'])).toBe(true);
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'The draft nutrition is applied and still unsaved. Saving the draft is a separate explicit step.', proposals: [], model_invocations_used: 3, tool_calls_used: 2 } };
        }
        if (turnStep === 3) {
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        if (turnStep === 4) {
          expect(observation?.['tool']).toBe('run_nutrition_analysis');
          expect(observation?.['ok']).toBe(true);
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' }, model_invocations_used: 2, tool_calls_used: 2 } };
        }
        expect(observation?.['tool']).toBe('apply_nutrition_review');
        expect(observation?.['ok']).toBe(true);
        turnStep += 1;
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'The improved draft nutrition is recalculated and applied, and it is still unsaved.', proposals: [], model_invocations_used: 3, tool_calls_used: 2 } };
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoNutritionBundleLoaderOverride={loader}
          shisoSettingsAdapterOverride={settings}
        />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-03 Draft Nutrition Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    };

    await send('Create a simple chicken and rice bowl for two people.');
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 30000 });
    await send('Analyze the nutrition for this draft.');
    await screen.findByText(/draft nutrition is applied and still unsaved/i, {}, { timeout: 30000 });

    // Improve the draft after the first review. The content change invalidates
    // the old calculated/applied review; the next turn must re-analyze the new
    // revision and apply it rather than carry stale nutrition into the save.
    fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
    const ingredientEditor = await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement;
    fireEvent.change(ingredientEditor, { target: { value: '3 cups chicken broth\n1 cup white rice, cooked' } });
    await send('Analyze the nutrition again and apply it.');
    await screen.findByText(/improved draft nutrition is recalculated and applied/i, {}, { timeout: 30000 });

    await send('Save it.');
    await waitFor(() => expect(document.body.textContent).toMatch(/saved successfully to the Vault/i), { timeout: 30000 });
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const saved = persisted.recipes.find((entry) => entry.title === 'Draft Chicken Rice Bowl');
    expect(saved).toBeDefined();
    expect(saved?.codexNutrition).toMatchObject({ status: 'complete' });
    expect(saved?.ingredients.find((entry) => entry.original.includes('chicken broth'))?.original).toContain('3 cups');
    const savedMarkdown = await readFile(join(rootPath, 'Draft Chicken Rice Bowl.md'), 'utf8');
    expect(savedMarkdown).toContain('codex_nutrition:');
  }, 120000);

  it('does not carry an applied draft nutrition block across a newer draft revision', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci03-draft-stale-'));
    roots.push(rootPath);
    const placeholderPath = join(rootPath, 'Recipes', 'Dinner', 'Placeholder.md');
    await mkdir(dirname(placeholderPath), { recursive: true });
    await writeFile(placeholderPath, '---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n', 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-03 Draft Stale Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 9101, dataType: 'foundation', description: 'Chicken broth', portions: [{ amount: 1, measure: 'cup', gram_weight: 240, sequence: 1 }] },
      { fdcId: 9102, dataType: 'foundation', description: 'Rice, white, cooked', portions: [{ amount: 1, measure: 'cup', gram_weight: 158, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));
    const draft = {
      title: 'Draft Stale Nutrition Bowl',
      servings: 2,
      ingredients: [
        { amount: 2, unit: 'cups', name: 'chicken broth' },
        { amount: 1, unit: 'cup', name: 'white rice', preparation: 'cooked' },
      ],
      steps: [{ text: 'Warm the broth.' }, { text: 'Fold in the rice.' }],
    };
    let step = 0;
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path === '/api/recipes/generate') {
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-draft' } } };
        }
        if (path === '/api/nutrition/product-access') {
          return { status: 200, ok: true, data: { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' } };
        }
        if (path === '/api/providers') return { status: 200, ok: true, data: { providers: [] } };
        if (path !== '/api/shiso/turn') return { status: 200, ok: true, data: { ok: true, access: 'entitled', available: true } };
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        if (step === 1) {
          expect(observation?.['tool']).toBe('run_nutrition_analysis');
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' }, model_invocations_used: 2, tool_calls_used: 2 } };
        }
        expect(observation?.['tool']).toBe('apply_nutrition_review');
        expect(observation?.['ok']).toBe(true);
        step += 1;
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'The draft nutrition is applied and unsaved.', proposals: [], model_invocations_used: 3, tool_calls_used: 2 } };
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-03 Draft Stale Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    };
    await send('Create a simple chicken and rice bowl for two.');
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 30000 });
    await send('Analyze and apply the nutrition for this draft.');
    await screen.findByText(/draft nutrition is applied and unsaved/i, {}, { timeout: 30000 });

    fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
    const ingredientEditor = await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement;
    fireEvent.change(ingredientEditor, { target: { value: '3 cups chicken broth\n1 cup white rice, cooked' } });
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(document.body.textContent).toMatch(/saved successfully to the Vault/i), { timeout: 30000 });

    const savedMarkdown = await readFile(join(rootPath, 'Draft Stale Nutrition Bowl.md'), 'utf8');
    expect(savedMarkdown).toContain('3 cups chicken broth');
    expect(savedMarkdown).not.toContain('codex_nutrition:');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    expect(persisted.recipes.find((entry) => entry.title === 'Draft Stale Nutrition Bowl')?.codexNutrition).toBeUndefined();
  }, 120000);

  it('completes live-style AI nutrition on a draft through run_nutrition_analysis and carries it through save', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci03-draft-ai-'));
    roots.push(rootPath);
    const placeholderPath = join(rootPath, 'Recipes', 'Dinner', 'Placeholder.md');
    await mkdir(dirname(placeholderPath), { recursive: true });
    await writeFile(placeholderPath, '---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n', 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-03 Draft AI Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const { manifest, records } = buildMatchingBundle([
      { fdcId: 8901, dataType: 'foundation', description: 'Chicken broth', portions: [{ amount: 1, measure: 'cup', gram_weight: 240, sequence: 1 }] },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture USDA session failed');
    const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
      ok: true,
      session: created.session,
      metadata: created.session.metadata(),
      attribution: USDA_ATTRIBUTION,
    }));

    const draft = {
      title: 'Draft Gochujang Broth Bowl',
      servings: 2,
      ingredients: [
        { amount: 2, unit: 'cups', name: 'chicken broth' },
        { amount: 1, unit: 'tbsp', name: 'gochujang' },
      ],
      steps: [{ text: 'Warm the broth and whisk in the gochujang.' }],
    };
    let turnStep = 0;
    let nutritionRequestCount = 0;
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path === '/api/recipes/generate') {
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-draft' } } };
        }
        if (path === '/api/nutrition/product-access') {
          return { status: 200, ok: true, data: { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' } };
        }
        if (path === '/api/providers') {
          return { status: 200, ok: true, data: { providers: [] } };
        }
        if (path === '/api/shiso/nutrition') {
          nutritionRequestCount += 1;
          const request = body as {
            recipe: { title: string; servings: number; ingredients: Array<{ line_ref: string; text: string }>; instructions: string[] };
            target_line_refs?: string[];
          };
          const targetRef = request.target_line_refs?.[0] ?? request.recipe.ingredients[request.recipe.ingredients.length - 1]!.line_ref;
          const targetLine = request.recipe.ingredients.find((line) => line.line_ref === targetRef) ?? request.recipe.ingredients[0]!;
          const canonical = JSON.stringify({
            title: request.recipe.title.slice(0, 200),
            servings: request.recipe.servings,
            ingredients: request.recipe.ingredients,
            instructions: request.recipe.instructions,
          });
          const digest = createHash('sha256').update(canonical).digest('hex');
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              recipe_digest: digest,
              servings: request.recipe.servings,
              contributions: [{
                line_ref: targetLine.line_ref,
                ingredient: targetLine.text,
                quantity_basis: 'One level tablespoon, estimated at about 17 g, used in the recipe.',
                weight_grams: 17,
                classification: 'ai_estimate',
                confidence: 'medium',
                disposition: 'edible',
                exclusion_role: 'none',
                exclusion_assumption: '',
                nutrients: {
                  calories: { amount: 35, unit: 'kcal' },
                  protein: { amount: 1, unit: 'g' },
                  carbohydrates: { amount: 7, unit: 'g' },
                  fat: { amount: 0.3, unit: 'g' },
                  fiber: { amount: 0.5, unit: 'g' },
                  sodium: { amount: 450, unit: 'mg' },
                },
                unknown_nutrients: [],
                assumptions: ['Estimated from a typical commercial gochujang paste; sodium and carbohydrate content vary by brand.'],
                sources: [],
              }],
            },
          };
        }
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: { ok: false, message: 'Not available in this fixture.' } };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const observationData = observation?.['data'] as Record<string, unknown> | undefined;
        if (turnStep === 0) {
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'run_nutrition_analysis', args: { tool: 'run_nutrition_analysis' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        if (turnStep === 1) {
          expect(observation?.['tool']).toBe('run_nutrition_analysis');
          expect(observation?.['ok']).toBe(true);
          expect(observationData?.['ai_estimated']).toBe(1);
          expect(nutritionRequestCount).toBeGreaterThan(0);
          turnStep += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' }, model_invocations_used: 2, tool_calls_used: 2 } };
        }
        expect(observation?.['tool']).toBe('apply_nutrition_review');
        expect(observation?.['ok']).toBe(true);
        turnStep += 1;
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'The draft nutrition is complete and applied but still unsaved.', proposals: [], model_invocations_used: 3, tool_calls_used: 2 } };
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoNutritionBundleLoaderOverride={loader} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-03 Draft AI Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (message: string) => {
      fireEvent.change(composer, { target: { value: message } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    };

    await send('Create a simple gochujang broth bowl for two people.');
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 30000 });
    await send('Complete the nutrition for this draft.');
    await screen.findByText(/draft nutrition is complete and applied but still unsaved/i, {}, { timeout: 30000 });

    await send('Save it.');
    await waitFor(() => expect(document.body.textContent).toMatch(/saved successfully to the Vault/i), { timeout: 30000 });
    const persisted = await loadVaultContent(createBrowserVaultAdapter(root));
    const saved = persisted.recipes.find((entry) => entry.title === 'Draft Gochujang Broth Bowl');
    expect(saved).toBeDefined();
    expect(saved?.codexNutrition).toBeTruthy();
    expect(JSON.stringify(saved?.codexNutrition)).toContain('ai_estimate');
    const savedMarkdown = await readFile(join(rootPath, 'Draft Gochujang Broth Bowl.md'), 'utf8');
    expect(savedMarkdown).toContain('codex_nutrition:');
    expect(savedMarkdown).toContain('ai_estimate');
  }, 120000);

  it('plans meals and prepares an aggregated shopping list through the real App and Vault', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-quiet-week-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Chicken Soup.md'), `---
title: "Chicken Soup"
tags:
  - food/recipes
category: Dinner
servings: 4
---
# Chicken Soup
## Ingredients
- 2 cups chicken broth
- 1 lb chicken thighs
- 2 cloves garlic
## Instructions
1. Simmer until the chicken is cooked.
`, 'utf8');
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Tomato Pasta.md'), `---
title: "Tomato Pasta"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Tomato Pasta
## Ingredients
- 1 cup chicken broth
- 1 can tomatoes
- 1 tbsp olive oil
## Instructions
1. Simmer the sauce and toss with pasta.
`, 'utf8');
    await writeFile(join(rootPath, 'Meal Plan.md'), `---
type: meal-plan
---

## Monday
- **Lunch**: [[Old Lunch]]

## Tuesday

## Wednesday

## Thursday

## Friday

## Saturday

## Sunday
`, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List

## Custom
- [ ] coffee
`, 'utf8');

    const root = new DiskDirectoryHandle('Disposable ACI-05 Quiet Week Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    const turns: Array<Record<string, unknown>> = [];
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return {
            status: 200,
            ok: true,
            data: path === '/api/providers'
              ? { providers: [] }
              : { ok: true, access: 'entitled', available: true },
          };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        turns.push(request);
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 1) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [
                  { day: 'Monday', meal: 'dinner', recipe_title: 'Chicken Soup', servings: 2 },
                  { day: 'Tuesday', meal: 'dinner', recipe_title: 'Tomato Pasta', servings: 2 },
                ],
                shopping: {},
              },
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'Planned Chicken Soup and Tomato Pasta for two and prepared the aggregated shopping list.',
            proposals: [],
          },
        };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App
          shisoNetworkAdapterOverride={network}
          shisoSettingsAdapterOverride={settings}
        />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-05 Quiet Week Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Plan two dinners for two people using my saved recipes and prepare my shopping list.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await approvePendingKitchenTask();
    await screen.findByText('Planned Chicken Soup and Tomato Pasta for two and prepared the aggregated shopping list.', {}, { timeout: 30000 });

    const planned = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(planned).toContain('[[Old Lunch]]');
    expect(planned).toContain('[[Chicken Soup]] (serves 2)');
    expect(planned).toContain('[[Tomato Pasta]] (serves 2)');

    const shopping = await readFile(join(rootPath, 'Shopping List.md'), 'utf8');
    expect(shopping).toContain('## Custom');
    expect(shopping).toContain('coffee');
    expect(shopping.toLowerCase()).toContain('chicken broth');
    expect(shopping.toLowerCase()).toContain('tomatoes');
    const brothLines = shopping.split('\n').filter((line) => line.toLowerCase().includes('chicken broth'));
    expect(brothLines).toHaveLength(1);
    expect(turns).toHaveLength(3);
  }, 120000);


  it('still requires consolidated approval for a later kitchen task after an explicit Vault-scoped plan grant', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci06-autonomy-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Chicken.md'), `---
title: "Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Chicken
## Ingredients
- 2 chicken thighs
## Instructions
1. Sear the chicken.
`, 'utf8');
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Rice.md'), `---
title: "Rice"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Rice
## Ingredients
- 1 cup rice
## Instructions
1. Cook the rice.
`, 'utf8');
    await writeFile(join(rootPath, 'Meal Plan.md'), `---
type: meal-plan
---

# 🍽️ Meal Plan
`, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List
`, 'utf8');

    const root = new DiskDirectoryHandle('Disposable ACI-06 Autonomy Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return {
            status: 200,
            ok: true,
            data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true },
          };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 1) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Chicken', servings: 2 }],
              },
            },
          };
        }
        if (step === 2) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Monday is Chicken.', proposals: [] } };
        }
        if (step === 3) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 4) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Rice', servings: 2 }],
              },
            },
          };
        }
        if (step === 5) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Monday is Rice, under your kitchen grant.', proposals: [] } };
        }
        if (step === 6) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 7) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Chicken', servings: 2 }],
              },
            },
          };
        }
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Monday was left unchanged.', proposals: [] } };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-06 Autonomy Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Plan Monday dinner with Chicken for two.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await approvePendingKitchenTask();
    await screen.findByText('Monday is Chicken.', {}, { timeout: 30000 });

    fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-toggle'));
    const planSwitch = await screen.findByTestId('shiso-kitchen-autonomy-plan');
    fireEvent.click(planSwitch);
    await waitFor(() => expect(planSwitch.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-toggle'));

    fireEvent.change(composer, { target: { value: 'Plan Rice for Monday dinner for two.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const grantCard = await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 30000 });
    expect(grantCard.textContent).toContain('Rice');
    await approvePendingKitchenTask();
    await screen.findByText('Monday is Rice, under your kitchen grant.', {}, { timeout: 30000 });
    expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull();
    const receipt = await screen.findByTestId('shiso-kitchen-receipt');
    expect(receipt.textContent).toContain('You approved this');
    const plan = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(plan).toContain('Rice');

    // Revocation is immediate and returns the next task to explicit review.
    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-toggle'));
    fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-revoke'));
    await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-plan').getAttribute('aria-checked')).toBe('false'));
    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-toggle'));

    fireEvent.change(composer, { target: { value: 'Swap Monday dinner back to Chicken.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 30000 });
    fireEvent.click(screen.getByTestId('shiso-kitchen-approval-cancel'));
    await waitFor(() => expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull(), { timeout: 30000 });
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), { timeout: 30000 });
    const afterRevoke = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(afterRevoke).toContain('Rice');
    expect(afterRevoke).not.toContain('Chicken]]');
  }, 120000);

  it('does not let a pending grant resurrect authority across a Vault replacement', async () => {
    await hydrateAiSelections(settings);
    const rootA = await mkdtemp(join('/tmp', 'tkc-aci06f1-vault-a-'));
    const rootB = await mkdtemp(join('/tmp', 'tkc-aci06f1-vault-b-'));
    roots.push(rootA, rootB);
    for (const [root, name] of [[rootA, 'Vault A'], [rootB, 'Vault B']] as const) {
      await mkdir(join(root, 'Recipes', 'Dinner'), { recursive: true });
      await writeFile(join(root, 'Recipes', 'Dinner', `${name}.md`), `---
title: "${name}"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# ${name}
## Ingredients
- 2 chicken thighs
## Instructions
1. Sear the chicken.
`, 'utf8');
      await writeFile(join(root, 'Meal Plan.md'), `---
type: meal-plan
---

# 🍽️ Meal Plan
`, 'utf8');
      await writeFile(join(root, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List
`, 'utf8');
    }
    const handleA = new DiskDirectoryHandle('Disposable ACI-06-F1 Vault A', rootA);
    const handleB = new DiskDirectoryHandle('Disposable ACI-06-F1 Vault B', rootB);
    let picks = 0;
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => (picks++ === 0 ? handleA : handleB);

    const originalSet = settings.set;
    let releaseKitchenSet: (() => void) | null = null;
    let kitchenSetStarted = false;
    const gate = new Promise<void>((resolve) => { releaseKitchenSet = resolve; });
    const setSpy = vi.spyOn(settings, 'set').mockImplementation((async (key: string, value: unknown) => {
      if (key === SHISO_KITCHEN_AUTHORITY_SETTING) {
        kitchenSetStarted = true;
        await gate;
      }
      return originalSet(key as never, value as never);
    }) as never);

    try {
      render(
        <ShisoEntryProvider>
          <App shisoNetworkAdapterOverride={{ post: async () => ({ status: 200, ok: true, data: { ok: true } }), get: async () => ({ status: 200, ok: true, data: { ok: true } }), request: async () => ({ status: 200, ok: true, data: { ok: true } }) } as unknown as NetworkAdapter} shisoSettingsAdapterOverride={settings} />
        </ShisoEntryProvider>,
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
      fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
      await screen.findByText(/Connected live to vault "Disposable ACI-06-F1 Vault A"/, {}, { timeout: 15000 });
      fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

      fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-toggle'));
      fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-plan'));
      await waitFor(() => expect(kitchenSetStarted).toBe(true));

      const closeShiso = screen.queryByRole('button', { name: 'Close Shiso' })
        ?? screen.getByRole('button', { name: 'Close SHISO workspace' });
      fireEvent.click(closeShiso);

      const vaultSettings = await screen.findByText('Vault Settings', {}, { timeout: 15000 });
      fireEvent.click(vaultSettings.closest('button') ?? vaultSettings);
      fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
      // The second selection has started its authority revocation; release the
      // old grant write now. Its completion must not activate the grant for B.
      releaseKitchenSet?.();
      await screen.findByText(/Connected live to vault "Disposable ACI-06-F1 Vault B"/, {}, { timeout: 20000 });
      expect(settingsValues.get(SHISO_KITCHEN_AUTHORITY_SETTING)).toBeUndefined();
    } finally {
      setSpy.mockRestore();
    }
  }, 120000);

  it('removes a permission scope immediately while a provider proposal and settings write are outstanding', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci06f1r1-scope-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Chicken.md'), `---
title: "Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Chicken
## Ingredients
- 2 chicken thighs
## Instructions
1. Sear the chicken.
`, 'utf8');
    await writeFile(join(rootPath, 'Meal Plan.md'), `---
type: meal-plan
---

# 🍽️ Meal Plan
`, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List
`, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-06-F1-R1 Scope Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    let releaseProposal: (() => void) | null = null;
    let proposalPending = false;
    const proposalGate = new Promise<void>((resolve) => { releaseProposal = resolve; });
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return {
            status: 200,
            ok: true,
            data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true },
          };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 1) {
          step += 1;
          proposalPending = true;
          await proposalGate;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Chicken', servings: 2 }],
                shopping: {},
              },
            },
          };
        }
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Nothing changed.', proposals: [] } };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-06-F1-R1 Scope Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    // Explicitly grant both scopes first.
    fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-toggle'));
    const planSwitch = await screen.findByTestId('shiso-kitchen-autonomy-plan');
    fireEvent.click(planSwitch);
    await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-plan').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-shopping'));
    await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-shopping').getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-toggle'));

    const originalSet = settings.set;
    let releaseKitchenSet: (() => void) | null = null;
    let kitchenSetStarted = false;
    const settingsGate = new Promise<void>((resolve) => { releaseKitchenSet = resolve; });
    const setSpy = vi.spyOn(settings, 'set').mockImplementation((async (key: string, value: unknown) => {
      if (key === SHISO_KITCHEN_AUTHORITY_SETTING) {
        kitchenSetStarted = true;
        await settingsGate;
      }
      return originalSet(key as never, value as never);
    }) as never);

    try {
      const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
      fireEvent.change(composer, { target: { value: 'Plan Monday dinner and prepare the shopping list.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(proposalPending).toBe(true));

      // Remove shopping while the provider proposal is outstanding.
      fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-toggle'));
      fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-shopping'));
      await waitFor(() => expect(kitchenSetStarted).toBe(true));
      releaseProposal?.();

      const card = await screen.findByTestId('shiso-kitchen-approval', {}, { timeout: 15000 });
      expect(card.textContent).toContain('Shopping list');
      expect(screen.queryByTestId('shiso-kitchen-receipt')).toBeNull();

      releaseKitchenSet?.();
      await waitFor(() => {
        const record = settingsValues.get(SHISO_KITCHEN_AUTHORITY_SETTING) as { scopes?: { plan?: boolean; shopping?: boolean } } | undefined;
        expect(record?.scopes?.plan).toBe(true);
        expect(record?.scopes?.shopping).toBe(false);
      });
      expect(screen.getByTestId('shiso-kitchen-approval')).toBe(card);
      fireEvent.click(screen.getByTestId('shiso-kitchen-approval-cancel'));
      await waitFor(() => expect(screen.queryByTestId('shiso-kitchen-approval')).toBeNull());
    } finally {
      setSpy.mockRestore();
    }
  }, 120000);

  it('opens Cooking Mode and starts an existing timer with a real receipt', async () => {
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-chefs-counter-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Skillet Chicken.md'), `---
title: "Skillet Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Skillet Chicken
## Ingredients
- 2 chicken thighs
- 1 tbsp olive oil
## Instructions
1. Sear the chicken for 10 minutes, then rest it.
`, 'utf8');

    const root = new DiskDirectoryHandle('Disposable ACI-05 Chef Counter Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    const turns: Array<Record<string, unknown>> = [];
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true } };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        turns.push(request);
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 1) {
          step += 1;
          const contextData = (((request['observation'] ?? {}) as Record<string, unknown>)['data'] ?? {}) as Record<string, unknown>;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: contextData['plan_revision'],
                expected_shopping_revision: contextData['shopping_revision'],
                cooking: { recipe_title: 'Skillet Chicken', servings: 2 },
                timers: [{
                  action: 'start',
                  label: 'Sear chicken',
                  minutes: 10,
                  recipe_title: 'Skillet Chicken',
                  semantic_key: 'skillet::step:1',
                }],
              },
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'Cooking Mode is open and the sear timer is running.',
            proposals: [],
          },
        };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-05 Chef Counter Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Help me cook this dinner and start the sear timer.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await approvePendingKitchenTask();
    await screen.findByText('Cooking Mode is open and the sear timer is running.', {}, { timeout: 30000 });

    const timerTurn = turns.find((turn) => {
      const observation = turn['observation'] as Record<string, unknown> | undefined;
      return observation?.['tool'] === 'propose_kitchen_task';
    });
    const timerObservation = (timerTurn?.['observation'] ?? {}) as Record<string, unknown>;
    const timerData = (timerObservation['data'] ?? {}) as Record<string, unknown>;
    const receipts = Array.isArray(timerData['receipts']) ? timerData['receipts'] as Array<Record<string, unknown>> : [];
    const receiptData = receipts.map((entry) => (entry['data'] ?? {}) as Record<string, unknown>);
    const timer = (receiptData.find((entry) => entry['timer'] !== undefined)?.['timer'] ?? {}) as Record<string, unknown>;
    expect(timerObservation['ok']).toBe(true);
    expect(timer['label']).toBe('Sear chicken');
    expect(timer['running']).toBe(true);
    expect(timer['remaining_seconds']).toBeGreaterThan(0);
    expect(timer['id']).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Exit cooking mode' }, { timeout: 10000 }));
    await screen.findByText(/Active Kitchen Timers \(1\)/);
    expect(screen.getAllByText(/Sear chicken/).length).toBeGreaterThan(0);
  }, 120000);


  it('reports a failed canonical Meal Plan write as failed and does not claim persistence', async () => {
    failWriteSuffixes.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-write-failure-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Write Failure Chicken.md'), `---
title: "Write Failure Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Write Failure Chicken
## Ingredients
- 2 chicken thighs
## Instructions
1. Cook the chicken.
`, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-05 Write Failure Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    const turns: Array<Record<string, unknown>> = [];
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true } };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        turns.push(request);
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 1) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Write Failure Chicken', servings: 2 }],
              },
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: { ok: true, kind: 'reply', text: 'The plan was applied in the app, but the Vault save failed; nothing was persisted.', proposals: [] },
        };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-05 Write Failure Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    failWriteSuffixes.add('Meal Plan.md');
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Plan a dinner for Monday and save it.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await approvePendingKitchenTask();
    await screen.findByText('The plan was applied in the app, but the Vault save failed; nothing was persisted.', {}, { timeout: 30000 });

    const updateTurn = turns.find((turn) => {
      const observation = turn['observation'] as Record<string, unknown> | undefined;
      return observation?.['tool'] === 'propose_kitchen_task';
    });
    const updateObservation = (updateTurn?.['observation'] ?? {}) as Record<string, unknown>;
    const updateReceipts = Array.isArray(((updateObservation['data'] ?? {}) as Record<string, unknown>)['receipts'])
      ? (((updateObservation['data'] ?? {}) as Record<string, unknown>)['receipts'] as Array<Record<string, unknown>>)
      : [];
    const planReceipt = (updateReceipts[0]?.['data'] ?? {}) as Record<string, unknown>;
    expect(updateObservation['ok']).toBe(true);
    expect(planReceipt['persisted']).toBe(false);
    expect(planReceipt['persistence']).toBe('failed');
    expect(planReceipt['partial']).toBe(true);

    const persisted = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(persisted).not.toContain('Write Failure Chicken');
  }, 120000);

  it('reports a failed canonical Shopping List write as failed and does not claim persistence', async () => {
    failWriteSuffixes.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-shopping-write-failure-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Shopping Failure Chicken.md'), `---
title: "Shopping Failure Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Shopping Failure Chicken
## Ingredients
- 2 chicken thighs
- 1 lemon
## Instructions
1. Cook the chicken.
`, 'utf8');
    await writeFile(join(rootPath, 'Meal Plan.md'), `---
type: meal-plan
---

## Monday

## Tuesday

## Wednesday

## Thursday

## Friday

## Saturday

## Sunday
`, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List

## Custom
- coffee
`, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-05 Shopping Failure Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    let step = 0;
    const turns: Array<Record<string, unknown>> = [];
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true } };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        turns.push(request);
        const observation = request['observation'] as Record<string, unknown> | undefined;
        const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
        if (step === 0) {
          step += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
        }
        if (step === 1) {
          step += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'propose_kitchen_task',
              args: {
                tool: 'propose_kitchen_task',
                expected_plan_revision: data['plan_revision'],
                expected_shopping_revision: data['shopping_revision'],
                plan_edits: [{ day: 'Monday', meal: 'dinner', recipe_title: 'Shopping Failure Chicken', servings: 2 }],
                shopping: {},
              },
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: { ok: true, kind: 'reply', text: 'The plan and shopping list changed in the app, but the shopping list Vault save failed; nothing was persisted to the note.', proposals: [] },
        };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-05 Shopping Failure Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    failWriteSuffixes.add('Shopping List.md');
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Plan Monday dinner and prepare the shopping list.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await approvePendingKitchenTask();
    await screen.findByText('The plan and shopping list changed in the app, but the shopping list Vault save failed; nothing was persisted to the note.', {}, { timeout: 30000 });

    const updateTurn = turns.find((turn) => {
      const observation = turn['observation'] as Record<string, unknown> | undefined;
      return observation?.['tool'] === 'propose_kitchen_task';
    });
    const updateData = (((updateTurn?.['observation'] ?? {}) as Record<string, unknown>)['data'] ?? {}) as Record<string, unknown>;
    const updateReceipts = Array.isArray(updateData['receipts']) ? updateData['receipts'] as Array<Record<string, unknown>> : [];
    expect(updateReceipts.length).toBeGreaterThan(0);

    const prepareTurn = turns.find((turn) => {
      const observation = turn['observation'] as Record<string, unknown> | undefined;
      return observation?.['tool'] === 'propose_kitchen_task';
    });
    const prepareObservation = (prepareTurn?.['observation'] ?? {}) as Record<string, unknown>;
    const prepareReceipts = Array.isArray(((prepareObservation['data'] ?? {}) as Record<string, unknown>)['receipts'])
      ? (((prepareObservation['data'] ?? {}) as Record<string, unknown>)['receipts'] as Array<Record<string, unknown>>)
      : [];
    const shoppingReceipt = (prepareReceipts[prepareReceipts.length - 1]?.['data'] ?? {}) as Record<string, unknown>;
    expect(prepareObservation['ok']).toBe(true);
    expect(shoppingReceipt['persisted']).toBe(false);
    expect(shoppingReceipt['persistence']).toBe('failed');
    expect(shoppingReceipt['partial']).toBe(true);

    const persistedShopping = await readFile(join(rootPath, 'Shopping List.md'), 'utf8');
    expect(persistedShopping).not.toContain('chicken thighs');
    const persistedPlan = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(persistedPlan).toContain('Shopping Failure Chicken');
  }, 120000);


  it('persists kitchen provenance and exact recipe identity across a fresh App reload', async () => {
    failWriteSuffixes.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-persistence-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner', 'Weeknight'), { recursive: true });
    await mkdir(join(rootPath, 'Recipes', 'Dinner', 'Weekend'), { recursive: true });
    const chickenFrontmatter = (label: string, amount: string) => `---
title: "Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# ${label}
## Ingredients
- ${amount} chicken thighs
- 1 lemon
## Instructions
1. Roast the chicken.
`;
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Weeknight', 'Chicken.md'), chickenFrontmatter('Weeknight Chicken', '1 lb'), 'utf8');
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Weekend', 'Chicken.md'), chickenFrontmatter('Weekend Chicken', '2 lb'), 'utf8');
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Pasta.md'), `---
title: "Pasta"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Pasta
## Ingredients
- 1 can tomatoes
- 1 tbsp olive oil
## Instructions
1. Simmer the sauce.
`, 'utf8');
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Rice Bowl.md'), `---
title: "Rice Bowl"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Rice Bowl
## Ingredients
- 1 cup rice
- 1 avocado
## Instructions
1. Cook the rice.
`, 'utf8');
    await writeFile(join(rootPath, 'Meal Plan.md'), `---
type: meal-plan
---

## Monday
- **Lunch**: [[Old Lunch]]

## Tuesday

## Wednesday

## Thursday

## Friday

## Saturday

## Sunday
`, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List

## Custom
- [x] coffee
`, 'utf8');

    const root = new DiskDirectoryHandle('Disposable ACI-05 Persistence Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const weekendChickenId = 'Recipes/Dinner/Weekend/Chicken.md';
    const pastaId = 'Recipes/Dinner/Pasta.md';
    const riceId = 'Recipes/Dinner/Rice Bowl.md';
    const encoded = (value: string) => encodeURIComponent(value).replace(/-/g, '%2D');

    const runPhase = async (phase: 1 | 2) => {
      let step = 0;
      const turns: Array<Record<string, unknown>> = [];
      const network = {
        post: async (path: string, body?: unknown) => {
          if (path !== '/api/shiso/turn') {
            return { status: 200, ok: true, data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true } };
          }
          const request = (body ?? {}) as Record<string, unknown>;
          turns.push(request);
          const observation = request['observation'] as Record<string, unknown> | undefined;
          const data = (observation?.['data'] ?? {}) as Record<string, unknown>;
          if (step === 0) {
            step += 1;
            return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'get_kitchen_context', args: { tool: 'get_kitchen_context' } } };
          }
          if (step === 1) {
            step += 1;
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'propose_kitchen_task',
                args: {
                  tool: 'propose_kitchen_task',
                  expected_plan_revision: data['plan_revision'],
                  expected_shopping_revision: data['shopping_revision'],
                  plan_edits: phase === 1
                    ? [
                        { day: 'Monday', meal: 'dinner', recipe_id: weekendChickenId, servings: 2 },
                        { day: 'Tuesday', meal: 'dinner', recipe_id: pastaId, servings: 2 },
                      ]
                    : [{ day: 'Tuesday', meal: 'dinner', recipe_id: riceId, servings: 2 }],
                  shopping: {},
                },
              },
            };
          }
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'reply',
              text: phase === 1
                ? 'Saved the exact Chicken recipe and the shopping list.'
                : 'Revised Tuesday and refreshed the shopping list.',
              proposals: [],
            },
          };
        },
        get: async () => ({ status: 200, ok: true, data: { ok: true } }),
        request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
      } as unknown as NetworkAdapter;

      render(
        <ShisoEntryProvider>
          <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
        </ShisoEntryProvider>,
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
      fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
      await screen.findByText(/Connected live to vault "Disposable ACI-05 Persistence Vault"/, {}, { timeout: 15000 });
      fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
      const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
      fireEvent.change(composer, { target: { value: phase === 1 ? 'Plan Chicken and Pasta for two dinners and prepare my shopping list.' : 'Replace Tuesday with Rice Bowl and refresh the shopping list.' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await approvePendingKitchenTask();
      await screen.findByText(phase === 1 ? 'Saved the exact Chicken recipe and the shopping list.' : 'Revised Tuesday and refreshed the shopping list.', {}, { timeout: 30000 });
      return turns;
    };

    await runPhase(1);
    const planAfterSave = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(planAfterSave).toContain('<!-- shiso-recipe:');
    expect(planAfterSave).toContain(encoded(weekendChickenId));
    const shoppingAfterSave = await readFile(join(rootPath, 'Shopping List.md'), 'utf8');
    expect(shoppingAfterSave).toContain('<!-- shiso-sources:');
    expect(shoppingAfterSave).toContain('[x] coffee');
    expect(shoppingAfterSave).toContain('907.18 g chicken thighs');
    expect(shoppingAfterSave).not.toContain('453.59 g chicken thighs');
    expect(shoppingAfterSave).toContain('tomatoes');

    cleanup();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();

    const phase2Turns = await runPhase(2);
    const kitchenContext = (((phase2Turns[1]?.['observation'] ?? {}) as Record<string, unknown>)['data'] ?? {}) as Record<string, unknown>;
    const contextPlan = Array.isArray(kitchenContext['meal_plan']) ? kitchenContext['meal_plan'] as Array<Record<string, unknown>> : [];
    expect(contextPlan.find((slot) => slot['day'] === 'Monday' && slot['meal'] === 'dinner')?.['recipe_id']).toBe(weekendChickenId);
    expect(contextPlan.find((slot) => slot['day'] === 'Tuesday' && slot['meal'] === 'dinner')?.['recipe_id']).toBe(pastaId);
    const planAfterReload = await readFile(join(rootPath, 'Meal Plan.md'), 'utf8');
    expect(planAfterReload).toContain('<!-- shiso-recipe:');
    expect(planAfterReload).toContain(encoded(weekendChickenId));
    expect(planAfterReload).toContain(encoded(riceId));
    const shoppingAfterReload = await readFile(join(rootPath, 'Shopping List.md'), 'utf8');
    expect(shoppingAfterReload).toContain('907.18 g chicken thighs');
    expect(shoppingAfterReload).toContain('rice');
    expect(shoppingAfterReload).not.toContain('tomatoes');
    expect(shoppingAfterReload).toContain('[x] coffee');
  }, 120000);

  it('leaves planner and shopping notes untouched for an advice-only reply', async () => {
    failWriteSuffixes.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-advice-only-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Chicken.md'), `---
title: "Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Chicken
## Ingredients
- 2 chicken thighs
## Instructions
1. Roast.
`, 'utf8');
    const planMarkdown = `---\ntype: meal-plan\n---\n\n## Monday\n- **Dinner**: [[Chicken]] (serves 2)\n`;
    const shoppingMarkdown = `---\ntype: shopping-list\n---\n\n# 🛒 Grocery Shopping List\n\n## Custom\n- [x] coffee\n`;
    await writeFile(join(rootPath, 'Meal Plan.md'), planMarkdown, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), shoppingMarkdown, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-05 Advice Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

    const requests: Array<Record<string, unknown>> = [];
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true } };
        }
        requests.push((body ?? {}) as Record<string, unknown>);
        return {
          status: 200,
          ok: true,
          data: { ok: true, kind: 'reply', text: 'Roast the chicken with lemon and potatoes; no plan changes needed.', proposals: [] },
        };
      },
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string; body?: unknown }) => (await network.post(request.path, request.body)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-05 Advice Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'What can I make with chicken? Just advice, do not change anything.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Roast the chicken with lemon and potatoes; no plan changes needed.', {}, { timeout: 30000 });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.['observation']).toBeUndefined();
    expect(await readFile(join(rootPath, 'Meal Plan.md'), 'utf8')).toBe(planMarkdown);
    expect(await readFile(join(rootPath, 'Shopping List.md'), 'utf8')).toBe(shoppingMarkdown);
  }, 120000);

  it('resolves the exact recipe for ordinary weekly and per-day shopping', async () => {
    failWriteSuffixes.clear();
    await hydrateAiSelections(settings);
    const rootPath = await mkdtemp(join('/tmp', 'tkc-aci05-ordinary-shopping-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'Recipes', 'Dinner', 'Weeknight'), { recursive: true });
    await mkdir(join(rootPath, 'Recipes', 'Dinner', 'Weekend'), { recursive: true });
    const chickenFile = (label: string, amount: string) => `---
title: "Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# ${label}
## Ingredients
- ${amount} chicken thighs
## Instructions
1. Roast.
`;
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Weeknight', 'Chicken.md'), chickenFile('Weeknight', '1 lb weeknight'), 'utf8');
    await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Weekend', 'Chicken.md'), chickenFile('Weekend', '2 lb weekend'), 'utf8');
    const weekendId = 'Recipes/Dinner/Weekend/Chicken.md';
    await writeFile(join(rootPath, 'Meal Plan.md'), `---\ntype: meal-plan\n---\n\n## Monday\n- **Dinner**: [[Chicken]] (serves 2) <!-- shiso-recipe:${encodeURIComponent(weekendId).replace(/-/g, '%2D')} -->\n`, 'utf8');
    await writeFile(join(rootPath, 'Shopping List.md'), `---\ntype: shopping-list\n---\n\n## Custom\n- [ ] coffee\n`, 'utf8');
    const root = new DiskDirectoryHandle('Disposable ACI-05 Ordinary Shopping Vault', rootPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
    const network = {
      post: async (path: string) => ({ status: 200, ok: true, data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true } }),
      get: async () => ({ status: 200, ok: true, data: { ok: true } }),
      request: async (request: { path: string }) => (await network.post(request.path, undefined)) as never,
    } as unknown as NetworkAdapter;

    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Disposable ACI-05 Ordinary Shopping Vault"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Meal Planner' })[0]);
    await screen.findByText('Weekly Meal Plan');
    fireEvent.click(await screen.findByRole('button', { name: /Weekly Shopping List/ }));
    await waitFor(async () => {
      const shopping = await readFile(join(rootPath, 'Shopping List.md'), 'utf8');
      expect(shopping).toContain('2 lb weekend chicken thighs');
      expect(shopping).not.toContain('1 lb weeknight chicken thighs');
    }, { timeout: 15000 });

    fireEvent.click(screen.getAllByRole('button', { name: 'Meal Planner' })[0]);
    fireEvent.click(await screen.findByTitle('Generate shopping list for Monday'));
    await waitFor(async () => {
      const shopping = await readFile(join(rootPath, 'Shopping List.md'), 'utf8');
      expect(shopping).toContain('2 lb weekend chicken thighs');
      expect(shopping).not.toContain('1 lb weeknight chicken thighs');
    }, { timeout: 15000 });
  }, 120000);

});
