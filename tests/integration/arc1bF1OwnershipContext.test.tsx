// @vitest-environment jsdom
/**
 * ARC-1B-F1 — real composition ownership/context regressions.
 *
 * No personal Vault, profile, credential or provider is contacted. Vault
 * directories are disposable /tmp fixtures and all provider responses are
 * deterministic in-test barriers.
 */
import React, { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import App from '../../src/App';
import { ShisoModal } from '../../src/components/ShisoModal';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import {
  BrowserSettingsAdapter,
  type StorageLike,
} from '../../src/platform/browser/BrowserSettingsAdapter';
import { loadShisoConversation } from '../../src/application/shisoConversationPersistence';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

const roots: string[] = [];

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function sharedStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
    get length() { return data.size; },
    key: (index) => [...data.keys()][index] ?? null,
  };
}

function reply(text: string) {
  return {
    status: 200,
    ok: true,
    data: { ok: true, kind: 'reply', text, proposals: [], model_invocations_used: 1, tool_calls_used: 0 },
  };
}

function toolRequest(tool: string, args: Record<string, unknown>) {
  return {
    status: 200,
    ok: true,
    data: {
      ok: true,
      kind: 'tool_request',
      tool,
      args: { tool, ...args },
      model_invocations_used: 1,
      tool_calls_used: 1,
    },
  };
}

function OpenShiso({ source = 'global' }: { readonly source?: 'global' | 'create' }) {
  const { open } = useShiso();
  useEffect(() => {
    open(source);
  }, [open, source]);
  return null;
}

async function sendIn(container: HTMLElement, message: string) {
  const scope = within(container);
  const composer = await scope.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
  fireEvent.change(composer, { target: { value: message } });
  fireEvent.click(scope.getByRole('button', { name: 'Send' }));
  await scope.findByText(`Reply: ${message}`, {}, { timeout: 15000 });
}

const genericResponses: Readonly<Record<string, unknown>> = {
  '/api/nutrition/product-access': { ok: true, access: 'entitled', available: true },
  '/api/providers': { providers: [] },
};

function globalReplyNetwork(): NetworkAdapter {
  return {
    post: async (path, body) => {
      if (path === '/api/shiso/turn') {
        const message = String((body as { user_message?: unknown } | undefined)?.user_message ?? 'message');
        return reply(`Reply: ${message}`) as never;
      }
      return { status: 200, ok: true, data: genericResponses[path] ?? { ok: true } } as never;
    },
    get: async (path) => ({ status: 200, ok: true, data: genericResponses[path] ?? { ok: true } }) as never,
    request: async (request) => ({ status: 200, ok: true, data: genericResponses[request.path] ?? { ok: true } }) as never,
  } as unknown as NetworkAdapter;
}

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
    const entries = await (await import('node:fs/promises')).readdir(this.path, { withFileTypes: true });
    for (const entry of entries) {
      const child = join(this.path, entry.name);
      yield entry.isDirectory() ? new DiskDirectoryHandle(entry.name, child) : new DiskFileHandle(entry.name, child);
    }
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.path, name);
    const entries = await (await import('node:fs/promises')).readdir(this.path, { withFileTypes: true });
    if (!entries.some((entry) => entry.name === name) && !options?.create) {
      const error = new Error(`Missing file: ${name}`);
      Object.defineProperty(error, 'name', { value: 'NotFoundError' });
      throw error;
    }
    if (options?.create && !entries.some((entry) => entry.name === name)) await writeFile(child, '', { flag: 'a' });
    return new DiskFileHandle(name, child);
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const child = join(this.path, name);
    try {
      return new DiskDirectoryHandle(name, child);
    } catch {
      if (!options?.create) throw new Error(`Missing directory: ${name}`);
      await mkdir(child, { recursive: true });
      return new DiskDirectoryHandle(name, child);
    }
  }
  async removeEntry(name: string) { await rm(join(this.path, name), { recursive: true, force: false }); }
  async queryPermission() { return 'granted' as const; }
  async requestPermission() { return 'granted' as const; }
}

