// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import App from '../../src/App';
import { ShisoEntryProvider } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { NUTRITION_PRODUCT_ACCESS_VERSION } from '../../src/core/nutritionV2/nutritionProductAccess';
import { resetShisoConversationPersistenceForTests } from '../../src/application/shisoConversationPersistence';
import { resetShisoConversationIndexForTests } from '../../src/application/shisoConversationIndex';

const settingsValues = new Map<string, unknown>();
const settings: SettingsAdapter = {
  get: async <T = unknown>(key: string) => settingsValues.get(key) as T | undefined,
  set: async <T = unknown>(key: string, value: T) => { settingsValues.set(key, value); },
  remove: async (key: string) => { settingsValues.delete(key); },
};

const blockedCanonicalReads = new Set<string>();

class DiskFileHandle {
  readonly kind = 'file' as const;
  constructor(readonly name: string, private readonly path: string) {}
  async getFile() {
    if (blockedCanonicalReads.has(this.path)) {
      throw Object.assign(new Error('EACCES: canonical Markdown unreadable'), { code: 'EACCES' });
    }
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
    const entries = await readdir(this.path, { withFileTypes: true }).catch(() => []);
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
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
}

class AuthoritativeDiskDirectoryHandle extends DiskDirectoryHandle {
  supportsAuthoritativeConditionalWrite(): boolean { return true; }
  supportsConditionalWrite(): boolean { return true; }
  markUnreadable(relativePath: string): void {
    blockedCanonicalReads.add(join((this as unknown as { path: string }).path, relativePath));
  }
  async writeTextIfUnchangedAt(relativePath: string, content: string, expected: string): Promise<void> {
    const target = join((this as unknown as { path: string }).path, relativePath);
    const current = await readFile(target, 'utf8');
    if (current !== expected) throw new Error('The recipe changed on disk; the conditional write was not applied.');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}

function capturingNetwork(
  script: readonly unknown[],
  otherResponses: Readonly<Record<string, unknown>>,
): {
  readonly network: NetworkAdapter;
  readonly turns: Array<Record<string, unknown>>;
  readonly state: { quoteCalls: number; generateCalls: number };
  readonly generateBodies: Array<Record<string, unknown>>;
} {
  let index = 0;
  const turns: Array<Record<string, unknown>> = [];
  const generateBodies: Array<Record<string, unknown>> = [];
  const state = { quoteCalls: 0, generateCalls: 0 };
  const response = async (path: string, body?: unknown) => {
    if (path === '/api/shiso/turn') {
      turns.push((body ?? {}) as Record<string, unknown>);
      const data = script[Math.min(index, script.length - 1)];
      index += 1;
      return { status: 200, ok: true, data };
    }
    if (path === '/api/recipes/image/quote') {
      state.quoteCalls += 1;
      return { status: 200, ok: true, data: otherResponses[path] ?? { ok: true } };
    }
    if (path === '/api/recipes/image/generate') {
      state.generateCalls += 1;
      const record = (body ?? {}) as Record<string, unknown>;
      generateBodies.push(record);
      return {
        status: 200,
        ok: true,
        data: {
          token: `preview-${state.generateCalls}`,
          contentType: 'image/png',
          provider: 'openrouter-image',
          model: 'google/gemini-2.5-flash-image',
          recipeContentHash: String(record['recipeContentHash'] ?? ''),
          vaultSessionId: String(record['vaultSessionId'] ?? ''),
          expiresAt: Date.now() + 120_000,
        },
      };
    }
    return { status: 200, ok: true, data: otherResponses[path] ?? { ok: true, access: 'entitled', available: true } };
  };
  return {
    network: {
      post: response as NetworkAdapter['post'],
      get: response as NetworkAdapter['get'],
      getBytes: async (path: string) => {
        if (path.includes('/preview/')) return { status: 200, ok: true, bytes: new Uint8Array([137, 80, 78, 71]), contentType: 'image/png' };
        return { status: 404, ok: false };
      },
      request: async (request) => response(request.path, request.body) as never,
    },
    turns,
    state,
    generateBodies,
  };
}

const roots: string[] = [];

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  resetShisoConversationPersistenceForTests();
  resetShisoConversationIndexForTests();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  settingsValues.clear();
  blockedCanonicalReads.clear();
  delete (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker;
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

const before = [
  '---', 'title: "Lemon Herb Trout"', 'tags:', '  - food/recipes',
  'category: Dinner', 'servings: 2', '---', '# Lemon Herb Trout',
  '## Ingredients', '- 2 trout fillets', '- 1 lemon',
  '## Instructions', '1. Roast until flaky.', '',
].join('\n');

async function mountAppWithImage(root: DiskDirectoryHandle, options: { replyText?: string; replyPattern?: RegExp } = {}) {
  await hydrateAiSelections(settings);
  const replyText = options.replyText ?? 'Lemon Herb Trout is the only confirmed missing-image recipe.';
  const captured = capturingNetwork([
    { ok: true, kind: 'tool_request', tool: 'inventory_vault_images', args: { tool: 'inventory_vault_images', status: 'missing', offset: 0, limit: 20 } },
    { ok: true, kind: 'reply', text: replyText, proposals: [] },
    { ok: true, kind: 'tool_request', tool: 'generate_recipe_image', args: { tool: 'generate_recipe_image', operation: 'generate' } },
    { ok: true, kind: 'reply', text: 'Image request evaluated.', proposals: [] },
  ], {
    '/api/nutrition/product-access': { ok: true, version: NUTRITION_PRODUCT_ACCESS_VERSION, tier: 'ai_advanced' },
    '/api/providers': { providers: [] },
    '/api/recipes/image/quote': {
      ok: true,
      provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
      model: 'google/gemini-2.5-flash-image',
      credentialSource: 'session_only',
      costClass: 'paid',
      costLabel: 'Synthetic approval',
      requiresConfirmation: true,
      confirmationToken: 'test-token',
      confirmationExpiresAt: Date.now() + 120_000,
    },
  });
  // Wrap image dispatch so we can observe actual provider invocation counts.
  const originalPost = captured.network.post;
  let providerCalls = 0;
  captured.network.post = (async (path: string, body?: unknown, opts?: unknown) => {
    if (path === '/api/recipes/image/generate') {
      providerCalls += 1;
    }
    if (path === '/api/shiso/turn' && (body as Record<string, unknown> | undefined)?.['observation']) {
      // keep scripted turn flow unchanged
    }
    return await originalPost(path, body, opts);
  }) as never;

  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => root;
  render(
    <ShisoEntryProvider>
      <App shisoNetworkAdapterOverride={captured.network} shisoSettingsAdapterOverride={settings} />
    </ShisoEntryProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }, { timeout: 15000 }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }, { timeout: 15000 }));
  await screen.findByText(/Connected live to vault "/, {}, { timeout: 15000 });
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }, { timeout: 15000 }));
  const composer = await screen.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
  fireEvent.change(composer, { target: { value: 'Which recipes have no images?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(options.replyPattern ?? /only confirmed missing-image recipe/i, {}, { timeout: 15000 });
  fireEvent.change(composer, { target: { value: 'generate them.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  return { captured, getProviderCalls: () => providerCalls };
}

describe('ASA-04-F2 actual App on-disk image authority', () => {
  for (const mode of ['image', 'body', 'removed', 'unreadable', 'unchanged'] as const) {
    it(`F2-01 App direct storage ${mode}`, async () => {
      const rootPath = await mkdtemp(join('/tmp', 'tkc-asa04f2-app-'));
      roots.push(rootPath);
      const recipePath = join(rootPath, 'Recipes', 'Lemon Herb Trout.md');
      await mkdir(dirname(recipePath), { recursive: true });
      await writeFile(recipePath, before, 'utf8');
      const root = new AuthoritativeDiskDirectoryHandle('Disposable F2 Native Disk Vault', rootPath);
      const { captured, getProviderCalls } = await mountAppWithImage(root);
      await screen.findByTestId('shiso-image-confirm', {}, { timeout: 15000 });
      expect(captured.state.generateCalls).toBe(0);
      if (mode === 'image') {
        await writeFile(recipePath, before.replace('category: Dinner', 'category: Dinner\nimage: Assets/Trout.png'), 'utf8');
      } else if (mode === 'body') {
        await writeFile(recipePath, before.replace('Roast until flaky.', 'OWNER DISK BODY EDIT.'), 'utf8');
      } else if (mode === 'removed') {
        await rm(recipePath, { force: true });
      } else if (mode === 'unreadable') {
        root.markUnreadable('Recipes/Lemon Herb Trout.md');
      }
      fireEvent.click(screen.getByTestId('shiso-image-confirm'));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
      if (mode === 'unchanged') {
        expect(getProviderCalls()).toBe(1);
        expect(captured.state.generateCalls).toBe(1);
      } else {
        expect(getProviderCalls()).toBe(0);
        expect(captured.state.generateCalls).toBe(0);
        if (mode === 'unreadable') {
          expect(await readFile(recipePath, 'utf8')).toBe(before);
        } else {
          expect(await readFile(recipePath, 'utf8').catch(() => null)).not.toBe(before);
        }
      }
    }, 120000);
  }

  it('F2-01 App mixed batch: disk-stale target skipped while unchanged target receives exactly one call', async () => {
    const rootPath = await mkdtemp(join('/tmp', 'tkc-asa04f2-batch-'));
    roots.push(rootPath);
    const firstPath = join(rootPath, 'Recipes', 'Basil Beans.md');
    const secondPath = join(rootPath, 'Recipes', 'Cumin Rice.md');
    await mkdir(dirname(firstPath), { recursive: true });
    const firstMarkdown = before.replaceAll('Lemon Herb Trout', 'Basil Beans');
    const secondMarkdown = before.replaceAll('Lemon Herb Trout', 'Cumin Rice');
    await writeFile(firstPath, firstMarkdown, 'utf8');
    await writeFile(secondPath, secondMarkdown, 'utf8');
    const root = new AuthoritativeDiskDirectoryHandle('Disposable F2 Native Batch Vault', rootPath);
    const { captured, getProviderCalls } = await mountAppWithImage(root, {
      replyText: 'Basil Beans and Cumin Rice are the confirmed missing-image recipes.',
      replyPattern: /confirmed missing-image recipes/i,
    });
    await screen.findByTestId('shiso-image-batch-approval', {}, { timeout: 15000 });
    expect(captured.state.quoteCalls).toBe(2);
    expect(captured.state.generateCalls).toBe(0);
    await writeFile(firstPath, firstMarkdown.replace('category: Dinner', 'category: Dinner\nimage: Assets/Trout.png'), 'utf8');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-save-all', {}, { timeout: 15000 });
    expect(getProviderCalls()).toBe(1);
    expect(captured.state.generateCalls).toBe(1);
    expect(captured.generateBodies.map((body) => body['title'])).toEqual(['Cumin Rice']);
    const targets = screen.getByTestId('shiso-image-batch-targets');
    expect(targets.textContent).toMatch(/Basil Beans/);
    expect(targets.textContent).toMatch(/failed|changed/i);
    expect(await readFile(firstPath, 'utf8')).toContain('image: Assets/Trout.png');
  }, 120000);

  it('F2-02 App browser FSA surfaces persistence limitation before any quote or dispatch', async () => {
    const rootPath = await mkdtemp(join('/tmp', 'tkc-asa04f2-browser-'));
    roots.push(rootPath);
    const recipePath = join(rootPath, 'Recipes', 'Lemon Herb Trout.md');
    await mkdir(dirname(recipePath), { recursive: true });
    await writeFile(recipePath, before, 'utf8');
    const root = new DiskDirectoryHandle('Disposable F2 Browser Vault', rootPath);
    const { captured, getProviderCalls } = await mountAppWithImage(root);
    await waitFor(() => expect(captured.turns.length).toBeGreaterThanOrEqual(4), { timeout: 15000 });
    const observation = captured.turns[3]?.['observation'] as Record<string, unknown> | undefined;
    expect(observation?.['tool']).toBe('generate_recipe_image');
    expect(observation?.['ok']).toBe(false);
    expect(String(observation?.['message'] ?? '')).toMatch(/Desktop Vault workflow/i);
    expect(captured.state.quoteCalls).toBe(0);
    expect(captured.state.generateCalls).toBe(0);
    expect(getProviderCalls()).toBe(0);
    expect(screen.queryByTestId('shiso-image-confirm')).toBeNull();
    expect(await readFile(recipePath, 'utf8')).toBe(before);
  }, 120000);
});
