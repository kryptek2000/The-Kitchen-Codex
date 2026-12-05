// @vitest-environment jsdom
/**
 * NUT-INTEL-01-F4 — contradictory structured estimates through real persistence.
 *
 * Exercises the real estimator service, client acceptance, Phase 4 review,
 * Phase 5 standing Apply/Save and the actual disposable Markdown file. A
 * whole-line basis switch, contradictory container evidence and an explicit
 * alternative blend must not reach disk; an unrelated defensible sparse row
 * must survive with its unknown nutrients intact.
 */
import { estimateRecipeNutrientsWithAi } from '../../server/shiso/aiNutrition';
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import type { RuntimeBundleResult } from '../../src/core/nutritionV2/runtime';
import { USDA_ATTRIBUTION } from '../../src/core/nutritionV2/usda/types';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import type { ObsidianRecipe } from '../../src/types';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';

const provider = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('../../server/ai/effectiveSelection.js', () => ({
  resolveExecutableTextCandidates: () => [{
    model: 'audit-fixture',
    provider: { id: 'audit-fixture', generateStructured: async () => provider.result },
  }],
}));
vi.mock('../../server/ai/providerRegistry.js', () => ({
  getRegisteredProviders: () => [],
  runWithAiFallback: async (options: any) => ({ result: await options.run(options.candidates[0]) }),
}));
vi.mock('../../server/providerDiagnostics.js', () => ({ logModelAttempt: vi.fn() }));

const FIVE_LINES = [
  '1 handful fresh spinach',
  '1 can drained black beans',
  '1/4 cup honey (or brown sugar)',
  'Two cups of the house special',
  '20 g loosely packed fresh basil',
];
const RECIPE_MARKDOWN = `---
title: "Structured Fixture"
tags:
  - food/recipes
category: Dinner
cuisine: Audit fixture
servings: 2
---
# Structured Fixture
## Ingredients
- 1 cup raw rice
- 57 g unsalted butter
${FIVE_LINES.map((line) => `- ${line}`).join('\n')}
## Instructions
1. Cook the rice, drain the beans and use the honey.
`;

const settingsValues = new Map<string, unknown>();
const settings: SettingsAdapter = {
  get: async <T = unknown>(key: string) => settingsValues.get(key) as T | undefined,
  set: async <T = unknown>(key: string, value: T) => { settingsValues.set(key, value); },
  remove: async (key: string) => { settingsValues.delete(key); },
};

