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
import { parseShisoDecision } from '../../server/shiso/conversationTurn';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import React, { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import App from '../../src/App';
import {
  ShisoEntryProvider,
  useShiso,
  type ShisoEntryPoints,
} from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  resetShisoConversationPersistenceForTests,
  shisoConversationStorageKey,
} from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';
import { SHISO_NUTRITION_HISTORY_SETTING } from '../../src/application/nutritionChangeHistory';
import { createBrowserVaultAdapter } from '../../src/platform/browser';
import { loadVaultContent } from '../../src/application/vaultContent';
import { AI_SELECTION_SETTINGS_KEY, hydrateAiSelections } from '../../src/application/aiSelection';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4';
import type { RuntimeBundleResult } from '../../src/core/nutritionV2/runtime';
import { USDA_ATTRIBUTION } from '../../src/core/nutritionV2/usda/types';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import type { ObsidianRecipe } from '../../src/types';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import { withCanonicalRecordDigest } from '../../src/core/nutritionV2/usda/record';
import { computeCanonicalContentDigest } from '../../src/core/nutritionV2/usda/manifest';
import { deriveSavedReportNutrients } from '../../src/core/nutritionV2/phase5c/savedReport';

const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-plan-test';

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

let storeHistoryBarrier: (() => Promise<void>) | undefined;
const settingsValues = new Map<string, unknown>();
const settings: SettingsAdapter = {
  get: async <T = unknown>(key: string) => settingsValues.get(key) as T | undefined,
  set: async <T = unknown>(key: string, value: T) => {
    if (key === SHISO_NUTRITION_HISTORY_SETTING) await storeHistoryBarrier?.();
    settingsValues.set(key, value);
  },
  remove: async (key: string) => { settingsValues.delete(key); },
};

class DiskFileHandle {
  readonly kind = 'file' as const;
  constructor(
    readonly name: string,
    private readonly path: string,
    private readonly failWrites = false,
  ) {}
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
        if (this.failWrites) throw new Error('Synthetic write failure');
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path, pending, 'utf8');
      },
      abort: async () => { closed = true; pending = ''; },
    };
  }
}

class DiskDirectoryHandle {
  readonly kind = 'directory' as const;
  constructor(
    readonly name: string,
    readonly path: string,
    private readonly failWrites = false,
  ) {}
  async *values(): AsyncGenerator<DiskDirectoryHandle | DiskFileHandle> {
    for (const entry of await readdir(this.path, { withFileTypes: true })) {
      const child = join(this.path, entry.name);
      yield entry.isDirectory()
        ? new DiskDirectoryHandle(entry.name, child, this.failWrites)
        : new DiskFileHandle(entry.name, child, this.failWrites);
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
    return new DiskFileHandle(name, child, this.failWrites);
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.path, name);
    try {
      const existing = await stat(child);
      if (!existing.isDirectory()) throw new Error(`Expected directory: ${name}`);
      return new DiskDirectoryHandle(name, child, this.failWrites);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT' || !options?.create) throw error;
      await mkdir(child, { recursive: true });
      return new DiskDirectoryHandle(name, child, this.failWrites);
    }
  }
  async removeEntry(name: string) { await rm(join(this.path, name), { recursive: true, force: false }); }
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
}

const response = (data: unknown, status = 200) => ({ status, ok: status === 200, data });

const observations: any[] = [];
let script: ((body: any) => Promise<any> | any) | null = null;
function scriptedNetwork(): NetworkAdapter {
  const request = async (path: string, body?: unknown) => {
    if (path === '/api/shiso/turn') {
      const inbound = body as any;
      if (inbound?.observation) { observations.push(inbound.observation); console.log("OBS", inbound.observation.tool, inbound.observation.ok, inbound.observation.code, inbound.observation.data?.nutrition_state); }
      const decision = parseShisoDecision(await script?.(inbound) ?? { kind: 'reply', text: 'Fixture finished.' });
      if (!decision) throw new Error('Invalid deterministic provider decision');
      return response({ ok: true, ...decision,
        model_invocations_used: (inbound.model_invocations_used ?? 0) + 1,
        tool_calls_used: inbound.tool_calls_used ?? 0 });
    }
    if (path === '/api/shiso/nutrition') {
      // Deterministic provider fixture for the four Wings lines that have no
      // authenticated amount. The digest binds the fixture to the exact
      // recipe snapshot the mounted App sent.
      const request = body as {
        recipe: {
          title: string;
          servings: number;
          ingredients: Array<{ line_ref: string; text: string }>;
          instructions: string[];
        };
      };
      const canonical = JSON.stringify({
        title: request.recipe.title.slice(0, 200),
        servings: request.recipe.servings,
        ingredients: request.recipe.ingredients,
        instructions: request.recipe.instructions,
      });
      const digest = createHash('sha256').update(canonical).digest('hex');
      const specs: ReadonlyArray<{
        readonly match: RegExp;
        readonly grams: number;
        readonly basis: string;
        readonly nutrients: Record<string, { readonly amount: number; readonly unit: string }>;
        readonly unknown: readonly string[];
        readonly assumption: string;
      }> = [
        {
          match: /baking powder/i,
          grams: 9.2,
          basis: 'Two level teaspoons of double-acting baking powder, about 4.6 g each.',
          nutrients: {
            calories: { amount: 5, unit: 'kcal' },
            protein: { amount: 0, unit: 'g' },
            carbohydrates: { amount: 2.4, unit: 'g' },
            fat: { amount: 0, unit: 'g' },
            fiber: { amount: 0, unit: 'g' },
            sodium: { amount: 976, unit: 'mg' },
          },
          unknown: [],
          assumption: 'Estimated from a typical double-acting baking powder; sodium varies by brand.',
        },
        {
          match: /habanero/i,
          grams: 15,
          basis: 'One small habanero pepper, stem and seeds removed, about 15 g.',
          nutrients: {
            calories: { amount: 6, unit: 'kcal' },
            protein: { amount: 0.3, unit: 'g' },
            carbohydrates: { amount: 1.2, unit: 'g' },
            fat: { amount: 0.1, unit: 'g' },
            fiber: { amount: 0.2, unit: 'g' },
            sodium: { amount: 1, unit: 'mg' },
          },
          unknown: ['vitamin_c'],
          assumption: 'Estimated from a typical raw habanero; vitamin C is not reported.',
        },
        {
          match: /lime juice/i,
          grams: 30,
          basis: 'Two level tablespoons of fresh lime juice, about 15 g each.',
          nutrients: {
            calories: { amount: 8, unit: 'kcal' },
            protein: { amount: 0.1, unit: 'g' },
            carbohydrates: { amount: 2.6, unit: 'g' },
            fat: { amount: 0, unit: 'g' },
            fiber: { amount: 0.1, unit: 'g' },
            sodium: { amount: 1, unit: 'mg' },
          },
          unknown: [],
          assumption: 'Estimated from typical fresh lime juice; variety changes acidity, not energy materially.',
        },
        {
          match: /apple cider vinegar/i,
          grams: 15,
          basis: 'One level tablespoon of apple cider vinegar, about 15 g.',
          nutrients: {
            calories: { amount: 3, unit: 'kcal' },
            protein: { amount: 0, unit: 'g' },
            carbohydrates: { amount: 0.1, unit: 'g' },
            fat: { amount: 0, unit: 'g' },
            fiber: { amount: 0, unit: 'g' },
            sodium: { amount: 0, unit: 'mg' },
          },
          unknown: [],
          assumption: 'Estimated from a typical 5% acidity apple cider vinegar.',
        },
      ];
      const contributions = request.recipe.ingredients.flatMap((line) => {
        const spec = specs.find((candidate) => candidate.match.test(line.text));
        if (spec === undefined) return [];
        return [{
          line_ref: line.line_ref,
          ingredient: line.text,
          quantity_basis: spec.basis,
          weight_grams: spec.grams,
          classification: 'ai_estimate',
          confidence: 'medium',
          disposition: 'edible',
          exclusion_role: 'none',
          exclusion_assumption: '',
          nutrients: spec.nutrients,
          unknown_nutrients: spec.unknown,
          assumptions: [spec.assumption],
          sources: [],
        }];
      });
      return response({
        ok: true,
        recipe_digest: digest,
        servings: request.recipe.servings,
        contributions,
      });
    }
    if (path === '/api/nutrition/product-access') {
      return response({ ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' });
    }
    if (path === '/api/providers') {
      return response({ providers: [{
        id: 'chatgpt-plan',
        providerId: 'chatgpt-plan',
        configured: true,
        available: true,
        enabled: true,
        capabilities: { structuredOutput: false, nutritionTextAdapter: true },
      }] });
    }
    return response({ ok: true, access: 'entitled', available: true });
  };
  return {
    post: request as NetworkAdapter['post'],
    get: request as NetworkAdapter['get'],
    request: async (entry) => request(entry.path, entry.body) as never,
  };
}

const BUNDLE = buildMatchingBundle([
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted', caloriesAmount:700 },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
  { fdcId: 7004, dataType: 'sr_legacy', description: 'Rice, white, long-grain, regular, raw, enriched', caloriesAmount:365,
    portions: [{amount: 1, measure: 'cup', gram_weight: 195, sequence: 1}] },
  { fdcId: 7005, dataType: 'sr_legacy', description: 'Rice, cooked, NFS',
    portions: [{amount: 1, measure: 'cup', gram_weight: 158, sequence: 1}] },
]);
const richRecords = BUNDLE.records.map(({record_digest,...record}) => {
  if (![7001,7004].includes(record.fdc_id)) return withCanonicalRecordDigest(record);
  const amount = record.fdc_id===7001 ? 2 : 80;
  return withCanonicalRecordDigest({...record,nutrients:{...record.nutrients,
    carbohydrates:{nutrient_id:'carbohydrates',unit:'g',amount_per_100g:amount,usda_nutrient_id:1005,source_unit:'G',converted:false},
    fat:{nutrient_id:'fat',unit:'g',amount_per_100g:100-amount,usda_nutrient_id:1004,source_unit:'G',converted:false},
    ...(record.fdc_id===7004 ? {calcium:{nutrient_id:'calcium',unit:'mg',amount_per_100g:25,usda_nutrient_id:1087,source_unit:'MG',converted:false}} : {}),
  }});
});
const SESSION_RESULT = createAdvancedNutritionSession({...BUNDLE.manifest,
  canonical_content_digest:computeCanonicalContentDigest(richRecords)},richRecords);
if (!SESSION_RESULT.ok) throw new Error('fixture USDA session failed');
const SESSION = SESSION_RESULT.session;

/**
 * The calcium-equivalence fixture needs explicit zero fiber/sodium so the
 * legacy block can materialize all six compact totals while the advanced review
 * reports the same six totals plus 25 mg of partial calcium.
 */
const CALCIUM_RECORDS = richRecords.map((record) => {
  if (![7001, 7004].includes(record.fdc_id)) return record;
  return withCanonicalRecordDigest({
    ...record,
    nutrients: {
      ...record.nutrients,
      fiber: {
        nutrient_id: 'fiber',
        unit: 'g',
        amount_per_100g: 0,
        usda_nutrient_id: 1079,
        source_unit: 'G',
        converted: false,
      },
      sodium: {
        nutrient_id: 'sodium',
        unit: 'mg',
        amount_per_100g: 0,
        usda_nutrient_id: 1093,
        source_unit: 'MG',
        converted: false,
      },
    },
  });
});
const CALCIUM_SESSION_RESULT = createAdvancedNutritionSession({
  ...BUNDLE.manifest,
  canonical_content_digest: computeCanonicalContentDigest(CALCIUM_RECORDS),
}, CALCIUM_RECORDS);
if (!CALCIUM_SESSION_RESULT.ok) throw new Error('calcium fixture USDA session failed');
const CALCIUM_SESSION = CALCIUM_SESSION_RESULT.session;

// ---------------------------------------------------------------------------
// ACI-LA2-F1-B — mounted Wings lifecycle
// ---------------------------------------------------------------------------

const WINGS_MARKDOWN = `---
title: "Mango Habanero Wings"
tags:
  - food/recipes
category: Dinner
cuisine: Test fixture
servings: 4
---
# Mango Habanero Wings
## Ingredients
- [ ] 2 lb chicken wings, split into flats and drumettes, tips removed
- [ ] 2 tsp aluminum-free baking powder
- [ ] 0.75 tsp fine sea salt, divided
- [ ] 0.5 tsp garlic powder
- [ ] 1 cup ripe mango, peeled and diced
- [ ] 1 habanero pepper, stemmed, halved, and seeded; use to taste
- [ ] 2 tbsp fresh lime juice
- [ ] 1 tbsp honey
- [ ] 1 tbsp apple cider vinegar
- [ ] 2 tbsp water
- [ ] 1 tbsp unsalted butter
- [ ] 2 tbsp fresh cilantro, chopped
## Instructions
1. Toss the wings with baking powder and salt.
2. Roast until crisp.
3. Simmer the mango, habanero, lime, honey, vinegar and water into a glaze.
4. Toss the wings in the glaze with butter and cilantro.
`;

const WINGS_BUNDLE = buildMatchingBundle([
  { fdcId: 7201, dataType: 'sr_legacy', description: 'Chicken, broilers or fryers, wing, meat and skin, raw', caloriesAmount: 191 },
  { fdcId: 7202, dataType: 'sr_legacy', description: 'Chicken, broilers or fryers, wing, meat only, raw', caloriesAmount: 120 },
  { fdcId: 7107, dataType: 'sr_legacy', description: 'Leavening agents, baking powder, double-acting, straight phosphate', caloriesAmount: 53 },
  { fdcId: 7100, dataType: 'sr_legacy', description: 'Salt, table', portions: [{ amount: 1, measure: 'tsp', gram_weight: 6, sequence: 1 }] },
  { fdcId: 7101, dataType: 'sr_legacy', description: 'Spices, garlic powder', portions: [{ amount: 1, measure: 'tsp', gram_weight: 3.1, sequence: 1 }] },
  { fdcId: 7102, dataType: 'sr_legacy', description: 'Mangos, raw', portions: [{ amount: 1, measure: 'cup', gram_weight: 165, sequence: 1 }] },
  { fdcId: 7108, dataType: 'sr_legacy', description: 'Peppers, hot chili, habanero, raw', caloriesAmount: 40 },
  { fdcId: 7109, dataType: 'sr_legacy', description: 'Lime juice, raw', caloriesAmount: 25 },
  { fdcId: 7103, dataType: 'sr_legacy', description: 'Honey', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 21, sequence: 1 }] },
  { fdcId: 7110, dataType: 'sr_legacy', description: 'Vinegar, cider', caloriesAmount: 21 },
  { fdcId: 7106, dataType: 'sr_legacy', description: 'Water, tap', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 14.8, sequence: 1 }] },
  { fdcId: 7104, dataType: 'sr_legacy', description: 'Butter, unsalted', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 14.2, sequence: 1 }] },
  { fdcId: 7105, dataType: 'sr_legacy', description: 'Coriander (cilantro) leaves, raw', portions: [{ amount: 1, measure: 'tbsp', gram_weight: 4, sequence: 1 }] },
]);
const WINGS_RECORDS = WINGS_BUNDLE.records.map(({ record_digest, ...record }) => withCanonicalRecordDigest(record));
const WINGS_SESSION_RESULT = createAdvancedNutritionSession({
  ...WINGS_BUNDLE.manifest,
  canonical_content_digest: computeCanonicalContentDigest(WINGS_RECORDS),
}, WINGS_RECORDS);
if (!WINGS_SESSION_RESULT.ok) throw new Error('wings fixture USDA session failed');
const WINGS_SESSION = WINGS_SESSION_RESULT.session;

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

