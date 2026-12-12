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
  options: { readonly failWrites?: boolean; readonly session?: typeof SESSION; readonly title?: string } = {},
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
  const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-intel-correction-'));
  roots.push(rootPath);
  const name = 'Disposable Correction Vault';
  const recipePath = join(rootPath, 'Recipes', 'Dinner', `${recipeTitle}.md`);
  await mkdir(dirname(recipePath), { recursive: true });
  await writeFile(recipePath, markdown, 'utf8');
  await writeFile(join(dirname(recipePath), 'Neighbor.md'), markdown.replaceAll(recipeTitle, 'Neighbor').replace('servings: 2','servings: 4').replace('calories: 111','calories: 999'), 'utf8');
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
  fireEvent.click(await screen.findByRole('button', { name: 'Generate Nutrition' }, limit));
  await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, limit);
  await waitFor(() => expect(app.current().canApplyNutritionReview).toBe(true), limit);
  const toggle = await screen.findByTestId('shiso-nutrition-authority-toggle') as HTMLInputElement;
  if (standing && !toggle.checked) fireEvent.click(toggle);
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
  expect(initial?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
  await screen.findByText('Fixture finished.', {}, limit);

  cycle(tool('apply_nutrition_review'), tool('get_nutrition_review', { include_ingredients: false }));
  await send('Apply the calculated nutrition to this recipe, then show it. Do not save.');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const applied = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(applied?.active_nutrition?.state).toBe('working_applied');
  expect(applied?.saved_nutrition?.state).toBe('legacy');
  expect(applied?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition remains saved after discarding the draft?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(3), limit);
  const discarded = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(discarded?.saved_nutrition?.state).toBe('legacy');
  expect(discarded?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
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
  expect(committed?.saved_nutrition?.totals?.entire_recipe?.calories).not.toBe(111);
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
  expect(same?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
  expect(same?.active_nutrition?.totals?.entire_recipe?.calories).not.toBe(111);
  expect(same?.working_copy_applied).toBe(true);
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await record(app, 'corrected-applied');
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(2), limit);

  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition remains saved for this recipe?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(2), limit);
  const later = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(later?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
  expect(later?.active_nutrition?.state).toBe('working_applied');
  expect(await readFile(app.recipePath, 'utf8')).toBe(savedA);
  await waitFor(() => expect(screen.getAllByText('Fixture finished.')).toHaveLength(3), limit);

  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  cycle(tool('get_nutrition_review', { include_ingredients: false }));
  await send('What nutrition remains saved after discarding the corrected draft?');
  await waitFor(() => expect(observations.filter((o) => o.tool === 'get_nutrition_review')).toHaveLength(3), limit);
  const discarded = observations.filter((o) => o.tool === 'get_nutrition_review').at(-1)?.data;
  expect(discarded?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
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
  expect(current?.nutrition?.entire_recipe?.calories).toBe(111);
  expect(current?.working_nutrition_state).toBe('working_unsaved');
  expect(calculated?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
  expect(calculated?.working_review?.state).toBe('working_unsaved');
  expect(calculated?.working_review?.totals?.entire_recipe?.calories).not.toBe(111);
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
  expect(after?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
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
  expect(committed?.saved_nutrition?.totals?.entire_recipe?.calories).not.toBe(111);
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
  expect(current?.nutrition?.entire_recipe?.calories).toBe(111);
  expect(current?.working_nutrition_state).toBeNull();
  expect(after?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
  expect(after?.review_current).toBe(false);
  expect(after?.review_stale).toBe(true);
  expect(after?.working_review).toBeNull();
  expect(after?.active_nutrition?.state).toBe('saved_stale');
  expect(after?.active_nutrition?.current).toBe(false);
  expect(after?.active_nutrition?.totals?.entire_recipe?.calories).toBe(111);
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
  expect(after?.saved_nutrition?.totals?.entire_recipe?.calories).toBe(111);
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
  expect(initial?.canonical_totals?.entire_recipe?.calories).toBe(111);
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
  expect(own?.canonical_totals?.entire_recipe?.calories).toBe(999);
  expect(own?.saved_nutrition?.servings.current_recipe).toBe(4);
  expect(own?.saved_nutrition?.line_refs).toEqual(initial?.saved_nutrition?.line_refs);
  expect(await readFile(secondPath,'utf8')).toBe(other);
  expect(await readFile(neighborPath,'utf8')).toBe(other);
  expect(await readFile(app.recipePath,'utf8')).toContain('111');
},60000);

it('mounted Wings: selects the raw wing record with a disclosed edible yield, applies and saves it', async () => {
  const app = await mountApp(WINGS_MARKDOWN, { session: WINGS_SESSION, title: 'Mango Habanero Wings' });
  const adaptation = adaptRecipe(app.recipe);
  if (!adaptation.ok) throw new Error('wings adaptation failed');
  const wingsLine = adaptation.recipe.adapted[0]!.line_ref;
  const rationale = 'Bone, tips and joints are discarded; edible meat and skin are about 60% of purchased wing mass.';
  cycle(
    tool('run_nutrition_analysis'),
    tool('select_usda_nutrition_source', {
      line_ref: wingsLine,
      fdc_id: 7201,
      edible_yield_percent: 60,
      edible_yield_rationale: rationale,
    }),
    tool('apply_nutrition_review'),
  );
  await send('Complete the wings nutrition, treat 60% of the purchased wing weight as edible, and apply it.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'apply_nutrition_review' && entry.ok)).toBe(true),
    { timeout: 30000 },
  );
  // Explicit don't-save protection: a Save requested while the owner said not
  // to save is refused and the Vault file stays at its prior bytes.
  const beforeSave = await readFile(app.recipePath, 'utf8');
  cycle(tool('save_working_recipe'));
  await send('Do not save yet.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'save_working_recipe' && entry.ok === false)).toBe(true),
    { timeout: 30000 },
  );
  expect(await readFile(app.recipePath, 'utf8')).toBe(beforeSave);

  cycle(tool('save_working_recipe'));
  await send('Save my changes.');
  await waitFor(
    () => expect(observations.some((entry) => entry.tool === 'save_working_recipe' && entry.data?.['saved'] === true)).toBe(true),
    { timeout: 30000 },
  );
  const selection = observations.find((entry) => entry.tool === 'select_usda_nutrition_source');
  expect(selection?.ok).toBe(true);
  expect(selection?.data?.['edible_yield']).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate' });
  expect(selection?.data?.['edible_yield']?.purchased_grams).toBeCloseTo(907.18474, 3);
  expect(selection?.data?.['edible_yield']?.edible_grams).toBeCloseTo(907.18474 * 0.6, 3);

  const markdown = await readFile(app.recipePath, 'utf8');
  const readback = parseObsidianRecipeMarkdown(markdown, app.recipe.fileName, app.recipe.filePath) as ObsidianRecipe;
  const block = readback.codexNutrition as { schema?: number; ingredients?: ReadonlyArray<Record<string, any>> } | undefined;
  expect(block?.schema).toBe(7);
  const persisted = block?.ingredients?.find((entry) => entry['line_ref'] === wingsLine);
  expect(persisted?.['edible_yield']).toMatchObject({ yield_percent: 60, basis: 'shiso_estimate', rationale });
  expect(persisted?.['conversion_basis']).toBe('direct_mass');
  expect(persisted?.['amount']?.value).toBeCloseTo(907.18474 * 0.6, 3);

  const { hydrateWorkingReview } = await import('../../src/core/nutritionV2/phase4');
  const { buildReviewRows } = await import('../../src/core/nutritionV2/phase4/rows');
  const hydrated = hydrateWorkingReview({
    session: WINGS_SESSION,
    recipeKey: adaptation.recipe.recipe_key,
    baseServings: adaptation.recipe.base_servings,
    adapted: adaptation.recipe.adapted,
    rows: buildReviewRows(WINGS_SESSION, adaptation.recipe.adapted),
    savedBlock: readback.codexNutrition as never,
  });
  expect(hydrated?.edibleYields[wingsLine]?.yield_percent).toBe(60);
  expect(hydrated?.edibleYields[wingsLine]?.rationale).toBe(rationale);
}, 120000);