let physicalCloses = 0;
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
        physicalCloses++;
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
type EstimateScenario = 'whole-line' | 'container-direct' | 'container-conflict' | 'container-valid' | 'container-drained' | 'labeled-container' | 'labeled-whole-line' | 'labeled-valid';
let estimateScenario: EstimateScenario = 'whole-line';
let estimatorResult: any;
function estimateRows(lines: { line_ref: string; text: string }[], scenario: EstimateScenario) {
  const contributions = lines.flatMap(({ line_ref, text }) => {
    const index = FIVE_LINES.indexOf(text);
    if (index < 0) return [];
    const row = (quantity_basis: string, weight_grams: number, amount: number, extra: Record<string, unknown> = {}) => ({
      line_ref,
      ingredient: text,
      quantity_basis,
      weight_grams,
      disposition: 'edible',
      exclusion_role: 'none',
      exclusion_assumption: '',
      classification: 'ai_estimate',
      confidence: 'low',
      sources: [],
      assumptions: ['Synthetic values for exercising the estimate contract.'],
      nutrients: [{ id: 'calories', unit: 'kcal', amount }],
      unknown_nutrients: ['protein', 'sodium'],
      ...extra,
    });
    const beanRow = (): Record<string, unknown> => {
      switch (scenario) {
        case 'container-direct':
          return row('800 g net mass at 25% yield; assume 400 g drained', 400, 600, {
            nutrient_basis: 'container_yield',
            edible_mass_grams: 400,
          });
        case 'container-conflict':
          return row('800 g net mass at 25% yield; assume 400 g drained', 400, 600, {
            nutrient_basis: 'container_yield',
            edible_mass_grams: 400,
            container_net_mass_grams: 800,
            yield_percent: 50,
          });
        case 'container-valid':
          return row('800 g net mass at 25% yield; 200 g drained', 200, 300, {
            nutrient_basis: 'container_yield',
            edible_mass_grams: 200,
            container_net_mass_grams: 800,
            yield_percent: 25,
          });
        case 'container-drained':
          return row('400 g drained from an 800 g can', 400, 600, {
            nutrient_basis: 'container_yield',
            edible_mass_grams: 400,
          });
        case 'labeled-container':
        case 'labeled-whole-line':
          return row('800 g net mass; yield: 25%; assume 400 g drained', 400, 600, {
            nutrient_basis: scenario === 'labeled-container' ? 'container_yield' : 'whole_line',
            edible_mass_grams: 400,
            container_net_mass_grams: 800,
            yield_percent: 50,
          });
        case 'labeled-valid':
          return row('800 g net mass; yield: 25%; 200 g drained', 200, 300, {
            nutrient_basis: 'container_yield',
            edible_mass_grams: 200,
            container_net_mass_grams: 800,
            yield_percent: 25,
          });
        case 'whole-line':
          return row('800 g net mass at 25% yield; assume 400 g drained', 400, 600, {
            nutrient_basis: 'whole_line',
            container_net_mass_grams: 800,
            yield_percent: 25,
            edible_mass_grams: 400,
          });
      }
    };
    if (scenario !== 'whole-line') {
      if (index === 1) return [beanRow()];
      if (index === 4) return [row('Whole authored 20 g of fresh basil', 20, 5, { nutrient_basis: 'whole_line' })];
      return [];
    }
    switch (index) {
      case 0: return [row('200 kcal per 100 g reference, scaled to 25 g', 25, 200, {
        nutrient_basis: 'whole_line',
        edible_mass_grams: 25,
      })];
      case 1: return [beanRow()];
      case 2: return [row('Honey and brown sugar blend; honey is the primary branch', 137, 456, {
        nutrient_basis: 'whole_line',
        selected_alternative: 'honey',
      })];
      case 3: return [row('240 g cooked chicken', 240, 396, { nutrient_basis: 'whole_line' })];
      case 4: return [row('Whole authored 20 g of fresh basil', 20, 5, { nutrient_basis: 'whole_line' })];
      default: return [];
    }
  });
  return { contributions };
}