async function mountApp(
  markdown = RECIPE_MARKDOWN,
  options: {
    readonly failWrites?: boolean;
    readonly session?: typeof SESSION;
    readonly title?: string;
    readonly existingRootPath?: string;
    readonly seedRecipeTranscript?: {
      readonly messages: ReadonlyArray<{ readonly role: 'user' | 'assistant'; readonly text: string; readonly proposalCount?: number }>;
      readonly findings: ReadonlyArray<{ readonly tool: string; readonly ok: boolean; readonly summary: string }>;
    };
  } = {},
): Promise<MountedApp> {
  const recipeTitle = options.title ?? 'Correction Fixture';
  window.localStorage.clear();
  settingsValues.clear();
  settingsValues.set(AI_SELECTION_SETTINGS_KEY, {
    textAi: {
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: MODEL,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    },
    imageAi: { mode: 'server_default' },
  });
  await hydrateAiSelections(settings);
  const rootPath = options.existingRootPath
    ?? await mkdtemp(join('/tmp', 'tkc-nut-intel-correction-'));
  if (options.existingRootPath === undefined) roots.push(rootPath);
  const name = 'Disposable Correction Vault';
  const recipePath = join(rootPath, 'Recipes', 'Dinner', `${recipeTitle}.md`);
  if (options.existingRootPath === undefined) {
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, markdown, 'utf8');
    await writeFile(join(dirname(recipePath), 'Neighbor.md'), markdown.replaceAll(recipeTitle, 'Neighbor').replace('servings: 2','servings: 4').replace('calories: 111','calories: 999'), 'utf8');
  }
  if (options.seedRecipeTranscript !== undefined) {
    const identity = `Recipes/Dinner/${recipeTitle}.md`;
    const conversationKey = `recipe:${identity}`;
    const stored = {
      version: 1,
      conversationKey,
      messages: options.seedRecipeTranscript.messages,
      entries: options.seedRecipeTranscript.messages.map((message, index) => ({
        key: `${message.role === 'user' ? 'u' : 'a'}${index + 1}`,
        role: message.role,
        text: message.text,
        tools: [],
      })),
      findings: options.seedRecipeTranscript.findings,
      nextSeq: options.seedRecipeTranscript.messages.length,
      updatedAt: '2026-12-31T00:00:00.000Z',
    };
    settingsValues.set(shisoConversationStorageKey(conversationKey), stored);
  }
  const root = new DiskDirectoryHandle(name, rootPath, options.failWrites === true);
  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;

  const nutritionSession = options.session ?? SESSION;
  const loader = vi.fn(async (): Promise<RuntimeBundleResult> => ({
    ok: true,
    session: nutritionSession,
    metadata: nutritionSession.metadata(),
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
  fireEvent.click(await screen.findByRole('button', { name: recipeTitle }, { timeout: 15000 }));

  const loaded = await loadVaultContent(createBrowserVaultAdapter(root));
  const recipe = loaded.recipes.find((entry) => entry.title === recipeTitle);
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
  observations.length = 0;
  script = null;
  storeHistoryBarrier = undefined;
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


const limit = {timeout: 12000};
function tool(tool: string, args: Record<string, unknown> = {}) {
  return { kind: 'tool_request', tool, args: {tool, ...args} };
}
const final = { kind: 'reply', text: 'Fixture finished.' };
async function prepare(app: MountedApp, standing = true) {
  fireEvent.click(await screen.findByRole('button', { name: /^(?:Generate Nutrition|Open (?:Saved|Working) Advanced Report)$/ }, limit));
  try {
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, { timeout: 2000 });
  } catch {
    // A saved block opens its read-only report first; the explicit
    // Edit / Re-analyze action initializes the working analyzer.
    fireEvent.click(await screen.findByRole('button', { name: 'Edit / Re-analyze Nutrition' }, limit));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, limit);
  }
  await waitFor(() => expect(app.current().canApplyNutritionReview).toBe(true), limit);
  const toggle = await screen.findByTestId('shiso-nutrition-authority-toggle') as HTMLInputElement;
  if (toggle.checked !== standing) fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(standing));
  fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));
}
async function send(message: string) {
  if (!screen.queryByPlaceholderText('Ask Shiso…')) fireEvent.click(await screen.findByTestId('recipe-shiso-entry'));
  const box = await screen.findByPlaceholderText('Ask Shiso…', {}, limit);
  fireEvent.change(box, { target: { value: message } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}
function cycle(...steps: any[]) {
  let i = 0;
  script = () => steps[i++] ?? final;
}
async function sendAndAwaitReply(message: string, replyText: string): Promise<void> {
  const before = screen.queryAllByText(replyText).length;
  await send(message);
  await waitFor(() => expect(screen.queryAllByText(replyText).length).toBeGreaterThan(before), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
}
async function establishLiveNutritionTask(): Promise<void> {
  const beforeRun = observations.filter((entry) => entry.tool === 'run_nutrition_analysis').length;
  const beforeFinal = screen.queryAllByText('Fixture finished.').length;
  cycle(tool('run_nutrition_analysis'), final);
  await send('Analyze the nutrition for this recipe.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'run_nutrition_analysis').length).toBe(beforeRun + 1),
    limit,
  );
  await waitFor(
    () => expect(screen.queryAllByText('Fixture finished.').length).toBeGreaterThan(beforeFinal),
    limit,
  );
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
}
async function record(app: MountedApp, label: string) {
  // Evidence must describe ONE physical Markdown snapshot. Parse the exact
  // bytes that are archived so a concurrent Restore cannot desynchronize the
  // `.md` and `.json` readbacks.
  const file = await readFile(app.recipePath, 'utf8');
  const readback = {
    ...parseObsidianRecipeMarkdown(file, app.recipe.fileName, app.recipe.filePath),
    id: app.recipe.id,
  };
  const evidenceDir = '/tmp/opencode/tkc-la1-f2-app-evidence';
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, label + '.md'), file);
  await writeFile(join(evidenceDir, label + '.json'), JSON.stringify({
    observations,
    working: app.current().workingRecipe,
    nutrition: readback.codexNutrition,
    ingredients: readback.ingredients,
  }, null, 2));
  return readback;
}
function correction(app: MountedApp, text = '1 cup cooked rice') {
  return tool('correct_nutrition_ingredient', {line_ref: app.riceLine, corrected_text: text});
}

async function stageAndSettle(app: MountedApp, userMessage: string, label: string) {
  cycle(correction(app));
  await send(userMessage);
  await waitFor(() => expect(observations.some(x=>x.tool==='correct_nutrition_ingredient' && x.ok)),limit);
  await waitFor(() => expect(app.current().workingRecipe?.changes?.join(' ')).toContain('1 cup cooked rice'),limit);
  await screen.findByText('Fixture finished.',{},limit);
  await record(app,label);
  expect(await readFile(app.recipePath,'utf8')).toBe(RECIPE_MARKDOWN);
}
async function repairAndSave(app: MountedApp, label: string) {
  const priorSaves = observations.filter(x => x.tool === 'save_working_recipe').length;
  cycle(tool('apply_nutrition_review'),tool('save_working_recipe'));
  await send('Save my changes.');
  await waitFor(() => expect(observations.filter(x => x.tool === 'save_working_recipe').length).toBeGreaterThan(priorSaves),limit);
  // The canonical writer completes the draft before returning; wait for that
  // completion so the physical Markdown readback is the saved revision.
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  await record(app, label);
  return await nutritionOnDisk(app);
}

it('observes applied, saved in the same turn, and reopened nutrition from the real App', async () => {
  const app = await mountApp();
  await prepare(app, false);
  cycle(tool('get_nutrition_review',{include_ingredients:false}));
  await send('Show me the current calcium and macros in the nutrition review.');
  await waitFor(()=>expect(observations.some(o=>o.tool==='get_nutrition_review')),limit);
  const calculated = observations.find(o=>o.tool==='get_nutrition_review')?.data;
  await screen.findByText('Fixture finished.',{},limit);
  cycle(tool('apply_nutrition_review'),tool('get_nutrition_review',{include_ingredients:false}));
  await send('Apply the nutrition to this recipe, then show the current nutrition. Do not save.');
  await waitFor(()=>expect(observations.filter(o=>o.tool==='get_nutrition_review')).toHaveLength(2),limit);
  const applied = observations.filter(o=>o.tool==='get_nutrition_review').at(-1)?.data;
  expect(await readFile(app.recipePath,'utf8')).toBe(RECIPE_MARKDOWN);
  await record(app,'applied-before-save');
  await waitFor(()=>expect(screen.getAllByText('Fixture finished.')).toHaveLength(2),limit);
  cycle(tool('save_working_recipe'),tool('get_current_recipe'),tool('get_nutrition_review',{include_ingredients:false}));
  await send('Save my changes.');
  await waitFor(()=>expect(observations.filter(o=>o.tool==='get_nutrition_review')).toHaveLength(3),limit);
  const saved = observations.find(o=>o.tool==='save_working_recipe')?.data;
  const same = observations.filter(o=>o.tool==='get_nutrition_review').at(-1)?.data;
  const current = observations.find(o=>o.tool==='get_current_recipe')?.data;
  const written = await record(app,'same-turn');
  expect(written.codexNutrition).toBeDefined();
  await waitFor(()=>expect(screen.getAllByText('Fixture finished.')).toHaveLength(3),limit);
  fireEvent.click(screen.getByRole('button',{name:'Close Shiso'}));
  fireEvent.click(screen.getByRole('button',{name:'Back to Vault'}));
  fireEvent.click(await screen.findByRole('button',{name:'Correction Fixture'},limit));
  cycle(tool('get_nutrition_review',{include_ingredients:false}));
  await send('What are the saved calories, macros and calcium?');
  await waitFor(()=>expect(observations.filter(o=>o.tool==='get_nutrition_review')).toHaveLength(4),limit);
  const reopened = observations.filter(o=>o.tool==='get_nutrition_review').at(-1)?.data;
  await record(app,'reopened');
  console.log('APP_STATES',JSON.stringify({ calculated:calculated?.nutrition_state, applied:applied?.nutrition_state,
    appliedSaved:applied?.saved_nutrition?.state, appliedWorking:applied?.working_review?.state,
    saved:saved?.saved_nutrition?.state, now:same?.nutrition_state, current:current?.nutrition, reopened:reopened?.nutrition_state }));
  expect(saved?.saved).toBe(true);
  const expected = deriveSavedReportNutrients(written.codexNutrition as never, 'entire_recipe', 2);
  for (const id of ['calories','protein','carbohydrates','fat','calcium','sodium']) {
    const row = expected.find(x=>x.nutrient===id);
    expect(reopened?.saved_nutrition?.nutrients.entire_recipe.find((x:any)=>x.id===id))
      .toMatchObject({amount:row?.amount ?? null,unit:row?.unit,coverage:row?.coverage});
  }
  expect(reopened?.saved_nutrition?.nutrients.entire_recipe.find((x:any)=>x.id==='calcium').coverage).toBe('partial');
  expect(reopened?.saved_nutrition?.nutrients.entire_recipe.find((x:any)=>x.id==='sodium').amount).toBeNull();
  expect(same?.saved_nutrition?.totals).toEqual(reopened?.saved_nutrition?.totals);
  expect(saved?.saved_nutrition?.totals).toEqual(reopened?.saved_nutrition?.totals);
  expect(calculated?.saved_nutrition).toBeNull();
  expect(applied?.active_nutrition?.state).toBe('working_applied');
  expect(applied?.saved_nutrition).toBeNull();
},90000);

it('keeps committed A while applied B is unsaved, then commits B only after Save', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111\n  protein: 1\n  carbohydrates: 20\n  fat: 2\n  fiber: 1\n  sodium: 10',
  );
  const app = await mountApp(savedA);
  await prepare(app, false);

  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition is saved for this recipe?');
  await waitFor(() => expect(observations.some((o) => o.tool === 'get_nutrition_review')).toBe(true), limit);
  const initial = observations.find((o) => o.tool === 'get_nutrition_review')?.data;
  expect(initial?.saved_nutrition?.state).toBe('legacy');
  expect(initial?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition to this recipe, then show it. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const applied = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(applied?.active_nutrition?.state).toBe('working_applied');
  expect(applied?.saved_nutrition?.state).toBe('legacy');
  expect(applied?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition remains saved after discarding the draft?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(3), limit);
  const discarded = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(discarded?.saved_nutrition?.state).toBe('legacy');
  expect(discarded?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(3), limit);

  // Discard clears the working review as well as the applied draft; recalculate
  // through the normal Generate action before applying B again.
  await prepare(app, false);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(4), limit);
  const appliedAgain = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(appliedAgain?.active_nutrition?.state).toBe('working_applied');
  expect(appliedAgain?.saved_nutrition?.state).toBe('legacy');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);

  cycle(tool('save_working_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Save my changes.');
  await waitFor(() => expect(observations.some((o) => o.tool === 'save_working_recipe' && o.data?.saved)), limit);
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(5), limit);
  const committed = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(committed?.saved_nutrition?.state).toBe('saved');
  expect(committed?.saved_nutrition?.totals?.entire_recipe?.calories).not.toBe(222);
  const written = await readFile(app.recipePath, 'utf8');
  expect(written).toContain('codex_nutrition:');
  expect(written).not.toBe(savedA);
}, 60000);

