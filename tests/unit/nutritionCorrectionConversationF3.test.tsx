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

const observations: any[] = [];
let script: ((body: any) => Promise<any> | any) | null = null;
function scriptedNetwork(): NetworkAdapter {
  const request = async (path: string, body?: unknown) => {
    if (path === '/api/shiso/turn') {
      const inbound = body as any;
      if (inbound?.observation) observations.push(inbound.observation);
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
      return response({ providers: [{ id: 'gemini', configured: true, available: true, enabled: true, capabilities: { structuredOutput: true } }] });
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
  { fdcId: 7001, dataType: 'foundation', description: 'Butter, unsalted' },
  { fdcId: 7002, dataType: 'sr_legacy', description: 'Salt, table' },
  { fdcId: 7004, dataType: 'sr_legacy', description: 'Rice, white, long-grain, regular, raw, enriched',
    portions: [{amount: 1, measure: 'cup', gram_weight: 195, sequence: 1}] },
  { fdcId: 7005, dataType: 'sr_legacy', description: 'Rice, cooked, NFS',
    portions: [{amount: 1, measure: 'cup', gram_weight: 158, sequence: 1}] },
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

async function mountApp(markdown = RECIPE_MARKDOWN): Promise<MountedApp> {
  window.localStorage.clear();
  settingsValues.clear();
  await hydrateAiSelections(settings);
  const rootPath = await mkdtemp(join('/tmp', 'tkc-nut-intel-correction-'));
  roots.push(rootPath);
  const name = 'Disposable Correction Vault';
  const recipePath = join(rootPath, 'Recipes', 'Dinner', 'Correction Fixture.md');
  await mkdir(dirname(recipePath), { recursive: true });
  await writeFile(recipePath, markdown, 'utf8');
  await writeFile(join(dirname(recipePath), 'Neighbor.md'), markdown.replaceAll('Correction Fixture', 'Neighbor'), 'utf8');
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
  const evidenceDir = process.env.TKC_NUT_INTEL_F4_EVIDENCE ?? '/tmp/tkc-nut-intel-f4-evidence';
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
it('can apply an authorized conversational correction after the App publishes the corrected revision, then save through Chat',async () => {
  const app = await mountApp();
  await prepare(app);
  await stageAndSettle(app,'Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.','explicit-after-stage');
  const written = await repairAndSave(app,'explicit-after-save');
  expect(written?.ingredients[0].original).toBe('1 cup cooked rice');
  expect(JSON.stringify(written?.codexNutrition)).toContain('7005');
  expect(written?.instructions).toEqual(app.recipe.instructions);
  expect(written?.ingredients.slice(1)).toEqual(app.recipe.ingredients.slice(1));
  fireEvent.click(screen.getByRole('button',{name:'Close Shiso'}));
  fireEvent.click(await screen.findByTestId('shiso-nutrition-restore',{},limit));
  await waitFor(async()=>expect((await nutritionOnDisk(app))?.ingredients[0].original).toBe('1 cup raw rice'),limit)
    .finally(()=>record(app,'explicit-after-restore'));
  expect((await nutritionOnDisk(app))?.codexNutrition).toBeUndefined();
},120000);

it('preserves authored recipe intent when normal asynchronous tool replies follow a nutrition-only request',async()=>{
  const app=await mountApp();
  await prepare(app);
  let step=0;
  script=async()=>{
    if(step++===0) return correction(app);
    if(step===2){
      await new Promise(resolve=>setTimeout(resolve,180));
      return tool('apply_nutrition_review');
    }
    if(step===3) return tool('save_working_recipe');
    return final;
  };
  await send('Calculate the nutrition for this recipe as written and leave every ingredient unchanged.');
  await waitFor(()=>expect(observations.some(x=>x.tool==='save_working_recipe')),limit)
    .finally(()=>record(app,'nutrition-only-late-replies'));
  expect((await nutritionOnDisk(app))?.ingredients[0].original).toBe('1 cup raw rice');
  expect(observations.find(x=>x.tool==='correct_nutrition_ingredient')).toMatchObject({ok:false});
},120000);

it('stops Restore when the corrected line has been separately edited and saved',async()=>{
  const app=await mountApp();
  await prepare(app);
  await stageAndSettle(app,'Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.','restore-conflict-stage');
  const saved=await repairAndSave(app,'restore-conflict-save');
  expect(saved?.ingredients[0].original).toBe('1 cup cooked rice');
  fireEvent.click(screen.getByRole('button',{name:'Close Shiso'}));
  const correctedAdapted=adaptRecipe(saved!);
  if(!correctedAdapted.ok) throw new Error('Fixture adaptation after save failed');
  await act(async()=>{
    expect(await app.current().applyIngredientEdits([{line_ref:correctedAdapted.recipe.adapted[0].line_ref,new_amount:2}])).toMatchObject({ok:true});
    expect(await app.current().saveWorkingRecipe({via:'ui'})).toMatchObject({ok:true,saved:true});
  });
  const newer=await readFile(app.recipePath,'utf8');
  fireEvent.click(await screen.findByTestId('shiso-nutrition-restore',{},limit));
  await screen.findByText(/corrected ingredient changed after this history entry/i,{},limit);
  expect(await readFile(app.recipePath,'utf8')).toBe(newer);
  await record(app,'restore-conflict-final');
},120000);

it('keeps a pending correction after a refused unrelated edit and blocks Save',async()=>{
  const app=await mountApp();
  await prepare(app);
  await stageAndSettle(app,'Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.','f3-refused-stage');
  const rejected=await app.current().applyIngredientEdits([{line_ref:'missing-fixture-line',new_amount:60}]);
  expect(rejected).toMatchObject({ applied: [], refused: [expect.anything()] });
  expect(app.current().workingRecipe?.changes?.join(' ')).toContain('1 cup raw rice → 1 cup cooked rice');
  cycle(tool('save_working_recipe'));
  await send('Save my changes.');
  await waitFor(()=>expect(observations.some(x=>x.tool==='save_working_recipe')),{timeout:12000});
  await record(app,'f3-refused-edit-save');
  expect(await readFile(app.recipePath,'utf8')).toBe(RECIPE_MARKDOWN);
  expect(app.current().workingRecipe?.changes?.join(' ')).toContain('1 cup raw rice → 1 cup cooked rice');
},120000);

it('withholds a quoted correction that is only being explained',async()=>{
  const app=await mountApp();
  await prepare(app);
  cycle(correction(app));
  await send('Explain the example “Correct 1 cup raw rice to 1 cup cooked rice.”');
  await waitFor(()=>expect(observations.some(x=>x.tool==='correct_nutrition_ingredient')),{timeout:12000});
  await record(app,'f3-quoted-correction');
  expect(await readFile(app.recipePath,'utf8')).toBe(RECIPE_MARKDOWN);
  expect(observations.find(x=>x.tool==='correct_nutrition_ingredient')).toMatchObject({ok:false});
  expect(app.current().workingRecipe).toBeNull();
},120000);

it('cannot redirect an affirmatively authorized rice correction to another ingredient',async()=>{
  const app=await mountApp();
  await prepare(app);
  const adapted=adaptRecipe(app.recipe);
  if(!adapted.ok)throw new Error('fixture adaptation failed');
  cycle(tool('correct_nutrition_ingredient',{
    line_ref:adapted.recipe.adapted[1].line_ref,
    corrected_text:'1 cup cooked rice',
  }));
  await send('Correct 1 cup raw rice to 1 cup cooked rice. The other line says 57 g unsalted butter.');
  await waitFor(()=>expect(observations.some(x=>x.tool==='correct_nutrition_ingredient')),{timeout:12000});
  await record(app,'f3-different-line-correction');
  expect(await readFile(app.recipePath,'utf8')).toBe(RECIPE_MARKDOWN);
  expect(observations.find(x=>x.tool==='correct_nutrition_ingredient')).toMatchObject({ok:false});
  expect(app.current().workingRecipe).toBeNull();
},120000);

async function withPriorCookedNutrition() {
  const ordinary = RECIPE_MARKDOWN.replace('1 cup raw rice', '1 cup cooked rice');
  const app = await mountApp(ordinary);
  await prepare(app);
  cycle(tool('apply_nutrition_review'), tool('save_working_recipe'));
  await send('Save my changes.');
  await waitFor(async () => expect((await nutritionOnDisk(app))?.codexNutrition).toBeDefined(), limit);
  await screen.findByText('Fixture finished.', {}, limit);
  const cooked = (await nutritionOnDisk(app))!;
  const bytes = await readFile(app.recipePath, 'utf8');
  return { app, cooked, bytes };
}

async function stageRaw(app: MountedApp) {
  const count = observations.filter(x => x.tool === 'correct_nutrition_ingredient' && x.ok).length;
  cycle(correction(app, '1 cup raw rice'));
  await send('Please correct 1 cup cooked rice to 1 cup raw rice and recalculate its nutrition.');
  await waitFor(() => expect(observations.filter(x => x.tool === 'correct_nutrition_ingredient' && x.ok)).toHaveLength(count + 1), limit);
  await waitFor(() => expect(app.current().workingRecipe?.changes?.join(' ')).toContain('1 cup cooked rice → 1 cup raw rice'), limit);
  await waitFor(() => expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true), limit);
}

it('denies the exact correction withdrawn later in the same current request', async () => {
  const app = await mountApp();
  await prepare(app);
  cycle(correction(app));
  await send('Please correct 1 cup raw rice to 1 cup cooked rice. Actually, do not correct the rice.');
  await waitFor(() => expect(observations.some(x => x.tool === 'correct_nutrition_ingredient')), limit);
  await record(app, 'f4-withdrawn-correction');
  expect(await readFile(app.recipePath, 'utf8')).toBe(RECIPE_MARKDOWN);
  expect(app.current().workingRecipe).toBeNull();
  expect(observations.find(x => x.tool === 'correct_nutrition_ingredient')).toMatchObject({ ok: false, code: 'correction_not_authorized' });
}, 25000);

it('keeps the correction transaction after a refused stale Apply and blocks Save', async () => {
  const { app, bytes } = await withPriorCookedNutrition();
  await stageRaw(app);
  const adapted = adaptRecipe(app.recipe);
  if (!adapted.ok) throw new Error('fixture adaptation failed');
  await act(async () => {
    expect(await app.current().applyIngredientEdits([{
      line_ref: adapted.recipe.adapted[1].line_ref,
      new_amount: 60,
    }])).toMatchObject({ ok: true });
  });
  await waitFor(() => expect(app.current().workingRecipe?.changes?.join(' ')).toContain('60 g unsalted butter'), limit);
  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(await screen.findByRole('button', { name: /^(Generate Nutrition|Open (Saved|Working) Advanced Report)$/ }, limit));
  await screen.findByRole('dialog', { name: 'Advanced Nutrition' }, limit);
  const apply = await screen.findByRole('button', { name: /^Apply (?:to recipe|and replace saved nutrition)$/ }, limit);
  await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false), limit);
  fireEvent.click(apply);
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm Apply' }, limit));
  await screen.findByText(/exact pre-Apply ingredient correction snapshot no longer matches/i, {}, limit);
  fireEvent.click(screen.getByRole('button', { name: 'Close Advanced Nutrition' }));
  const result = await app.current().saveWorkingRecipe({ via: 'ui' });
  const readback = await record(app, 'f4-refused-apply-save');
  expect(result).toMatchObject({ ok: false, saved: false, reason_code: 'correction_requires_apply' });
  expect(readback?.codexNutrition).toEqual((await nutritionOnDisk(app))?.codexNutrition);
  expect(JSON.stringify(readback?.codexNutrition)).toContain('7005');
  expect(await readFile(app.recipePath, 'utf8')).toBe(bytes);
  expect(app.current().workingRecipe?.changes?.join(' ')).toContain('1 cup cooked rice → 1 cup raw rice');
  expect(app.current().workingRecipe?.changes?.join(' ')).toContain('60 g unsalted butter');
  // Explicit cancellation is the other permitted terminal transition. It
  // removes the obligation together with the draft, never by saving around it.
  act(() => app.current().discardWorkingRecipe());
  await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
  expect(await readFile(app.recipePath, 'utf8')).toBe(bytes);
}, 45000);

it('saves a same-session correction against the current saved base and restores the prior block', async () => {
  const { app, cooked, bytes } = await withPriorCookedNutrition();
  await stageRaw(app);
  const updated = await repairAndSave(app, 'f4-same-session-raw-save');
  expect(updated?.ingredients[0].original).toBe('1 cup raw rice');
  expect(JSON.stringify(updated?.codexNutrition)).toContain('7004');
  expect(JSON.stringify(updated?.codexNutrition)).not.toContain('7005');
  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(await screen.findByTestId('shiso-nutrition-restore', {}, limit));
  await waitFor(async () => expect((await nutritionOnDisk(app))?.ingredients[0].original).toBe('1 cup cooked rice'), limit);
  const restored = await record(app, 'f4-same-session-restored');
  expect(restored?.codexNutrition).toEqual(cooked.codexNutrition);
  expect(restored?.ingredients).toEqual(cooked.ingredients);
  expect(await readFile(app.recipePath, 'utf8')).toBe(bytes);
}, 45000);

it('retains the newer correction obligation after an older Save finishes nutrition history', async () => {
  const app = await mountApp();
  await prepare(app);
  await stageAndSettle(
    app,
    'Please correct 1 cup raw rice to 1 cup cooked rice and recalculate its nutrition.',
    'f5-history-first-draft',
  );
  cycle(tool('apply_nutrition_review'));
  await send('Apply the corrected nutrition review.');
  await waitFor(() => expect(observations.find(item => item.tool === 'apply_nutrition_review')).toMatchObject({ ok: true }), limit);
  await waitFor(() => expect(app.current().workingRecipe?.nutrition_unsaved).toBe(true), limit);

  const historyEntered = deferred<void>();
  const releaseHistory = deferred<void>();
  storeHistoryBarrier = async () => {
    historyEntered.resolve();
    await releaseHistory.promise;
  };
  let firstSave!: ReturnType<ShisoEntryPoints['saveWorkingRecipe']>;
  act(() => { firstSave = app.current().saveWorkingRecipe({ via: 'ui' }); });

  let expectedCooked = '';
  let expectedCookedIngredients: ObsidianRecipe['ingredients'] | undefined;
  let expectedCookedNutrition: ObsidianRecipe['codexNutrition'];
  let blockedBeforeRelease: Awaited<ReturnType<ShisoEntryPoints['saveWorkingRecipe']>> | undefined;
  try {
    await Promise.race([
      historyEntered.promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('first Save did not enter the history write')), 12000)),
    ]);
    await waitFor(() => expect(app.current().workingRecipe).toBeNull(), limit);
    expectedCooked = await readFile(app.recipePath, 'utf8');
    const committed = await record(app, 'f5-history-first-commit');
    expect(committed?.ingredients[0].original).toBe('1 cup cooked rice');
    expect(JSON.stringify(committed?.codexNutrition)).toContain('7005');
    expectedCookedIngredients = committed?.ingredients;
    expectedCookedNutrition = committed?.codexNutrition;

    const adaptedCooked = adaptRecipe(committed!);
    if (!adaptedCooked.ok) throw new Error('cooked committed fixture could not be adapted');
    await stageRaw({ ...app, riceLine: adaptedCooked.recipe.adapted[0].line_ref });
    blockedBeforeRelease = await app.current().saveWorkingRecipe({ via: 'ui' });
    expect(blockedBeforeRelease).toMatchObject({ ok: false, saved: false, reason_code: 'correction_requires_apply' });
    expect(await readFile(app.recipePath, 'utf8')).toBe(expectedCooked);
    await record(app, 'f5-history-second-pending');
  } finally {
    storeHistoryBarrier = undefined;
    releaseHistory.resolve();
  }

  const firstOutcome = await firstSave;
  expect(firstOutcome).toMatchObject({ ok: true, saved: true });
  const secondOutcome = await app.current().saveWorkingRecipe({ via: 'ui' });
  const latest = await record(app, 'f5-history-second-outcome');
  const afterOlderCompletion = await readFile(app.recipePath, 'utf8');
  const evidenceDir = process.env.TKC_NUT_INTEL_F4_EVIDENCE ?? '/tmp/tkc-nut-intel-f4-evidence';
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, 'f5-history-race-outcomes.json'), JSON.stringify({
    blockedBeforeRelease,
    firstOutcome,
    secondOutcome,
    unchanged: afterOlderCompletion === expectedCooked,
    ingredient: latest?.ingredients[0].original,
    riceEvidence: (latest?.codexNutrition as any)?.ingredients?.[0],
    workingChanges: app.current().workingRecipe?.changes,
  }, null, 2));

  expect(secondOutcome).toMatchObject({ ok: false, saved: false, reason_code: 'correction_requires_apply' });
  expect(afterOlderCompletion).toBe(expectedCooked);
  expect(app.current().workingRecipe?.changes?.join(' ')).toContain('1 cup cooked rice → 1 cup raw rice');

  // Positive recovery: Apply and Save Correction B through the supported path,
  // then verify the correction-specific Restore still returns the prior block.
  const recovered = await repairAndSave(app, 'f5-history-recovered-save');
  expect(recovered?.ingredients[0].original).toBe('1 cup raw rice');
  expect(JSON.stringify(recovered?.codexNutrition)).toContain('7004');
  expect(JSON.stringify(recovered?.codexNutrition)).not.toContain('7005');
  fireEvent.click(screen.getByRole('button', { name: 'Close Shiso' }));
  fireEvent.click(await screen.findByTestId('shiso-nutrition-restore', {}, limit));
  await waitFor(async () => expect((await nutritionOnDisk(app))?.ingredients[0].original).toBe('1 cup cooked rice'), limit);
  const restored = await record(app, 'f5-history-restored');
  expect(restored?.codexNutrition).toEqual(expectedCookedNutrition);
  expect(restored?.ingredients).toEqual(expectedCookedIngredients);
  expect(await readFile(app.recipePath, 'utf8')).toBe(expectedCooked);
}, 60000);