function recipeMarkdown(title: string): string {
  return [
    '---', `title: "${title}"`, 'tags:', '  - food/recipes', 'category: Main Course', 'servings: 4', '---',
    `# ${title}`, '## Ingredients', '- 2 cups water', '## Instructions', '1. Simmer and serve.', '',
  ].join('\n');
}

describe('ARC-1B-F1 real composition authority', () => {
  it('P1: an overlapping replacement App owns the transcript and stale teardown cannot overwrite it', async () => {
    const storage = sharedStorage();
    const firstAdapter = new BrowserSettingsAdapter(storage);
    const secondAdapter = new BrowserSettingsAdapter(storage);
    const thirdAdapter = new BrowserSettingsAdapter(storage);
    const network = globalReplyNetwork();

    const first = render(
      <ShisoEntryProvider>
        <OpenShiso />
        <App shisoSettingsAdapterOverride={firstAdapter} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    await sendIn(first.container, 'message from App one');

    const second = render(
      <ShisoEntryProvider>
        <OpenShiso />
        <App shisoSettingsAdapterOverride={secondAdapter} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    expect(await within(second.container).findByText('message from App one')).toBeTruthy();
    await sendIn(second.container, 'message from App two');

    // The original App unmounts AFTER the replacement has published.
    first.unmount();

    const raw = await loadShisoConversation(new BrowserSettingsAdapter(storage), 'global');
    expect(raw?.entries.map((entry) => entry.text)).toEqual([
      'message from App one', 'Reply: message from App one',
      'message from App two', 'Reply: message from App two',
    ]);

    second.unmount();
    const third = render(
      <ShisoEntryProvider>
        <OpenShiso />
        <App shisoSettingsAdapterOverride={thirdAdapter} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    expect(await within(third.container).findByText('message from App one')).toBeTruthy();
    expect(within(third.container).getByText('message from App two')).toBeTruthy();
  }, 30000);

  it('C2: a Vault-dependent reply held across a Vault A to B transition is never published', async () => {
    const rootA = await mkdtemp(join('/tmp/opencode', 'arc1b-vault-a-'));
    const rootB = await mkdtemp(join('/tmp/opencode', 'arc1b-vault-b-'));
    roots.push(rootA, rootB);
    const fileA = join(rootA, 'Vault A Special.md');
    const fileB = join(rootB, 'Vault B Special.md');
    await writeFile(fileA, recipeMarkdown('Vault A Special'), 'utf8');
    await writeFile(fileB, recipeMarkdown('Vault B Special'), 'utf8');
    const beforeA = await readFile(fileA, 'utf8');
    const beforeB = await readFile(fileB, 'utf8');

    const handleA = new DiskDirectoryHandle('Vault A', rootA);
    const handleB = new DiskDirectoryHandle('Vault B', rootB);
    const picks = [handleA, handleB];
    let pickIndex = 0;
    (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => picks[pickIndex++];

    const heldReply = deferred<unknown>();
    const aSearchReturned = deferred<void>();
    let phase = 0;
    const network = {
      post: async (path: string, body?: unknown) => {
        if (path !== '/api/shiso/turn') {
          return { status: 200, ok: true, data: genericResponses[path] ?? { ok: true } };
        }
        const request = (body ?? {}) as Record<string, unknown>;
        const observation = request['observation'] as Record<string, unknown> | undefined;
        if (phase === 0 && observation === undefined) {
          phase = 1;
          return toolRequest('search_vault_recipes', { query: 'Vault A Special', field: 'title', limit: 10 });
        }
        if (phase === 1 && observation?.['tool'] === 'search_vault_recipes') {
          phase = 2;
          aSearchReturned.resolve();
          return heldReply.promise;
        }
        if (phase === 2 && observation === undefined) {
          phase = 3;
          return toolRequest('search_vault_recipes', { query: 'Vault B Special', field: 'title', limit: 10 });
        }
        if (phase === 3 && observation?.['tool'] === 'search_vault_recipes') {
          phase = 4;
          return reply('B-specific answer: Vault B Special is the live recipe.');
        }
        return reply('unexpected turn');
      },
      get: async (path: string) => ({ status: 200, ok: true, data: genericResponses[path] ?? { ok: true } }),
      request: async (request: { path: string }) => ({ status: 200, ok: true, data: genericResponses[request.path] ?? { ok: true } }),
    } as unknown as NetworkAdapter;

    const settingsValues = new Map<string, unknown>();
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => settingsValues.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { settingsValues.set(key, value); },
      remove: async (key: string) => { settingsValues.delete(key); },
    };

    const app = render(
      <ShisoEntryProvider>
        <OpenShiso />
        <App shisoSettingsAdapterOverride={settings} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Vault A"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    await waitFor(() => expect(screen.queryByTestId('shiso-conversation-restoring')).toBeNull());

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Find the special recipe in my Vault.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await aSearchReturned.promise;

    // Connect B while the A-specific provider reply remains held. The global
    // conversation key must not change.
    fireEvent.click(screen.getByRole('button', { name: 'Vault Linked' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
    await screen.findByText(/Connected live to vault "Vault B"/, {}, { timeout: 15000 });
    fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));

    heldReply.resolve(reply('A-specific answer: Vault A Special is the old recipe.'));
    await screen.findByText(/live Vault changed/i, {}, { timeout: 15000 });
    expect(screen.queryByText('A-specific answer: Vault A Special is the old recipe.')).toBeNull();
    expect(screen.queryByTestId('shiso-progress-steps')).toBeNull();

    const persisted = await loadShisoConversation(settings, 'global');
    expect(persisted?.entries.some((entry) => entry.text.includes('A-specific answer'))).toBe(false);
    expect(persisted?.entries.some((entry) => entry.text === 'Find the special recipe in my Vault.')).toBe(true);
    expect(await readFile(fileA, 'utf8')).toBe(beforeA);
    expect(await readFile(fileB, 'utf8')).toBe(beforeB);

    const currentComposer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(currentComposer, { target: { value: 'Now find the special recipe in this Vault.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('B-specific answer: Vault B Special is the live recipe.')).toBeTruthy();
    expect(screen.queryByText('A-specific answer: Vault A Special is the old recipe.')).toBeNull();
    expect((await readFile(fileA, 'utf8'))).toBe(beforeA);
    expect((await readFile(fileB, 'utf8'))).toBe(beforeB);
    app.unmount();
  }, 90000);

  it('C3: a held Create Save completion cannot append into general Chat', async () => {
    const saveGate = deferred<ObsidianRecipe | void>();
    const saveStarted = deferred<void>();
    const network = {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          return {
            status: 200,
            ok: true,
            data: {
              draft: {
                title: 'Disposable Save Fixture',
                description: 'A deterministic fixture.',
                ingredients: [{ name: 'water', amount: 1, unit: 'cup' }],
                steps: [{ text: 'Stir and serve.' }],
              },
              provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' },
            },
          };
        }
        return { status: 200, ok: true, data: genericResponses[path] ?? { ok: true } };
      },
      get: async (path: string) => ({ status: 200, ok: true, data: genericResponses[path] ?? { ok: true } }),
      request: async (request: { path: string }) => ({ status: 200, ok: true, data: genericResponses[request.path] ?? { ok: true } }),
    } as unknown as NetworkAdapter;
    const values = new Map<string, unknown>();
    const settings: SettingsAdapter = {
      get: async <T,>(key: string) => values.get(key) as T | undefined,
      set: async <T,>(key: string, value: T) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    };

    function CreateHost() {
      const shiso = useShiso();
      const open = shiso.open;
      useEffect(() => {
        open('create');
      }, [open]);
      return (
        <>
          <button type="button" onClick={() => shiso.open('global')}>open general chat</button>
          <ShisoModal
            isOpen={shiso.isOpen}
            onClose={shiso.close}
            presentation="fullpage"
            network={network}
            settings={settings}
            recipe={null}
            nutritionSession={null}
            nutritionRows={[]}
            nutritionReviewRows={[]}
            nutritionSummary={null}
            nutritionUnsaved={false}
            onSaveCreatedDraft={async () => {
              saveStarted.resolve();
              return saveGate.promise;
            }}
          />
        </>
      );
    }

    render(<ShisoEntryProvider><CreateHost /></ShisoEntryProvider>);
    const composer = await screen.findByPlaceholderText('Describe the recipe, or request a change to this draft…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Create a recipe for Disposable Save Fixture.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByTestId('shiso-created-recipe-draft')).toBeTruthy();

    const saveComposer = await screen.findByPlaceholderText('Describe the recipe, or request a change to this draft…') as HTMLTextAreaElement;
    fireEvent.change(saveComposer, { target: { value: 'Save my changes.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await saveStarted.promise;

    fireEvent.click(screen.getByRole('button', { name: 'open general chat' }));
    await screen.findByPlaceholderText('Ask Shiso…', {}, { timeout: 10000 });
    saveGate.resolve({
      id: 'saved-fixture',
      fileName: 'saved-fixture.md',
      filePath: 'Recipes/Saved Fixture.md',
      rawMarkdown: '',
      title: 'Disposable Save Fixture',
      tags: [],
      category: '',
      cuisine: '',
      ingredients: [],
      instructions: [],
      callouts: [],
      wikilinks: [],
      dataviewFields: {},
    } as ObsidianRecipe);

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.queryByText(/saved successfully to the Vault/i)).toBeNull();
    expect(screen.queryByText(/The reviewed recipe was saved successfully/i)).toBeNull();
    expect(screen.queryByText(/explicit recipe save/i)).toBeNull();
  }, 30000);

  it('P2: deleting the active conversation during a held provider reply cannot recreate it', async () => {
    const storage = sharedStorage();
    const adapter = new BrowserSettingsAdapter(storage);
    const held = deferred<unknown>();
    const network = {
      post: async (path: string) => {
        if (path === '/api/shiso/turn') return held.promise;
        return { status: 200, ok: true, data: genericResponses[path] ?? { ok: true } };
      },
      get: async (path: string) => ({ status: 200, ok: true, data: genericResponses[path] ?? { ok: true } }),
      request: async (request: { path: string }) => ({ status: 200, ok: true, data: genericResponses[request.path] ?? { ok: true } }),
    } as unknown as NetworkAdapter;

    const app = render(
      <ShisoEntryProvider>
        <OpenShiso />
        <App shisoSettingsAdapterOverride={adapter} shisoNetworkAdapterOverride={network} />
      </ShisoEntryProvider>,
    );
    const scope = within(app.container);
    const composer = await scope.findByPlaceholderText('Ask Shiso…', {}, { timeout: 15000 }) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'message held before deletion' } });
    fireEvent.click(scope.getByRole('button', { name: 'Send' }));
    await scope.findByText('message held before deletion');

    fireEvent.click(await scope.findByRole('button', { name: 'Open full SHISO workspace' }));
    fireEvent.click(await scope.findByRole('button', { name: 'Delete General conversation' }));
    fireEvent.click(await scope.findByTestId('shiso-history-delete-confirm'));
    await waitFor(() => expect(scope.queryByText('message held before deletion')).toBeNull());

    held.resolve(reply('late reply after deletion'));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(scope.queryByText('late reply after deletion')).toBeNull();

    const readAdapter = new BrowserSettingsAdapter(storage);
    expect(await loadShisoConversation(readAdapter, 'global')).toBeNull();
    const activeKey = await adapter.get<string>('tkc_shiso_active_conversation_v1');
    expect(typeof activeKey).toBe('string');
    const active = await loadShisoConversation(readAdapter, String(activeKey));
    expect(active?.entries.some((entry) => entry.text.includes('late reply after deletion')) ?? false).toBe(false);
    app.unmount();
  }, 30000);
});