it('keeps committed A and exposes applied B after an authorized ingredient correction', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111',
  );
  const app = await mountApp(savedA);
  await prepare(app, false);

  cycle(correction(app));
  await send('Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.');
  await waitFor(
    () => expect(observations.find((o) => o.tool === 'correct_nutrition_ingredient')).toMatchObject({ ok: true }),
    limit,
  );
  await screen.findByText('Fixture finished.', {}, limit);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(1), limit);
  const same = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(observations.find((o) => o.tool === 'apply_nutrition_review')).toMatchObject({ ok: true });
  expect(same?.active_nutrition?.state).toBe('working_applied');
  expect(same?.working_review?.state).toBe('working_applied');
  expect(same?.saved_nutrition?.state).toBe('saved_stale');
  expect(same?.saved_nutrition?.current).toBe(false);
  expect(same?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(same?.active_nutrition?.totals?.entire_recipe?.calories).not.toBe(222);
  expect(same?.working_copy_applied).toBe(true);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await record(app, 'corrected-applied');
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition remains saved for this recipe?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const later = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(later?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(later?.active_nutrition?.state).toBe('working_applied');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(3), limit);

  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition remains saved after discarding the corrected draft?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(3), limit);
  const discarded = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(discarded?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(discarded?.working_review).toBeNull();
  expect(discarded?.active_nutrition?.state).toBe('legacy');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await record(app, 'corrected-discarded');
}, 90000);

it('preserves an applied advanced draft that adds partial calcium with identical compact totals', async () => {
  const savedA = `---
title: "Correction Fixture"
tags:
  - food/recipes
category: Dinner
cuisine: Audit fixture
servings: 2
nutrition:
  servings: 2
  calories: 1065
  protein: 2
  carbohydrates: 82
  fat: 118
  fiber: 0
  sodium: 0
  source: user_defined
  confidence: high
  confidenceNote: Synthetic legacy fixture
---
# Correction Fixture
## Ingredients
- 100 g raw rice
- 100 g unsalted butter
- Salt to taste
## Instructions
1. Cook the rice and melt the butter.
`;
  const app = await mountApp(savedA, { session: CALCIUM_SESSION });
  await prepare(app, false);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition. Do not save.');
  await waitFor(() => expect(observations.some((o) => o.tool === 'get_nutrition_review')).toBe(true), limit);
  const result = observations.find((o) => o.tool === 'get_nutrition_review')?.data;
  expect(observations.find((o) => o.tool === 'apply_nutrition_review')).toMatchObject({ ok: true });
  expect(result?.working_review?.state).toBe('working_applied');
  expect(result?.working_review?.nutrients?.entire_recipe?.find((entry: any) => entry.id === 'calcium'))
    .toMatchObject({ amount: 25, unit: 'mg', coverage: 'partial' });
  expect(result?.unsaved_working_review).toBe(true);
  expect(result?.working_copy_applied).toBe(true);
  expect(result?.saved_nutrition?.totals?.entire_recipe).toEqual(result?.working_review?.totals?.entire_recipe);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await record(app, 'same-macros-applied');
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('save_working_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Save my changes.');
  await waitFor(() => expect(observations.some((o) => o.tool === 'save_working_recipe' && o.data?.saved)).toBe(true), limit);
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const committed = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(committed?.saved_nutrition?.nutrients?.entire_recipe?.find((entry: any) => entry.id === 'calcium'))
    .toMatchObject({ amount: 25, unit: 'mg', coverage: 'partial' });
  expect(committed?.working_review).toBeNull();
  expect(committed?.unsaved_working_review).toBe(false);
  await record(app, 'same-macros-saved');

  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to Vault' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Correction Fixture' }, limit));
  cycle(tool('get_current_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition is saved for the calcium recipe?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(3), limit);
  const reopened = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  const current = observations.find((o) => o.tool === 'get_current_recipe')?.data;
  expect(reopened?.saved_nutrition?.nutrients?.entire_recipe?.find((entry: any) => entry.id === 'calcium'))
    .toMatchObject({ amount: 25, unit: 'mg', coverage: 'partial' });
  expect(reopened?.working_review).toBeNull();
  expect(reopened?.unsaved_working_review).toBe(false);
  expect(current?.working_nutrition_state).toBeNull();
  await record(app, 'same-macros-reopened');
}, 90000);

