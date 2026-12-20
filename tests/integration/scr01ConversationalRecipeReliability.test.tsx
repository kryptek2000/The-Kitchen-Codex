// @vitest-environment jsdom
/**
 * SCR-01 — conversational recipe reliability through the real App,
 * real SHISO turn loop/executors, disposable on-disk Vault and scripted provider.
 */
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

import App from '../../src/App';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal } from '../../src/components/ShisoModal';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { createBrowserVaultAdapter } from '../../src/platform/browser';
import { loadVaultContent } from '../../src/application/vaultContent';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { resetShisoConversationPersistenceForTests } from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';
import type { AiProvider } from '../../src/core/ai/types';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import {
  LONG_SUSHI_DRAFT,
  LONG_SUSHI_RECIPE,
  LONG_SUSHI_SENTINELS,
} from '../fixtures/scr01f3LongSushiRecipe';

const SUSHI_DRAFT: GeneratedRecipeDraft = {
  title: 'Cooked Shrimp, Avocado & Cucumber Sushi Rolls',
  description: 'Makes 2 rolls (about 16 pieces); serves 4.',
  servings: 4,
  prepTime: '25 mins',
  cookTime: '20 mins',
  totalTime: '45 mins',
  cuisine: 'Japanese',
  course: 'Main',
  difficulty: 'Medium',
  tags: ['sushi', 'shrimp'],
  ingredients: [
    { amount: 1, unit: 'cup', name: 'short-grain sushi rice' },
    { amount: 1.25, unit: 'cup', name: 'water' },
    { amount: 1, unit: 'tbsp', name: 'rice vinegar' },
    { amount: 1, unit: 'tsp', name: 'sugar' },
    { amount: 0.5, unit: 'tsp', name: 'fine salt' },
    { amount: 2, name: 'nori sheets' },
    { amount: 8, name: 'cooked large shrimp', preparation: 'tails removed and sliced lengthwise' },
    { amount: 0.5, name: 'ripe avocado', preparation: 'thinly sliced' },
    { amount: 0.5, name: 'English cucumber', preparation: 'cut into long thin strips' },
    { amount: 1, unit: 'tsp', name: 'toasted sesame seeds', optional: true },
  ],
  steps: [
    { text: 'Rinse the rice until the water runs mostly clear. Drain well.' },
    { text: 'Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.', timerMinutes: 15 },
    { text: 'Warm the vinegar, sugar and salt until dissolved, then fold through the rice and cool to room temperature.' },
    { text: 'Lay a nori sheet on a bamboo mat and spread half the rice evenly, leaving a 2 cm border at the far edge.' },
    { text: 'Arrange half the shrimp, avocado and cucumber across the lower third. Roll firmly with the mat, then cut into 8 pieces. Repeat with the remaining nori and filling.' },
    { text: 'Scatter with sesame seeds if using and serve.' },
  ],
};

const SUSHI_PROSE = `Here is a complete Cooked Shrimp, Avocado & Cucumber Sushi Rolls recipe.

Yield: 2 rolls, about 16 pieces (serves 4)

Ingredients
- 1 cup short-grain sushi rice
- 1 1/4 cups water
- 1 tbsp rice vinegar
- 1 tsp sugar
- 1/2 tsp fine salt
- 2 nori sheets
- 8 cooked large shrimp, tails removed and sliced lengthwise
- 1/2 ripe avocado, thinly sliced
- 1/2 English cucumber, cut into long thin strips
- 1 tsp toasted sesame seeds (optional)

Instructions
1. Rinse the rice until the water runs mostly clear. Drain well.
2. Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.
3. Warm the vinegar, sugar and salt until dissolved, then fold through the rice and cool to room temperature.
4. Lay a nori sheet on a bamboo mat and spread half the rice evenly, leaving a 2 cm border at the far edge.
5. Arrange half the shrimp, avocado and cucumber across the lower third. Roll firmly with the mat, then cut into 8 pieces. Repeat with the remaining nori and filling.
6. Scatter with sesame seeds if using and serve.`;

const REALISTIC_SUSHI_PROPOSAL = `Here is a complete Cooked Shrimp, Avocado & Cucumber Sushi Rolls recipe.

Yield: 2 rolls (about 16 pieces), serves 4

## Ingredients

#### For the sushi rice
- 1 cup short-grain sushi rice
- 1 1/4 cups water
- 1 tbsp rice vinegar
- 1 tsp sugar
- 1/2 tsp fine salt

#### For the rolls
- 2 nori sheets
- 8 cooked large shrimp, tails removed and sliced lengthwise
- 1/2 ripe avocado, thinly sliced
- 1/2 English cucumber, cut into long thin strips

#### Optional garnish
- 1 tsp toasted sesame seeds (optional)

Equipment: bamboo mat and sharp knife

## Method
1. Rinse the rice until the water runs mostly clear. Drain well.
2. Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.
3. Warm the vinegar, sugar and salt until dissolved, then fold through the rice and cool to room temperature.
4. Lay a nori sheet on a bamboo mat and spread half the rice evenly, leaving a 2 cm border at the far edge.
5. Arrange half the shrimp, avocado and cucumber across the lower third. Roll firmly with the mat, then cut into 8 pieces. Repeat with the remaining nori and filling.
6. Scatter with sesame seeds if using and serve.`;

const VALID_PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
));

function memorySettings(): SettingsAdapter {
  const values = new Map<string, unknown>();
  return {
    get: async <T = unknown>(key: string) => values.get(key) as T | undefined,
    set: async <T = unknown>(key: string, value: T) => { values.set(key, value); },
    remove: async (key: string) => { values.delete(key); },
  };
}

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
  async removeEntry(name: string) { await rm(join(this.rootPath, name), { recursive: true, force: false }); }
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
}

class AuthoritativeDiskDirectoryHandle extends DiskDirectoryHandle {
  supportsAuthoritativeConditionalWrite(): boolean { return true; }
  supportsConditionalWrite(): boolean { return true; }
  async writeTextIfUnchangedAt(relativePath: string, content: string, expected: string): Promise<void> {
    const target = join(this.rootPath, relativePath);
    const current = await readFile(target, 'utf8');
    if (current !== expected) throw new Error('The recipe changed on disk; the conditional write was not applied.');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
    this.logs?.push({ path: target, content });
  }
}

interface ScriptedNetworkOptions {
  readonly imageQuote?: Record<string, unknown> | null;
  readonly imageQuoteForCall?: (
    call: number,
    body: Record<string, unknown>,
  ) => Record<string, unknown> | undefined;
  readonly imageGenerateForCall?: (
    call: number,
    body: Record<string, unknown>,
  ) => { status: number; ok: boolean; data: unknown } | undefined;
  readonly recipeDrafts?: ReadonlyArray<GeneratedRecipeDraft>;
  readonly turnOverride?: (
    body: Record<string, unknown>,
    index: number,
    fallback: unknown,
  ) => Promise<{ status: number; ok: boolean; data: unknown }> | { status: number; ok: boolean; data: unknown } | undefined;
}

