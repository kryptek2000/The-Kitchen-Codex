/**
 * NUT-AUTH-02-F1 — bounded adapter boundary regressions.
 *
 * These are disposable adapter-level tests, not a substitute for the real-App
 * lifecycle tests. They verify the reversible/irreversible line the App carries
 * its final authority check through.
 */
import { describe, expect, it, vi } from 'vitest';

import { DesktopFileHandle } from '../../src/platform/desktop/desktopVault';
import { BrowserFsaVaultAdapter } from '../../src/platform/browser/BrowserFsaVaultAdapter';
import { ObsidianVaultAdapter } from '../../src/platform/obsidian/ObsidianVaultAdapter';
import { GuardedVaultWriteUnavailableError, saveRecipeWithVaultAdapter } from '../../src/application/vaultRecipe';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';

function desktopBridge() {
  const writeText = vi.fn(async () => ({ written: true }));
  return {
    bridge: {
      writeText,
      writeBinary: vi.fn(async () => ({ written: true })),
    } as never,
    writeText,
  };
}

describe('NUT-AUTH-02-F1 adapter commit boundaries', () => {
  it('native desktop writable stages content and dispatches only at close', async () => {
    const { bridge, writeText } = desktopBridge();
    const handle = new DesktopFileHandle(bridge, '/vault', 'Recipes/Native.md', 'Native.md');
    const writable = await handle.createWritable();
    await writable.write('---\ntitle: Native\n---\n');
    expect(writeText).not.toHaveBeenCalled();
    await writable.close();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('/vault', 'Recipes/Native.md', '---\ntitle: Native\n---\n');
  });

  it('native desktop abort discards the staged content without dispatching', async () => {
    const { bridge, writeText } = desktopBridge();
    const handle = new DesktopFileHandle(bridge, '/vault', 'Recipes/Native.md', 'Native.md');
    const writable = await handle.createWritable();
    await writable.write('staged');
    await writable.abort();
    expect(writeText).not.toHaveBeenCalled();
  });

  it('browser guarded write aborts before close when the final check fails', async () => {
    const content = 'original';
    let stored = content;
    let closed = false;
    let aborted = false;
    const writable = {
      write: vi.fn(async (next: string) => { stored = next; }),
      close: vi.fn(async () => { closed = true; }),
      abort: vi.fn(async () => { aborted = true; stored = content; }),
    };
    const fileHandle = {
      kind: 'file' as const,
      name: 'Recipe.md',
      getFile: async () => ({ text: async () => stored }),
      createWritable: vi.fn(async () => writable),
    };
    const root = {
      kind: 'directory' as const,
      name: 'Vault',
      values: async function* () {},
      getDirectoryHandle: vi.fn(async () => root),
      getFileHandle: vi.fn(async () => fileHandle),
    };
    const adapter = new BrowserFsaVaultAdapter(root as never);
    const check = vi.fn(() => {
      if (check.mock.calls.length >= 2) throw new Error('revoked');
    });
    await expect(adapter.writeTextGuarded('Recipes/Recipe.md', 'replacement', check))
      .rejects.toThrow('revoked');
    expect(check).toHaveBeenCalledTimes(2);
    expect(writable.close).not.toHaveBeenCalled();
    expect(writable.abort).toHaveBeenCalledTimes(1);
    expect(aborted).toBe(true);
    expect(stored).toBe(content);
    expect(closed).toBe(false);
  });

  it('a guarded request fails closed on an ordinary-only adapter', async () => {
    const writeText = vi.fn(async () => {});
    const adapter = { writeText } as unknown as VaultAdapter;
    const recipe = {
      id: 'ordinary-only',
      fileName: 'Ordinary Only.md',
      filePath: 'Recipes/Ordinary Only.md',
      rawMarkdown: '',
      title: 'Ordinary Only',
      tags: ['food/recipes'],
      category: 'Dinner',
      cuisine: '',
      difficulty: 'Easy',
      rating: 0,
      servings: 2,
      ingredients: [],
      instructions: [],
      notes: '',
      image: '',
      calories: '',
      prepTime: '',
      cookTime: '',
      totalTime: '',
      createdAt: '',
      updatedAt: '',
      isFavorite: false,
      frontmatter: {},
      wikilinks: [],
    } as unknown as ObsidianRecipe;
    await expect(saveRecipeWithVaultAdapter(adapter, recipe, {
      beforeCommit: () => { throw new Error('the supplied guard must not run as a downgrade'); },
    })).rejects.toBeInstanceOf(GuardedVaultWriteUnavailableError);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('an ordinary explicit write still uses writeText when no guard is requested', async () => {
    const writeText = vi.fn(async () => {});
    const adapter = { writeText } as unknown as VaultAdapter;
    const recipe = {
      id: 'ordinary-write',
      fileName: 'Ordinary Write.md',
      filePath: 'Recipes/Ordinary Write.md',
      rawMarkdown: '',
      title: 'Ordinary Write',
      tags: ['food/recipes'],
      category: 'Dinner',
      cuisine: '',
      difficulty: 'Easy',
      rating: 0,
      servings: 2,
      ingredients: [],
      instructions: [],
      notes: '',
      image: '',
      calories: '',
      prepTime: '',
      cookTime: '',
      totalTime: '',
      createdAt: '',
      updatedAt: '',
      isFavorite: false,
      frontmatter: {},
      wikilinks: [],
    } as unknown as ObsidianRecipe;
    await saveRecipeWithVaultAdapter(adapter, recipe);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('Recipes/Ordinary Write.md', expect.any(String));
  });

  it('Obsidian guarded writes check immediately before modify', async () => {
    const file = { path: 'Recipes/Obsidian.md', name: 'Obsidian.md', extension: 'md' };
    const modify = vi.fn(async () => {});
    const vault = {
      getAbstractFileByPath: (path: string) => path === file.path ? file : null,
      modify,
    };
    const adapter = new ObsidianVaultAdapter(vault as never);
    const check = vi.fn();
    await adapter.writeTextGuarded('Recipes/Obsidian.md', 'body', check);
    expect(check).toHaveBeenCalledTimes(1);
    expect(modify).toHaveBeenCalledTimes(1);

    modify.mockClear();
    const revoked = vi.fn(() => { throw new Error('revoked'); });
    await expect(adapter.writeTextGuarded('Recipes/Obsidian.md', 'body', revoked))
      .rejects.toThrow('revoked');
    expect(modify).not.toHaveBeenCalled();
  });

  it('application save uses the guarded adapter seam when available', async () => {
    const calls: string[] = [];
    const recipe: ObsidianRecipe = {
      id: 'guard-recipe',
      fileName: 'Guard Recipe.md',
      filePath: 'Recipes/Guard Recipe.md',
      rawMarkdown: '',
      title: 'Guard Recipe',
      tags: ['food/recipes'],
      category: 'Dinner',
      cuisine: '',
      difficulty: 'Easy',
      rating: 0,
      servings: 2,
      ingredients: [],
      instructions: [],
      notes: '',
      image: '',
      calories: '',
      prepTime: '',
      cookTime: '',
      totalTime: '',
      createdAt: '',
      updatedAt: '',
      isFavorite: false,
      frontmatter: {},
      wikilinks: [],
    } as unknown as ObsidianRecipe;
    const adapter = {
      writeText: async () => { calls.push('writeText'); },
      writeTextGuarded: async (_path: string, _content: string, check: () => void) => {
        calls.push('guarded:before');
        check();
        calls.push('guarded:commit');
      },
    } as unknown as VaultAdapter;
    await saveRecipeWithVaultAdapter(adapter, recipe, { beforeCommit: () => calls.push('authority') });
    expect(calls).toEqual(['guarded:before', 'authority', 'guarded:commit']);
  });
});