it('exposes corrected working nutrition without claiming persistence before Apply', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111',
  );
  const app = await mountApp(savedA);
  await prepare(app, false);

  cycle(correction(app));
  await send('Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.');
  await waitFor(
    () => expect(observations.find((o) => o.tool === 'correct_nutrition_ingredient')).toMatchObject({ ok: true }),
    limit,
  );
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('get_current_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition is calculated for the corrected recipe?');
  await waitFor(() => expect(observations.some((o) => o.tool === 'get_nutrition_review')).toBe(true), limit);
  const current = observations.find((o) => o.tool === 'get_current_recipe')?.data;
  const calculated = observations.find((o) => o.tool === 'get_nutrition_review')?.data;
  expect(current?.nutrition?.state).toBe('saved_stale');
  expect(current?.nutrition?.current).toBe(false);
  expect(current?.nutrition?.entire_recipe?.calories).toBe(222);
  expect(current?.working_nutrition_state).toBe('working_unsaved');
  expect(calculated?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(calculated?.working_review?.state).toBe('working_unsaved');
  expect(calculated?.working_review?.totals?.entire_recipe?.calories).not.toBe(222);
  expect(calculated?.working_copy_applied).toBe(false);
  expect(calculated?.active_nutrition?.state).toBe('saved_stale');
  expect(calculated?.saved_nutrition?.current).toBe(false);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await record(app, 'corrected-calculated');
}, 60000);

it('preserves committed A and the applied B draft when a corrected save fails', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111',
  );
  const app = await mountApp(savedA, { failWrites: true });
  await prepare(app, false);

  cycle(correction(app));
  await send('Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.');
  await waitFor(
    () => expect(observations.find((o) => o.tool === 'correct_nutrition_ingredient')).toMatchObject({ ok: true }),
    limit,
  );
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(1), limit);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  cycle(tool('save_working_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Save my changes.');
  await waitFor(() => expect(observations.some((o) => o.tool === 'save_working_recipe')).toBe(true), limit);
  expect(observations.find((o) => o.tool === 'save_working_recipe')?.ok).toBe(false);
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const after = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(after?.saved_nutrition?.state).toBe('saved_stale');
  expect(after?.saved_nutrition?.current).toBe(false);
  expect(after?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(after?.active_nutrition?.state).toBe('working_applied');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  expect(app.current().workingRecipe).not.toBeNull();
  await record(app, 'corrected-failed-save');
}, 60000);

it('persists corrected ingredients and B after an authorized Save, then reopens them', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111',
  );
  const app = await mountApp(savedA);
  await prepare(app, false);

  cycle(correction(app));
  await send('Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.');
  await waitFor(
    () => expect(observations.find((o) => o.tool === 'correct_nutrition_ingredient')).toMatchObject({ ok: true }),
    limit,
  );
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(1), limit);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  cycle(tool('save_working_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Save my changes.');
  await waitFor(() => expect(observations.some((o) => o.tool === 'save_working_recipe' && o.data?.saved)).toBe(true), limit);
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const committed = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(committed?.saved_nutrition?.state).toBe('saved');
  expect(committed?.saved_nutrition?.totals?.entire_recipe?.calories).not.toBe(222);
  expect(committed?.active_nutrition?.state).toBe('saved');
  expect(committed?.working_review).toBeNull();
  expect(committed?.unsaved_working_review).toBe(false);
  const written = await readFile(app.recipePath, 'utf8');
  expect(written).toContain('codex_nutrition:');
  expect(written).toContain('1 cup cooked rice');
  expect(written).not.toBe(savedA);
  await record(app, 'corrected-same-turn');

  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to Vault' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Correction Fixture' }, limit));
  cycle(tool('get_current_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition is saved for the corrected recipe?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(3), limit);
  const reopened = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  const current = observations.find((o) => o.tool === 'get_current_recipe')?.data;
  expect(current?.ingredients?.[0]?.text).toBe('1 cup cooked rice');
  expect(current?.nutrition?.state).toBe('saved');
  expect(current?.nutrition?.current).toBe(true);
  expect(current?.working_nutrition_state).toBeNull();
  expect(reopened?.saved_nutrition?.state).toBe('saved');
  expect(reopened?.saved_nutrition?.totals).toEqual(committed?.saved_nutrition?.totals);
  expect(reopened?.working_review).toBeNull();
  expect(reopened?.unsaved_working_review).toBe(false);
  expect(await readFile(app.recipePath, 'utf8')).toBe(written);
  await record(app, 'corrected-reopened');
}, 90000);

