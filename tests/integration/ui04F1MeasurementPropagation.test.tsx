// @vitest-environment jsdom
/**
 * UI-04-F1 — Measurement Preferences through the real App, Vault Settings,
 * SHISO conversation, provider-bound generation requests and staged image save.
 *
 * The provider transport is deterministic; all recipe persistence uses a
 * disposable on-disk Vault through the production browser adapter.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import App from '../../src/App';
import { ShisoEntryProvider } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { createBrowserVaultAdapter } from '../../src/platform/browser';
import { loadVaultContent } from '../../src/application/vaultContent';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import {
  MEASUREMENT_PREFERENCE_SETTINGS_KEY,
  saveMeasurementPreference,
} from '../../src/application/measurementPreference';
import { resetShisoConversationPersistenceForTests } from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';
import { buildCreateRecipePrompt, validateCreateRecipeRequest } from '../../server/createRecipe';
import { buildShisoPromptParts } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';

const VALID_PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
));

const METRIC_DRAFT: GeneratedRecipeDraft = {
  title: 'Metric Lemon Pasta',
  description: 'A bright lemon pasta with practical metric quantities.',
  servings: 4,
  ingredients: [
    { amount: 200, unit: 'g', name: 'spaghetti' },
    { amount: 250, unit: 'ml', name: 'vegetable stock' },
    { amount: 2, name: 'garlic cloves', preparation: 'sliced' },
    { amount: 1, unit: 'tbsp', name: 'olive oil' },
    { amount: 1, name: 'lemon', preparation: 'zested and juiced' },
  ],
  steps: [
    { text: 'Bring 2 L water to a boil and cook the spaghetti until al dente.' },
    { text: 'Warm the olive oil and garlic, add the stock and simmer at 90°C.' },
  ],
};

const REFINED_METRIC_DRAFT: GeneratedRecipeDraft = {
  ...METRIC_DRAFT,
  description: 'A brighter, spicier lemon pasta.',
  ingredients: [
    ...METRIC_DRAFT.ingredients,
    { amount: 1, unit: 'g', name: 'red pepper flakes', optional: true },
  ],
};

const US_DRAFT: GeneratedRecipeDraft = {
  ...METRIC_DRAFT,
  description: 'Converted to practical US customary quantities.',
  ingredients: [
    { amount: 7, unit: 'oz', name: 'spaghetti' },
    { amount: 1, unit: 'cup', name: 'vegetable stock' },
    { amount: 2, name: 'garlic cloves', preparation: 'sliced' },
    { amount: 1, unit: 'tbsp', name: 'olive oil' },
    { amount: 1, name: 'lemon', preparation: 'zested and juiced' },
  ],
  steps: [
    { text: 'Bring 2 quarts water to a boil and cook the spaghetti until al dente.' },
    { text: 'Warm the olive oil and garlic, add the stock and simmer at 195°F.' },
  ],
};

const METRIC_PROPOSAL = `Here is a complete Metric Lemon Pasta recipe.

Yield: 4 servings

## Ingredients
- 200 g spaghetti
- 250 ml vegetable stock
- 2 garlic cloves, sliced
- 1 tbsp olive oil
- 1 lemon, zested and juiced

## Instructions
1. Bring 2 L water to a boil and cook the spaghetti until al dente.
2. Warm the olive oil and garlic, add the stock and simmer at 90°C.`;

const EXISTING_US_MARKDOWN = `---
title: "Existing Pancakes"
servings: 2
tags:
  - food/recipes
---
# Existing Pancakes

## Ingredients
- 1 cup all-purpose flour
- 1 1/4 cups milk
- 2 eggs

## Instructions
1. Cook at 350°F until golden.
`;

interface DiskWriteLog {
  readonly path: string;
  readonly content: string;
}

class DiskFileHandle {
  readonly kind = 'file' as const;
  constructor(
    readonly name: string,
    private readonly path: string,
    private readonly logs?: DiskWriteLog[],
  ) {}
  async getFile() {
    return {
      text: async () => readFile(this.path, 'utf8'),
      arrayBuffer: async () => {
        const bytes = await readFile(this.path);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      },
    };
  }
  async createWritable() {
    let pending: string | Uint8Array = '';
    return {
      write: async (data: string | Uint8Array) => {
        pending = typeof data === 'string' ? data : new Uint8Array(data);
      },
      close: async () => {
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path, pending);
        if (typeof pending === 'string') this.logs?.push({ path: this.path, content: pending });
      },
      abort: async () => {},
    };
  }
}

class DiskDirectoryHandle {
  readonly kind = 'directory' as const;
  constructor(
    readonly name: string,
    readonly rootPath: string,
    readonly logs?: DiskWriteLog[],
  ) {}
  supportsAuthoritativeConditionalWrite(): boolean { return true; }
  supportsConditionalWrite(): boolean { return true; }
  async *values(): AsyncGenerator<DiskDirectoryHandle | DiskFileHandle> {
    for (const entry of await readdir(this.rootPath, { withFileTypes: true })) {
      const child = join(this.rootPath, entry.name);
      yield entry.isDirectory()
        ? new DiskDirectoryHandle(entry.name, child, this.logs)
        : new DiskFileHandle(entry.name, child, this.logs);
    }
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.rootPath, name);
    const entries = await readdir(this.rootPath, { withFileTypes: true }).catch(() => []);
    if (entries.some((entry) => entry.name === name && entry.isDirectory())) {
      throw new Error(`Expected file: ${name}`);
    }
    if (!entries.some((entry) => entry.name === name) && !options?.create) {
      const error = new Error(`Missing file: ${name}`);
      Object.defineProperty(error, 'name', { value: 'NotFoundError' });
      throw error;
    }
    if (options?.create) await writeFile(child, '', { flag: 'a' });
    return new DiskFileHandle(name, child, this.logs);
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.rootPath, name);
    try {
      const existing = await stat(child);
      if (!existing.isDirectory()) throw new Error(`Expected directory: ${name}`);
      return new DiskDirectoryHandle(name, child, this.logs);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT' || !options?.create) throw error;
      await mkdir(child, { recursive: true });
      return new DiskDirectoryHandle(name, child, this.logs);
    }
  }
  async removeEntry(name: string) {
    await rm(join(this.rootPath, name), { recursive: true, force: false });
  }
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
  async writeTextIfUnchangedAt(relativePath: string, content: string, expected: string): Promise<void> {
    const target = join(this.rootPath, relativePath);
    const current = await readFile(target, 'utf8');
    if (current !== expected) throw new Error('The recipe changed on disk; the conditional write was not applied.');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
    this.logs?.push({ path: target, content });
  }
}

function memorySettings(): SettingsAdapter {
  const values = new Map<string, unknown>();
  return {
    get: async <T = unknown>(key: string) => values.get(key) as T | undefined,
    set: async <T = unknown>(key: string, value: T) => { values.set(key, value); },
    remove: async (key: string) => { values.delete(key); },
  };
}

function providerReply(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    ok: true,
    provider_id: 'chatgpt-plan',
    model: 'gpt-plan-scripted-fixture',
    proposals: [],
    model_invocations_used: 1,
    tool_calls_used: 0,
    ...extra,
  };
}

interface ScriptedNetworkOptions {
  readonly recipeDrafts?: ReadonlyArray<GeneratedRecipeDraft>;
  readonly turnOverride?: (
    body: Record<string, unknown>,
    index: number,
    fallback: unknown,
  ) => { status: number; ok: boolean; data: unknown } | undefined;
}

function scriptedNetwork(script: readonly unknown[], options: ScriptedNetworkOptions = {}) {
  let index = 0;
  const turns: Array<Record<string, unknown>> = [];
  const generateBodies: Array<Record<string, unknown>> = [];
  const state = {
    recipeGenerateCalls: 0,
    imageQuoteCalls: 0,
    imageGenerateCalls: 0,
    previewDeletes: [] as string[],
  };
  const respond = async (path: string, body?: unknown) => {
    if (path === '/api/shiso/turn') {
      const bodyRecord = (body ?? {}) as Record<string, unknown>;
      turns.push(bodyRecord);
      const currentIndex = index;
      const fallback = script[Math.min(currentIndex, script.length - 1)];
      index += 1;
      if (options.turnOverride !== undefined) {
        const overridden = options.turnOverride(bodyRecord, currentIndex, fallback);
        if (overridden !== undefined) return overridden;
      }
      return { status: 200, ok: true, data: fallback };
    }
    if (path === '/api/recipes/generate') {
      state.recipeGenerateCalls += 1;
      generateBodies.push((body ?? {}) as Record<string, unknown>);
      const drafted = options.recipeDrafts?.[state.recipeGenerateCalls - 1];
      if (drafted !== undefined) {
        return {
          status: 200,
          ok: true,
          data: {
            draft: drafted,
            provenance: { generated: true, providerId: 'fixture-recipe', model: 'fixture-recipe-model' },
          },
        };
      }
      return { status: 500, ok: false, data: { error: 'Unexpected generator call in this scenario' } };
    }
    if (path === '/api/recipes/image/quote') {
      state.imageQuoteCalls += 1;
      return {
        status: 200,
        ok: true,
        data: {
          ok: true,
          provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
          model: 'google/gemini-2.5-flash-image',
          credentialSource: 'session_only',
          costClass: 'paid',
          costLabel: 'Synthetic image charge',
          requiresConfirmation: true,
          confirmationToken: `f1-confirm-token-${state.imageQuoteCalls}`,
          confirmationExpiresAt: Date.now() + 120_000,
        },
      };
    }
    if (path === '/api/recipes/image/generate') {
      state.imageGenerateCalls += 1;
      const record = (body ?? {}) as Record<string, unknown>;
      generateBodies.push(record);
      return {
        status: 200,
        ok: true,
        data: {
          token: `f1-preview-${state.imageGenerateCalls}`,
          contentType: 'image/png',
          provider: 'openrouter-image',
          model: 'google/gemini-2.5-flash-image',
          recipeContentHash: String(record['recipeContentHash'] ?? ''),
          vaultSessionId: String(record['vaultSessionId'] ?? ''),
          expiresAt: Date.now() + 120_000,
        },
      };
    }
    if (path === '/api/nutrition/product-access') {
      return { status: 200, ok: true, data: { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' } };
    }
    if (path === '/api/providers') {
      return { status: 200, ok: true, data: { providers: [] } };
    }
    return { status: 200, ok: true, data: { ok: true, access: 'entitled', available: true } };
  };
  const network = {
    post: respond,
    get: respond,
    request: async (request: { path: string; body?: unknown; method?: string }) => {
      if (request.method === 'DELETE' && request.path.includes('/api/recipes/image/preview/')) {
        state.previewDeletes.push(request.path);
        return { status: 200, ok: true, data: { ok: true } };
      }
      return respond(request.path, request.body);
    },
    getBytes: async (path: string) => {
      if (path.includes('/preview/')) {
        return { status: 200, ok: true, bytes: VALID_PNG, contentType: 'image/png' };
      }
      return { status: 404, ok: false };
    },
  } as unknown as NetworkAdapter;
  return { network, turns, state, generateBodies };
}

const roots: string[] = [];
let settings: SettingsAdapter = memorySettings();

beforeEach(async () => {
  cleanup();
  settings = memorySettings();
  resetShisoConversationPersistenceForTests();
  resetShisoConversationIndexForTests();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await hydrateAiSelections(settings);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

async function createVault(title: string) {
  const rootPath = await mkdtemp(join('/tmp', 'tkc-ui04-f1-'));
  roots.push(rootPath);
  await writeFile(
    join(rootPath, 'Placeholder.md'),
    '---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n',
    'utf8',
  );
  const existingPath = join(rootPath, 'Existing Pancakes.md');
  await writeFile(existingPath, EXISTING_US_MARKDOWN, 'utf8');
  const logs: DiskWriteLog[] = [];
  const root = new DiskDirectoryHandle(title, rootPath, logs);
  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
  return { root, rootPath, logs, title, existingPath };
}

async function connectVault(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
  await screen.findByText(new RegExp(`Connected live to vault "${title}"`), {}, { timeout: 15000 });
}

async function openShiso() {
  fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }, { timeout: 15000 }));
  const composer = await screen.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
  return {
    composer,
    send: async (text: string, expected: RegExp | string, timeout = 15000) => {
      fireEvent.change(composer, { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await screen.findAllByText(expected, {}, { timeout });
      await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), { timeout });
    },
  };
}

async function mountApp(network: NetworkAdapter, title: string) {
  render(
    <ShisoEntryProvider>
      <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
    </ShisoEntryProvider>,
  );
  await connectVault(title);
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
  return openShiso();
}

async function closeShiso() {
  const close = screen.queryByRole('button', { name: 'Close Shiso' })
    ?? screen.getByRole('button', { name: 'Close SHISO workspace' });
  fireEvent.click(close);
  await waitFor(() => expect(screen.queryByPlaceholderText('Ask Shiso…')).toBeNull());
}

async function setPreferenceViaVaultSettings(value: 'us_customary' | 'metric' | 'none') {
  fireEvent.click(await screen.findByRole('button', { name: 'Vault Settings' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('tab', { name: /Preferences/i }, { timeout: 15000 }));
  fireEvent.click(await screen.findByTestId(`measurement-preference-${value}`));
  await waitFor(async () => {
    const stored = await settings.get<string>(MEASUREMENT_PREFERENCE_SETTINGS_KEY);
    expect(stored).toBe(value);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
}

function draftPanelText(): string {
  return screen.getByTestId('shiso-created-recipe-draft').textContent ?? '';
}

describe('UI-04-F1 Measurement Preferences — real App and provider contracts', () => {
  it('applies stored Metric to a newly generated SHISO recipe, keeps controls beside the photo, preserves through preview/save/reopen, and never rewrites existing recipes', async () => {
    const vault = await createVault('UI-04-F1 Metric Vault');
    const existingBefore = await readFile(vault.existingPath, 'utf8');
    const script = [
      providerReply({ kind: 'reply', text: METRIC_PROPOSAL }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: METRIC_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The working recipe is ready; the requested image is awaiting your provider confirmation.' }),
    ];
    const harness = scriptedNetwork(script);
    render(
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={harness.network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>,
    );
    await connectVault(vault.title);
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));

    // Select Metric through the real Vault Settings UI before generating.
    await setPreferenceViaVaultSettings('metric');
    expect(await settings.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('metric');
    expect(await readFile(vault.existingPath, 'utf8')).toBe(existingBefore);
    expect(vault.logs).toHaveLength(0);

    const app = await openShiso();
    await app.send('I would like a lemony pasta recipe.', /Metric Lemon Pasta/);
    expect(harness.turns[0]?.['context']).toMatchObject({ measurementPreference: 'metric' });

    await app.send('Looks good. Generate the recipe with an image.', /awaiting your provider confirmation/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await screen.findByTestId('shiso-image-confirm');
    // The working recipe was generated by SHISO's create_recipe_draft tool,
    // not by a second generation path.
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    // Once an unsaved working draft exists, a later conversation turn sends
    // the draft context but does not re-send the stored preference.
    const turnsBeforeDraftQuestion = harness.turns.length;
    fireEvent.change(app.composer, { target: { value: 'What wine would go well with this pasta?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(harness.turns.length).toBeGreaterThan(turnsBeforeDraftQuestion), { timeout: 15000 });
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), { timeout: 15000 });
    const draftQuestionTurn = harness.turns[harness.turns.length - 1];
    const draftQuestionContext = draftQuestionTurn?.['context'] as Record<string, unknown>;
    expect(draftQuestionContext.draft).toBeTruthy();
    expect(draftQuestionContext).not.toHaveProperty('measurementPreference');

    const workspace = screen.getByTestId('shiso-working-recipe-workspace');
    const hero = workspace.querySelector('.kc-studio-hero')!;
    const dock = screen.getByTestId('shiso-image-dock');
    expect(hero).toBeTruthy();
    expect(hero.classList.contains('is-empty')).toBe(true);
    expect(hero.nextElementSibling).toBe(dock);
    expect(screen.getAllByTestId('shiso-image-panel')).toHaveLength(1);
    expect(screen.getAllByTestId('shiso-image-confirm')).toHaveLength(1);
    expect(screen.getByTestId('shiso-image-panel').textContent).toContain('Synthetic image charge');
    expect(draftPanelText()).toContain('200 g spaghetti');
    expect(draftPanelText()).toContain('250 ml vegetable stock');
    expect(draftPanelText()).toContain('90°C');
    expect(vault.logs).toHaveLength(0);
    expect(await readFile(vault.existingPath, 'utf8')).toBe(existingBefore);

    // Explicit confirmation permits one provider call; the preview remains
    // staged and unsaved, with the metric recipe intact.
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1), { timeout: 15000 });
    await screen.findByTestId('shiso-image-preview');
    expect(harness.generateBodies[0]?.['title']).toBe(METRIC_DRAFT.title);
    expect(vault.logs).toHaveLength(0);
    expect(await readFile(vault.existingPath, 'utf8')).toBe(existingBefore);

    // Explicit Save commits recipe + image once; the existing imported recipe
    // is not touched or converted.
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    const savedStatus = await screen.findByTestId('shiso-created-save-status', {}, { timeout: 20000 });
    expect(savedStatus.textContent).toMatch(/Recipe saved successfully to the Vault/i);
    expect(savedStatus.textContent).toMatch(/Image saved to Assets\//i);
    expect(harness.state.imageGenerateCalls).toBe(1);
    expect(vault.logs.filter((entry) => entry.path === vault.existingPath)).toHaveLength(0);
    expect(await readFile(vault.existingPath, 'utf8')).toBe(existingBefore);
    const savedMarkdown = await readFile(join(vault.rootPath, `${METRIC_DRAFT.title}.md`), 'utf8');
    expect(savedMarkdown).toContain('200 g spaghetti');
    expect(savedMarkdown).toContain('250 ml vegetable stock');
    expect(savedMarkdown).toContain('90°C');
    expect(savedMarkdown).toContain(`image: Assets/${METRIC_DRAFT.title}.png`);

    // Restart: fresh App instance and Vault connection reopen the canonical
    // recipe + image unchanged; switching the stored preference afterwards
    // never silently rewrites the saved recipe or the existing one.
    cleanup();
    const restarted = await mountApp(harness.network, vault.title);
    const reopened = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const reopenedRecipe = reopened.recipes.find((recipe) => recipe.title === METRIC_DRAFT.title);
    expect(reopenedRecipe?.image).toBe(`Assets/${METRIC_DRAFT.title}.png`);
    expect(reopenedRecipe?.ingredients.map((ingredient) => ingredient.original)).toEqual(expect.arrayContaining([
      '200 g spaghetti',
      '250 ml vegetable stock',
    ]));
    expect(reopenedRecipe?.instructions.map((step) => step.text).join(' ')).toContain('90°C');
    expect(await readFile(vault.existingPath, 'utf8')).toBe(existingBefore);

    await closeShiso();
    await setPreferenceViaVaultSettings('us_customary');
    expect(await settings.get<string>(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('us_customary');
    expect(await readFile(join(vault.rootPath, `${METRIC_DRAFT.title}.md`), 'utf8')).toBe(savedMarkdown);
    expect(await readFile(vault.existingPath, 'utf8')).toBe(existingBefore);
    expect(vault.logs.filter((entry) => entry.path === vault.existingPath)).toHaveLength(0);
    expect(restarted.composer).toBeTruthy();
  }, 120000);

  it('propagates stored Metric to new /api/recipes/generate requests, preserves refinements, and honors explicit overrides', async () => {
    const vault = await createVault('UI-04-F1 Override Vault');
    await saveMeasurementPreference(settings, 'metric');
    const harness = scriptedNetwork([], { recipeDrafts: [METRIC_DRAFT, REFINED_METRIC_DRAFT, US_DRAFT] });
    const app = await mountApp(harness.network, vault.title);

    await app.send('Create a recipe for Lemon Pasta.', /created a structured Metric Lemon Pasta draft/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(1);
    expect(harness.generateBodies[0]).toMatchObject({
      prompt: 'Create a recipe for Lemon Pasta.',
      measurementPreference: 'metric',
    });
    expect(harness.generateBodies[0]).not.toHaveProperty('currentDraft');
    expect(harness.generateBodies[0]).not.toHaveProperty('measurementPreference', 'none');
    expect(draftPanelText()).toContain('200 g spaghetti');

    // Refinement does not reapply the stored preference and never silently
    // converts the existing working draft.
    await app.send('Make it spicier.', /updated the existing Metric Lemon Pasta draft/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(2);
    expect(harness.generateBodies[1]?.['currentDraft']).toMatchObject({ title: METRIC_DRAFT.title });
    expect(harness.generateBodies[1]).not.toHaveProperty('measurementPreference');
    expect(harness.generateBodies[1]?.['constraints']).toBeUndefined();
    expect(draftPanelText()).toContain('red pepper flakes');
    expect(draftPanelText()).toContain('200 g spaghetti');
    expect(draftPanelText()).not.toContain('7 oz');

    // Explicit request overrides the stored metric preference for this recipe.
    await app.send('Make it in cups and Fahrenheit.', /updated the existing Metric Lemon Pasta draft/i, 20000);
    await waitFor(() => expect(harness.state.recipeGenerateCalls).toBe(3), { timeout: 15000 });
    await waitFor(() => expect(draftPanelText()).toContain('7 oz spaghetti'), { timeout: 15000 });
    expect(harness.generateBodies[2]?.['currentDraft']).toMatchObject({ title: REFINED_METRIC_DRAFT.title });
    expect(harness.generateBodies[2]?.['measurementPreference']).toBe('us_customary');
    await waitFor(() => expect(draftPanelText()).toContain('195°F'), { timeout: 15000 });

    // The stored preference itself is unchanged; only this request overrode it.
    expect(await settings.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBe('metric');
  }, 120000);

  it('preserves authored/no-preference behavior until a preference is selected', async () => {
    const vault = await createVault('UI-04-F1 Default Vault');
    const harness = scriptedNetwork(
      [providerReply({ kind: 'reply', text: METRIC_PROPOSAL })],
      { recipeDrafts: [METRIC_DRAFT] },
    );
    const app = await mountApp(harness.network, vault.title);
    expect(await settings.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBeUndefined();

    await app.send('I would like a lemony pasta recipe.', /Metric Lemon Pasta/);
    const context = harness.turns[0]?.['context'] as Record<string, unknown>;
    expect(context).not.toHaveProperty('measurementPreference');

    await app.send('Create a recipe for Lemon Pasta.', /created a structured Metric Lemon Pasta draft/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(1);
    expect(harness.generateBodies[0]).not.toHaveProperty('measurementPreference');
    expect(harness.generateBodies[0]?.['prompt']).toBe('Create a recipe for Lemon Pasta.');
    expect(draftPanelText()).toContain('200 g spaghetti');
    expect(await settings.get(MEASUREMENT_PREFERENCE_SETTINGS_KEY)).toBeUndefined();
  }, 120000);

  it('keeps stored Metric through a real structured generation request containing US customary ingredient quantities', async () => {
    const vault = await createVault('UI-04-F1 Incidental Structured Vault');
    await saveMeasurementPreference(settings, 'metric');
    const metricCake: GeneratedRecipeDraft = {
      title: 'Vanilla Cake',
      description: 'A simple metric vanilla cake.',
      servings: 8,
      ingredients: [
        { amount: 250, unit: 'g', name: 'all-purpose flour' },
        { amount: 240, unit: 'ml', name: 'milk' },
        { amount: 2, name: 'eggs' },
      ],
      steps: [{ text: 'Bake at 175°C until golden.' }],
    };
    const harness = scriptedNetwork([], { recipeDrafts: [metricCake] });
    const app = await mountApp(harness.network, vault.title);

    await app.send(
      'Create a recipe for Vanilla Cake with 2 cups flour and 1 cup milk.',
      /created a structured Vanilla Cake draft/i,
      20000,
    );

    expect(harness.state.recipeGenerateCalls).toBe(1);
    expect(harness.generateBodies[0]).toMatchObject({
      prompt: 'Create a recipe for Vanilla Cake with 2 cups flour and 1 cup milk.',
      measurementPreference: 'metric',
    });
    const validated = validateCreateRecipeRequest(harness.generateBodies[0]);
    expect(validated.ok).toBe(true);
    const prompt = buildCreateRecipePrompt(validated.value!);
    expect(prompt).toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(prompt).not.toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(draftPanelText()).toContain('250 g all-purpose flour');
  }, 120000);

  it('keeps stored US Customary through an actual SHISO turn containing metric ingredient quantities', async () => {
    const vault = await createVault('UI-04-F1 Incidental SHISO Vault');
    await saveMeasurementPreference(settings, 'us_customary');
    const harness = scriptedNetwork([
      providerReply({ kind: 'reply', text: 'Try a simple cake with those ingredients.' }),
    ]);
    const app = await mountApp(harness.network, vault.title);

    await app.send(
      'What can I make with 200 g flour and 250 ml milk?',
      /Try a simple cake with those ingredients/i,
      20000,
    );

    expect(harness.turns).toHaveLength(1);
    expect(harness.turns[0]?.['context']).toMatchObject({ measurementPreference: 'us_customary' });
    const parsed = readShisoTurnRequest(harness.turns[0]);
    expect(parsed).not.toBeNull();
    const instructions = buildShisoPromptParts(parsed!).instructions;
    expect(instructions).toContain('MEASUREMENT PREFERENCE — US CUSTOMARY');
    expect(instructions).not.toContain('MEASUREMENT PREFERENCE — METRIC');
    expect(harness.state.recipeGenerateCalls).toBe(0);
  }, 120000);
});
