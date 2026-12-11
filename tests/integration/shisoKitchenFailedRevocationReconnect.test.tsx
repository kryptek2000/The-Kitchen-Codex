// @vitest-environment jsdom
/**
 * ACI-06-F1-R2 — failed partial revocation followed by a same-Vault reconnect.
 *
 * The platform IDB handle lookup is faked so the real App reconnect path can be
 * exercised in jsdom. Everything else is the real App authority owner, real
 * settings adapter, real kitchen autonomy panel and disposable on-disk Vault.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mkdtemp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const mockVaultFs = vi.hoisted(() => ({ handle: null as unknown }));

vi.mock('../../src/utils/vaultFileSystem', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/vaultFileSystem')>();
  return {
    ...actual,
    getDirectoryHandleFromIDB: async () => mockVaultFs.handle,
  };
});

import App from '../../src/App';
import { ShisoEntryProvider } from '../../src/application-ui/shisoEntryPoints';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import {
  SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY,
} from '../../src/application/kitchenAuthoritySessionDenials';
import { SHISO_KITCHEN_AUTHORITY_SETTING } from '../../src/core/shiso/kitchenAuthority';

class DiskFileHandle {
  readonly kind = 'file' as const;
  constructor(readonly name: string, private readonly path: string) {}
  async getFile() {
    const { readFile } = await import('node:fs/promises');
    return {
      text: async () => readFile(this.path, 'utf8'),
      arrayBuffer: async () => (await readFile(this.path)).buffer,
    };
  }
  async createWritable() {
    const { writeFile } = await import('node:fs/promises');
    let pending = '';
    return {
      write: async (data: string | Uint8Array) => { pending += typeof data === 'string' ? data : new TextDecoder().decode(data); },
      close: async () => { await writeFile(this.path, pending, 'utf8'); },
    };
  }
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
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
    try {
      const existing = await stat(child);
      if (!existing.isFile()) throw new Error(`Expected file: ${name}`);
      return new DiskFileHandle(name, child);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT' || !options?.create) throw error;
      await writeFile(child, '', 'utf8');
      return new DiskFileHandle(name, child);
    }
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

const settingsValues = new Map<string, unknown>();
const settings: SettingsAdapter = {
  get: async <T = unknown>(key: string) => settingsValues.get(key) as T | undefined,
  set: async <T = unknown>(key: string, value: T) => { settingsValues.set(key, value); },
  remove: async (key: string) => { settingsValues.delete(key); },
};

const roots: string[] = [];

beforeEach(() => {
  settingsValues.clear();
  sessionStorage.clear();
  window.localStorage.clear();
  mockVaultFs.handle = null;
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  while (roots.length > 0) await rm(roots.pop()!, { recursive: true, force: true }).catch(() => undefined);
});

const network = {
  post: async (path: string) => ({
    status: 200,
    ok: true,
    data: path === '/api/providers' ? { providers: [] } : { ok: true, access: 'entitled', available: true },
  }),
  get: async () => ({ status: 200, ok: true, data: { ok: true } }),
  request: async (request: { path: string }) => ({ status: 200, ok: true, data: { ok: true } }),
} as unknown as NetworkAdapter;

async function makeVault(): Promise<{ rootPath: string; handle: DiskDirectoryHandle }> {
  const rootPath = await mkdtemp(join('/tmp', 'tkc-aci06f1r2-'));
  roots.push(rootPath);
  await mkdir(join(rootPath, 'Recipes', 'Dinner'), { recursive: true });
  await writeFile(join(rootPath, 'Recipes', 'Dinner', 'Chicken.md'), `---
title: "Chicken"
tags:
  - food/recipes
category: Dinner
servings: 2
---
# Chicken
## Ingredients
- 2 chicken thighs
## Instructions
1. Sear the chicken.
`, 'utf8');
  await writeFile(join(rootPath, 'Meal Plan.md'), `---
type: meal-plan
---

# 🍽️ Meal Plan
`, 'utf8');
  await writeFile(join(rootPath, 'Shopping List.md'), `---
type: shopping-list
---

# 🛒 Grocery Shopping List
`, 'utf8');
  return { rootPath, handle: new DiskDirectoryHandle('Disposable ACI-06-F1-R2 Reconnect Vault', rootPath) };
}

async function connectFirstVault(handle: DiskDirectoryHandle): Promise<void> {
  (window as unknown as { showDirectoryPicker: () => Promise<DiskDirectoryHandle> }).showDirectoryPicker = async () => handle;
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Vault' }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Live Directory Sync' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose Local Obsidian Vault Folder' }));
  await screen.findByText(/Connected live to vault "Disposable ACI-06-F1-R2 Reconnect Vault"/, {}, { timeout: 15000 });
  fireEvent.click(screen.getByRole('button', { name: 'Close Vault settings' }));
}

async function grantPlanAndShopping(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
  fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-toggle'));
  fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-plan'));
  await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-plan').getAttribute('aria-checked')).toBe('true'));
  fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-shopping'));
  await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-shopping').getAttribute('aria-checked')).toBe('true'));
}

describe('ACI-06-F1-R2 — failed revocation persistence', () => {
  it('keeps a failed shopping removal denied across a same-Vault App reconnect and restores it only after a successful explicit grant', async () => {
    await hydrateAiSelections({ get: async () => null });
    const vault = await makeVault();
    const app = (
      <ShisoEntryProvider>
        <App shisoNetworkAdapterOverride={network} shisoSettingsAdapterOverride={settings} />
      </ShisoEntryProvider>
    );

    render(app);
    await connectFirstVault(vault.handle);
    await grantPlanAndShopping();
    const vaultScope = (settingsValues.get(SHISO_KITCHEN_AUTHORITY_SETTING) as { vault_scope: string }).vault_scope;

    const originalSet = settings.set;
    const setSpy = vi.spyOn(settings, 'set').mockImplementation((async (key: string, value: unknown) => {
      if (key === SHISO_KITCHEN_AUTHORITY_SETTING) throw new Error('simulated settings persistence failure');
      return originalSet(key as never, value as never);
    }) as never);

    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-shopping'));
    await screen.findByText(/Removed permissions are now disabled for this application session/i, {}, { timeout: 10000 });
    expect(screen.getByText(/could not be saved/i)).toBeTruthy();
    expect(screen.queryByText(/Nothing changed/i)).toBeNull();
    await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-plan').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByTestId('shiso-kitchen-autonomy-shopping').getAttribute('aria-checked')).toBe('false');

    const persistedAfterFailure = settingsValues.get(SHISO_KITCHEN_AUTHORITY_SETTING) as { scopes: { plan: boolean; shopping: boolean } };
    expect(persistedAfterFailure.scopes).toMatchObject({ plan: true, shopping: true });
    expect(sessionStorage.getItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY)).toContain(vaultScope);
    setSpy.mockRestore();

    // Same browser session, fresh App instance: reconnect the same Vault.
    window.localStorage.setItem('tkc_last_vault_session_kind', 'filesystem');
    cleanup();
    mockVaultFs.handle = vault.handle;
    render(app);
    await waitFor(() => {
      expect(document.querySelector('#vault-linked-chip, #reconnect-vault-btn')).not.toBeNull();
    }, { timeout: 20000 });
    const reconnect = document.querySelector('#reconnect-vault-btn');
    if (reconnect !== null) fireEvent.click(reconnect);
    await waitFor(() => expect(document.querySelector('#vault-linked-chip')).not.toBeNull(), { timeout: 20000 });

    fireEvent.click(await screen.findByRole('button', { name: 'Chat with SHISO' }));
    fireEvent.click(await screen.findByTestId('shiso-kitchen-autonomy-toggle'));
    await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-plan').getAttribute('aria-checked')).toBe('true'));
    expect(screen.getByTestId('shiso-kitchen-autonomy-shopping').getAttribute('aria-checked')).toBe('false');

    // A new explicit, successfully persisted grant may restore shopping.
    fireEvent.click(screen.getByTestId('shiso-kitchen-autonomy-shopping'));
    await waitFor(() => expect(screen.getByTestId('shiso-kitchen-autonomy-shopping').getAttribute('aria-checked')).toBe('true'));
    const restored = settingsValues.get(SHISO_KITCHEN_AUTHORITY_SETTING) as { scopes: { plan: boolean; shopping: boolean } };
    expect(restored.scopes).toMatchObject({ plan: true, shopping: true });
    expect(sessionStorage.getItem(SHISO_KITCHEN_AUTHORITY_DENIALS_SESSION_KEY) ?? '').not.toContain(vaultScope);
  }, 120000);
});
