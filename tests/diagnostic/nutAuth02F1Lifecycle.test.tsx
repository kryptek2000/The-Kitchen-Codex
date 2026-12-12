// @vitest-environment jsdom
/**
 * NUT-AUTH-02-F1/F2 — lifecycle regressions against the REAL App.
 *
 * These tests use the actual App, the actual per-recipe queue, the actual
 * nutrition authority and the actual browser Vault adapter over a disposable
 * on-disk Vault. A test-only barrier is installed in the disposable directory
 * handle to pause a real persistence step; the queue, validator, rebase and
 * writer are NOT replaced.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import App from '../../src/App';
import { ShisoEntryProvider, useShiso, type ShisoEntryPoints } from '../../src/application-ui/shisoEntryPoints';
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
import { nutritionAuthorityVaultScope } from '../../src/core/shiso/nutritionAuthority';
import { SHISO_NUTRITION_HISTORY_SETTING } from '../../src/application/nutritionChangeHistory';
import { recipeIdentityOf } from '../../src/core/shiso/saveAuthorization';
import type { ObsidianRecipe } from '../../src/types';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';

const RECIPE_MARKDOWN = `---
title: "Lifecycle Fixture"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Lifecycle Fixture
## Ingredients
- 57 g unsalted butter
- 5 g salt
## Instructions
1. Mix and cook.
`;

const settingsValues = new Map<string, unknown>();
let settingsSetHook: ((key: string) => Promise<void> | void) | null = null;
const settings: SettingsAdapter = {
  get: async <T = unknown>(key: string) => settingsValues.get(key) as T | undefined,
  set: async <T = unknown>(key: string, value: T) => {
    if (settingsSetHook) await settingsSetHook(key);
    settingsValues.set(key, value);
  },
  remove: async (key: string) => { settingsValues.delete(key); },
};

interface WriteHooks {
  beforeCreateWritable?: (path: string) => Promise<void>;
  afterWrite?: (path: string, content: string) => Promise<void>;
  beforeClose?: (path: string, content: string) => Promise<void>;
  abort?: (path: string) => void;
}

let writeHooks: WriteHooks = {};
let abortedPaths: string[] = [];
let directoryReadHook: ((path: string) => Promise<void> | void) | null = null;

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
    if (writeHooks.beforeCreateWritable) await writeHooks.beforeCreateWritable(this.path);
    let pending = '';
    let closed = false;
    return {
      write: async (data: string | Uint8Array) => {
        if (closed) throw new Error('The writable is already closed.');
        pending = typeof data === 'string' ? data : new TextDecoder().decode(data);
        if (writeHooks.afterWrite) await writeHooks.afterWrite(this.path, pending);
      },
      close: async () => {
        if (closed) return;
        if (writeHooks.beforeClose) await writeHooks.beforeClose(this.path, pending);
        closed = true;
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path, pending, 'utf8');
      },
      abort: async () => {
        closed = true;
        pending = '';
        abortedPaths.push(this.path);
        writeHooks.abort?.(this.path);
      },
    };
  }
}

class DiskDirectoryHandle {
  readonly kind = 'directory' as const;
  constructor(readonly name: string, private readonly path: string) {}

  async *values(): AsyncGenerator<DiskDirectoryHandle | DiskFileHandle> {
    if (directoryReadHook) await directoryReadHook(this.path);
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
    if (entries.some((entry) => entry.name === name && entry.isDirectory())) {
      throw new Error(`Expected file: ${name}`);
    }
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

class FailingDirectoryHandle extends DiskDirectoryHandle {
  async *values(): AsyncGenerator<DiskDirectoryHandle | DiskFileHandle> {
    throw new Error('simulated Vault B scan failure');
  }
}

function scriptedNetwork(): NetworkAdapter {
  const response = async (path: string) => {
    if (path === '/api/nutrition/product-access') {
      return { status: 200, ok: true, data: { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' } };
    }
    if (path === '/api/providers') return { status: 200, ok: true, data: { providers: [] } };
    if (path === '/api/shiso/turn') {
      return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'No provider step was required.', proposals: [] } };
    }
    return { status: 200, ok: true, data: { ok: true, access: 'entitled', available: true } };
  };
  return {
    post: response as NetworkAdapter['post'],
    get: response as NetworkAdapter['get'],
    request: async (request) => response(request.path) as never,
  };
}

const BUNDLE = buildMatchingBundle([
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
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
  readonly root: DiskDirectoryHandle;
  readonly rootPath: string;
  readonly recipePath: string;
  readonly recipe: ObsidianRecipe;
  readonly identity: string;
  readonly scope: string;
  readonly butterLine: string;
  readonly saltLine: string;
  readonly current: () => ShisoEntryPoints;
}

const roots: string[] = [];
const mounted: Array<{ readonly rootPath: string; readonly name: string }> = [];
const EVIDENCE_DIR = '/tmp/opencode/nut-auth-02-f1-evidence';

async function recordEvidence(name: string, content: string): Promise<void> {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  await writeFile(join(EVIDENCE_DIR, name), content, 'utf8');
}

async function mountApp(name = 'Disposable NUT-AUTH-02 F1 Vault'): Promise<MountedApp> {
  window.localStorage.clear();
  settingsValues.clear();
  await hydrateAiSelections(settings);
  const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-auth-02-f1-'));
  roots.push(rootPath);
  const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Lifecycle Fixture.md');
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
  fireEvent.click(await screen.findByRole('button', { name: 'Lifecycle Fixture' }, { timeout: 15000 }));

  const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
  const recipe = loaded.recipes.find((entry) => entry.title === 'Lifecycle Fixture');
  if (!recipe) throw new Error('disposable recipe was not loaded');
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) throw new Error('recipe adaptation failed');
  const butterLine = adaptation.recipe.adapted[0]?.line_ref;
  const saltLine = adaptation.recipe.adapted[1]?.line_ref;
  if (!butterLine || !saltLine) throw new Error('fixture ingredient line refs are missing');
  const identity = recipeIdentityOf(recipe);
  const scope = nutritionAuthorityVaultScope({ kind: 'filesystem', locator: name });
  if (current === null) throw new Error('SHISO entry points were not captured');
  mounted.push({ rootPath, name });
  return {
    root,
    rootPath,
    recipePath,
    recipe,
    identity,
    scope,
    butterLine,
    saltLine,
    current: () => {
      if (current === null) throw new Error('SHISO entry points are unavailable');
      return current;
    },
  };
}

async function openNutrition(app: MountedApp): Promise<HTMLInputElement> {
  // Opening the review authenticates and loads the USDA bundle. Under the
  // four-worker inventory that real work can exceed Testing Library's default
  // one-second async window; the assertions themselves are unchanged.
  fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }, { timeout: 15000 }));
  await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, { timeout: 15000 });
  await waitFor(() => expect(app.current().canApplyNutritionReview).toBe(true), { timeout: 15000 });
  return screen.findByTestId('shiso-nutrition-authority-toggle', {}, { timeout: 15000 }) as Promise<HTMLInputElement>;
}

async function applyReview(app: MountedApp): Promise<void> {
  let result!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionReview']>>;
  await act(async () => {
    result = await app.current().applyNutritionReview();
  });
  expect(result).toMatchObject({ ok: true, applied: true });
  await waitFor(() => expect(app.current().workingRecipe?.nutrition_unsaved).toBe(true));
}

function standingRequest(app: MountedApp) {
  return {
    via: 'standing_nutrition' as const,
    recipe_identity: app.identity,
    vault_scope: app.scope,
    nutrition_applied: true as const,
    turn: 1,
  };
}

async function editIngredient(app: MountedApp, lineRef: string, amount: number) {
  let result!: Awaited<ReturnType<ShisoEntryPoints['applyIngredientEdits']>>;
  await act(async () => {
    result = await app.current().applyIngredientEdits([{ line_ref: lineRef, new_amount: amount }]);
  });
  expect(result).toMatchObject({ ok: true, working_unsaved: true });
}

beforeEach(() => {
  resetShisoConversationPersistenceForTests();
  resetShisoConversationIndexForTests();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  writeHooks = {};
  abortedPaths = [];
  settingsSetHook = null;
  directoryReadHook = null;
  settingsValues.clear();
  delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
  mounted.length = 0;
});

describe('NUT-AUTH-02-F1 real-App operation lifecycle', () => {
  it('normal authorized standing commit succeeds through the same guarded path', async () => {
    const app = await mountApp('Disposable F1 Normal Vault');
    const toggle = await openNutrition(app);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await app.current().saveWorkingRecipe(standingRequest(app));
    });
    expect(outcome).toMatchObject({ ok: true, saved: true });
    const markdown = await readFile(app.recipePath, 'utf8');
    expect(markdown).toContain('57 g unsalted butter');
    expect(markdown).toContain('codex_nutrition:');
    await waitFor(() => expect(app.current().workingRecipe).toBeNull());
    await recordEvidence('normal-standing-commit.md', markdown);
  }, 120000);

  it('control: an earlier favorite commit withholds the queued standing request', async () => {
    const app = await mountApp('Disposable F1 Favorite Commit Vault');
    await openNutrition(app);
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('isFavorite: true')) return;
      entered.resolve();
      await release.promise;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    await entered.promise;

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    const markdown = await readFile(app.recipePath, 'utf8');
    expect(markdown).toContain('isFavorite: true');
    expect(markdown).toContain('57 g unsalted butter');
    expect(markdown).not.toContain('codex_nutrition:');
    expect(app.current().workingRecipe?.nutrition_unsaved).toBe(true);
    await recordEvidence('control-favorite-commit.md', markdown);
  }, 120000);

  it('B1 a newer ingredient edit invalidates a queued standing request and survives', async () => {
    const app = await mountApp('Disposable F1 Queued Edit Vault');
    const toggle = await openNutrition(app);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('isFavorite: true')) return;
      entered.resolve();
      await release.promise;
    };

    fireEvent.click(await screen.findByRole('button', { name: 'Add to favorites' }));
    await entered.promise;

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    // The standing request is now queued behind the paused favorite write.
    await editIngredient(app, app.butterLine, 60);
    release.reject(new Error('simulated preceding write failure'));

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    expect(outcome.message).not.toMatch(/^Saved /);

    const withheldMarkdown = await readFile(app.recipePath, 'utf8');
    expect(withheldMarkdown).toBe(RECIPE_MARKDOWN);
    const summary = app.current().workingRecipe;
    expect(summary).not.toBeNull();
    expect(summary?.unsaved).toBe(true);
    expect(summary?.nutrition_unsaved).toBe(true);
    expect((summary?.changes ?? []).join(' ')).toContain('60 g unsalted butter');
    await recordEvidence('B1-queued-edit-vault.md', withheldMarkdown);
    await recordEvidence('B1-queued-edit-working.json', JSON.stringify(summary, null, 2) + '\n');
  }, 120000);

  it('control: discarding the draft before the queued request runs withholds it', async () => {
    const app = await mountApp('Disposable F1 Queued Discard Vault');
    await openNutrition(app);
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('isFavorite: true')) return;
      entered.resolve();
      await release.promise;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    await entered.promise;

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    act(() => app.current().discardWorkingRecipe());
    release.reject(new Error('simulated preceding write failure'));

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
    expect(app.current().workingRecipe).toBeNull();
  }, 120000);

  it('control: leaving and reopening the same recipe does not revive the request', async () => {
    const app = await mountApp('Disposable F1 Recipe Switch Vault');
    await openNutrition(app);
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('isFavorite: true')) return;
      entered.resolve();
      await release.promise;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    await entered.promise;

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Vault' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lifecycle Fixture' }));
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    const markdown = await readFile(app.recipePath, 'utf8');
    expect(markdown).toContain('57 g unsalted butter');
    expect(markdown).not.toContain('codex_nutrition:');
  }, 120000);

  it('control: a replacement Apply with the same review cannot revive the earlier request', async () => {
    const app = await mountApp('Disposable F1 Equivalent Apply Vault');
    await openNutrition(app);
    await applyReview(app);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('isFavorite: true')) return;
      entered.resolve();
      await release.promise;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    await entered.promise;

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    act(() => app.current().discardWorkingRecipe());
    // Recompute the same review from the same saved recipe. The replacement
    // operation must not revive the earlier queued request merely because its
    // semantic fingerprints match.
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));
    await openNutrition(app);
    await applyReview(app);
    release.reject(new Error('simulated preceding write failure'));

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
    expect(app.current().workingRecipe?.nutrition_unsaved).toBe(true);
  }, 120000);

  it('B2 revocation while the request waits cannot revive on re-enable', async () => {
    const app = await mountApp('Disposable F1 Queued Revoke Vault');
    const toggle = await openNutrition(app);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    await applyReview(app);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('isFavorite: true')) return;
      entered.resolve();
      await release.promise;
    };
    // The favorite control remains in the document behind the nutrition modal;
    // firing it directly starts a real canonical write on the same recipe.
    fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
    await entered.promise;

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    release.reject(new Error('simulated preceding write failure'));

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
    expect(app.current().workingRecipe?.unsaved).toBe(true);
  }, 120000);

  it('B2 revocation before the writable opens aborts without persistence', async () => {
    const app = await mountApp('Disposable F1 Pre-Writable Revoke Vault');
    const toggle = await openNutrition(app);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    await applyReview(app);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeCreateWritable = async () => {
      entered.resolve();
      await release.promise;
    };

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    await entered.promise;
    // Queue validation has already passed; revoke at the last reversible step.
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    const afterPreWritable = await readFile(app.recipePath, 'utf8');
    expect(afterPreWritable).toBe(RECIPE_MARKDOWN);
    expect(abortedPaths).toContain(app.recipePath);
    expect(app.current().workingRecipe?.unsaved).toBe(true);
    await recordEvidence('B2-prewritable-abort-vault.md', afterPreWritable);
    await recordEvidence('B2-prewritable-abort.json', JSON.stringify({ outcome, abortedPaths }, null, 2) + '\n');
  }, 120000);

  it('B2 revocation after reversible staged writing aborts before close', async () => {
    const app = await mountApp('Disposable F1 Staged Revoke Vault');
    const toggle = await openNutrition(app);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(true));
    await applyReview(app);

    const entered = deferred<void>();
    const release = deferred<void>();
    // Pause after the reversible staged write and before the adapter's final
    // authority check / close dispatch.
    writeHooks.afterWrite = async (_path, content) => {
      if (!content.includes('codex_nutrition:')) return;
      entered.resolve();
      await release.promise;
    };

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    await entered.promise;
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.checked).toBe(false));
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    const afterStaged = await readFile(app.recipePath, 'utf8');
    expect(afterStaged).toBe(RECIPE_MARKDOWN);
    expect(abortedPaths).toContain(app.recipePath);
    expect(app.current().workingRecipe?.unsaved).toBe(true);
    await recordEvidence('B2-staged-abort-vault.md', afterStaged);
    await recordEvidence('B2-staged-abort.json', JSON.stringify({ outcome, abortedPaths }, null, 2) + '\n');
  }, 120000);

  it('B3 an older explicit Save preserves a newer draft, undo and the next safe Save', async () => {
    const app = await mountApp('Disposable F1 Late Save Vault');
    await editIngredient(app, app.butterLine, 60);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('60 g unsalted butter')) return;
      entered.resolve();
      await release.promise;
    };

    let firstSave!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      firstSave = app.current().saveWorkingRecipe({ via: 'ui' });
    });
    await entered.promise;
    await editIngredient(app, app.saltLine, 8);
    release.resolve();

    let firstOutcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      firstOutcome = await firstSave;
    });
    expect(firstOutcome).toMatchObject({ ok: true, saved: true });
    expect(firstOutcome.message).toContain('Newer unsaved changes remain.');

    const afterFirst = await readFile(app.recipePath, 'utf8');
    expect(afterFirst).toContain('60 g unsalted butter');
    expect(afterFirst).toContain('5 g salt');
    expect(afterFirst).not.toContain('8 g salt');
    await waitFor(() => expect(app.current().workingRecipe?.unsaved).toBe(true));
    expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('8 g salt');
    await recordEvidence('B3-after-older-save-vault.md', afterFirst);
    await recordEvidence('B3-after-older-save-working.json', JSON.stringify(app.current().workingRecipe, null, 2) + '\n');

    fireEvent.click(screen.getByTestId('shiso-banner-undo'));
    await waitFor(() => {
      expect((app.current().workingRecipe?.changes ?? []).join(' ')).not.toContain('8 g salt');
    });
    expect(await readFile(app.recipePath, 'utf8')).toContain('5 g salt');

    await editIngredient(app, app.saltLine, 8);
    let secondOutcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      secondOutcome = await app.current().saveWorkingRecipe({ via: 'ui' });
    });
    expect(secondOutcome).toMatchObject({ ok: true, saved: true });
    const afterSecond = await readFile(app.recipePath, 'utf8');
    expect(afterSecond).toContain('60 g unsalted butter');
    expect(afterSecond).toContain('8 g salt');
    await waitFor(() => expect(app.current().workingRecipe).toBeNull());
    await recordEvidence('B3-after-next-save-vault.md', afterSecond);
  }, 120000);

  it('a stale asynchronous Apply completion cannot publish authority or replace the newer edit', async () => {
    const app = await mountApp('Disposable F1 Stale Apply Vault');
    await openNutrition(app);

    let applied!: Awaited<ReturnType<ShisoEntryPoints['applyNutritionReview']>>;
    let edited!: Awaited<ReturnType<ShisoEntryPoints['applyIngredientEdits']>>;
    await act(async () => {
      const applyPromise = app.current().applyNutritionReview();
      const editPromise = app.current().applyIngredientEdits([{ line_ref: app.butterLine, new_amount: 60 }]);
      [applied, edited] = await Promise.all([applyPromise, editPromise]);
    });
    expect(edited).toMatchObject({ ok: true, working_unsaved: true });
    expect(applied).toMatchObject({ ok: false, applied: false });
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
    expect(app.current().workingRecipe?.unsaved).toBe(true);
    expect(app.current().workingRecipe?.nutrition_unsaved).not.toBe(true);
    expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('60 g unsalted butter');

    let standing!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      standing = await app.current().saveWorkingRecipe(standingRequest(app));
    });
    expect(standing).toMatchObject({ ok: false, saved: false });
    expect(standing.saved).toBe(false);
    const staleApplyVault = await readFile(app.recipePath, 'utf8');
    expect(staleApplyVault).toBe(RECIPE_MARKDOWN);
    await recordEvidence('stale-async-apply-vault.md', staleApplyVault);
    await recordEvidence('stale-async-apply-working.json', JSON.stringify({
      applied,
      working: app.current().workingRecipe,
    }, null, 2) + '\n');
  }, 120000);

  it('F2-C consumes only the pending same-ingredient Undo suffix', async () => {
    const app = await mountApp('Disposable F2 Same Ingredient Vault');
    await editIngredient(app, app.butterLine, 60);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('60 g unsalted butter')) return;
      entered.resolve();
      await release.promise;
    };
    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe({ via: 'ui' });
    });
    await entered.promise;
    // Line refs are content-bound. Read the current working recipe's line ref
    // before applying the second same-ingredient edit, as the UI does.
    const butterAt60 = {
      ...app.recipe,
      ingredients: app.recipe.ingredients.map((ingredient, index) =>
        index === 0
          ? { ...ingredient, original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' }
          : ingredient
      ),
    } as typeof app.recipe;
    const butterAt60Adaptation = adaptRecipe(butterAt60);
    if (!butterAt60Adaptation.ok) throw new Error('60 g working adaptation failed');
    const butterAt60Line = butterAt60Adaptation.recipe.adapted[0]?.line_ref;
    if (!butterAt60Line) throw new Error('60 g working line ref missing');
    await editIngredient(app, butterAt60Line, 65);
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: true, saved: true });
    expect(outcome.message).toContain('Newer unsaved changes remain.');
    const afterSave = await readFile(app.recipePath, 'utf8');
    expect(afterSave).toContain('60 g unsalted butter');
    expect(afterSave).not.toContain('65 g unsalted butter');
    await waitFor(() => expect(app.current().workingRecipe?.unsaved).toBe(true));
    expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('65 g unsalted butter');

    fireEvent.click(screen.getByTestId('shiso-banner-undo'));
    await waitFor(() => {
      expect((app.current().workingRecipe?.changes ?? []).join(' ')).not.toContain('65 g unsalted butter');
    });
    // The committed 60 g boundary is the new floor; the old 57 g entry is gone.
    expect((screen.getByTestId('shiso-banner-undo') as HTMLButtonElement).disabled).toBe(true);
    expect(await readFile(app.recipePath, 'utf8')).toContain('60 g unsalted butter');
    await recordEvidence('F2-C-same-ingredient-vault.md', afterSave);
    await recordEvidence('F2-C-same-ingredient-working.json', JSON.stringify({
      outcome,
      working: app.current().workingRecipe,
    }, null, 2) + '\n');
  }, 120000);

  it('F2-C an Undo that crosses the committed boundary surfaces a conflict', async () => {
    const app = await mountApp('Disposable F2 Same Ingredient Conflict Vault');
    await editIngredient(app, app.butterLine, 60);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('60 g unsalted butter')) return;
      entered.resolve();
      await release.promise;
    };
    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe({ via: 'ui' });
    });
    await entered.promise;
    // Undo the pending edit and create a different same-line edit. The saved
    // operation's history no longer proves a pending suffix above 60 g.
    fireEvent.click(screen.getByTestId('shiso-banner-undo'));
    await editIngredient(app, app.butterLine, 65);
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: true, saved: true });
    await screen.findByText(/Draft conflict/);
    expect((screen.getByTestId('shiso-banner-save') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('shiso-banner-undo') as HTMLButtonElement).disabled).toBe(true);
    const disk = await readFile(app.recipePath, 'utf8');
    expect(disk).toContain('60 g unsalted butter');
    expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('65 g unsalted butter');
    await recordEvidence('F2-C-conflict-vault.md', disk);
    await recordEvidence('F2-C-conflict-working.json', JSON.stringify({
      outcome,
      working: app.current().workingRecipe,
    }, null, 2) + '\n');
  }, 120000);

  it('F3 Undo-only during Save preserves the newer 57 g draft as a conflict', async () => {
    const app = await mountApp('Disposable F3 Undo-Only Vault');
    await editIngredient(app, app.butterLine, 60);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.beforeClose = async (_path, content) => {
      if (!content.includes('60 g unsalted butter')) return;
      entered.resolve();
      await release.promise;
    };
    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe({ via: 'ui' });
    });
    await entered.promise;
    // Undo the only pending edit while the Save is still reversible.
    fireEvent.click(screen.getByTestId('shiso-banner-undo'));
    await waitFor(() => expect(app.current().workingRecipe?.unsaved).toBe(true));
    expect((app.current().workingRecipe?.changes ?? []).join(' ')).not.toContain('60 g unsalted butter');
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);

    release.resolve();
    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: true, saved: true });
    const afterOlderSave = await readFile(app.recipePath, 'utf8');
    expect(afterOlderSave).toContain('60 g unsalted butter');

    // The newer 57 g action is retained, visibly unsaved and conflicted.
    await screen.findByText(/Draft conflict/);
    expect((screen.getByTestId('shiso-banner-save') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('shiso-banner-undo') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(/57 g unsalted butter/).length).toBeGreaterThan(0);
    expect((screen.getByTestId('shiso-banner-discard') as HTMLButtonElement).disabled).toBe(false);
    const conflictWorking = app.current().workingRecipe;
    await recordEvidence('F3-conflict-visible.txt', [
      screen.getByTestId('shiso-working-recipe-banner').textContent ?? '',
      ...screen.getAllByText(/57 g unsalted butter/).map((node) => node.textContent ?? ''),
    ].join('\n'));

    let refused!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      refused = await app.current().saveWorkingRecipe({ via: 'ui' });
    });
    expect(refused).toMatchObject({ ok: false, saved: false });
    expect(refused.message).toContain('Discard');
    expect(await readFile(app.recipePath, 'utf8')).toBe(afterOlderSave);

    // Discard the conflicted draft, reapply a supported edit, and save safely.
    fireEvent.click(screen.getByTestId('shiso-banner-discard'));
    await waitFor(() => expect(app.current().workingRecipe).toBeNull());
    const butterAt60 = {
      ...app.recipe,
      ingredients: app.recipe.ingredients.map((ingredient, index) =>
        index === 0
          ? { ...ingredient, original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' }
          : ingredient
      ),
    } as typeof app.recipe;
    const adaptation = adaptRecipe(butterAt60);
    if (!adaptation.ok) throw new Error('60 g recovery adaptation failed');
    const line = adaptation.recipe.adapted[0]?.line_ref;
    if (!line) throw new Error('60 g recovery line ref missing');
    await editIngredient(app, line, 65);
    let recovered!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      recovered = await app.current().saveWorkingRecipe({ via: 'ui' });
    });
    expect(recovered).toMatchObject({ ok: true, saved: true });
    const afterRecovery = await readFile(app.recipePath, 'utf8');
    expect(afterRecovery).toContain('65 g unsalted butter');
    await waitFor(() => expect(app.current().workingRecipe).toBeNull());
    await recordEvidence('F3-after-older-save.md', afterOlderSave);
    await recordEvidence('F3-conflict-working.json', JSON.stringify({
      outcome,
      refused,
      working: conflictWorking,
    }, null, 2) + '\n');
    await recordEvidence('F3-after-recovery.md', afterRecovery);
  }, 120000);

  it('F2-D delayed nutrition history cannot replace a newer draft base', async () => {
    const app = await mountApp('Disposable F2 Delayed History Vault');
    await openNutrition(app);
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const historyEntered = deferred<void>();
    const historyRelease = deferred<void>();
    settingsSetHook = async (key) => {
      if (key !== SHISO_NUTRITION_HISTORY_SETTING) return;
      historyEntered.resolve();
      await historyRelease.promise;
    };

    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe({ via: 'ui' });
    });
    await historyEntered.promise;

    fireEvent.click(await screen.findByRole('button', { name: 'Add to favorites' }));
    await waitFor(async () => {
      expect(await readFile(app.recipePath, 'utf8')).toContain('isFavorite: true');
    }, { timeout: 15000 });
    await screen.findByRole('button', { name: 'Remove from favorites' });

    await editIngredient(app, app.saltLine, 8);
    historyRelease.resolve();
    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: true, saved: true });

    // The newer draft remains based on the favorited recipe; the late history
    // write did not reconcile it onto the older unfavorited snapshot.
    await screen.findByRole('button', { name: 'Remove from favorites' });
    expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('8 g salt');
    const afterHistory = await readFile(app.recipePath, 'utf8');
    expect(afterHistory).toContain('isFavorite: true');
    expect(afterHistory).toContain('5 g salt');

    fireEvent.click(screen.getByTestId('shiso-banner-undo'));
    await waitFor(() => {
      expect((app.current().workingRecipe?.changes ?? []).join(' ')).not.toContain('8 g salt');
    });
    await screen.findByRole('button', { name: 'Remove from favorites' });

    await editIngredient(app, app.saltLine, 8);
    let finalSave!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      finalSave = await app.current().saveWorkingRecipe({ via: 'ui' });
    });
    expect(finalSave).toMatchObject({ ok: true, saved: true });
    const finalMarkdown = await readFile(app.recipePath, 'utf8');
    expect(finalMarkdown).toContain('isFavorite: true');
    expect(finalMarkdown).toContain('8 g salt');
    await waitFor(() => expect(app.current().workingRecipe).toBeNull());
    await recordEvidence('F2-D-delayed-history-vault.md', afterHistory);
    await recordEvidence('F2-D-delayed-history-final.md', finalMarkdown);
  }, 120000);

  it('F2-B a Vault transition starting after staging cancels the standing save', async () => {
    const app = await mountApp('Disposable F2 Vault Transition A');
    await openNutrition(app);
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const bRootPath = await mkdtemp(join('/tmp', 'tkc-f2-vault-b-'));
    roots.push(bRootPath);
    const bPath = join(bRootPath, 'Recipes', 'Vault B Only.md');
    await mkdir(dirname(bPath), { recursive: true });
    const bMarkdown = `---\ntitle: "Vault B Only"\ntags:\n  - food/recipes\ncategory: Dinner\nservings: 2\n---\n# Vault B Only\n## Ingredients\n- 1 cup rice\n## Instructions\n1. Cook.\n`;
    await writeFile(bPath, bMarkdown, 'utf8');
    const bRoot = new DiskDirectoryHandle('Disposable F2 Vault B', bRootPath);

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.afterWrite = async (_path, content) => {
      if (!content.includes('codex_nutrition:')) return;
      entered.resolve();
      await release.promise;
    };
    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    await entered.promise;

    const bRead = deferred<void>();
    directoryReadHook = async (path) => {
      if (path === bRootPath) bRead.resolve();
    };
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => bRoot;
    fireEvent.click(screen.getByRole('button', { name: 'Vault settings and connection' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await bRead.promise;
    // Vault B selection has started; resume the old staged A write.
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    await screen.findByText(/Connected live to vault "Disposable F2 Vault B"/, {}, { timeout: 15000 });
    const aAfter = await readFile(app.recipePath, 'utf8');
    expect(aAfter).toBe(RECIPE_MARKDOWN);
    expect(aAfter).not.toContain('codex_nutrition:');
    expect(await readFile(bPath, 'utf8')).toBe(bMarkdown);
    expect(abortedPaths).toContain(app.recipePath);
    await recordEvidence('F2-B-vault-a-after-transition.md', aAfter);
    await recordEvidence('F2-B-vault-b-after-transition.md', await readFile(bPath, 'utf8'));
  }, 120000);

  it('F2-B a cancelled Vault transition does not revive the old standing save', async () => {
    const app = await mountApp('Disposable F2 Cancelled Transition A');
    await openNutrition(app);
    await applyReview(app);
    fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

    const entered = deferred<void>();
    const release = deferred<void>();
    writeHooks.afterWrite = async (_path, content) => {
      if (!content.includes('codex_nutrition:')) return;
      entered.resolve();
      await release.promise;
    };
    let savePromise!: Promise<Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>>;
    await act(async () => {
      savePromise = app.current().saveWorkingRecipe(standingRequest(app));
    });
    await entered.promise;

    const failingPath = await mkdtemp(join('/tmp', 'tkc-f2-vault-fail-'));
    roots.push(failingPath);
    const failingRoot = new FailingDirectoryHandle('Failing Vault B', failingPath);
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => failingRoot;
    fireEvent.click(screen.getByRole('button', { name: 'Vault settings and connection' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/simulated Vault B scan failure/, {}, { timeout: 15000 });
    release.resolve();

    let outcome!: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>>;
    await act(async () => {
      outcome = await savePromise;
    });
    expect(outcome).toMatchObject({ ok: false, saved: false, reason_code: 'stale_nutrition_operation' });
    expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
    expect(app.current().workingRecipe?.unsaved).toBe(true);
    await recordEvidence('F2-B-cancelled-transition-vault.md', await readFile(app.recipePath, 'utf8'));
  }, 120000);
});