interface NetworkHarness {
  readonly network: NetworkAdapter;
  readonly turns: Array<Record<string, unknown>>;
  readonly state: {
    recipeGenerateCalls: number;
    imageQuoteCalls: number;
    imageGenerateCalls: number;
    imagePreviewBytesCalls: number;
    previewDeletes: string[];
  };
  readonly generateBodies: Array<Record<string, unknown>>;
  readonly quoteBodies: Array<Record<string, unknown>>;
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

function scriptedNetwork(
  script: readonly unknown[],
  options: ScriptedNetworkOptions = {},
): NetworkHarness {
  let index = 0;
  const turns: Array<Record<string, unknown>> = [];
  const generateBodies: Array<Record<string, unknown>> = [];
  const quoteBodies: Array<Record<string, unknown>> = [];
  const state = {
    recipeGenerateCalls: 0,
    imageQuoteCalls: 0,
    imageGenerateCalls: 0,
    imagePreviewBytesCalls: 0,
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
        const overridden = await options.turnOverride(bodyRecord, currentIndex, fallback);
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
      const quoteBody = (body ?? {}) as Record<string, unknown>;
      quoteBodies.push(quoteBody);
      const quoteOverride = options.imageQuoteForCall?.(
        state.imageQuoteCalls,
        quoteBody,
      );
      const quote = quoteOverride ?? options.imageQuote ?? {
        ok: true,
        provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
        model: 'google/gemini-2.5-flash-image',
        credentialSource: 'session_only',
        costClass: 'paid',
        costLabel: 'Synthetic image charge',
        requiresConfirmation: true,
        confirmationToken: `scr01-confirm-token-${state.imageQuoteCalls}`,
        confirmationExpiresAt: Date.now() + 120_000,
      };
      return { status: 200, ok: true, data: quote };
    }
    if (path === '/api/recipes/image/generate') {
      state.imageGenerateCalls += 1;
      const record = (body ?? {}) as Record<string, unknown>;
      generateBodies.push(record);
      const generateOverride = options.imageGenerateForCall?.(state.imageGenerateCalls, record);
      if (generateOverride !== undefined) return generateOverride;
      return {
        status: 200,
        ok: true,
        data: {
          token: `scr01-preview-${state.imageGenerateCalls}`,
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
        state.imagePreviewBytesCalls += 1;
        return { status: 200, ok: true, bytes: VALID_PNG, contentType: 'image/png' };
      }
      return { status: 404, ok: false };
    },
  } as unknown as NetworkAdapter;
  return { network, turns, state, generateBodies, quoteBodies };
}

const roots: string[] = [];

function draftPanelText(): string {
  return screen.getByTestId('shiso-created-recipe-draft').textContent ?? '';
}

async function openDraftEditor(): Promise<void> {
  fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
  await screen.findByTestId('shiso-recipe-editor');
}

let settings = memorySettings();

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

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
  vi.unstubAllEnvs();
  delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

async function createVault(title = 'Disposable SCR-01 Vault') {
  const rootPath = await mkdtemp(join('/tmp', 'tkc-scr01-'));
  roots.push(rootPath);
  await writeFile(join(rootPath, 'Placeholder.md'), '---\ntitle: "Placeholder"\nservings: 1\n---\n# Placeholder\n## Ingredients\n- 1 cup water\n## Instructions\n1. Boil.\n', 'utf8');
  const logs: DiskWriteLog[] = [];
  const root = new AuthoritativeDiskDirectoryHandle(title, rootPath, logs);
  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
  return { root, rootPath, logs, title };
}

async function mountApp(network: NetworkAdapter, title: string) {
  render(
    <ShisoEntryProvider>
      <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
    </ShisoEntryProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
  await screen.findByText(new RegExp(`Connected live to vault "${title}"`), {}, { timeout: 15000 });
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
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

describe('SCR-01 conversational recipe reliability — real App + disposable Vault', () => {
  it('A/B: turns the discussed sushi recipe into the exact validated draft and saves once only after authorization', async () => {
    const vault = await createVault('Disposable SCR-01 Sushi Vault');
    const script = [
      providerReply({
        kind: 'tool_request',
        tool: 'search_vault_recipes',
        args: { tool: 'search_vault_recipes', query: 'sushi', field: 'title', limit: 10 },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'No matching recipe. Full roll or sushi bowl?' }),
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({
        kind: 'reply',
        text: 'I turned the recipe we developed into a validated editable draft. Review it below; nothing has been saved yet.',
      }),
    ];
    const harness = scriptedNetwork(script, { imageQuote: null });
    const app = await mountApp(harness.network, vault.title);

    await app.send('I dont have a sushi recipe in my vault', /No matching recipe\. Full roll or sushi bowl\?/);
    await app.send('full roll', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);

    const approvalTurnBefore = harness.turns.length;
    await app.send('Looks good, generate recipe with image', /validated editable draft/i);

    // The model received real history and the mounted creation capability.
    const approvalTurn = harness.turns[approvalTurnBefore] as Record<string, unknown>;
    const history = Array.isArray(approvalTurn['history']) ? approvalTurn['history'] as Array<Record<string, unknown>> : [];
    expect(history.some((entry) => String(entry['text'] ?? '').includes('Cooked Shrimp, Avocado & Cucumber Sushi Rolls'))).toBe(true);
    expect(approvalTurn['available_tools']).toContain('create_recipe_draft');

    // No generator regeneration, no save yet. The requested image quote is
    // prepared BEFORE Vault save; nothing has been generated or written.
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain(SUSHI_DRAFT.title);
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Serves 4');
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Cooked Shrimp');
    expect(screen.getByTestId('shiso-created-image-requested')).toBeTruthy();
    await screen.findByTestId('shiso-image-confirm');
    expect(screen.getByTestId('shiso-image-panel').textContent).toMatch(/awaiting confirmation/i);

    // Exact approved quantities/optionality/method are preserved in the editor.
    fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
    const ingredientsText = (await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value;
    const stepsText = (screen.getByLabelText(/Instructions · one step per line/) as HTMLTextAreaElement).value;
    expect(ingredientsText).toContain('1 cup short-grain sushi rice');
    expect(ingredientsText).toMatch(/8\s+cooked large shrimp, tails removed and sliced lengthwise/);
    expect(ingredientsText).toMatch(/0\.5\s+ripe avocado, thinly sliced/);
    expect(ingredientsText).toMatch(/2\s+nori sheets/);
    expect(ingredientsText).toContain('1 tsp toasted sesame seeds (optional)');
    expect(stepsText).toContain('Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.');
    expect(stepsText).toContain('Arrange half the shrimp, avocado and cucumber across the lower third.');
    fireEvent.click(screen.getByTestId('shiso-recipe-edit-done'));

    // Explicit save before image confirmation saves the complete recipe WITHOUT
    // an image (no provider call, no image asset, no duplicate write).
    const turnsBeforeSave = harness.turns.length;
    await app.send('and save to vault', /saved successfully to the Vault/i, 20000);
    expect(harness.turns.length).toBe(turnsBeforeSave);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();

    const sushiWrites = vault.logs.filter((entry) => entry.path.endsWith('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md'));
    expect(sushiWrites).toHaveLength(1);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(saved).toBeDefined();
    expect(saved?.image).toBeUndefined();
    expect(saved?.servings).toBe(4);
    expect(saved?.ingredients).toHaveLength(10);
    expect(saved?.ingredients.map((ingredient) => ingredient.original)).toEqual(expect.arrayContaining([
      '1 cup short-grain sushi rice',
      '8 cooked large shrimp tails removed and sliced lengthwise',
      '0.5 ripe avocado thinly sliced',
      '1 tsp toasted sesame seeds (optional)',
    ]));
    expect(saved?.instructions).toHaveLength(6);
    expect(saved?.instructions[1].text).toContain('Rest covered for 10 minutes');
    expect(saved?.frontmatter?.codex_generated_provider).toBe('chatgpt-plan');
    expect(saved?.frontmatter?.codex_generated_model).toBe('gpt-plan-scripted-fixture');
    expect(vault.logs).toHaveLength(1);
    const status = screen.getByTestId('shiso-created-save-status');
    expect(status.textContent).toMatch(/saved successfully to the Vault without an image/i);
  }, 120000);

  it('C: stages the requested image through explicit quote confirmation and preview, then commits recipe and image together on Save', async () => {
    const vault = await createVault('Disposable SCR-01 Image Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The working recipe is ready and the requested image is awaiting your provider confirmation.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('What sushi roll should I make?', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Add a picture and save it.', /awaiting your provider confirmation/i, 20000);

    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);
    const createObservation = harness.turns[2]?.['observation'] as Record<string, unknown> | undefined;
    expect(createObservation).toMatchObject({ tool: 'create_recipe_draft', ok: true });
    expect((createObservation?.['data'] as Record<string, unknown> | undefined)?.['saved']).toBe(false);
    expect((createObservation?.['data'] as Record<string, unknown> | undefined)?.['image_requested']).toBe(true);
    expect((createObservation?.['data'] as Record<string, unknown> | undefined)?.['image_workflow_message']).toMatch(/awaiting your provider confirmation/i);

    await screen.findByTestId('shiso-image-panel');
    expect(screen.getByTestId('shiso-image-panel').textContent).toContain(SUSHI_DRAFT.title);
    expect(screen.getByTestId('shiso-image-panel').textContent).toMatch(/awaiting confirmation/i);
    expect(screen.getByTestId('shiso-image-panel').textContent).toContain('Synthetic image charge');

    // One explicit confirmation permits exactly one provider call for the working recipe.
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1), { timeout: 15000 });
    expect(harness.generateBodies[0]?.['title']).toBe(SUSHI_DRAFT.title);
    expect(harness.generateBodies[0]?.['recipeContentHash']).toMatch(/^[0-9a-f]{64}$/);
    await screen.findByTestId('shiso-image-preview', {}, { timeout: 15000 });
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(vault.logs).toHaveLength(0);

    // Explicit Save commits the recipe + staged image through the canonical path.
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    const status = await screen.findByTestId('shiso-created-save-status', {}, { timeout: 20000 });
    expect(status.textContent).toMatch(/Recipe saved successfully to the Vault/);
    expect(status.textContent).toMatch(/Image saved to Assets\//);
    expect(harness.state.imageGenerateCalls).toBe(1);
    const finalContent = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const finalRecipe = finalContent.recipes.find((entry) => entry.title === SUSHI_DRAFT.title);
    expect(finalRecipe?.image).toMatch(/^Assets\/Cooked Shrimp, Avocado & Cucumber Sushi Rolls\.png$/);
    const files = (await readdir(vault.rootPath, { recursive: true })).map(String);
    expect(files).toContain('Assets/Cooked Shrimp, Avocado & Cucumber Sushi Rolls.png');
    expect((await readFile(join(vault.rootPath, 'Assets/Cooked Shrimp, Avocado & Cucumber Sushi Rolls.png'))).length).toBeGreaterThan(0);
    const finalMarkdown = await readFile(join(vault.rootPath, 'Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md'), 'utf8');
    expect(finalMarkdown).toContain('image: Assets/Cooked Shrimp, Avocado & Cucumber Sushi Rolls.png');
    expect(finalMarkdown).toContain('codex_generated_image');
    expect(vault.logs.filter((entry) => entry.path.endsWith('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md'))).toHaveLength(1);
  }, 120000);

  it('D: creates an explicit new recipe while a draft exists and refines the new draft for six without touching the old recipe', async () => {
    const vault = await createVault('Disposable SCR-01 Follow-up Vault');
    const chickpeaBase: GeneratedRecipeDraft = {
      title: 'Lemon-Garlic Chickpeas with Spinach',
      description: 'A quick skillet of chickpeas, spinach, lemon and garlic.',
      servings: 4,
      cuisine: 'Mediterranean',
      ingredients: [
        { amount: 2, unit: 'can', name: 'chickpeas', preparation: 'drained' },
        { amount: 5, unit: 'cup', name: 'baby spinach' },
        { amount: 4, name: 'garlic cloves', preparation: 'thinly sliced' },
        { amount: 1, name: 'lemon', preparation: 'zested and juiced' },
        { amount: 2, unit: 'tbsp', name: 'olive oil' },
      ],
      steps: [
        { text: 'Warm the olive oil and gently cook the garlic until fragrant.' },
        { text: 'Add the chickpeas and cook until heated through.' },
        { text: 'Fold in the spinach, lemon zest and juice, and serve.' },
      ],
    };
    const chickpeaSix: GeneratedRecipeDraft = {
      ...chickpeaBase,
      servings: 6,
      ingredients: [
        { amount: 3, unit: 'can', name: 'chickpeas', preparation: 'drained' },
        { amount: 7.5, unit: 'cup', name: 'baby spinach' },
        { amount: 6, name: 'garlic cloves', preparation: 'thinly sliced' },
        { amount: 1.5, name: 'lemon', preparation: 'zested and juiced' },
        { amount: 3, unit: 'tbsp', name: 'olive oil' },
      ],
    };
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated sushi roll draft.' }),
    ];
    const harness = scriptedNetwork(script, { recipeDrafts: [chickpeaBase, chickpeaSix] });
    const app = await mountApp(harness.network, vault.title);
    await app.send('What can I make with the shrimp and avocado in my fridge?', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /validated sushi roll draft/i);
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(vault.logs).toHaveLength(0);

    // Explicit new recipe replaces the visible draft; the old sushi draft is not
    // sent as refinement context for the unrelated dish.
    await app.send('Create a recipe for Lemon-Garlic Chickpeas.', /created a structured Lemon-Garlic Chickpeas with Spinach draft/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(1);
    expect(harness.generateBodies[0]?.['currentDraft']).toBeUndefined();
    expect(String(harness.generateBodies[0]?.['prompt'])).toContain('Lemon-Garlic Chickpeas');
    expect(draftPanelText()).toContain('Lemon-Garlic Chickpeas with Spinach');
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Lemon-Garlic Chickpeas');
    expect(vault.logs).toHaveLength(0);

    // Correction to the current draft uses the existing refinement engine with
    // the current draft as context and the explicit serving count.
    await app.send('Make it for six instead.', /updated the existing Lemon-Garlic Chickpeas with Spinach draft/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(2);
    expect(harness.generateBodies[1]?.['currentDraft']).toMatchObject({ title: 'Lemon-Garlic Chickpeas with Spinach', servings: 4 });
    expect(harness.generateBodies[1]?.['constraints']).toMatchObject({ servings: 6 });
    expect(draftPanelText()).toContain('Serves 6');
    expect(draftPanelText()).toMatch(/3\s+can chickpeas/);
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Lemon-Garlic Chickpeas');
    expect(vault.logs).toHaveLength(0);

    await app.send('Save it.', /Recipe saved successfully to the Vault/i, 20000);
    expect(vault.logs).toHaveLength(1);
    expect(vault.logs[0]?.path).toContain('Lemon-Garlic Chickpeas with Spinach.md');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    expect(persisted.recipes.map((recipe) => recipe.title).sort()).toEqual(['Lemon-Garlic Chickpeas with Spinach', 'Placeholder']);
    expect(persisted.recipes.find((recipe) => recipe.title === 'Lemon-Garlic Chickpeas with Spinach')?.servings).toBe(6);
  }, 120000);

  it('D: resolves "Save that one" from two discussed dishes and keeps contextual Go ahead and Get it done on the intended task', async () => {
    const dishA = 'Mango Habanero Wings with a sticky sweet-heat glaze, roasted until crisp.';
    const script1 = [
      providerReply({ kind: 'reply', text: dishA }),
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'Saved the sushi rolls recipe to your Vault.' }),
    ];
    const harness1 = scriptedNetwork(script1);
    const vault1 = await createVault('Disposable SCR-01 Selection Vault');
    const app1 = await mountApp(harness1.network, vault1.title);
    await app1.send('Tell me about mango habanero wings.', /Mango Habanero Wings/);
    await app1.send('Now tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app1.send('Save that one to my Vault.', /Saved the sushi rolls recipe to your Vault/i, 20000);
    const saveTurn = harness1.turns[2] as Record<string, unknown>;
    const historyText = JSON.stringify(saveTurn['history'] ?? []);
    expect(historyText).toContain('Mango Habanero Wings');
    expect(historyText).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    expect(vault1.logs).toHaveLength(1);
    expect(vault1.logs[0]?.path).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
    const persisted1 = await loadVaultContent(createBrowserVaultAdapter(vault1.root));
    expect(persisted1.recipes.map((recipe) => recipe.title).sort()).toEqual([
      'Cooked Shrimp, Avocado & Cucumber Sushi Rolls',
      'Placeholder',
    ]);
    cleanup();

    // Go ahead after an explicit save offer on the existing application draft.
    settings = memorySettings();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    await hydrateAiSelections(settings);
    const vault2 = await createVault('Disposable SCR-01 Go Ahead Vault');
    const script2 = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft. Would you like me to save it to your Vault?' }),
    ];
    const harness2 = scriptedNetwork(script2);
    const app2 = await mountApp(harness2.network, vault2.title);
    await app2.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app2.send('That looks good. Make it a recipe.', /Would you like me to save it to your Vault\?/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    const turnsBeforeGoAhead = harness2.turns.length;
    await app2.send('Go ahead.', /saved successfully to the Vault/i, 20000);
    expect(harness2.turns.length).toBe(turnsBeforeGoAhead);
    expect(vault2.logs).toHaveLength(1);
    expect(harness2.state.imageQuoteCalls).toBe(0);
    cleanup();

    // Get it done after an assistant offer to turn the discussed recipe into a
    // draft and save it, with no draft yet.
    settings = memorySettings();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    await hydrateAiSelections(settings);
    const vault3 = await createVault('Disposable SCR-01 Get It Done Vault');
    const script3 = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({ kind: 'reply', text: 'I can turn that sushi recipe into a validated draft and save it to your Vault. Would you like me to proceed?' }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'Done — the sushi rolls recipe is saved.' }),
    ];
    const harness3 = scriptedNetwork(script3);
    const app3 = await mountApp(harness3.network, vault3.title);
    await app3.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app3.send('What can you do with that?', /Would you like me to proceed\?/i);
    await app3.send('Get it done and save it.', /Done — the sushi rolls recipe is saved\./i, 20000);
    expect(vault3.logs).toHaveLength(1);
    expect(vault3.logs[0]?.path).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
    const obs3 = harness3.turns[3]?.['observation'] as Record<string, unknown> | undefined;
    expect(obs3).toMatchObject({ tool: 'create_recipe_draft', ok: true });
    expect((obs3?.['data'] as Record<string, unknown> | undefined)?.['saved']).toBe(true);
    expect(harness3.state.imageQuoteCalls).toBe(0);
  }, 160000);

  it('D: applies a no-draft conversational serving correction through model-led handoff without regenerating from scratch', async () => {
    const vault = await createVault('Disposable SCR-01 No-draft Scale Vault');
    const sushiSix: GeneratedRecipeDraft = {
      ...SUSHI_DRAFT,
      servings: 6,
      description: 'Makes 3 rolls (about 24 pieces); serves 6.',
      ingredients: SUSHI_DRAFT.ingredients.map((ingredient) =>
        ingredient.amount !== undefined ? { ...ingredient, amount: ingredient.amount * 1.5 } : { ...ingredient }
      ),
    };
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: sushiSix },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I scaled the agreed sushi recipe to six servings in the draft.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Make it for six instead.', /scaled the agreed sushi recipe to six servings/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.turns).toHaveLength(3);
    expect(draftPanelText()).toContain('Serves 6');
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);
    await openDraftEditor();
    const ingredientsText = (await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value;
    expect(ingredientsText).toContain('1.5 cup short-grain sushi rice');
    expect(ingredientsText).toMatch(/12\s+cooked large shrimp/);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);
  }, 120000);

  it('E: ordinary culinary discussion never creates a draft or triggers generation, save or image work', async () => {
    const vault = await createVault('Disposable SCR-01 Discussion Vault');
    const script = [
      providerReply({ kind: 'reply', text: 'A great mandu filling balances juicy pork, sweet cabbage, aromatics and enough fat to stay tender.' }),
      providerReply({ kind: 'reply', text: 'Serve it with a crisp cucumber salad and a little chilli vinegar.' }),
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({ kind: 'reply', text: 'Brown rice works, though it will be less sticky and harder to roll; rinse it well and use a little extra water.' }),
      providerReply({ kind: 'reply', text: 'You are welcome!' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('What makes a great mandu filling?', /juicy pork, sweet cabbage/i);
    await app.send('What side dish would you serve with it?', /crisp cucumber salad/i);
    await app.send('I dont have a sushi recipe in my vault', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Can I use brown rice for that?', /Brown rice works/);
    await app.send('Thanks!', /You are welcome/);

    expect(harness.turns).toHaveLength(5);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(harness.state.imageGenerateCalls).toBe(0);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(vault.logs).toHaveLength(0);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    expect(persisted.recipes.map((recipe) => recipe.title)).toEqual(['Placeholder']);
  }, 120000);

  it('F: cancellation discards a late structured draft completion without creating or saving anything', async () => {
    const vault = await createVault('Disposable SCR-01 Cancel Vault');
    const pending = deferred<{ status: number; ok: boolean; data: unknown }>();
    const script = [providerReply({ kind: 'reply', text: SUSHI_PROSE })];
    const harness = scriptedNetwork(script, {
      turnOverride: (_body, index) => index === 1 ? pending.promise : undefined,
    });
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    fireEvent.change(app.composer, { target: { value: 'That looks good. Make it a recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const stop = await screen.findByTestId('shiso-stop');
    await waitFor(() => expect(harness.turns).toHaveLength(2));
    fireEvent.click(stop);
    await waitFor(() => expect(screen.queryByTestId('shiso-stop')).toBeNull());

    // The provider finishes after cancellation; the late tool request is dropped.
    pending.resolve({
      status: 200,
      ok: true,
      data: providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(harness.turns).toHaveLength(2);
  }, 120000);

  it('F: retries the same failed contextual request without duplicating the user turn or losing the recipe target', async () => {
    const vault = await createVault('Disposable SCR-01 Retry Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({ kind: 'reply', text: 'unused fallback for the first failed attempt' }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated sushi draft after retry.' }),
    ];
    const harness = scriptedNetwork(script, {
      turnOverride: (_body, index) => index === 1 ? {
        status: 503,
        ok: false,
        data: { ok: false, code: 'provider_unavailable', message: 'The selected provider is temporarily unavailable.' },
      } : undefined,
    });
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    fireEvent.change(app.composer, { target: { value: 'That looks good. Make it a recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    const retry = await screen.findByTestId('shiso-retry', {}, { timeout: 15000 });
    expect(screen.getByText(/temporarily unavailable/i)).toBeTruthy();
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    fireEvent.click(retry);
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 20000 });
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);
    expect(harness.turns).toHaveLength(4);
    expect(screen.getAllByText('That looks good. Make it a recipe.')).toHaveLength(1);
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.recipeGenerateCalls).toBe(0);
  }, 120000);

  it('F: asks one useful question when two recipes are possible and rejects a conflicting draft against the active task', async () => {
    const vault = await createVault('Disposable SCR-01 Ambiguity Vault');
    const ambiguousScript = [
      providerReply({ kind: 'reply', text: `${SUSHI_PROSE}\n\nI also have a Mango Habanero Wings idea with a sticky sweet-heat glaze.` }),
      providerReply({ kind: 'reply', text: 'Which recipe do you mean — the Cooked Shrimp, Avocado & Cucumber Sushi Rolls or the Mango Habanero Wings? Tell me which one to save.' }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I have the Cooked Shrimp, Avocado & Cucumber Sushi Rolls draft ready. It is still unsaved; would you like me to save it?' }),
    ];
    const harness = scriptedNetwork(ambiguousScript);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Compare sushi rolls and mango habanero wings for me.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Save that one to my Vault.', /Which recipe do you mean/i, 15000);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.turns).toHaveLength(2);
    // Answering the clarification is a new current turn: it selects the target
    // through the model handoff but does not inherit or widen save authorization.
    await app.send('The sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls draft ready/i, 15000);
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(harness.turns).toHaveLength(4);
    expect(vault.logs).toHaveLength(0);
    const turnsBeforeClarifiedSave = harness.turns.length;
    await app.send('Save it.', /Recipe saved successfully to the Vault/i, 15000);
    expect(harness.turns.length).toBe(turnsBeforeClarifiedSave);
    expect(vault.logs).toHaveLength(1);
    expect(vault.logs[0]?.path).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
    cleanup();

    // A stale/mistaken provider proposal for a different dish cannot replace the
    // active conversation draft. This binds the creation task deterministically.
    settings = memorySettings();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    await hydrateAiSelections(settings);
    const vault2 = await createVault('Disposable SCR-01 Identity Vault');
    const conflictingDraft: GeneratedRecipeDraft = {
      title: 'Lemon Chicken Skillet',
      servings: 2,
      ingredients: [{ amount: 2, name: 'chicken breasts' }, { amount: 1, name: 'lemon' }],
      steps: [{ text: 'Cook the chicken and lemon.' }],
    };
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The validated sushi draft is ready.' }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: conflictingDraft },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I kept the existing sushi draft unchanged.' }),
    ];
    const harness2 = scriptedNetwork(script);
    const app2 = await mountApp(harness2.network, vault2.title);
    await app2.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app2.send('That looks good. Make it a recipe.', /validated sushi draft is ready/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await app2.send('Which side would you serve with this?', /existing draft was kept unchanged/i, 20000);
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);
    expect(draftPanelText()).not.toContain('Lemon Chicken Skillet');
    const conflictObservation = harness2.turns[4]?.['observation'] as Record<string, unknown> | undefined;
    expect(conflictObservation).toMatchObject({ tool: 'create_recipe_draft', ok: false, code: 'edit_rejected' });
    expect(String(conflictObservation?.['message'] ?? '')).toMatch(/conflicts with the active .*Cooked Shrimp/i);
    expect(vault2.logs).toHaveLength(0);
  }, 160000);

  it('F: saves exactly once under duplicate activation and preserves collision protection', async () => {
    const vault = await createVault('Disposable SCR-01 Duplicate Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The validated sushi draft is ready.' }),
      providerReply({ kind: 'reply', text: 'That recipe is already saved in the Vault.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /validated sushi draft is ready/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    const saveButton = screen.getByTestId('shiso-created-save');
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    await screen.findByText(/Recipe saved successfully to the Vault/i, {}, { timeout: 15000 });
    expect(vault.logs).toHaveLength(1);
    const writesAfterFirstSave = vault.logs.length;
    await app.send('Save it.', /already saved in the Vault/i, 15000);
    expect(vault.logs).toHaveLength(writesAfterFirstSave);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    cleanup();

    // Existing same-title file is never overwritten, auto-renamed or silently replaced.
    settings = memorySettings();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    await hydrateAiSelections(settings);
    const vault2 = await createVault('Disposable SCR-01 Collision Vault');
    const collisionPath = join(vault2.rootPath, 'Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
    await writeFile(collisionPath, '---\ntitle: "Existing Sushi"\n---\n# Existing Sushi\n', 'utf8');
    const harness2 = scriptedNetwork([
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The validated sushi draft is ready.' }),
    ]);
    const app2 = await mountApp(harness2.network, vault2.title);
    await app2.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app2.send('That looks good. Make it a recipe.', /validated sushi draft is ready/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await app2.send('Save it.', /A recipe with that name already exists/i, 15000);
    expect(await readFile(collisionPath, 'utf8')).toContain('# Existing Sushi');
    expect(vault2.logs).toHaveLength(0);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);
  }, 160000);

  it('F: isolates the tool-created draft across conversation and Vault switches and discards a stale late completion', async () => {
    function ScopeHost({
      network,
      settings: hostSettings,
    }: {
      readonly network: NetworkAdapter;
      readonly settings: SettingsAdapter;
    }) {
      const shiso = useShiso();
      const [scope, setScope] = useState('vault:a');
      const [conversation, setConversation] = useState('global:main');
      return (
        <>
          <button type="button" onClick={() => shiso.open('global')}>open scoped shiso</button>
          <button type="button" onClick={() => setScope('vault:b')}>switch vault b</button>
          <button type="button" onClick={() => setScope('vault:a')}>switch vault a</button>
          <button type="button" onClick={() => setConversation('global:other')}>switch conversation b</button>
          <button type="button" onClick={() => setConversation('global:main')}>switch conversation a</button>
          <ShisoModal
            isOpen={shiso.isOpen}
            onClose={shiso.close}
            network={network}
            recipe={null}
            activeConversationKeyOverride={conversation}
            vaultScope={scope}
            settings={hostSettings}
            nutritionSession={null}
            nutritionRows={[]}
            nutritionReviewRows={[]}
            nutritionSummary={null}
            nutritionUnsaved={false}
            onSaveCreatedDraft={vi.fn(async () => undefined)}
          />
        </>
      );
    }

    const harness = scriptedNetwork([
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft for this conversation.' }),
      providerReply({ kind: 'reply', text: 'Unused.' }),
    ]);
    render(
      <ShisoEntryProvider>
        <ScopeHost network={harness.network} settings={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(screen.getByText('open scoped shiso'));
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Tell me about sushi rolls.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    fireEvent.change(composer, { target: { value: 'That looks good. Make it a recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 15000 });
    await waitFor(() => expect(draftPanelText()).toContain(SUSHI_DRAFT.title));
    // Close so the existing durability barrier flushes the bounded draft.
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());

    fireEvent.click(screen.getByText('switch conversation b'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch conversation a'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 10000 });
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);
    fireEvent.click(screen.getByLabelText('Close Shiso'));

    fireEvent.click(screen.getByText('switch vault b'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch vault a'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 10000 });
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);

    // Stale late completion: switch conversations while the provider request is
    // pending, then resolve it with a valid structured draft tool request.
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    cleanup();
    settings = memorySettings();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    await hydrateAiSelections(settings);
    const pending = deferred<{ status: number; ok: boolean; data: unknown }>();
    const staleHarness = scriptedNetwork([providerReply({ kind: 'reply', text: SUSHI_PROSE })], {
      turnOverride: (_body, index) => index === 1 ? pending.promise : undefined,
    });
    render(
      <ShisoEntryProvider>
        <ScopeHost network={staleHarness.network} settings={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(screen.getByText('open scoped shiso'));
    const staleComposer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(staleComposer, { target: { value: 'Tell me about sushi rolls.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    fireEvent.change(staleComposer, { target: { value: 'That looks good. Make it a recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(staleHarness.turns).toHaveLength(2));
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch conversation b'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    pending.resolve({
      status: 200,
      ok: true,
      data: providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(staleHarness.turns).toHaveLength(2);
  }, 160000);
});

describe('SCR-01-F1 — conversational recipe authority & identity repair', () => {
  it('never authorizes a save from an affirmative reply to unrelated, negated or conditional assistant prose', async () => {
    const vault = await createVault('Disposable SCR-01-F1 Prose Offer Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'You can save this later. Would you like me to make it spicier?' }),
      providerReply({ kind: 'reply', text: 'I will not save this unless you ask. Would you like me to make it spicier?' }),
      providerReply({ kind: 'reply', text: 'If you approve, I can save this later. Would you like me to make it spicier?' }),
      providerReply({ kind: 'reply', text: 'I kept the recipe unsaved.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /Would you like me to make it spicier\?/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await app.send('Yes.', /I will not save this unless you ask/i, 20000);
    await app.send('Yes.', /If you approve, I can save this later/i, 20000);
    await app.send('Yes.', /I kept the recipe unsaved/i, 20000);
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
  }, 160000);

  it('rejects stale and context-changed save offers after a new turn or a draft edit', async () => {
    // Stale offer after an unrelated intervening turn.
    const vault = await createVault('Disposable SCR-01-F1 Stale Offer Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft. Would you like me to save it to your Vault?' }),
      providerReply({ kind: 'reply', text: 'It serves four.' }),
      providerReply({ kind: 'reply', text: 'Nothing was saved.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /Would you like me to save it to your Vault\?/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await app.send('How many servings is it?', /It serves four/i, 20000);
    await app.send('Go ahead.', /Nothing was saved/i, 20000);
    expect(vault.logs).toHaveLength(0);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    cleanup();

    // A draft edit changes the bound revision and invalidates the pending offer.
    settings = memorySettings();
    resetShisoConversationPersistenceForTests();
    resetShisoConversationIndexForTests();
    await hydrateAiSelections(settings);
    const vault2 = await createVault('Disposable SCR-01-F1 Edited Draft Vault');
    const script2 = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft. Would you like me to save it to your Vault?' }),
      providerReply({ kind: 'reply', text: 'The edited draft is still unsaved.' }),
    ];
    const harness2 = scriptedNetwork(script2);
    const app2 = await mountApp(harness2.network, vault2.title);
    await app2.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app2.send('That looks good. Make it a recipe.', /Would you like me to save it to your Vault\?/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await openDraftEditor();
    const titleInput = (await screen.findByDisplayValue(SUSHI_DRAFT.title)) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'My Edited Sushi' } });
    await app2.send('Go ahead.', /The edited draft is still unsaved/i, 20000);
    expect(vault2.logs).toHaveLength(0);
    expect(screen.getByDisplayValue('My Edited Sushi')).toBeTruthy();
  }, 180000);

  it('rejects conditional or ambiguous direct save commands and keeps explicit compound commands working', async () => {
    const vault = await createVault('Disposable SCR-01-F1 Conditional Save Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft; nothing has been saved.' }),
      providerReply({ kind: 'reply', text: 'I did not save the conditional draft.' }),
      providerReply({ kind: 'reply', text: 'I did not save the withdrawn draft.' }),
      providerReply({ kind: 'reply', text: 'I did not save the ambiguous draft.' }),
      providerReply({ kind: 'reply', text: 'I did not save the alternative draft.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /nothing has been saved/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    const rejectedCommands: ReadonlyArray<readonly [string, RegExp]> = [
      ['If it looks good, save it.', /I did not save the conditional draft/i],
      ['Save it, unless I change my mind.', /I did not save the withdrawn draft/i],
      ['Maybe save it?', /I did not save the ambiguous draft/i],
      ['Save it or not.', /I did not save the alternative draft/i],
    ];
    for (const [command, expected] of rejectedCommands) {
      await app.send(command, expected, 20000);
    }
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    // An explicit owner command still saves immediately without another confirmation.
    await app.send('and save to vault', /Recipe saved successfully to the Vault/i, 20000);
    expect(vault.logs).toHaveLength(1);
    expect(vault.logs[0]?.path).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
  }, 180000);

  it('rejects an incorrect provider recipe for the agreed sushi proposal with zero draft or Vault writes', async () => {
    const vault = await createVault('Disposable SCR-01-F1 Wrong Recipe Vault');
    const chocolateCake = {
      title: 'Chocolate Cake',
      description: 'A rich chocolate layer cake.',
      servings: 8,
      ingredients: [
        { amount: 2, unit: 'cup', name: 'all-purpose flour' },
        { amount: 1, unit: 'cup', name: 'sugar' },
        { amount: 0.75, unit: 'cup', name: 'cocoa powder' },
      ],
      steps: [{ text: 'Bake the chocolate cake until a tester comes out clean.' }],
    };
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: chocolateCake },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I could not create that draft; nothing was saved.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Make it a recipe and save it.', /conflicts with the Cooked Shrimp/i, 20000);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(document.body.textContent).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    expect(persisted.recipes.map((recipe) => recipe.title)).toEqual(['Placeholder']);
    const failureObservation = harness.turns[2]?.['observation'] as Record<string, unknown> | undefined;
    expect(failureObservation).toMatchObject({ tool: 'create_recipe_draft', ok: false });
    expect(String(failureObservation?.['message'] ?? '')).toMatch(/conflicts with the Cooked Shrimp/i);
  }, 160000);

  it('materializes the approved proposal and discloses provider drift in quantities, units, optionality, yield and instructions', async () => {
    const vault = await createVault('Disposable SCR-01 Conversion Review Vault');
    const driftedSushi: GeneratedRecipeDraft = {
      ...SUSHI_DRAFT,
      description: 'Makes 4 rolls (about 32 pieces); serves 8.',
      servings: 8,
      ingredients: SUSHI_DRAFT.ingredients.map((ingredient) => {
        if (ingredient.name === 'water') return { ...ingredient, amount: 2 };
        if (ingredient.name === 'rice vinegar') return { ...ingredient, unit: 'cup' };
        if (ingredient.name === 'cooked large shrimp') return { ...ingredient, amount: 4 };
        if (ingredient.name === 'toasted sesame seeds') return { ...ingredient, optional: false };
        return { ...ingredient };
      }),
      steps: SUSHI_DRAFT.steps.map((step, index) => index === 1
        ? { ...step, text: 'Bake the rice in a hot oven for 45 minutes.' }
        : { ...step }),
    };
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: driftedSushi },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated editable draft.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /validated editable draft/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');

    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);
    expect(draftPanelText()).toContain('Serves 4');
    expect(draftPanelText()).not.toContain('Serves 8');
    const review = screen.getByTestId('shiso-conversion-review');
    expect(review.textContent).toMatch(/yield\/servings/i);
    expect(review.textContent).toMatch(/quantities/i);
    expect(review.textContent).toMatch(/units/i);
    expect(review.textContent).toMatch(/optionality/i);
    expect(review.textContent).toMatch(/instructions/i);
    expect(review.textContent).toMatch(/water: quantity 2 instead of agreed 1\.25/i);
    expect(review.textContent).toMatch(/rice vinegar: unit cup instead of agreed tbsp/i);
    expect(review.textContent).toMatch(/toasted sesame seeds: optionality required instead of agreed optional/i);
    expect(review.textContent).toMatch(/yield\/servings: draft gave 8 servings; agreed proposal has serves 4/i);

    const assistantBubbles = [...document.querySelectorAll('[data-shiso-bubble="assistant"]')]
      .map((node) => node.textContent ?? '');
    expect(assistantBubbles.some((text) => /Conversion review for "Cooked Shrimp, Avocado & Cucumber Sushi Rolls"/i.test(text))).toBe(true);
    const createObservation = harness.turns[2]?.['observation'] as Record<string, unknown> | undefined;
    expect(createObservation).toMatchObject({ tool: 'create_recipe_draft', ok: true });
    expect(String(createObservation?.['summary'] ?? '')).toMatch(/Conversion review for "Cooked Shrimp/i);

    await openDraftEditor();
    const ingredientsText = (await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value;
    const stepsText = (screen.getByLabelText(/Instructions · one step per line/) as HTMLTextAreaElement).value;
    expect(ingredientsText).toContain('1.25 cup water');
    expect(ingredientsText).toContain('1 tbsp rice vinegar');
    expect(ingredientsText).toContain('8 cooked large shrimp, tails removed and sliced lengthwise');
    expect(ingredientsText).toContain('1 tsp toasted sesame seeds (optional)');
    expect(ingredientsText).not.toContain('2 cup water');
    expect(ingredientsText).not.toContain('4 cooked large shrimp');
    expect(stepsText).toContain('Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.');
    expect(stepsText).toContain('Roll firmly with the mat, then cut into 8 pieces.');
    expect(stepsText).not.toContain('Bake the rice in a hot oven');
    fireEvent.click(screen.getByTestId('shiso-recipe-edit-done'));

    await app.send('and save to vault', /saved successfully to the Vault/i, 20000);
    expect(vault.logs.filter((entry) => entry.path.endsWith(`${SUSHI_DRAFT.title}.md`))).toHaveLength(1);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(saved?.servings).toBe(4);
    expect(saved?.ingredients).toHaveLength(10);
    expect(saved?.ingredients.map((ingredient) => ingredient.original)).toEqual(expect.arrayContaining([
      '1.25 cup water',
      '1 tbsp rice vinegar',
      '8 cooked large shrimp tails removed and sliced lengthwise',
      '1 tsp toasted sesame seeds (optional)',
    ]));
    expect(saved?.ingredients.some((ingredient) => ingredient.original.includes('4 cooked large shrimp'))).toBe(false);
    expect(saved?.instructions).toHaveLength(6);
    expect(saved?.instructions[1]?.text).toContain('Rest covered for 10 minutes');
    expect(saved?.instructions.some((step) => step.text.includes('Bake the rice in a hot oven'))).toBe(false);
  }, 160000);

  it('fails closed without a draft when no complete conversational proposal exists to establish identity', async () => {
    const vault = await createVault('Disposable SCR-01-F1 No Proposal Vault');
    const script = [
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'This reply is not allowed to replace the failure report.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('That looks good. Make it a recipe.', /could not bind this draft to a complete recipe proposed/i, 20000);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    expect(persisted.recipes.map((recipe) => recipe.title)).toEqual(['Placeholder']);
  }, 120000);

  it('consumes one creation-save grant on the first distinct tool draft and writes no second recipe', async () => {
    const vault = await createVault('Disposable SCR-01-F1 Single Use Grant Vault');
    const scaledSushi = {
      ...SUSHI_DRAFT,
      description: 'Makes 4 rolls (about 32 pieces); serves 8.',
      servings: 8,
      ingredients: SUSHI_DRAFT.ingredients.map((ingredient) => (
        ingredient.amount !== undefined ? { ...ingredient, amount: ingredient.amount * 2 } : { ...ingredient }
      )),
    };
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: scaledSushi },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The recipe request was handled.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Make it a recipe and save it.', /The recipe request was handled/i, 30000);
    expect(vault.logs).toHaveLength(1);
    expect(vault.logs[0]?.path).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(saved?.servings).toBe(4);
    expect(saved?.ingredients).toHaveLength(10);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    const secondObservation = harness.turns[3]?.['observation'] as Record<string, unknown> | undefined;
    expect(secondObservation).toMatchObject({ tool: 'create_recipe_draft', ok: true });
    expect((secondObservation?.['data'] as Record<string, unknown> | undefined)?.['saved']).toBe(false);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    // The second provider draft scaled the recipe without a user serving request.
    // The approved proposal stays the source of truth and reports the drift.
    expect(draftPanelText()).toContain('Serves 4');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).not.toContain('Serves 8');
    const review = screen.getByTestId('shiso-conversion-review');
    expect(review.textContent).toMatch(/yield\/servings/i);
    expect(review.textContent).toMatch(/quantity/i);
  }, 160000);

  it('invalidates a pending save confirmation across conversation and Vault switches', async () => {
    const vault = await createVault('Disposable SCR-01-F1 Pending Scope Vault');
    const saveSpy = vi.fn(async () => undefined);
    function PendingScopeHost({
      network,
      settings: hostSettings,
    }: {
      readonly network: NetworkAdapter;
      readonly settings: SettingsAdapter;
    }) {
      const shiso = useShiso();
      const [scope, setScope] = useState('vault:a');
      const [conversation, setConversation] = useState('global:main');
      return (
        <>
          <button type="button" onClick={() => shiso.open('global')}>open scoped shiso</button>
          <button type="button" onClick={() => setScope('vault:b')}>switch vault b</button>
          <button type="button" onClick={() => setScope('vault:a')}>switch vault a</button>
          <button type="button" onClick={() => setConversation('global:other')}>switch conversation b</button>
          <button type="button" onClick={() => setConversation('global:main')}>switch conversation a</button>
          <ShisoModal
            isOpen={shiso.isOpen}
            onClose={shiso.close}
            network={network}
            recipe={null}
            activeConversationKeyOverride={conversation}
            vaultScope={scope}
            settings={hostSettings}
            nutritionSession={null}
            nutritionRows={[]}
            nutritionReviewRows={[]}
            nutritionSummary={null}
            nutritionUnsaved={false}
            onSaveCreatedDraft={saveSpy}
          />
        </>
      );
    }
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'Would you like me to save this draft to your Vault?' }),
      providerReply({ kind: 'reply', text: 'This draft remains unsaved after the conversation changed.' }),
      providerReply({ kind: 'reply', text: 'Would you like me to save this draft to your Vault?' }),
      providerReply({ kind: 'reply', text: 'This draft remains unsaved after the Vault changed.' }),
    ];
    const harness = scriptedNetwork(script);
    render(
      <ShisoEntryProvider>
        <PendingScopeHost network={harness.network} settings={settings} />
      </ShisoEntryProvider>,
    );
    fireEvent.click(screen.getByText('open scoped shiso'));
    let composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    const send = async (text: string, expected: RegExp) => {
      fireEvent.change(composer, { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await screen.findByText(expected, {}, { timeout: 20000 });
      await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), { timeout: 20000 });
    };
    await send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await send('That looks good. Make it a recipe.', /Would you like me to save this draft to your Vault\?/i);
    await screen.findByTestId('shiso-created-recipe-draft');

    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch conversation b'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch conversation a'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 10000 });
    composer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    await send('Go ahead.', /remains unsaved after the conversation changed/i);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(vault.logs).toHaveLength(0);

    await send('Can you save this?', /Would you like me to save this draft to your Vault\?/i);
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch vault b'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    fireEvent.click(screen.getByLabelText('Close Shiso'));
    fireEvent.click(screen.getByText('switch vault a'));
    fireEvent.click(screen.getByText('open scoped shiso'));
    await screen.findByTestId('shiso-created-recipe-draft', {}, { timeout: 10000 });
    composer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    await send('Go ahead.', /remains unsaved after the Vault changed/i);
    expect(saveSpy).not.toHaveBeenCalled();
    expect(vault.logs).toHaveLength(0);
  }, 180000);
});

describe('SCR-01-F2 — save-offer relevance and conversational Markdown compatibility', () => {
  it('never arms recipe-save authority from an unrelated save-time question and writes nothing on Yes', async () => {
    const vault = await createVault('Disposable SCR-01-F2 Save Time Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft. Should I save time?' }),
      providerReply({ kind: 'reply', text: 'Nothing was saved.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /Should I save time\?/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    await app.send('Yes.', /Nothing was saved/i, 20000);
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    expect(persisted.recipes.map((recipe) => recipe.title)).toEqual(['Placeholder']);
  }, 120000);

  it('converts the realistic Markdown sushi proposal and persists the exact recipe after explicit consent', async () => {
    const vault = await createVault('Disposable SCR-01-F2 Realistic Markdown Vault');
    const script = [
      providerReply({ kind: 'reply', text: REALISTIC_SUSHI_PROPOSAL }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'I created the validated draft. Would you like me to save it to your Vault?' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('That looks good. Make it a recipe.', /Would you like me to save it to your Vault\?/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(draftPanelText()).toContain(SUSHI_DRAFT.title);
    expect(draftPanelText()).toContain('Serves 4');
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    await openDraftEditor();
    const ingredientsText = (await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value;
    const stepsText = (screen.getByLabelText(/Instructions · one step per line/) as HTMLTextAreaElement).value;
    expect(ingredientsText).toContain('1 cup short-grain sushi rice');
    expect(ingredientsText).toContain('1.25 cup water');
    expect(ingredientsText).toContain('2 nori sheets');
    expect(ingredientsText).toMatch(/8\s+cooked large shrimp, tails removed and sliced lengthwise/);
    expect(ingredientsText).toMatch(/0\.5\s+ripe avocado, thinly sliced/);
    expect(ingredientsText).toContain('1 tsp toasted sesame seeds');
    expect(stepsText).toContain('Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.');
    expect(stepsText).toContain('Roll firmly with the mat, then cut into 8 pieces.');
    expect(vault.logs).toHaveLength(0);

    const turnsBeforeSave = harness.turns.length;
    await app.send('and save to vault', /Recipe saved successfully to the Vault/i, 20000);
    expect(harness.turns.length).toBe(turnsBeforeSave);
    expect(vault.logs).toHaveLength(1);
    expect(vault.logs[0]?.path).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls.md');
    expect(harness.state.imageQuoteCalls).toBe(0);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(saved).toBeDefined();
    expect(saved?.servings).toBe(4);
    expect(saved?.ingredients).toHaveLength(10);
    expect(saved?.ingredients.map((ingredient) => ingredient.original)).toEqual(expect.arrayContaining([
      '1 cup short-grain sushi rice',
      '2 nori sheets',
      '8 cooked large shrimp tails removed and sliced lengthwise',
      '0.5 ripe avocado thinly sliced',
      '1 tsp toasted sesame seeds (optional)',
    ]));
    expect(saved?.instructions).toHaveLength(6);
    expect(saved?.instructions[1].text).toContain('Rest covered for 10 minutes');
    expect(saved?.instructions[4].text).toContain('Roll firmly with the mat');
    expect(saved?.frontmatter?.codex_generated_provider).toBe('chatgpt-plan');
    expect(saved?.frontmatter?.codex_generated_model).toBe('gpt-plan-scripted-fixture');
    expect(persisted.recipes.map((recipe) => recipe.title).sort()).toEqual([
      'Cooked Shrimp, Avocado & Cucumber Sushi Rolls',
      'Placeholder',
    ]);
  }, 160000);
});

describe('SCR-01-F3 — provider-bound complete recipe context and end-to-end creation, save and image confirmation', () => {
  it('inspects the actual provider-bound prompt before returning a draft, then saves explicitly and completes image confirmation', async () => {
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
    const vault = await createVault('Disposable SCR-01-F3 Context Vault');
    const providerPrompts: string[] = [];
    const providerInspections: Array<{ completeRecipe: boolean; activeUserRequest: boolean }> = [];
    let turnNumber = 0;

    const onPrompt = (prompt: string): Record<string, unknown> => {
      providerPrompts.push(prompt);
      if (turnNumber === 0) {
        turnNumber = 1;
        return { kind: 'reply', text: LONG_SUSHI_RECIPE };
      }
      if (prompt.includes('=== TOOL RESULT')) {
        turnNumber += 1;
        return {
          kind: 'reply',
          text: 'I created the validated editable California-Style Sushi Rolls draft. It remains unsaved until you ask me to save it.',
        };
      }
      turnNumber += 1;
      const completeRecipe = [
        LONG_SUSHI_RECIPE,
        ...LONG_SUSHI_SENTINELS,
      ].every((part) => prompt.includes(part));
      const activeUserRequest = prompt.includes('User: Looks good, generate the recipe with an image.');
      providerInspections.push({ completeRecipe, activeUserRequest });
      if (!completeRecipe || !activeUserRequest) {
        return {
          kind: 'reply',
          text: 'The recipe above was cut off before the rolling and serving steps, so I cannot generate a complete recipe from it as-is.',
        };
      }
      return {
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: LONG_SUSHI_DRAFT },
      };
    };

    const provider: AiProvider = {
      id: 'gemini',
      name: 'SCR-01-F3 provider-boundary fixture',
      capabilities: {
        reasoning: true,
        structuredOutput: true,
        recipeGeneration: false,
        webSearch: false,
      },
      isAvailable: () => true,
      testConnection: async () => true,
      generate: async () => {
        throw new Error('Unexpected flattened generate() call in structured fixture');
      },
      generateStructured: async <T,>(prompt: string): Promise<T> => onPrompt(prompt) as T,
    };
    const registry = [{
      provider,
      defaultCapabilities: { ...provider.capabilities },
      enabled: true,
      defaultFallback: true,
    }];

    const harness = scriptedNetwork([], {
      turnOverride: async (body) => {
        const parsed = readShisoTurnRequest(body);
        if (!parsed) {
          return { status: 400, ok: false, data: { ok: false, message: 'Invalid Shiso turn request.' } };
        }
        const result = await runShisoTurn(parsed, {
          registry,
          userSelection: undefined,
          now: new Date('2026-12-20T12:00:00Z'),
          timeZone: 'UTC',
        });
        return { status: 200, ok: true, data: result };
      },
    });
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about California-Style Sushi Rolls.', new RegExp(LONG_SUSHI_DRAFT.title), 20000);
    expect(providerPrompts).toHaveLength(1);
    expect(vault.logs).toHaveLength(0);

    await app.send('Looks good, generate the recipe with an image.', /validated editable California-Style Sushi Rolls draft/i, 30000);
    expect(providerInspections).toEqual([{ completeRecipe: true, activeUserRequest: true }]);
    expect(providerPrompts).toHaveLength(3);
    const approvalPrompt = providerPrompts[1]!;
    expect(approvalPrompt).toContain(`Shiso: ${LONG_SUSHI_RECIPE}`);
    for (const part of [LONG_SUSHI_RECIPE, ...LONG_SUSHI_SENTINELS]) {
      expect(approvalPrompt).toContain(part);
    }
    expect(approvalPrompt).toContain('User: Looks good, generate the recipe with an image.');

    await screen.findByTestId('shiso-created-recipe-draft');
    expect(draftPanelText()).toContain(LONG_SUSHI_DRAFT.title);
    // The agreed yield is a range (serves 4 to 6); the provider's invented
    // single serving count was not applied, and the difference is disclosed.
    expect(draftPanelText()).toContain('serves 4 to 6');
    expect(draftPanelText()).not.toContain('Serves 6');
    expect(screen.getByTestId('shiso-conversion-review').textContent).toMatch(/yield\/servings/i);
    await openDraftEditor();
    const ingredientsText = (await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value;
    const stepsText = (screen.getByLabelText(/Instructions · one step per line/) as HTMLTextAreaElement).value;
    expect(ingredientsText).toContain('1 lb cooked lump crab meat, picked over for shells and flaked');
    expect(ingredientsText).toContain('1 tsp toasted sesame seeds');
    expect(stepsText).toContain('Roll firmly: lift the near edge of the mat and fold it over the filling');
    expect(stepsText).toContain('Cut each roll in half crosswise');
    expect(stepsText).toContain('Arrange the 32 pieces cut-side up on a chilled platter.');
    expect(stepsText).toContain('serve immediately with soy sauce, wasabi and pickled ginger');
    fireEvent.click(screen.getByTestId('shiso-recipe-edit-done'));
    expect(vault.logs).toHaveLength(0);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    // The requested image is quoted BEFORE any Vault save and requires explicit confirmation.
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1), { timeout: 15000 });
    expect(harness.generateBodies[0]?.['title']).toBe(LONG_SUSHI_DRAFT.title);
    await screen.findByTestId('shiso-image-preview', {}, { timeout: 15000 });
    expect(vault.logs).toHaveLength(0);

    const turnsBeforeSave = harness.turns.length;
    await app.send('and save to vault', /saved successfully to the Vault/i, 30000);
    expect(harness.turns.length).toBe(turnsBeforeSave);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(1);
    expect(vault.logs.filter((entry) => entry.path.endsWith(`${LONG_SUSHI_DRAFT.title}.md`))).toHaveLength(1);
    const finalMarkdown = await readFile(join(vault.rootPath, `${LONG_SUSHI_DRAFT.title}.md`), 'utf8');
    expect(finalMarkdown).toContain('Roll firmly: lift the near edge of the mat and fold it over the filling');
    expect(finalMarkdown).toContain('Arrange the 32 pieces cut-side up on a chilled platter.');
    expect(finalMarkdown).toContain('serve immediately with soy sauce, wasabi and pickled ginger');
    expect(finalMarkdown).toContain(`image: Assets/${LONG_SUSHI_DRAFT.title}.png`);
    expect(finalMarkdown).toContain('codex_generated_image');
    const finalContent = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const finalRecipe = finalContent.recipes.find((entry) => entry.title === LONG_SUSHI_DRAFT.title);
    expect(finalRecipe?.image).toBe(`Assets/${LONG_SUSHI_DRAFT.title}.png`);
    expect((await readFile(join(vault.rootPath, `Assets/${LONG_SUSHI_DRAFT.title}.png`))).length).toBeGreaterThan(0);
  }, 180000);
});


describe('UI-04 Culinary Studio — pre-save staged image and atomic recipe save', () => {
  it('stages the image before save, commits recipe + image together only on explicit Save, and verifies readback', async () => {
    const vault = await createVault('UI-04 Staged Image Vault');
    const script = [
      providerReply({ kind: 'reply', text: SUSHI_PROSE }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The working recipe is ready and the requested image is awaiting your provider confirmation in the working recipe panel.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Looks good. Generate the recipe with an image.', /awaiting your provider confirmation/i, 20000);

    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-image-requested')).toBeTruthy();
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Cooked Shrimp');

    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1), { timeout: 15000 });
    await screen.findByTestId('shiso-image-preview');
    expect(harness.generateBodies[0]?.['title']).toBe(SUSHI_DRAFT.title);
    expect(harness.generateBodies[0]?.['recipeContentHash']).toMatch(/^[0-9a-f]{64}$/);
    expect(vault.logs).toHaveLength(0);
    expect(await readdir(vault.rootPath, { recursive: true }).then((entries) => entries.map(String))).not.toContain(`Assets/${SUSHI_DRAFT.title}.png`);

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    const savedStatus = await screen.findByTestId('shiso-created-save-status', {}, { timeout: 20000 });
    expect(savedStatus.textContent).toMatch(/Recipe saved successfully to the Vault/i);
    expect(savedStatus.textContent).toMatch(/Image saved to Assets\//i);

    expect(vault.logs.filter((entry) => entry.path.endsWith(`${SUSHI_DRAFT.title}.md`))).toHaveLength(1);
    const markdown = await readFile(join(vault.rootPath, `${SUSHI_DRAFT.title}.md`), 'utf8');
    expect(markdown).toContain(`image: Assets/${SUSHI_DRAFT.title}.png`);
    expect(markdown).toContain('codex_generated_image');
    const assetBytes = await readFile(join(vault.rootPath, 'Assets', `${SUSHI_DRAFT.title}.png`));
    expect(assetBytes.length).toBeGreaterThan(0);
    const loaded = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = loaded.recipes.find((entry) => entry.title === SUSHI_DRAFT.title);
    expect(saved?.image).toBe(`Assets/${SUSHI_DRAFT.title}.png`);
    expect(saved?.ingredients).toHaveLength(10);
    expect(saved?.instructions).toHaveLength(6);
  }, 180000);

  it('recovers from an expired quote and a failed image generation without recreating the recipe, then saves recipe + image atomically and survives restart without duplicates', async () => {
    const vault = await createVault('UI-04 Recovery Vault');
    const script = [
      providerReply({
        kind: 'tool_request',
        tool: 'search_vault_recipes',
        args: { tool: 'search_vault_recipes', query: 'sushi', field: 'title', limit: 10 },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'No matching recipe. Full roll or sushi bowl?' }),
      providerReply({ kind: 'reply', text: REALISTIC_SUSHI_PROPOSAL }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The working recipe is ready. The image quote expired before confirmation, so nothing was generated yet.' }),
    ];
    const harness = scriptedNetwork(script, {
      imageQuoteForCall: (call, body) => {
        if (call !== 1) return undefined;
        return {
          ok: true,
          provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
          model: 'google/gemini-2.5-flash-image',
          credentialSource: 'session_only',
          costClass: 'paid',
          costLabel: 'Synthetic image charge',
          requiresConfirmation: true,
          confirmationToken: 'expired-confirm-token',
          confirmationExpiresAt: Date.now() - 5_000,
        };
      },
      imageGenerateForCall: (call) => call === 1 ? {
        status: 503,
        ok: false,
        data: { code: 'IMAGE_PROVIDER_TEMPORARILY_UNAVAILABLE', error: 'The image generation service is temporarily unavailable.' },
      } : undefined,
    });
    const app = await mountApp(harness.network, vault.title);
    await app.send('I don\'t have a sushi recipe in my Vault.', /No matching recipe\. Full roll or sushi bowl\?/);
    await app.send('Let\'s make a full roll.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(harness.state.imageQuoteCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);

    await app.send('Looks good. Generate the recipe with an image.', /working recipe is ready/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(0);
    expect(harness.state.imageQuoteCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(0);
    expect(vault.logs).toHaveLength(0);
    await screen.findByTestId('shiso-created-recipe-draft');
    const recipeId = screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-id');
    const revision = screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-revision');
    expect(recipeId).toBeTruthy();
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Cooked Shrimp');
    expect(screen.queryByTestId('shiso-image-confirm')).toBeNull();
    expect(screen.getByTestId('shiso-image-retry')).toBeTruthy();

    // Exact approved quantities, optional ingredients and complete method survive conversion.
    await openDraftEditor();
    const ingredientsText = (await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement).value;
    const stepsText = (screen.getByLabelText(/Instructions · one step per line/) as HTMLTextAreaElement).value;
    expect(ingredientsText).toContain('1 cup short-grain sushi rice');
    expect(ingredientsText).toContain('1.25 cup water');
    expect(ingredientsText).toContain('1 tsp toasted sesame seeds (optional)');
    expect(ingredientsText).toMatch(/8\s+cooked large shrimp/);
    expect(ingredientsText).toMatch(/0\.5\s+ripe avocado/);
    expect(stepsText).toContain('Combine rice and water in a saucepan, bring to a boil, cover, and cook over low heat for 15 minutes. Rest covered for 10 minutes.');
    expect(stepsText).toContain('Roll firmly with the mat, then cut into 8 pieces.');
    fireEvent.click(screen.getByTestId('shiso-recipe-edit-done'));

    // Retry after expiry requests a fresh quote (still bounded to the same identity/revision).
    fireEvent.click(screen.getByTestId('shiso-image-retry'));
    await waitFor(() => expect(harness.state.imageQuoteCalls).toBe(2));
    await screen.findByTestId('shiso-image-confirm');
    expect(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-id')).toBe(recipeId);
    expect(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-revision')).toBe(revision);

    // First explicit confirmation dispatches ONE provider call which fails; the recipe stays intact.
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1));
    await screen.findByText(/temporarily unavailable/i);
    expect(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-id')).toBe(recipeId);
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Cooked Shrimp, Avocado & Cucumber Sushi Rolls');
    expect(screen.queryByTestId('shiso-image-preview')).toBeNull();
    expect(vault.logs).toHaveLength(0);
    expect(screen.getByTestId('shiso-image-retry')).toBeTruthy();

    // Retry after provider failure obtains a fresh quote (third), then explicit confirm generates preview.
    fireEvent.click(screen.getByTestId('shiso-image-retry'));
    await waitFor(() => expect(harness.state.imageQuoteCalls).toBe(3));
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(2));
    await screen.findByTestId('shiso-image-preview');
    expect(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-id')).toBe(recipeId);
    expect(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-revision')).toBe(revision);
    expect(vault.logs).toHaveLength(0);

    // All quote/generate payloads are bound to the working recipe + revision hash,
    // use the explicit draft scope (no vaultSessionId), and only generate after confirmation.
    const bodyRecipeHashes = new Set(harness.generateBodies.map((body) => String(body['recipeContentHash'])));
    expect(bodyRecipeHashes.size).toBe(1);
    expect(String([...bodyRecipeHashes][0])).toMatch(/^[0-9a-f]{64}$/);
    for (const body of harness.generateBodies) {
      expect(body['title']).toBe(SUSHI_DRAFT.title);
      expect(body['recipeId']).toBe(recipeId);
      expect(body['vaultSessionId']).toBeUndefined();
      expect(body['recipePath']).toBeUndefined();
    }

    // Explicit Save commits the complete recipe + staged image together.
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    const savedStatus = await screen.findByTestId('shiso-created-save-status', {}, { timeout: 20000 });
    expect(savedStatus.textContent).toMatch(/Recipe saved successfully to the Vault/);
    expect(savedStatus.textContent).toMatch(/Image saved to Assets\/Cooked Shrimp, Avocado & Cucumber Sushi Rolls\.png/);
    expect(harness.state.imageGenerateCalls).toBe(2);
    const markdownWrites = vault.logs.filter((entry) => entry.path.endsWith(`${SUSHI_DRAFT.title}.md`));
    expect(markdownWrites).toHaveLength(1);
    const markdown = await readFile(join(vault.rootPath, `${SUSHI_DRAFT.title}.md`), 'utf8');
    expect(markdown).toContain('1 tsp toasted sesame seeds');
    expect(markdown).toContain('(optional)');
    expect(markdown).toContain('Rest covered for 10 minutes');
    expect(markdown).toContain('Roll firmly with the mat, then cut into 8 pieces.');
    expect(markdown).toContain(`image: Assets/${SUSHI_DRAFT.title}.png`);
    expect(markdown).toContain('codex_generated_image');
    const assetBytes = await readFile(join(vault.rootPath, 'Assets', `${SUSHI_DRAFT.title}.png`));
    expect(assetBytes.length).toBeGreaterThan(0);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(saved?.image).toBe(`Assets/${SUSHI_DRAFT.title}.png`);
    expect(saved?.ingredients).toHaveLength(10);
    expect(saved?.instructions).toHaveLength(6);
    expect(saved?.servings).toBe(4);

    // A repeated save command is an honest no-op and creates no duplicate recipe/asset.
    const writesBeforeRepeat = vault.logs.length;
    await app.send('Save it to my Vault.', /already saved in the Vault\. No duplicate write was made/i, 20000);
    expect(vault.logs).toHaveLength(writesBeforeRepeat);
    expect((await readdir(vault.rootPath, { recursive: true })).map(String).filter((path) => path.endsWith('.md'))).toEqual(
      expect.arrayContaining(['Placeholder.md', `${SUSHI_DRAFT.title}.md`]),
    );
    expect((await readdir(vault.rootPath, { recursive: true })).map(String).filter((path) => path.endsWith('.md'))).toHaveLength(2);

    // Restart persistence: a fresh App instance reloads the committed recipe + image from the same Vault.
    cleanup();
    const restarted = await mountApp(harness.network, vault.title);
    expect(restarted.composer).toBeTruthy();
    const reloaded = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const reloadedRecipe = reloaded.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(reloadedRecipe?.image).toBe(`Assets/${SUSHI_DRAFT.title}.png`);
    expect((await readFile(join(vault.rootPath, 'Assets', `${SUSHI_DRAFT.title}.png`))).length).toBeGreaterThan(0);
    expect(vault.logs).toHaveLength(writesBeforeRepeat);
  }, 240000);

  it('refines the same working recipe, invalidates the stale staged preview/token, and lets Save commit the refined recipe without an image', async () => {
    const vault = await createVault('UI-04 Refinement Vault');
    const spicyDraft: GeneratedRecipeDraft = {
      ...SUSHI_DRAFT,
      description: 'Makes 2 spicy rolls (about 16 pieces); serves 4.',
      ingredients: [
        ...SUSHI_DRAFT.ingredients,
        { amount: 1, unit: 'tbsp', name: 'gochujang' },
        { amount: 1, unit: 'tsp', name: 'chili oil', optional: true },
      ],
      steps: [
        ...SUSHI_DRAFT.steps.slice(0, 4),
        { text: 'Mix the gochujang and chili oil into the shrimp filling, then roll firmly and cut into 8 pieces.' },
        ...SUSHI_DRAFT.steps.slice(5),
      ],
    };
    const script = [
      providerReply({ kind: 'reply', text: REALISTIC_SUSHI_PROPOSAL }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The working recipe is ready and the requested image is awaiting your provider confirmation.' }),
    ];
    const harness = scriptedNetwork(script, { recipeDrafts: [spicyDraft] });
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Looks good. Generate the recipe with an image.', /awaiting your provider confirmation/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    const recipeId = screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-id');
    expect(harness.state.imageQuoteCalls).toBe(1);
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1));
    await screen.findByTestId('shiso-image-preview');
    const firstQuoteHash = String(harness.generateBodies[0]?.['recipeContentHash']);
    expect(firstQuoteHash).toMatch(/^[0-9a-f]{64}$/);

    // Refinement keeps the same working-recipe identity, advances revision, invalidates old preview/token,
    // and requests a fresh quote for the new revision.
    await app.send('Make it spicy.', /updated the existing Cooked Shrimp, Avocado & Cucumber Sushi Rolls draft/i, 20000);
    expect(harness.state.recipeGenerateCalls).toBe(1);
    expect(harness.state.imageGenerateCalls).toBe(1);
    await waitFor(() => expect(harness.state.imageQuoteCalls).toBe(2));
    await screen.findByTestId('shiso-image-confirm');
    expect(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-id')).toBe(recipeId);
    expect(Number(screen.getByTestId('shiso-created-recipe-draft').getAttribute('data-recipe-revision'))).toBeGreaterThan(1);
    expect(screen.queryByTestId('shiso-image-preview')).toBeNull();
    expect(harness.state.previewDeletes.some((path) => path.includes('scr01-preview-1'))).toBe(true);
    expect(draftPanelText()).toContain('gochujang');
    expect(draftPanelText()).toContain('chili oil');
    expect(harness.quoteBodies).toHaveLength(2);
    expect(harness.quoteBodies[0]?.['recipeId']).toBe(recipeId);
    expect(harness.quoteBodies[1]?.['recipeId']).toBe(recipeId);
    expect(harness.quoteBodies[1]?.['recipeContentHash']).not.toBe(harness.quoteBodies[0]?.['recipeContentHash']);
    expect(harness.state.imageGenerateCalls).toBe(1);

    // Explicit Save while the new quote is unconfirmed saves the refined recipe without an image.
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    const savedStatus = await screen.findByTestId('shiso-created-save-status', {}, { timeout: 20000 });
    expect(savedStatus.textContent).toMatch(/saved successfully to the Vault without an image/i);
    expect(harness.state.imageGenerateCalls).toBe(1);
    expect(vault.logs.filter((entry) => entry.path.endsWith(`${SUSHI_DRAFT.title}.md`))).toHaveLength(1);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    const saved = persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title);
    expect(saved?.image).toBeUndefined();
    expect(saved?.ingredients.some((ingredient) => ingredient.name === 'gochujang')).toBe(true);
    expect(saved?.ingredients.some((ingredient) => ingredient.original.includes('chili oil') && ingredient.original.includes('(optional)'))).toBe(true);
    expect(saved?.instructions.some((step) => step.text.includes('gochujang'))).toBe(true);
    const markdown = await readFile(join(vault.rootPath, `${SUSHI_DRAFT.title}.md`), 'utf8');
    expect(markdown).toContain('gochujang');
    expect(markdown).not.toContain('image:');
    expect((await readdir(vault.rootPath, { recursive: true })).map(String).some((path) => path.startsWith('Assets/'))).toBe(false);
  }, 200000);

  it('Save without image discards the staged preview; a later "Try the image again." targets the exact saved recipe without creating a duplicate', async () => {
    const vault = await createVault('UI-04 Saved-Retry Vault');
    const script = [
      providerReply({ kind: 'reply', text: REALISTIC_SUSHI_PROPOSAL }),
      providerReply({
        kind: 'tool_request',
        tool: 'create_recipe_draft',
        args: { tool: 'create_recipe_draft', draft: SUSHI_DRAFT },
        tool_calls_used: 1,
      }),
      providerReply({ kind: 'reply', text: 'The working recipe is ready and the requested image is awaiting your provider confirmation.' }),
    ];
    const harness = scriptedNetwork(script);
    const app = await mountApp(harness.network, vault.title);
    await app.send('Tell me about sushi rolls.', /Cooked Shrimp, Avocado & Cucumber Sushi Rolls/);
    await app.send('Looks good. Generate the recipe with an image.', /awaiting your provider confirmation/i, 20000);
    await screen.findByTestId('shiso-created-recipe-draft');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(1));
    await screen.findByTestId('shiso-image-preview');
    expect(vault.logs).toHaveLength(0);

    // Explicit "Save without image" saves only the complete recipe and discards the preview/token.
    fireEvent.click(screen.getByTestId('shiso-created-save-without-image'));
    const savedStatus = await screen.findByTestId('shiso-created-save-status', {}, { timeout: 20000 });
    expect(savedStatus.textContent).toMatch(/saved successfully to the Vault without an image/i);
    expect(vault.logs.filter((entry) => entry.path.endsWith(`${SUSHI_DRAFT.title}.md`))).toHaveLength(1);
    expect((await readdir(vault.rootPath, { recursive: true })).map(String).some((path) => path.startsWith('Assets/'))).toBe(false);
    expect(harness.state.previewDeletes.some((path) => path.includes('scr01-preview-1'))).toBe(true);
    const savedMarkdown = await readFile(join(vault.rootPath, `${SUSHI_DRAFT.title}.md`), 'utf8');
    expect(savedMarkdown).not.toContain('image:');

    // A later image retry targets the exact canonical saved recipe (no duplicate recipe).
    await app.send('Try the image again.', /awaiting your provider confirmation/i, 20000);
    await screen.findByTestId('shiso-image-panel');
    expect(harness.state.imageQuoteCalls).toBe(2);
    expect(harness.state.imageGenerateCalls).toBe(1);
    const savedRecipeMarkdown = await readFile(join(vault.rootPath, `${SUSHI_DRAFT.title}.md`), 'utf8');
    const savedHash = createHash('sha256').update(savedRecipeMarkdown).digest('hex');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(harness.state.imageGenerateCalls).toBe(2), { timeout: 15000 });
    await screen.findByTestId('shiso-image-preview');
    const retryBody = harness.generateBodies[1]!;
    expect(retryBody['title']).toBe(SUSHI_DRAFT.title);
    expect(retryBody['recipePath']).toBe(`${SUSHI_DRAFT.title}.md`);
    expect(retryBody['recipeContentHash']).toBe(savedHash);
    expect(retryBody['vaultSessionId']).toEqual(expect.any(String));
    expect(String(retryBody['vaultSessionId'])).not.toBe('');

    // Existing canonical image save attaches the image to the SAME recipe file (no duplicate recipe).
    fireEvent.click(screen.getByTestId('shiso-image-save'));
    await screen.findAllByText(/Image saved to Assets\//i, {}, { timeout: 20000 });
    expect(vault.logs.filter((entry) => entry.path.endsWith(`${SUSHI_DRAFT.title}.md`))).toHaveLength(2);
    const finalMarkdown = await readFile(join(vault.rootPath, `${SUSHI_DRAFT.title}.md`), 'utf8');
    expect(finalMarkdown).toContain(`image: Assets/${SUSHI_DRAFT.title}.png`);
    const assets = await readdir(join(vault.rootPath, 'Assets'));
    expect(assets).toContain(`${SUSHI_DRAFT.title}.png`);
    const persisted = await loadVaultContent(createBrowserVaultAdapter(vault.root));
    expect(persisted.recipes.filter((recipe) => recipe.title === SUSHI_DRAFT.title)).toHaveLength(1);
    expect(persisted.recipes.find((recipe) => recipe.title === SUSHI_DRAFT.title)?.image).toBe(`Assets/${SUSHI_DRAFT.title}.png`);
    expect((await readdir(vault.rootPath, { recursive: true })).map(String).filter((path) => path.endsWith('.md'))).toHaveLength(2);
  }, 240000);
});