function scriptedNetwork(): NetworkAdapter {
  const request = async (path: string, body?: unknown) => {
    if (path === '/api/shiso/nutrition') {
      const req = body as { recipe: { ingredients: { line_ref: string; text: string }[] } };
      provider.result = estimateRows(req.recipe.ingredients, estimateScenario);
      estimatorResult = await estimateRecipeNutrientsWithAi(req);
      return response(JSON.parse(JSON.stringify(estimatorResult)), estimatorResult.ok ? 200 : 422);
    }
    if (path === '/api/nutrition/product-access') {
      return response({ ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' });
    }
    if (path === '/api/providers') {
      return response({ providers: [{ id: 'gemini', configured: true, available: true, enabled: true, capabilities: { structuredOutput: true } }] });
    }
    if (path === '/api/nutrition/interpret-whole-recipe') return response({ semantic_response: [] });
    return response({ ok: true, access: 'entitled', available: true });
  };
  return {
    post: request as NetworkAdapter['post'],
    get: request as NetworkAdapter['get'],
    request: async (entry) => request(entry.path, entry.body) as never,
  };
}

const BUNDLE = buildMatchingBundle([
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
  { fdcId: 7004, dataType: 'sr_legacy', description: 'Rice, white, long-grain, regular, raw, enriched',
    portions: [{ amount: 1, measure: 'cup', gram_weight: 195, sequence: 1 }] },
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
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

const roots: string[] = [];
const limit = { timeout: 20000 };

async function mountApp(): Promise<{
  rootPath: string;
  recipePath: string;
  recipe: ObsidianRecipe;
  current: () => ShisoEntryPoints;
}> {
  window.localStorage.clear();
  settingsValues.clear();
  await hydrateAiSelections(settings);
  const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-intel-f4-structure-'));
  roots.push(rootPath);
  const name = 'Disposable Structured Vault';
  const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Structured Fixture.md');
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
  fireEvent.click(await screen.findByRole('button', { name: 'Structured Fixture' }, { timeout: 15000 }));

  const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
  const recipe = loaded.recipes.find((entry) => entry.title === 'Structured Fixture');
  if (!recipe) throw new Error('disposable recipe was not loaded');
  if (current === null) throw new Error('SHISO entry points were not captured');
  return { rootPath, recipePath, recipe, current: () => current! };
}

async function nutritionOnDisk(app: { rootPath: string; recipe: ObsidianRecipe }) {
  const loaded = await loadVaultContent(createBrowserVaultAdapter(
    new DiskDirectoryHandle('Disposable Structured Vault', app.rootPath),
  ));
  return loaded.recipes.find((entry) => entry.title === app.recipe.title);
}

async function record(app: { rootPath: string; recipePath: string; recipe: ObsidianRecipe }, label: string) {
  const file = await readFile(app.recipePath, 'utf8');
  const readback = await nutritionOnDisk(app);
  const evidenceDir = process.env.TKC_NUT_INTEL_F4_EVIDENCE ?? '/tmp/tkc-nut-intel-f4-evidence';
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, label + '.md'), file);
  await writeFile(join(evidenceDir, label + '.json'), JSON.stringify({
    estimator: estimatorResult,
    nutrition: readback?.codexNutrition,
    ingredients: readback?.ingredients,
  }, null, 2));
  return readback;
}

beforeEach(() => {
  physicalCloses = 0;
  estimateScenario = 'whole-line';
  estimatorResult = undefined;
  provider.result = null;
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

async function analyzeAndSave(app: Awaited<ReturnType<typeof mountApp>>, label: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }, limit));
  await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, limit);
  const toggle = await screen.findByTestId('shiso-nutrition-authority-toggle') as HTMLInputElement;
  if (!toggle.checked) fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true), limit);
  fireEvent.click(await screen.findByTestId('advanced-nutrition-analyze-with-shiso', {}, limit));
  await waitFor(() => expect(estimatorResult?.ok).toBe(true), limit);
  await waitFor(async () => expect((await nutritionOnDisk(app))?.codexNutrition).toBeDefined(), limit);
  const result = await record(app, label);
  const status = screen.getByTestId('advanced-nutrition-shiso-status').textContent ?? '';
  const saved = (result?.codexNutrition as any)?.ai_contributions
    ?? (result?.codexNutrition as any)?.ai_nutrition?.contributions
    ?? [];
  return { result, status, saved };
}

const basilRow = (saved: any[]) => saved.find((row: any) => row.ingredient === FIVE_LINES[4]);
const beanRow = (saved: any[]) => saved.find((row: any) => row.ingredient === FIVE_LINES[1]);