it('invalidates a corrected working calculation after a later ingredient edit while retaining saved A', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111',
  );
  const app = await mountApp(savedA);
  await prepare(app, false);

  cycle(correction(app));
  await send('Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.');
  await waitFor(
    () => expect(observations.find((o) => o.tool === 'correct_nutrition_ingredient')).toMatchObject({ ok: true }),
    limit,
  );
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(1), limit);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  const adapted = adaptRecipe(app.recipe);
  if (!adapted.ok) throw new Error('fixture adaptation failed');
  const butterLine = adapted.recipe.adapted[1]?.line_ref;
  if (butterLine === undefined) throw new Error('butter line ref is missing');
  await act(async () => {
    const outcome = await app.current().applyIngredientEdits([
      { line_ref: butterLine, new_name: 'olive oil' },
    ]);
    expect(outcome.ok).toBe(true);
  });
  await waitFor(
    () => expect(app.current().workingRecipe?.changes?.join(' ')).toContain('olive oil'),
    limit,
  );

  cycle(tool('get_current_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition is still saved?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const current = observations.find((o) => o.tool === 'get_current_recipe')?.data;
  const after = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(current?.nutrition?.state).not.toBe('working_applied');
  expect(current?.nutrition?.current).toBe(false);
  expect(current?.nutrition?.entire_recipe?.calories).toBe(222);
  expect(current?.working_nutrition_state).toBeNull();
  expect(after?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(after?.review_current).toBe(false);
  expect(after?.review_stale).toBe(true);
  expect(after?.working_review).toBeNull();
  expect(after?.active_nutrition?.state).toBe('saved_stale');
  expect(after?.active_nutrition?.current).toBe(false);
  expect(after?.active_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await record(app, 'corrected-stale-edit');
}, 90000);

it('does not publish a failed write as committed nutrition', async () => {
  const savedA = RECIPE_MARKDOWN.replace(
    'servings: 2',
    'servings: 2\nnutrition:\n  calories: 111\n  protein: 1\n  carbohydrates: 20\n  fat: 2\n  fiber: 1\n  sodium: 10',
  );
  const app = await mountApp(savedA, { failWrites: true });
  await prepare(app, false);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(1), limit);
  const applied = observations.find((o) => o.tool === 'get_nutrition_review')?.data;
  expect(applied?.active_nutrition?.state).toBe('working_applied');
  expect(applied?.saved_nutrition?.state).toBe('legacy');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);

  cycle(tool('save_working_recipe'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Save my changes.');
  await waitFor(() => expect(observations.some((o) => o.tool === 'save_working_recipe')).toBe(true), limit);
  const failedSave = observations.find((o) => o.tool === 'save_working_recipe');
  expect(failedSave?.ok).toBe(false);
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const after = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(after?.saved_nutrition?.state).toBe('legacy');
  expect(after?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(222);
  expect(after?.active_nutrition?.state).toBe('working_applied');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  expect(app.current().workingRecipe).not.toBeNull();
}, 60000);

it.each(['recipe','Vault'])('holds a nutrition tool request across an actual %s transition', async (transition) => {
  const app = await mountApp(RECIPE_MARKDOWN.replace('servings: 2','servings: 2\nnutrition:\n  calories: 111'));
  const other = RECIPE_MARKDOWN.replaceAll('Correction Fixture','Neighbor').replace('servings: 2','servings: 4\nnutrition:\n  calories: 999');
  // Update the second fixture and connect the disposable replacement Vault with identical lines.
  const secondRoot = await mkdtemp(join('/tmp','la1-vault-'));
  roots.push(secondRoot);
  const secondPath = join(secondRoot,'Recipes','Dinner','Correction Fixture.md');
  await mkdir(dirname(secondPath),{recursive:true});
  await writeFile(secondPath,other);
  const neighborPath = join(dirname(app.recipePath),'Neighbor.md');
  // This boundary must be tested with the correct saved identity in each recipe.
  // The App already loaded the first root, so mutate the fixture before loading its refresh.
  await writeFile(neighborPath,other);
  cycle(tool('get_nutrition_review',{include_ingredients:false}));
  await send('What is the saved energy in the current recipe?');
  await waitFor(()=>expect(observations.some(o=>o.tool==='get_nutrition_review')),limit);
  const initial=observations.find(o=>o.tool==='get_nutrition_review')?.data;
  expect(initial?.canonical_totals?.entire_recipe?.calories).toBe(222);
  expect(initial?.saved_nutrition?.servings.current_recipe).toBe(2);
  await screen.findByText('Fixture finished.',{},limit);
  observations.length=0;
  const began = deferred<void>();
  const release = deferred<void>();
  script = async () => { began.resolve(); await release.promise; return tool('get_nutrition_review',{include_ingredients:false}); };
  await send('What is the saved nutritional profile for this recipe?');
  await began.promise;
  if (transition === 'recipe') {
    fireEvent.click(screen.getByRole('button',{name:'Back to Vault'}));
    fireEvent.click(await screen.findByRole('button',{name:'Neighbor'},limit));
  } else {
    (window as any).showDirectoryPicker = async () => new DiskDirectoryHandle('Replacement Vault', secondRoot);
    fireEvent.click(screen.getByRole('button',{name:'Vault settings and connection'}));
    fireEvent.click(await screen.findByRole('tab',{name:'Live Directory Sync'},limit));
    fireEvent.click(await screen.findByRole('button',{name:'Choose Local Obsidian Vault Folder'},limit));
    await screen.findByText(/Connected live to vault "Replacement Vault"/,{},limit);
    fireEvent.click(screen.getByRole('button',{name:'Close Vault settings'}));
    fireEvent.click(await screen.findByRole('button',{name:'Neighbor'},limit));
  }
  await act(async()=>{release.resolve();});
  const afterOld = observations.filter(o=>o.tool==='get_nutrition_review');
  console.log('HELD_RESULT',transition,JSON.stringify(afterOld.map(o=>({title:o.data?.title,state:o.data?.nutrition_state,totals:o.data?.canonical_totals}))));
  expect(afterOld).toEqual([]);
  cycle(tool('get_nutrition_review',{include_ingredients:false}));
  await send('What is the saved energy for Neighbor?');
  await waitFor(()=>expect(observations.some(o=>o.tool==='get_nutrition_review')),limit);
  const own = observations.find(o=>o.tool==='get_nutrition_review')?.data;
  console.log('ISOLATED_RESULT',transition,JSON.stringify({status:own?.nutrition_state,energy:own?.canonical_totals?.entire_recipe?.calories,servings:own?.saved_nutrition?.servings}));
  expect(own?.canonical_totals?.entire_recipe?.calories).toBe(3996);
  expect(own?.saved_nutrition?.servings.current_recipe).toBe(4);
  expect(own?.saved_nutrition?.line_refs).toEqual(initial?.saved_nutrition?.line_refs);
  expect(await readFile(secondPath,'utf8')).toBe(other);
  expect(await readFile(neighborPath,'utf8')).toBe(other);
  expect(await readFile(app.recipePath,'utf8')).toContain('111');
},60000);

it('mounted Wings: completes all twelve authored lines, accepts four AI contributions, auto-applies and saves under standing authority, reopens, and refuses persistence after do-not-save or revocation', async () => {
  const app = await mountApp(WINGS_MARKDOWN, { session: WINGS_SESSION, title: 'Mango Habanero Wings' });
  await prepare(app, true);
  const adaptation = adaptRecipe(app.recipe);
  if (!adaptation.ok) throw new Error('wings adaptation failed');
  const adapted = adaptation.recipe.adapted;
  expect(adapted).toHaveLength(12);
  const refs = adapted.map((entry) => entry.line_ref);
  const wingsLine = refs[0]!;
  const rationale = 'Bone, tips and joints are discarded; edible meat and skin are about 60% of purchased wing mass.';
  const selection = (
    lineRef: string,
    fdcId: number,
    extra: Record<string, unknown> = {},
  ) => tool('select_usda_nutrition_source', { line_ref: lineRef, fdc_id: fdcId, ...extra });

  // Turn 1: run the analysis, discover the authenticated wing record, reject a
  // non-catalog selection, then select the real record with a disclosed yield.
  cycle(
    tool('run_nutrition_analysis'),
    tool('search_usda_foods', { query: '7201' }),
    selection(wingsLine, 999999),
    // The same authenticated record WITHOUT the required yield must be refused:
    // the purchased wing mass cannot become edible meat-and-skin nutrition.
    selection(wingsLine, 7201),
    selection(wingsLine, 7201, {
      edible_yield_percent: 60,
      edible_yield_rationale: rationale,
    }),
  );
  await send('Analyze the nutrition for the wings recipe, find the authenticated wing record, and select it with a disclosed edible yield.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'run_nutrition_analysis' && entry.ok)).toBe(true),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok)).toBe(true),
    { timeout: 30000 },
  );
  const discovery = observations.find((entry) => entry.tool === 'search_usda_foods');
  expect(discovery?.ok).toBe(true);
  expect(discovery?.data?.['results']?.some((entry: any) => entry.fdc_id === 7201)).toBe(true);
  const failedWingSelections = observations.filter((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok === false);
  expect(failedWingSelections[0]?.code).toBe('invalid_selection');
  expect(failedWingSelections[1]?.code).toBe('edible_basis_required');
  expect(failedWingSelections[1]?.message).toContain('edible fraction');
  expect(failedWingSelections[1]?.message).toContain('edible yield');
  const wingSelection = observations.find((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok === true);
  expect(wingSelection?.data?.['description']).toBe('Chicken, broilers or fryers, wing, meat and skin, raw');
  expect(wingSelection?.data?.['resolved_grams']).toBeCloseTo(907.18474 * 0.6, 6);
  expect(wingSelection?.data?.['edible_yield']).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate' });
  expect(wingSelection?.data?.['edible_yield']?.purchased_grams).toBeCloseTo(907.18474, 6);
  expect(wingSelection?.data?.['edible_yield']?.edible_grams).toBeCloseTo(907.18474 * 0.6, 6);

  // Turn 2: select the authenticated source portions for the first four
  // non-wing lines that are not AI-estimated.
  cycle(
    selection(refs[2]!, 7100, { portion_index: 0 }),
    selection(refs[3]!, 7101, { portion_index: 0 }),
    selection(refs[4]!, 7102, { portion_index: 0 }),
    selection(refs[7]!, 7103, { portion_index: 0 }),
  );
  await send('Update the nutrition review: select the authenticated sources for salt, garlic powder, mango, and honey.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok)).toHaveLength(5),
    { timeout: 30000 },
  );

  // Turn 3: select the remaining source-backed lines, then read the live review.
  cycle(
    selection(refs[9]!, 7106, { portion_index: 0 }),
    selection(refs[10]!, 7104, { portion_index: 0 }),
    selection(refs[11]!, 7105, { portion_index: 0 }),
    tool('get_nutrition_review', { include_ingredients: true }),
  );
  await send('Update the nutrition review: select the water, butter, and cilantro sources, then show it.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok)).toHaveLength(8),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'get_nutrition_review')).toBe(true),
    { timeout: 30000 },
  );
  const reviewed = observations.find((entry) => entry.tool === 'get_nutrition_review')?.data;
  expect(reviewed?.total_ingredient_lines).toBe(12);
  expect(reviewed?.resolved).toBe(12);
  expect(reviewed?.source_backed).toBe(8);
  expect(reviewed?.ai_estimated).toBe(4);
  expect(reviewed?.partial_known).toBe(1);
  expect(reviewed?.unresolved_count).toBe(0);
  expect(reviewed?.counts_reconcile).toBe(true);
  expect(reviewed?.working_review?.coverage).toMatchObject({
    total: 12,
    resolved: 12,
    source_backed: 8,
    ai_estimated: 4,
    unresolved: 0,
    partial_known: 1,
    reconciled: true,
  });
  const reviewedWings = reviewed?.ingredients?.find((entry: any) => entry.line_ref === wingsLine);
  expect(reviewedWings?.mass_source).toBe('edible_yield');
  expect(reviewedWings?.resolved_grams).toBeCloseTo(907.18474 * 0.6, 6);
  const aiLines = new Set(
    (reviewed?.ingredients ?? [])
      .filter((entry: any) => String(entry.status).startsWith('ai_estimated'))
      .map((entry: any) => entry.line_ref),
  );
  expect(aiLines).toEqual(new Set([refs[1]!, refs[5]!, refs[6]!, refs[8]!]));
  const reviewedTotals = reviewed?.working_review?.totals?.entire_recipe;
  expect(typeof reviewedTotals?.calories).toBe('number');

  // Turn 4: standing authority completes the remaining bounded work and applies
  // and saves automatically. The four provider-shaped contributions were
  // accepted by the mounted review, not supplied by the test as ideal rows.
  const historyBefore = (settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0;
  cycle();
  await send('Complete the nutrition for this recipe.');
  await waitFor(
    () => expect(document.body.textContent).toContain('Standing nutrition authority applied the reviewed result'),
    { timeout: 60000 },
  );
  await waitFor(
    async () => expect(await readFile(app.recipePath, 'utf8')).toContain('codex_nutrition:'),
    { timeout: 60000 },
  );
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), { timeout: 60000 });

  const markdown = await readFile(app.recipePath, 'utf8');
  const readback = parseObsidianRecipeMarkdown(markdown, app.recipe.fileName, app.recipe.filePath) as ObsidianRecipe;
  const block = readback.codexNutrition as {
    schema?: number;
    status?: string;
    sources?: readonly string[];
    ingredients?: ReadonlyArray<Record<string, any>>;
    ai_contributions?: ReadonlyArray<Record<string, any>>;
    unresolved?: ReadonlyArray<Record<string, any>>;
  } | undefined;
  expect(block?.schema).toBe(7);
  expect(block?.sources).toEqual(expect.arrayContaining(['usda_fdc', 'ai_estimate']));
  expect(block?.ingredients).toHaveLength(8);
  expect(block?.unresolved).toHaveLength(0);
  expect(block?.ai_contributions).toHaveLength(4);
  expect(new Set(block?.ai_contributions?.map((entry) => entry['line_ref']))).toEqual(
    new Set([refs[1]!, refs[5]!, refs[6]!, refs[8]!]),
  );
  expect(new Set([
    ...(block?.ingredients ?? []).map((entry) => entry['line_ref']),
    ...(block?.ai_contributions ?? []).map((entry) => entry['line_ref']),
  ])).toEqual(new Set(refs));
  expect(block?.ai_contributions?.every((entry) => entry['classification'] === 'ai_estimate')).toBe(true);
  const habaneroContribution = block?.ai_contributions?.find((entry) => entry['line_ref'] === refs[5]!);
  expect(habaneroContribution?.['unknown_nutrients']).toContain('vitamin_c');
  const persisted = block?.ingredients?.find((entry) => entry['line_ref'] === wingsLine);
  expect(persisted?.['edible_yield']).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate', rationale });
  expect(persisted?.['conversion_basis']).toBe('direct_mass');
  expect(persisted?.['amount']?.value).toBeCloseTo(907.18474 * 0.6, 6);
  expect(persisted?.['source_food_id']).toBe('7201');
  expect(persisted?.['source_release']).toBe(WINGS_SESSION.metadata().bundle_release);
  expect((settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length).toBe(historyBefore + 1);
  await record(app, 'wings-auto-saved');

  // The saved block independently reconstructs the same edible yield, AI
  // contributions, and provenance through the production hydration owner.
  const { hydrateWorkingReview } = await import('../../src/core/nutritionV2/phase4');
  const { buildReviewRows } = await import('../../src/core/nutritionV2/phase4/rows');
  const hydrated = hydrateWorkingReview({
    session: WINGS_SESSION,
    recipeKey: adaptation.recipe.recipe_key,
    baseServings: adaptation.recipe.base_servings,
    adapted,
    rows: buildReviewRows(WINGS_SESSION, adapted),
    savedBlock: readback.codexNutrition as never,
  });
  expect(hydrated?.edibleYields[wingsLine]?.yield_percent).toBe(60);
  expect(hydrated?.edibleYields[wingsLine]?.rationale).toBe(rationale);
  expect(hydrated?.edibleYields[wingsLine]?.edible_grams).toBeCloseTo(907.18474 * 0.6, 6);
  expect(hydrated?.aiNutrition?.contributions).toHaveLength(4);
  expect(new Set(hydrated?.aiNutrition?.contributions.map((entry) => entry.line_ref))).toEqual(
    new Set([refs[1]!, refs[5]!, refs[6]!, refs[8]!]),
  );

  // Mounted reopen: the real App reloads the canonical Markdown and reports the
  // same saved totals and provenance.
  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(screen.getByRole('button', { name: 'Back to Vault' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Mango Habanero Wings' }, limit));
  const reviewsBeforeReopen = observations.filter((entry) => entry.tool === 'get_nutrition_review').length;
  cycle(tool('get_current_recipe'), tool('get_nutrition_review', { include_ingredients: true }));
  await send('Show the saved nutrition for the wings.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'get_nutrition_review')).toHaveLength(reviewsBeforeReopen + 1),
    { timeout: 30000 },
  );
  const reopened = observations.filter((entry) => entry.tool === 'get_nutrition_review').at(-1)?.data;
  const current = observations.filter((entry) => entry.tool === 'get_current_recipe').at(-1)?.data;
  expect(reopened?.saved_nutrition?.state).toBe('saved');
  expect(reopened?.saved_nutrition?.current).toBe(true);
  expect(reopened?.saved_nutrition?.coverage).toMatchObject({ total: 12, resolved: 12, source_backed: 8, ai_estimated: 4 });
  expect(reopened?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(reviewedTotals?.calories);
  expect(current?.nutrition?.state).toBe('saved');
  expect(current?.nutrition?.current).toBe(true);
  expect(current?.working_nutrition_state).toBeNull();
  await record(app, 'wings-reopened');

  // Explicit do-not-save after a new working change: the review may recalculate,
  // but no canonical write or restore-history entry occurs.
  await prepare(app, true);
  const appliesBeforeDoNotSave = observations.filter((entry) => entry.tool === 'apply_nutrition_review' && entry.ok).length;
  cycle(
    selection(wingsLine, 7201, {
      edible_yield_percent: 55,
      edible_yield_rationale: 'A drier roast discards more seam fat and connective tissue; about 55% remains edible.',
    }),
    tool('apply_nutrition_review'),
  );
  await send('Update the nutrition review: change the wing edible yield to 55 percent for this working review.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'apply_nutrition_review' && entry.ok).length).toBeGreaterThan(appliesBeforeDoNotSave),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('Advanced Nutrition applied'),
    { timeout: 30000 },
  );
  const beforeDoNotSave = await readFile(app.recipePath, 'utf8');
  const historyBeforeDoNotSave = (settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0;
  cycle();
  await send('Complete the nutrition, but do not save.');
  await waitFor(
    () => expect(document.body.textContent).toMatch(/Nothing was applied or saved|No ingredient edits or saves were made/),
    { timeout: 60000 },
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(await readFile(app.recipePath, 'utf8')).toBe(beforeDoNotSave);
  expect((settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length).toBe(historyBeforeDoNotSave);
  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);

  // Authority revocation: the same completion request can no longer persist.
  await prepare(app, false);
  const appliesBeforeRevoked = observations.filter((entry) => entry.tool === 'apply_nutrition_review' && entry.ok).length;
  cycle(
    selection(wingsLine, 7201, {
      edible_yield_percent: 55,
      edible_yield_rationale: 'A drier roast discards more seam fat and connective tissue; about 55% remains edible.',
    }),
    tool('apply_nutrition_review'),
  );
  await send('Update the nutrition review: change the wing edible yield to 55 percent for this working review.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'apply_nutrition_review' && entry.ok).length).toBeGreaterThan(appliesBeforeRevoked),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect((app.current().workingRecipe?.changes ?? []).join(' ')).toContain('Advanced Nutrition applied'),
    { timeout: 30000 },
  );
  const beforeRevoked = await readFile(app.recipePath, 'utf8');
  const historyBeforeRevoked = (settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0;
  cycle();
  await send('Complete the nutrition for this recipe.');
  await waitFor(
    () => expect(document.body.textContent).toMatch(/Nothing was applied or saved|remain in the UNSAVED Advanced Nutrition review|No ingredient edits or saves were made/),
    { timeout: 60000 },
  );
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(await readFile(app.recipePath, 'utf8')).toBe(beforeRevoked);
  expect((settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length).toBe(historyBeforeRevoked);
  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
}, 240000);

it('mounted Wings: an omitted edible yield cannot persist the purchased mass as resolved edible nutrition', async () => {
  const app = await mountApp(WINGS_MARKDOWN, { session: WINGS_SESSION, title: 'Mango Habanero Wings' });
  await prepare(app, true);
  const adaptation = adaptRecipe(app.recipe);
  if (!adaptation.ok) throw new Error('wings adaptation failed');
  const adapted = adaptation.recipe.adapted;
  const refs = adapted.map((entry) => entry.line_ref);
  const wingsLine = refs[0]!;
  const selection = (
    lineRef: string,
    fdcId: number,
    extra: Record<string, unknown> = {},
  ) => tool('select_usda_nutrition_source', { line_ref: lineRef, fdc_id: fdcId, ...extra });

  // The exact omission probe: the authenticated edible meat-and-skin record is
  // selected without the required yield. The shared calculator boundary must
  // refuse to turn the purchased wing mass into edible nutrition.
  cycle(
    tool('run_nutrition_analysis'),
    selection(wingsLine, 7201),
  );
  await send('Analyze the nutrition for the wings recipe and select the authenticated wing source without a yield assumption.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'run_nutrition_analysis' && entry.ok)).toBe(true),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok === false)).toBe(true),
    { timeout: 30000 },
  );
  const omitted = observations.find((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok === false);
  expect(omitted?.code).toBe('edible_basis_required');
  expect(omitted?.message).toContain('edible fraction');
  expect(omitted?.message).toContain('edible yield');

  // Resolve the other seven source-backed lines and read the review. The wing
  // remains honestly unresolved; it must not appear as a 907.18474 g edible line.
  cycle(
    selection(refs[2]!, 7100, { portion_index: 0 }),
    selection(refs[3]!, 7101, { portion_index: 0 }),
    selection(refs[4]!, 7102, { portion_index: 0 }),
    selection(refs[7]!, 7103, { portion_index: 0 }),
  );
  await send('Update the nutrition review: select the authenticated sources for salt, garlic powder, mango, and honey.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok)).toHaveLength(4),
    { timeout: 30000 },
  );
  cycle(
    selection(refs[9]!, 7106, { portion_index: 0 }),
    selection(refs[10]!, 7104, { portion_index: 0 }),
    selection(refs[11]!, 7105, { portion_index: 0 }),
    tool('get_nutrition_review', { include_ingredients: true }),
  );
  await send('Update the nutrition review: select the water, butter, and cilantro sources, then show it.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'select_usda_nutrition_source' && entry.ok)).toHaveLength(7),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'get_nutrition_review')).toBe(true),
    { timeout: 30000 },
  );
  const reviewed = observations.find((entry) => entry.tool === 'get_nutrition_review')?.data;
  expect(reviewed?.total_ingredient_lines).toBe(12);
  expect(reviewed?.unresolved_count).toBeGreaterThanOrEqual(1);
  const reviewedWings = reviewed?.ingredients?.find((entry: any) => entry.line_ref === wingsLine);
  expect(reviewedWings?.resolved_grams).toBeNull();
  expect(reviewedWings?.mass_source).not.toBe('edible_yield');
  expect(reviewedWings?.mass_basis_issue).toBeNull();

  // Standing authority may complete the honest partial review, but it cannot
  // persist the omitted full purchased mass as a resolved edible contribution.
  cycle();
  await send('Complete the nutrition for this recipe.');
  await waitFor(
    () => expect(document.body.textContent).toMatch(
      /Standing nutrition authority applied|still need|Nothing was applied or saved|No ingredient edits or saves were made/,
    ),
    { timeout: 60000 },
  );
  expect(document.body.textContent).toContain('edible yield');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  const markdown = await readFile(app.recipePath, 'utf8');
  const readback = parseObsidianRecipeMarkdown(markdown, app.recipe.fileName, app.recipe.filePath) as ObsidianRecipe;
  const block = readback.codexNutrition as {
    status?: string;
    ingredients?: ReadonlyArray<Record<string, any>>;
    unresolved?: ReadonlyArray<Record<string, any>>;
  } | undefined;
  if (block !== undefined) {
    const persistedWing = block.ingredients?.find((entry) => entry['line_ref'] === wingsLine);
    expect(persistedWing).toBeUndefined();
    expect(block.unresolved?.some((entry) => entry['line_ref'] === wingsLine)).toBe(true);
    expect(block.status).toBe('partial');
    expect(JSON.stringify(block)).not.toContain('907.18474');
  }
  await record(app, 'wings-omitted-yield');
}, 240000);

// ---------------------------------------------------------------------------
// NSR-01 — Sushi execution integrity, contextual follow-through, restart
// ---------------------------------------------------------------------------

const NSR01_MARKDOWN = `---
title: "NSR-01 Skillet Fixture"
tags:
  - food/recipes
category: Dinner
cuisine: Test fixture
servings: 2
---
# NSR-01 Skillet Fixture
## Ingredients
- [ ] 1 cup raw rice
- [ ] 1 habanero pepper, stemmed, halved, and seeded
- [ ] 2 tbsp fresh lime juice
- [ ] 1 tbsp apple cider vinegar
## Instructions
1. Cook the rice and combine with the lime juice, vinegar, and habanero.
`;

it('NSR-01 mounted source-nutrition: SHISO applies the just-computed complete review, saves canonical Markdown, and reopens after restart', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);

  // Reopen the mounted Advanced Nutrition card and open SHISO from its
  // "Ask Shiso" entry so shiso.source === 'nutrition' (the owner failure context).
  fireEvent.click(await screen.findByRole('button', { name: /^(?:Generate Nutrition|Open (?:Saved|Working) Advanced Report)$/ }, limit));
  try {
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, { timeout: 2000 });
  } catch {
    fireEvent.click(await screen.findByRole('button', { name: 'Edit / Re-analyze Nutrition' }, limit));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, limit);
  }
  await waitFor(() => expect(app.current().canApplyNutritionReview).toBe(true), limit);
  fireEvent.click(await screen.findByTestId('advanced-nutrition-ask-shiso'));
  await screen.findByPlaceholderText('Ask Shiso…', {}, limit);

  cycle(
    tool('complete_nutrition'),
    tool('apply_nutrition_review'),
    tool('save_working_recipe'),
    tool('get_nutrition_review', { include_ingredients: true }),
    final,
  );
  await send('Analyze the nutrition for this recipe.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'complete_nutrition' && entry.ok)).toBe(true),
    { timeout: 30000 },
  );
  const complete = observations.find((entry) => entry.tool === 'complete_nutrition');
  expect(complete?.data).toMatchObject({ total_lines: 4, accounted: 4, remaining: 0 });
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'apply_nutrition_review' && entry.ok)).toBe(true),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'save_working_recipe' && entry.ok && entry.data?.saved === true)).toBe(true),
    { timeout: 30000 },
  );
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), { timeout: 30000 });
  await waitFor(async () => expect(await readFile(app.recipePath, 'utf8')).toContain('codex_nutrition:'), { timeout: 30000 });

  const markdown = await readFile(app.recipePath, 'utf8');
  const readback = parseObsidianRecipeMarkdown(markdown, app.recipe.fileName, app.recipe.filePath) as ObsidianRecipe;
  const block = readback.codexNutrition as {
    schema?: number;
    status?: string;
    sources?: readonly string[];
    ingredients?: ReadonlyArray<Record<string, any>>;
    ai_contributions?: ReadonlyArray<Record<string, any>>;
    unresolved?: ReadonlyArray<Record<string, any>>;
  } | undefined;
  expect(block?.schema).toBeGreaterThanOrEqual(5);
  expect(block?.sources).toEqual(expect.arrayContaining(['usda_fdc', 'ai_estimate']));
  expect(block?.ingredients).toHaveLength(1);
  expect(block?.ai_contributions).toHaveLength(3);
  expect(block?.unresolved).toHaveLength(0);
  const persistedRefs = new Set([
    ...(block?.ingredients ?? []).map((entry) => entry['line_ref']),
    ...(block?.ai_contributions ?? []).map((entry) => entry['line_ref']),
  ]);
  expect(persistedRefs.size).toBe(4);
  const savedReview = observations.filter((entry) => entry.tool === 'get_nutrition_review').at(-1)?.data;
  expect(savedReview?.saved_nutrition?.state).toBe('saved');
  expect(savedReview?.saved_nutrition?.coverage).toMatchObject({ total: 4, resolved: 4, source_backed: 1, ai_estimated: 3 });
  const savedTotals = savedReview?.saved_nutrition?.totals?.entire_recipe;
  expect(typeof savedTotals?.calories).toBe('number');
  await record(app, 'nsr01-source-nutrition-saved');

  // Complete application restart: unmount the React tree, discard in-memory
  // conversation/runtime state, mount a new App on the SAME disposable Vault,
  // and read the saved nutrition from the physical Markdown.
  cleanup();
  observations.length = 0;
  resetShisoConversationPersistenceForTests();
  resetShisoConversationIndexForTests();
  const restarted = await mountApp(NSR01_MARKDOWN, {
    existingRootPath: app.rootPath,
    title: 'NSR-01 Skillet Fixture',
  });
  cycle(tool('get_nutrition_review', { include_ingredients: true }));
  await send('Show the saved nutrition for this recipe.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'get_nutrition_review')).toBe(true),
    { timeout: 30000 },
  );
  const reopened = observations.find((entry) => entry.tool === 'get_nutrition_review')?.data;
  expect(reopened?.saved_nutrition?.state).toBe('saved');
  expect(reopened?.saved_nutrition?.current).toBe(true);
  expect(reopened?.saved_nutrition?.coverage).toMatchObject({ total: 4, resolved: 4, source_backed: 1, ai_estimated: 3 });
  expect(reopened?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(savedTotals?.calories);
  expect(parseObsidianRecipeMarkdown(await readFile(restarted.recipePath, 'utf8'), restarted.recipe.fileName, restarted.recipe.filePath).codexNutrition).toBeDefined();
  await record(restarted, 'nsr01-source-nutrition-restarted');
}, 240000);

it('NSR-01-F1 mounted: stale persisted conversation findings and a misleading promise cannot authorize nutrition work', async () => {
  const app = await mountApp(NSR01_MARKDOWN, {
    title: 'NSR-01 Skillet Fixture',
    seedRecipeTranscript: {
      messages: [
        { role: 'user', text: 'resolve ingredient nutrition' },
        {
          role: 'assistant',
          text: 'I completed a bounded source-first pass: 4 of 4 ingredient lines covered. Standing nutrition authority applied the reviewed result and the canonical Vault save confirmed persistence.',
        },
      ],
      findings: [
        { tool: 'complete_nutrition', ok: true, summary: 'Completed a bounded source-first nutrition pass. Nothing was applied or saved.' },
        { tool: 'apply_nutrition_review', ok: true, summary: 'Nutrition was applied to the working recipe.' },
        { tool: 'save_working_recipe', ok: true, summary: 'Saved the recipe with 1 recipe change.' },
      ],
    },
  });
  await prepare(app, true);
  const before = await readFile(app.recipePath, 'utf8');
  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await sendAndAwaitReply('its not fixed', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect(observations.filter((entry) => entry.tool === 'complete_nutrition')).toHaveLength(0);
  expect(observations.filter((entry) => entry.tool === 'apply_nutrition_review')).toHaveLength(0);
}, 180000);

it('NSR-01-F2 mounted: auditor reproduction — valid pending binding, unrelated culinary question, continue_active_task promise performs no nutrition work', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  await screen.findByTestId('shiso-nutrition-resume');
  const before = await readFile(app.recipePath, 'utf8');
  const beforeObservations = observations.length;
  let providerCalls = 0;
  script = () => {
    providerCalls += 1;
    return {
      kind: 'reply',
      text: 'I will check the current nutrition review and address what remains.',
      task_intent: 'continue_active_task',
    };
  };
  await send('What side dish goes well with dinner?');
  await waitFor(() => expect(providerCalls).toBe(1), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
  await screen.findByTestId('shiso-nutrition-resume');
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect(observations.length).toBe(beforeObservations);
  expect(observations.some((entry) => ['investigate_unresolved_ingredients', 'complete_nutrition', 'apply_nutrition_review', 'save_working_recipe'].includes(entry.tool))).toBe(false);
  expect(document.body.textContent ?? '').not.toContain('I will check the current nutrition review');
  expect(document.body.textContent ?? '').toContain('still pending');
  expect(document.body.textContent ?? '').toContain('Nothing was applied or saved.');
  expect(screen.getByTestId('shiso-resume-nutrition')).toBeTruthy();
}, 180000);

const F3_MOUNTED_CLASSIFICATIONS: ReadonlyArray<readonly [string, unknown]> = [
  ['continue_active_task', 'continue_active_task'],
  ['missing', undefined],
  ['null', null],
  ['invalid', 'not_a_task'],
  ['new_task', 'new_task'],
  ['cancel_active_task', 'cancel_active_task'],
];
const F3_MOUNTED_NUTRITION_TOOLS = [
  'run_nutrition_analysis',
  'search_usda_foods',
  'investigate_unresolved_ingredients',
  'select_usda_nutrition_source',
  'correct_nutrition_ingredient',
  'apply_nutrition_corrections',
  'set_cooking_adjustment',
  'complete_nutrition',
  'apply_nutrition_review',
  'save_working_recipe',
] as const;

for (const withPendingBinding of [true, false]) {
  it.each(F3_MOUNTED_CLASSIFICATIONS)(
    `NSR-01-F3 mounted: unrelated request cannot execute nutrition tools (classification %s, ${withPendingBinding ? 'pending binding' : 'no binding'})`,
    async (label, taskIntent) => {
      const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
      await prepare(app, true);
      if (withPendingBinding) {
        await establishLiveNutritionTask();
        await screen.findByTestId('shiso-nutrition-resume');
      }
      const before = await readFile(app.recipePath, 'utf8');
      const beforeObservations = observations.length;
      for (const toolName of F3_MOUNTED_NUTRITION_TOOLS) {
        let providerCalls = 0;
        const observationsBeforeTool = observations.length;
        script = (inbound: any) => {
          providerCalls += 1;
          if (inbound?.observation !== undefined) {
            return { kind: 'reply', text: 'The denied nutrition action was not run.' };
          }
          return {
            ...tool(toolName),
            ...(taskIntent !== undefined ? { task_intent: taskIntent } : {}),
          };
        };
        await send('What side dish goes well with dinner?');
        const clearsBinding = label === 'new_task' || label === 'cancel_active_task';
        const expectedCalls = label === 'cancel_active_task'
          ? 1
          : withPendingBinding && !clearsBinding
            ? 1
            : 2;
        await waitFor(() => expect(providerCalls, `${label}/${toolName}`).toBe(expectedCalls), limit);
        await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
        expect(await readFile(app.recipePath, 'utf8'), `${label}/${toolName}`).toBe(before);
        expect(app.current().workingRecipe, `${label}/${toolName}`).toBeNull();
        if (expectedCalls === 2) {
          expect(observations.length, `${label}/${toolName}`).toBe(observationsBeforeTool + 1);
          const denied = observations.at(-1);
          expect(denied?.tool, `${label}/${toolName}`).toBe(toolName);
          expect(denied?.ok, `${label}/${toolName}`).toBe(false);
          expect(denied?.code, `${label}/${toolName}`).toBe('operation_prohibited');
        } else {
          expect(observations.length, `${label}/${toolName}`).toBe(observationsBeforeTool);
        }
        expect(document.body.textContent ?? '', `${label}/${toolName}`).toMatch(/Nothing was applied or saved|nothing was changed or saved/);
      }
    },
    180000,
  );
}

it('NSR-01-F3 mounted: cancellation wins over an authorized turn tool request and permits no mutation', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  const before = await readFile(app.recipePath, 'utf8');
  const beforeObservations = observations.length;
  let providerCalls = 0;
  script = () => {
    providerCalls += 1;
    return {
      ...tool('complete_nutrition'),
      task_intent: 'cancel_active_task',
    };
  };
  await send('Update the nutrition review to complete and save it.');
  await waitFor(() => expect(providerCalls).toBe(1), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect(observations.length).toBe(beforeObservations);
  expect(document.body.textContent ?? '').toContain('cancelled; nothing was changed or saved');
}, 180000);

it('NSR-01-F3 mounted: an unrecognized conversational request is denied automatically and offers the bounded Start Nutrition Task action', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  const before = await readFile(app.recipePath, 'utf8');
  const beforeObservations = observations.length;
  let providerCalls = 0;
  script = (inbound: any) => {
    providerCalls += 1;
    if (inbound?.observation !== undefined) return { kind: 'reply', text: 'Nutrition work was not authorized for this request.' };
    return tool('complete_nutrition');
  };
  await send('Please take a look at this recipe.');
  await waitFor(() => expect(providerCalls).toBe(2), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect(observations.length).toBe(beforeObservations + 1);
  expect(observations.at(-1)?.tool).toBe('complete_nutrition');
  expect(observations.at(-1)?.ok).toBe(false);
  expect(observations.at(-1)?.code).toBe('operation_prohibited');
  const startButton = await screen.findByTestId('shiso-start-nutrition');
  fireEvent.click(startButton);
  await waitFor(async () => expect(await readFile(app.recipePath, 'utf8')).toContain('codex_nutrition:'), { timeout: 30000 });
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), { timeout: 30000 });
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), { timeout: 30000 });
  expect(providerCalls).toBe(2);
  const readback = parseObsidianRecipeMarkdown(
    await readFile(app.recipePath, 'utf8'),
    app.recipe.fileName,
    app.recipe.filePath,
  ) as ObsidianRecipe;
  const block = readback.codexNutrition as {
    ingredients?: ReadonlyArray<Record<string, any>>;
    ai_contributions?: ReadonlyArray<Record<string, any>>;
    unresolved?: ReadonlyArray<Record<string, any>>;
  } | undefined;
  expect(block?.ingredients).toHaveLength(1);
  expect(block?.ai_contributions).toHaveLength(3);
  expect(block?.unresolved).toHaveLength(0);
  await record(app, 'nsr01-f3-start-action-saved');
}, 180000);

it('NSR-01-F3 mounted: after a previous pending binding is cleared, multi-turn nutrition tool attempts remain denied', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  await screen.findByTestId('shiso-nutrition-resume');
  const beforeFinal = screen.queryAllByText('Fixture finished.').length;
  cycle(tool('get_current_recipe'), final);
  await send('Show me the recipe steps.');
  await waitFor(() => expect(screen.queryAllByText('Fixture finished.').length).toBeGreaterThan(beforeFinal), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
  expect(screen.queryByTestId('shiso-nutrition-resume')).toBeNull();
  const before = await readFile(app.recipePath, 'utf8');
  const beforeObservations = observations.length;
  for (const toolName of ['complete_nutrition', 'apply_nutrition_review', 'save_working_recipe'] as const) {
    let providerCalls = 0;
    const observationsBeforeTool = observations.length;
    script = (inbound: any) => {
      providerCalls += 1;
      if (inbound?.observation !== undefined) return { kind: 'reply', text: 'The cleared task did not authorize this action.' };
      return tool(toolName);
    };
    await send('What side dish goes well with dinner?');
    await waitFor(() => expect(providerCalls, toolName).toBe(2), limit);
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
    expect(await readFile(app.recipePath, 'utf8'), toolName).toBe(before);
    expect(app.current().workingRecipe, toolName).toBeNull();
    expect(observations.length, toolName).toBe(observationsBeforeTool + 1);
    expect(observations.at(-1)?.tool, toolName).toBe(toolName);
    expect(observations.at(-1)?.ok, toolName).toBe(false);
    expect(observations.at(-1)?.code, toolName).toBe('operation_prohibited');
  }
}, 180000);

it('NSR-01-F2 mounted: ambiguous follow-up is not auto-executed; the explicit Resume Nutrition action runs and persists the bounded task', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');
  const beforeObservations = observations.length;
  let providerCalls = 0;
  script = () => {
    providerCalls += 1;
    return {
      kind: 'reply',
      text: 'I will check the current nutrition review and address what remains.',
      task_intent: 'continue_active_task',
    };
  };
  await send('its not fixed');
  await waitFor(() => expect(providerCalls).toBe(1), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);
  const resumeButton = await screen.findByTestId('shiso-resume-nutrition');
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect(observations.length).toBe(beforeObservations);
  expect(document.body.textContent ?? '').toContain('still pending');
  expect(document.body.textContent ?? '').toContain('Nothing was applied or saved.');

  fireEvent.click(resumeButton);
  await waitFor(async () => expect(await readFile(app.recipePath, 'utf8')).toContain('codex_nutrition:'), { timeout: 30000 });
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), { timeout: 30000 });
  await waitFor(
    () => expect(document.body.textContent ?? '').toContain('canonical Vault save confirmed persistence'),
    { timeout: 30000 },
  );
  expect(providerCalls).toBe(1);
  await waitFor(() => expect(screen.queryByTestId('shiso-resume-nutrition')).toBeNull(), { timeout: 5000 });
  const readback = parseObsidianRecipeMarkdown(
    await readFile(app.recipePath, 'utf8'),
    app.recipe.fileName,
    app.recipe.filePath,
  ) as ObsidianRecipe;
  const block = readback.codexNutrition as {
    ingredients?: ReadonlyArray<Record<string, any>>;
    ai_contributions?: ReadonlyArray<Record<string, any>>;
    unresolved?: ReadonlyArray<Record<string, any>>;
  } | undefined;
  expect(block?.ingredients).toHaveLength(1);
  expect(block?.ai_contributions).toHaveLength(3);
  expect(block?.unresolved).toHaveLength(0);
  await record(app, 'nsr01-f2-resumed-continuation-saved');
}, 180000);

