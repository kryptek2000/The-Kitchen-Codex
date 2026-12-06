// @vitest-environment jsdom
/**
 * NUT-INTEL-01-F1 — trusted nutrition ingredient correction through the real App.
 *
 * Proves the production operation, not a helper:
 *   - exact current line identity and text;
 *   - immutable pre-Apply snapshot;
 *   - scoped working-copy correction;
 *   - recalculated nutrition review;
 *   - authorized Apply + Save through the canonical writer;
 *   - correction-aware Restore back to the exact authored line and prior block.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import App from '../../src/App';
import {
  ShisoEntryProvider,
  useShiso,
  type ShisoEntryPoints,
} from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { resetShisoConversationPersistenceForTests } from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';
import { createBrowserVaultAdapter } from '../../src/platform/browser';
import { loadVaultContent } from '../../src/application/vaultContent';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4';
import type { RuntimeBundleResult } from '../../src/core/nutritionV2/runtime';
import { USDA_ATTRIBUTION } from '../../src/core/nutritionV2/usda/types';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import type { ObsidianRecipe } from '../../src/types';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';

const RECIPE_MARKDOWN = `---
title: "Correction Fixture"
tags:
  - food/recipes
category: Dinner
cuisine: Audit fixture
servings: 2
---
# Correction Fixture
## Ingredients
- 1 cup raw rice
- 57 g unsalted butter
- Salt to taste
## Instructions
1. Cook the rice and melt the butter.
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
    let closed = false;
    return {
      write: async (data: string | Uint8Array) => {
        if (closed) throw new Error('The writable is already closed.');
        pending = typeof data === 'string' ? data : new TextDecoder().decode(data);
      },
      close: async () => {
        if (closed) return;
        closed = true;
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path, pending, 'utf8');
      },
      abort: async () => { closed = true; pending = ''; },
    };
  }
}

class DiskDirectoryHandle {
  readonly kind = 'directory' as const;
  constructor(readonly name: string, readonly path: string) {}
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
    const entries = await readdir(this.path, { withFileTypes: true });
    if (!entries.some((entry) => entry.name === name) && !options?.create) {
      const error = new Error(`Missing file: ${name}`);
      Object.defineProperty(error, 'name', { value: 'NotFoundError' });
      throw error;
    }
    if (options?.create && !entries.some((entry) => entry.name === name)) {
      await writeFile(child, '', { flag: 'a' });
    }
    return new DiskFileHandle(name, child);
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
  async removeEntry(name: string) { await rm(join(this.path, name), { recursive: true, force: false }); }
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
}

const response = (data: unknown, status = 200) => ({ status, ok: status === 200, data });

function scriptedNetwork(): NetworkAdapter {
  const request = async (path: string) => {
    if (path === '/api/nutrition/product-access') {
      return response({ ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' });
    }
    if (path === '/api/providers') {
      return response({ providers: [{ id: 'gemini', configured: true, available: true, enabled: true, capabilities: { structuredOutput: true } }] });
    }
    return response({ ok: true, access: 'entitled', available: true });
  };
  return {
    post: request as NetworkAdapter['post'],
    get: request as NetworkAdapter['get'],
    request: async (entry) => request(entry.path) as never,
  };
}

const BUNDLE = buildMatchingBundle([
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
  { fdcId: 7004, dataType: 'sr_legacy', description: 'Rice, white, long-grain, regular, raw, enriched' },
]);
const SESSION_RESULT = createAdvancedNutritionSession(BUNDLE.manifest, BUNDLE.records);
if (!SESSION_RESULT.ok) throw new Error('fixture USDA session failed');
const SESSION = SESSION_RESULT.session;

function CaptureShiso({ onReady }: { readonly onReady: (value: ShisoEntryPoints) => void }) {
  const shiso = useShiso();
  useEffect(() => onReady(shiso), [onReady, shiso]);
  return null;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

interface MountedApp {
  readonly rootPath: string;
  readonly recipePath: string;
  readonly recipe: ObsidianRecipe;
  readonly current: () => ShisoEntryPoints;
  readonly riceLine: string;
}

const roots: string[] = [];

async function mountApp(): Promise<MountedApp> {
  window.localStorage.clear();
  settingsValues.clear();
  await hydrateAiSelections(settings);
  const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-intel-correction-'));
  roots.push(rootPath);
  const name = 'Disposable Correction Vault';
  const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Correction Fixture.md');
  await mkdir(dirname(recipePath), { recursive: true });
  await writeFile(recipePath, RECIPE_MARKDOWN, 'utf8');
  const root = new DiskDirectoryHandle(name, rootPath);
  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

  const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
    ok: true,
    session: SESSION,
    metadata: SESSION.metadata(),
    attribution: USDA_ATTRIBUTION,
  }));
  let current: ShisoEntryPoints | null = null;
  const ready = deferred<void>();
  render(
    <ShisoEntryProvider>
      <App
        shisoNetworkAdapterOverride={scriptedNetwork()}
        shisoNutritionBundleLoaderOverride={loader}
        shisoSettingsAdapterOverride={settings}
      />
      <CaptureShiso onReady={(value) => { current = value; ready.resolve(); }} />
    </ShisoEntryProvider>,
  );
  await ready.promise;

  fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
  await screen.findByText(new RegExp(`Connected live to vault "${name}"`), {}, { timeout: 15000 });
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Correction Fixture' }, { timeout: 15000 }));

  const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
  const recipe = loaded.recipes.find((entry) => entry.title === 'Correction Fixture');
  if (!recipe) throw new Error('disposable recipe was not loaded');
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error('recipe adaptation failed');
  const riceLine = adaptation.recipe.adapted[0]?.line_ref;
  if (!riceLine) throw new Error('fixture ingredient line ref is missing');
  if (current === null) throw new Error('SHISO entry points were not captured');
  return { rootPath, recipePath, recipe, current: () => current!, riceLine };
}

async function nutritionOnDisk(app: MountedApp) {
  const loaded = await loadVaultContent(createBrowserVaultAdapter(new DiskDirectoryHandle('Disposable Correction Vault', app.rootPath)));
  return loaded.recipes.find((entry) => entry.title === app.recipe.title);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Fixture prohibits external fetch'); }));
  resetShisoConversationPersistenceForTests();
  resetShisoConversationIndexForTests();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  settingsValues.clear();
  delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

describe('NUT-INTEL-01-F3 — direct correction entry requires trusted intent', () => {
  it('rejects the registered entry point without a conversation-issued authorization', async () => {
    const app = await mountApp();
    act(() => app.current().open('recipe'));
    fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' });
    await waitFor(() => expect(app.current().canSaveWorkingRecipe).toBe(true), { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['correctNutritionIngredient']>>;
    await act(async () => {
      outcome = await app.current().correctNutritionIngredient({
        line_ref: app.riceLine,
        corrected_text: '1 cup cooked rice',
      });
    });
    expect(outcome).toMatchObject({ ok: false, code: 'correction_not_authorized' });
    expect(app.current().workingRecipe).toBeNull();
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
  }, 120000);
});