describe('NUT-INTEL-01-F4/F5 — structured estimate persistence', () => {
  it('saves only the defensible row from contradictory whole-line estimator output', async () => {
    const app = await mountApp();
    const { result, status, saved } = await analyzeAndSave(app, 'f4-estimator-basis-switch');
    expect(physicalCloses).toBe(1);
    expect(status).toMatch(/saved/i);
    expect(result?.ingredients.map((entry) => entry.original)).toEqual(app.recipe.ingredients.map((entry) => entry.original));
    expect(saved.find((row: any) => row.ingredient === FIVE_LINES[0])).toBeUndefined();
    expect(beanRow(saved)).toBeUndefined();
    expect(saved.find((row: any) => row.ingredient === FIVE_LINES[2])).toBeUndefined();
    expect(saved.find((row: any) => row.ingredient === FIVE_LINES[3])).toBeUndefined();
    expect(basilRow(saved)).toMatchObject({
      weight_grams: 20,
      nutrients: { calories: { amount: 5, unit: 'kcal' } },
      unknown_nutrients: expect.arrayContaining(['protein', 'sodium']),
      sources: [],
    });
    expect(saved.every((row: any) => row.nutrients.protein === undefined)).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('"amount":200,"unit":"kcal"');
    expect(JSON.stringify(saved)).not.toContain('"amount":456,"unit":"kcal"');
    expect(JSON.stringify(saved)).not.toContain('"amount":600,"unit":"kcal"');
  }, 45000);

  it.each(['container-direct', 'container-conflict'] as const)(
    'rejects contradictory drained-container estimate (%s)',
    async (scenario) => {
      estimateScenario = scenario;
      const app = await mountApp();
      const { status, saved } = await analyzeAndSave(app, 'f5-' + scenario);
      expect(physicalCloses).toBe(1);
      expect(status).toMatch(/saved/i);
      expect(beanRow(saved)).toBeUndefined();
      expect(JSON.stringify(saved)).not.toContain('"amount":600,"unit":"kcal"');
      expect(basilRow(saved)).toMatchObject({
        weight_grams: 20,
        nutrients: { calories: { amount: 5, unit: 'kcal' } },
        unknown_nutrients: expect.arrayContaining(['protein', 'sodium']),
      });
    },
    45000,
  );

  it.each(['labeled-container', 'labeled-whole-line'] as const)(
    'rejects labeled 25 percent versus structured 50 percent under %s',
    async (scenario) => {
      estimateScenario = scenario;
      const app = await mountApp();
      const { status, saved } = await analyzeAndSave(app, 'f6-' + scenario);
      expect(physicalCloses).toBe(1);
      expect(status).toMatch(/saved/i);
      expect(beanRow(saved)).toBeUndefined();
      expect(JSON.stringify(saved)).not.toContain('"amount":600,"unit":"kcal"');
      expect(basilRow(saved)).toMatchObject({
        weight_grams: 20,
        nutrients: { calories: { amount: 5, unit: 'kcal' } },
        unknown_nutrients: expect.arrayContaining(['protein', 'sodium']),
      });
    },
    45000,
  );

  it('accepts a consistent labeled 25 percent yield through standing Save', async () => {
    estimateScenario = 'labeled-valid';
    const app = await mountApp();
    const { status, saved } = await analyzeAndSave(app, 'f6-labeled-valid');
    expect(physicalCloses).toBe(1);
    expect(status).toMatch(/saved/i);
    expect(beanRow(saved)).toMatchObject({
      weight_grams: 200,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    });
    expect(basilRow(saved)).toBeDefined();
  }, 45000);

  it('derives 200 g from a valid 800 g net / 25% yield container estimate', async () => {
    estimateScenario = 'container-valid';
    const app = await mountApp();
    const { status, saved } = await analyzeAndSave(app, 'f5-container-valid');
    expect(physicalCloses).toBe(1);
    expect(status).toMatch(/saved/i);
    expect(beanRow(saved)).toMatchObject({
      weight_grams: 200,
      nutrients: { calories: { amount: 300, unit: 'kcal' } },
    });
    expect(basilRow(saved)).toBeDefined();
  }, 45000);

  it('keeps a directly established drained amount when no net/yield claim exists', async () => {
    estimateScenario = 'container-drained';
    const app = await mountApp();
    const { status, saved } = await analyzeAndSave(app, 'f5-container-drained');
    expect(physicalCloses).toBe(1);
    expect(status).toMatch(/saved/i);
    expect(beanRow(saved)).toMatchObject({
      weight_grams: 400,
      nutrients: { calories: { amount: 600, unit: 'kcal' } },
    });
    expect(basilRow(saved)).toBeDefined();
  }, 45000);
});