it('NSR-01-F2 mounted: an explicit authorized nutrition request executes through the existing validated tool workflow without mandatory Resume confirmation', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const beforeObservations = observations.length;
  cycle(
    tool('complete_nutrition'),
    tool('apply_nutrition_review'),
    tool('save_working_recipe'),
    final,
  );
  await send('Update the nutrition review to complete and save it.');
  await waitFor(async () => expect(await readFile(app.recipePath, 'utf8')).toContain('codex_nutrition:'), { timeout: 30000 });
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), { timeout: 30000 });
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), { timeout: 30000 });
  const turnObservations = observations.slice(beforeObservations);
  expect(turnObservations.some((entry) => entry.tool === 'complete_nutrition' && entry.ok)).toBe(true);
  expect(turnObservations.some((entry) => entry.tool === 'apply_nutrition_review' && entry.ok)).toBe(true);
  expect(turnObservations.some((entry) => entry.tool === 'save_working_recipe' && entry.ok)).toBe(true);
  await waitFor(() => expect(screen.queryByTestId('shiso-resume-nutrition')).toBeNull(), { timeout: 5000 });
  const readback = parseObsidianRecipeMarkdown(
    await readFile(app.recipePath, 'utf8'),
    app.recipe.fileName,
    app.recipe.filePath,
  ) as ObsidianRecipe;
  const block = readback.codexNutrition as {
    ingredients?: ReadonlyArray<Record<string, any>>;
    ai_contributions?: ReadonlyArray<Record<string, any>>;
    unresolved?: ReadonlyArray<Record<string, any>>;
  } | undefined;
  expect(block?.ingredients).toHaveLength(1);
  expect(block?.ai_contributions).toHaveLength(3);
  expect(block?.unresolved).toHaveLength(0);
  await record(app, 'nsr01-f2-explicit-authorized-workflow-saved');
}, 180000);