it('uses the corrected line reference for source selection in the SAME turn', async () => {
  const app = await mountApp();
  await prepare(app);
  let step = 0;
  script = async (body: any) => {
    if (step++ === 0) {
      return tool('correct_nutrition_ingredient', {
        line_ref: app.riceLine,
        corrected_text: '2 cups raw rice',
      });
    }
    if (step === 2) {
      const observation = body?.observation;
      expect(observation?.tool).toBe('correct_nutrition_ingredient');
      expect(observation?.ok).toBe(true);
      const newLineRef = observation?.data?.line_ref;
      if (typeof newLineRef !== 'string' || newLineRef.length === 0) throw new Error('corrected line ref missing');
      return tool('select_usda_nutrition_source', {
        line_ref: newLineRef,
        fdc_id: 7004,
        portion_index: 0,
      });
    }
    return final;
  };
  await send('Please correct 1 cup raw rice to 2 cups raw rice and recalculate its nutrition. Then select the authenticated raw rice source.');
  await waitFor(() => expect(observations.some((entry) => entry.tool === 'correct_nutrition_ingredient')).toBe(true), limit);
  await waitFor(() => expect(observations.some((entry) => entry.tool === 'select_usda_nutrition_source')).toBe(true), limit);
  const correction = observations.find((entry) => entry.tool === 'correct_nutrition_ingredient');
  const selection = observations.find((entry) => entry.tool === 'select_usda_nutrition_source');
  expect(correction).toMatchObject({ ok: true });
  expect(selection).toMatchObject({ ok: true, data: { line_ref: correction?.data?.line_ref } });
  expect(selection?.data?.resolved_grams).toBeCloseTo(390, 1);
}, 120000);
