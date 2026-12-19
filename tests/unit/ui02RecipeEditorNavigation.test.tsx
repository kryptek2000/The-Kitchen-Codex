// @vitest-environment jsdom
/**
 * UI-02 — Full-page Recipe Editor shell integration regressions.
 *
 * Verifies that New Recipe and existing-recipe Edit both render the SAME
 * full-page workspace inside the existing shell (<main>), that Back/Cancel
 * return to the originating context without writing, and that saving through
 * the real desktop/Vault path creates and reopens canonical recipes while
 * preserving the managed Vault first-save behavior.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../../src/App';
import type { DesktopBridge, DesktopVaultInfo } from '../../src/platform/desktop';

function makeFakeDesktop(): {
  bridge: DesktopBridge;
  files: Map<string, Uint8Array>;
  starterCount(): number;
} {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['']);
  const root = '/tmp/tkc-ui02-desktop-test/My Recipe Vault';
  let marker: 'missing' | 'initializing' | 'complete' = 'missing';
  const ensureParents = (relative: string) => {
    const parts = relative.split('/');
    let current = '';
    for (const part of parts.slice(0, -1)) {
      current = current ? `${current}/${part}` : part;
      dirs.add(current);
    }
  };
  const info = (): DesktopVaultInfo => ({
    path: root,
    exists: true,
    initialized: marker === 'complete',
    initialization: marker,
    hasMarkdown: [...files.keys()].some((path) => /\.md$/i.test(path)),
    isManaged: true,
    name: 'My Recipe Vault',
  });
  const bridge = {
    isDesktop: true as const,
    platform: 'linux',
    getAppInfo: async () => ({
      version: 'test',
      platform: 'linux',
      isPackaged: false,
      userData: '/tmp/tkc-ui02-desktop-test',
    }),
    getVaultInfo: async () => info(),
    ensureManagedVault: async () => {
      dirs.add('');
      return info();
    },
    chooseVaultDirectory: async () => info(),
    setActiveVault: async () => info(),
    openVaultFolder: async () => ({ opened: true }),
    beginInitialization: async () => {
      if (marker === 'complete') return { action: 'already' as const, root };
      if (marker === 'initializing') return { action: 'resume' as const, root };
      const hasMarkdown = [...files.keys()].some((path) => /\.md$/i.test(path));
      if (hasMarkdown) return { action: 'existing' as const, root };
      marker = 'initializing';
      return { action: 'claimed' as const, root };
    },
    completeInitialization: async () => {
      marker = 'complete';
      return { completed: true };
    },
    list: async (_root: string, relative: string) => {
      const prefix = relative ? `${relative}/` : '';
      const result: Array<{ name: string; kind: 'file' | 'directory' }> = [];
      const names = new Set<string>();
      for (const dir of dirs) {
        if (dir !== relative && dir.startsWith(prefix)) {
          const name = dir.slice(prefix.length);
          if (name && !name.includes('/') && !names.has(name)) {
            names.add(name);
            result.push({ name, kind: 'directory' });
          }
        }
      }
      for (const file of files.keys()) {
        if (file.startsWith(prefix)) {
          const name = file.slice(prefix.length);
          if (name && !name.includes('/') && !names.has(name)) {
            names.add(name);
            result.push({ name, kind: 'file' });
          }
        }
      }
      return result;
    },
    stat: async (_root: string, relative: string) => {
      if (dirs.has(relative)) return { kind: 'directory' as const, size: 0, mtimeMs: 0 };
      const bytes = files.get(relative);
      if (!bytes) throw Object.assign(new Error(`NotFound: ${relative}`), { name: 'NotFoundError' });
      return { kind: 'file' as const, size: bytes.length, mtimeMs: 0 };
    },
    exists: async (_root: string, relative: string) => dirs.has(relative) || files.has(relative),
    readText: async (_root: string, relative: string) => {
      const bytes = files.get(relative);
      if (!bytes) throw Object.assign(new Error(`NotFound: ${relative}`), { name: 'NotFoundError' });
      return new TextDecoder().decode(bytes);
    },
    readBinary: async (_root: string, relative: string) => {
      const bytes = files.get(relative);
      if (!bytes) throw Object.assign(new Error(`NotFound: ${relative}`), { name: 'NotFoundError' });
      return Buffer.from(bytes).toString('base64');
    },
    writeText: async (_root: string, relative: string, content: string) => {
      ensureParents(relative);
      files.set(relative, new TextEncoder().encode(content));
      return { written: true };
    },
    writeBinary: async (_root: string, relative: string, base64: string) => {
      ensureParents(relative);
      files.set(relative, new Uint8Array(Buffer.from(base64, 'base64')));
      return { written: true };
    },
    writeTextIfUnchanged: async (
      _root: string,
      relative: string,
      content: string,
      expected: string
    ) => {
      const bytes = files.get(relative);
      if (!bytes || new TextDecoder().decode(bytes) !== expected) throw new Error('changed');
      files.set(relative, new TextEncoder().encode(content));
      return { written: true };
    },
    mkdir: async (_root: string, relative: string) => {
      ensureParents(`${relative}/placeholder`);
      dirs.add(relative);
      return { created: true };
    },
    remove: async (_root: string, relative: string) => {
      files.delete(relative);
      dirs.delete(relative);
      return { removed: true };
    },
  } as unknown as DesktopBridge;
  return {
    bridge,
    files,
    starterCount: () =>
      [...files.keys()].filter((path) => path.startsWith('Signature Collection/')).length,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '#/');
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, '', '#/');
  delete (window as any).kitchenCodexDesktop;
});

describe('UI-02 — full-page recipe editor shell navigation', () => {
  it('opens New Recipe and Edit inside <main>, returns on Back/Cancel without writes, and saves through the real Vault path', async () => {
    const desktop = makeFakeDesktop();
    (window as any).kitchenCodexDesktop = desktop.bridge;
    render(<App />);
    await screen.findByText('Artisan Sourdough Boule');

    // New Recipe opens the full-page workspace inside the existing shell.
    fireEvent.click(document.getElementById('create-new-recipe-btn')!);
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeTruthy()
    );
    const createWorkspace = document.getElementById('recipe-editor-workspace')!;
    expect(createWorkspace.closest('main')).toBe(document.querySelector('main'));
    expect(document.getElementById('recipe-editor-modal')).toBeNull();
    expect(document.getElementById('obsidian-vault-header')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'Create New Recipe' })).toBeTruthy();
    expect(screen.getByText('Back to Vault')).toBeTruthy();

    // Cancel returns to the Vault without writing anything.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeNull()
    );
    expect(screen.getByText('Artisan Sourdough Boule')).toBeTruthy();
    expect(desktop.files.size).toBe(0);

    // Create and save a real managed-Vault recipe.
    fireEvent.click(document.getElementById('create-new-recipe-btn')!);
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeTruthy()
    );
    fireEvent.change(screen.getByPlaceholderText(/Sourdough Rosemary Focaccia/i), {
      target: { value: 'Editor Navigation Recipe' },
    });
    fireEvent.change(screen.getByPlaceholderText(/- \[ \] 2 tbsp/), {
      target: { value: '- 2 cups flour\n- 1 cup water' },
    });
    fireEvent.change(screen.getByPlaceholderText(/1\. Prep ingredients/), {
      target: { value: '1. Mix and rest.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(
      () => expect(desktop.files.has('Editor Navigation Recipe.md')).toBe(true),
      { timeout: 15000 }
    );
    expect(desktop.starterCount()).toBe(9);
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeNull()
    );

    // Open the saved recipe detail, enter Edit, and verify the same full-page
    // workspace + contextual Back returns to the Recipe Detail context.
    const recipeButton = await screen.findByRole('button', { name: 'Editor Navigation Recipe' });
    fireEvent.click(recipeButton);
    await waitFor(() => expect(document.getElementById('recipe-detail-view')).toBeTruthy());
    fireEvent.click(document.getElementById('edit-recipe-btn')!);
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeTruthy()
    );
    const editWorkspace = document.getElementById('recipe-editor-workspace')!;
    expect(editWorkspace.closest('main')).toBe(document.querySelector('main'));
    expect(screen.getByRole('heading', { level: 1, name: 'Edit Recipe' })).toBeTruthy();
    expect(screen.getByText('Back to Recipe')).toBeTruthy();
    expect((screen.getByLabelText('Recipe Title') as HTMLInputElement).value).toBe(
      'Editor Navigation Recipe'
    );

    const beforeBack = new TextDecoder().decode(desktop.files.get('Editor Navigation Recipe.md'));
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'This unsaved change must not persist on Back.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Recipe' }));
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeNull()
    );
    expect(document.getElementById('recipe-detail-view')).toBeTruthy();
    expect(
      new TextDecoder().decode(desktop.files.get('Editor Navigation Recipe.md'))
    ).toBe(beforeBack);

    // Re-open Edit and save; canonical readback and detail state update.
    fireEvent.click(document.getElementById('edit-recipe-btn')!);
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeTruthy()
    );
    fireEvent.change(screen.getByPlaceholderText(/Storage tips/), {
      target: { value: 'Saved from the Signature Edition workspace.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Note to Vault' }));
    await waitFor(() => {
      const saved = new TextDecoder().decode(desktop.files.get('Editor Navigation Recipe.md'));
      expect(saved).toContain('Saved from the Signature Edition workspace.');
    });
    await waitFor(() =>
      expect(document.getElementById('recipe-editor-workspace')).toBeNull()
    );
    expect(document.getElementById('recipe-detail-view')).toBeTruthy();
    expect(desktop.files.has('Editor Navigation Recipe.md')).toBe(true);
    expect(desktop.starterCount()).toBe(9);
  }, 45000);
});