it('NSR-01-F1 mounted: an unrelated culinary question cannot mutate or save a pending nutrition task', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');
  cycle({
    kind: 'reply',
    text: 'I will check the nutrition review and then suggest a side dish.',
  });
  await sendAndAwaitReply('What side dish goes well with dinner?', 'I will check the nutrition review and then suggest a side dish.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect(document.body.textContent ?? '').not.toContain('canonical Vault save confirmed persistence');
}, 180000);

it('NSR-01-F1 mounted: a provider promise without semantic continuation intent cannot authorize work', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');
  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
  });
  await sendAndAwaitReply('well?', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  const readback = parseObsidianRecipeMarkdown(before, app.recipe.fileName, app.recipe.filePath) as ObsidianRecipe;
  expect(readback.codexNutrition).toBeUndefined();
}, 180000);

async function openAdvancedNutritionDialog(app: MountedApp): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: /^(?:Generate Nutrition|Open (?:Saved|Working) Advanced Report)$/ }, limit));
  try {
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, { timeout: 2000 });
  } catch {
    fireEvent.click(await screen.findByRole('button', { name: 'Edit / Re-analyze Nutrition' }, limit));
    await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, limit);
  }
  await waitFor(() => expect(app.current().canApplyNutritionReview || document.body.textContent?.includes('ingredient line')).toBe(true), limit);
}

it('NSR-01-F1 mounted: a new task supersedes the previous nutrition task and blocks later continuation', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');

  const beforeFinal = screen.queryAllByText('Fixture finished.').length;
  const beforeReads = observations.filter((entry) => entry.tool === 'get_current_recipe').length;
  cycle(tool('get_current_recipe'), final);
  await send('Show me the recipe steps.');
  await waitFor(
    () => expect(observations.filter((entry) => entry.tool === 'get_current_recipe').length).toBe(beforeReads + 1),
    limit,
  );
  await waitFor(() => expect(screen.queryAllByText('Fixture finished.').length).toBeGreaterThan(beforeFinal), limit);
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), limit);

  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await sendAndAwaitReply('well?', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
}, 180000);

it('NSR-01-F1 mounted: explicit cancellation prevents a subsequent nutrition continuation mutation', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');
  cycle({
    kind: 'reply',
    text: 'Cancelled the pending nutrition task.',
    task_intent: 'cancel_active_task',
  });
  await sendAndAwaitReply('Cancel that nutrition task.', 'Cancelled the pending nutrition task.');
  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await sendAndAwaitReply('well?', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
}, 180000);

it('NSR-01-F1 mounted: do-not-save is honored during continuation and never persists to the Vault', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');
  const historyBefore = (settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0;
  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await send('its not fixed, do not save');
  await waitFor(
    () => expect(document.body.textContent ?? '').toMatch(/UNSAVED Advanced Nutrition review|Nothing was applied or saved/),
    { timeout: 30000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect((settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0).toBe(historyBefore);
}, 180000);

it('NSR-01-F2 mounted: revoked standing authorization prevents persistence during explicit resumed continuation', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');
  const historyBefore = (settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0;

  await openAdvancedNutritionDialog(app);
  const toggle = await screen.findByTestId('shiso-nutrition-authority-toggle') as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await send('its not fixed');
  const resumeButton = await screen.findByTestId('shiso-resume-nutrition');
  await waitFor(
    () => expect(document.body.textContent ?? '').toContain('Nothing was applied or saved.'),
    { timeout: 30000 },
  );
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);

  fireEvent.click(resumeButton);
  await waitFor(
    () => expect(document.body.textContent ?? '').toContain('UNSAVED Advanced Nutrition review'),
    { timeout: 30000 },
  );
  await waitFor(
    () => expect(screen.queryByTestId('shiso-progress')).toBeNull(),
    { timeout: 30000 },
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();
  expect((settingsValues.get(SHISO_NUTRITION_HISTORY_SETTING) as readonly unknown[] | undefined)?.length ?? 0).toBe(historyBefore);
}, 180000);

it('NSR-01-F1 mounted: recipe switching invalidates continuation authority for the previous recipe', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const beforeA = await readFile(app.recipePath, 'utf8');
  const neighborPath = join(dirname(app.recipePath), 'Neighbor.md');
  const beforeNeighbor = await readFile(neighborPath, 'utf8');

  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Back to Vault' }, limit));
  fireEvent.click(await screen.findByRole('button', { name: 'Neighbor' }, limit));
  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await sendAndAwaitReply('well?', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(beforeA);
  expect(await readFile(neighborPath, 'utf8')).toBe(beforeNeighbor);
  expect(parseObsidianRecipeMarkdown(beforeA, app.recipe.fileName, app.recipe.filePath).codexNutrition).toBeUndefined();
}, 180000);

it('NSR-01-F1 mounted: newer manual nutrition correction invalidates stale controller continuation', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const before = await readFile(app.recipePath, 'utf8');

  await openAdvancedNutritionDialog(app);
  const editButtons = await screen.findAllByTestId('advanced-nutrition-edit');
  fireEvent.click(editButtons[0]!);
  fireEvent.click(await screen.findByTestId('advanced-nutrition-search-usda'));
  const searchInput = await screen.findByTestId('advanced-nutrition-search-input') as HTMLInputElement;
  fireEvent.change(searchInput, { target: { value: 'Rice, cooked' } });
  fireEvent.click(screen.getByTestId('advanced-nutrition-search-run'));
  fireEvent.click(await screen.findByTestId('advanced-nutrition-use-usda-7005'));
  await waitFor(() => expect(document.body.textContent ?? '').toContain('Rice, cooked, NFS'), limit);
  fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));

  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await sendAndAwaitReply('well?', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(before);
  expect(app.current().workingRecipe).toBeNull();

  await openAdvancedNutritionDialog(app);
  const editButtonsAfter = await screen.findAllByTestId('advanced-nutrition-edit');
  fireEvent.click(editButtonsAfter[0]!);
  await waitFor(() => expect(document.body.textContent ?? '').toContain('Rice, cooked, NFS'), limit);
  fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));
}, 180000);

it('NSR-01-F1 mounted: Vault switching invalidates continuation authority across Vaults', async () => {
  const app = await mountApp(NSR01_MARKDOWN, { title: 'NSR-01 Skillet Fixture' });
  await prepare(app, true);
  await establishLiveNutritionTask();
  const beforeA = await readFile(app.recipePath, 'utf8');

  const secondRoot = await mkdtemp(join('/tmp', 'tkc-nsr01-vault-b-'));
  roots.push(secondRoot);
  const secondRecipePath = join(secondRoot, 'Vault B Skillet.md');
  const secondMarkdown = NSR01_MARKDOWN.replaceAll('NSR-01 Skillet Fixture', 'Vault B Skillet');
  await writeFile(secondRecipePath, secondMarkdown, 'utf8');
  const secondRootHandle = new DiskDirectoryHandle('NSR Vault B', secondRoot);
  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => secondRootHandle;

  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Back to Vault' }, limit));
  fireEvent.click(await screen.findByRole('button', { name: 'Vault Settings' }, limit));
  fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, limit));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, limit));
  await screen.findByText(/Connected live to vault "NSR Vault B"/, {}, limit);
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
  const beforeB = await readFile(secondRecipePath, 'utf8');

  fireEvent.click(await screen.findByRole('button', { name: 'Vault B Skillet' }, limit));
  cycle({
    kind: 'reply',
    text: 'I will check the current nutrition review and address what remains.',
    task_intent: 'continue_active_task',
  });
  await sendAndAwaitReply('well?', 'I will check the current nutrition review and address what remains.');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(await readFile(app.recipePath, 'utf8')).toBe(beforeA);
  expect(await readFile(secondRecipePath, 'utf8')).toBe(beforeB);
  expect(app.current().workingRecipe).toBeNull();
}, 180000);
