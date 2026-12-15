import { describe, expect, it, vi } from 'vitest';
import {
  createShisoVaultCapability,
  type ShisoVaultCapabilitySource,
} from '../../src/application/shisoVaultCapabilities';
import { executeShisoTool } from '../../src/application/shisoTools';
import { parseShisoDecision } from '../../server/shiso/conversationTurn';
import { SHISO_SYSTEM_PROMPT } from '../../server/shiso/conversationTurn';
import type { ObsidianRecipe } from '../../src/types';
import { assessRecipeImageHealth } from '../../src/core/recipeImage';
import type { AssetAdapter } from '../../src/application/adapters/AssetAdapter';

function recipe(id: string, title: string, image?: string): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `${title}.md`,
    rawMarkdown: `# ${title}`,
    title,
    tags: ['food/recipes'],
    category: 'Main Course',
    cuisine: 'American',
    ingredients: [],
    instructions: [],
    ...(image !== undefined ? { image } : {}),
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
  } as ObsidianRecipe;
}

const RECIPES = [
  recipe('r-missing', 'No Photo Soup'),
  recipe('r-broken', 'Broken Photo Pie', 'Assets/missing.png'),
  recipe('r-valid', 'Valid Photo Salad', 'Assets/valid.png'),
  recipe('r-remote', 'Remote Photo Bowl', 'https://example.com/photo.jpg'),
  recipe('r-locked', 'Locked Photo Stew', 'Assets/locked.png'),
];

function source(): ShisoVaultCapabilitySource {
  return {
    getRecipes: () => RECIPES,
    getNoteCount: () => 0,
    getIdentity: () => ({ id: 'vault-test', source: 'personal' }),
    assessImageHealth: async (entry) => {
      if (!entry.image) return { kind: 'missing', deterministic: true, reason: 'No image' };
      if (entry.image === 'Assets/missing.png') return { kind: 'broken_local', deterministic: true, reason: 'Missing file' };
      if (entry.image === 'Assets/valid.png') return { kind: 'valid_local', deterministic: true, reason: 'Valid file' };
      if (entry.image === 'https://example.com/photo.jpg') return { kind: 'remote_present', deterministic: true, reason: 'Remote reference not probed' };
      return { kind: 'unverifiable_local', deterministic: true, reason: 'Cannot verify' };
    },
  };
}

describe('SHISO Vault image inventory', () => {
  it('returns exactly the missing-image recipes and accurate status counts', async () => {
    const capability = createShisoVaultCapability(source());
    const result = await capability.inventoryImages!({ status: 'missing' });
    expect(result.entries).toEqual([
      expect.objectContaining({ recipe_id: 'r-missing', title: 'No Photo Soup', status: 'missing' }),
    ]);
    expect(result.counts).toEqual({ missing: 1, broken: 1, valid: 1, external: 1, unknown: 1 });
    expect(result.total_recipes).toBe(5);
    expect(result.total_matches).toBe(1);
    expect(result.has_more).toBe(false);
    expect(JSON.stringify(result)).not.toContain('Assets/');
    expect(JSON.stringify(result)).not.toContain('https://example.com');
  });

  it('distinguishes broken, valid, and unverified images', async () => {
    const capability = createShisoVaultCapability(source());
    const result = await capability.inventoryImages!({ status: 'all', limit: 50 });
    expect(result.entries.find((entry) => entry.recipe_id === 'r-broken')?.status).toBe('broken');
    expect(result.entries.find((entry) => entry.recipe_id === 'r-valid')?.status).toBe('valid');
    expect(result.entries.find((entry) => entry.recipe_id === 'r-remote')?.status).toBe('external');
    expect(result.entries.find((entry) => entry.recipe_id === 'r-locked')?.status).toBe('unknown');
    expect(result.counts).toEqual({ missing: 1, broken: 1, valid: 1, external: 1, unknown: 1 });
  });

  it('uses the real image-health authority against a disposable asset snapshot', async () => {
    const png = new Uint8Array(Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ));
    const asset = {
      exists: async (path: string) => path === 'Assets/valid.png',
      read: async (path: string) => path === 'Assets/valid.png' ? png : new Uint8Array(),
      write: async () => {},
      delete: async () => {},
    } as AssetAdapter;
    const recipes = [
      recipe('real-missing', 'No Photo Soup'),
      recipe('real-missing-2', 'No Photo Stew'),
      recipe('real-broken', 'Broken Photo Pie', 'Assets/broken.png'),
      recipe('real-valid', 'Valid Photo Salad', 'Assets/valid.png'),
      recipe('real-remote', 'Remote Photo Bowl', 'https://example.com/photo.jpg'),
    ];
    const capability = createShisoVaultCapability({
      getRecipes: () => recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'vault-real-image', source: 'personal' }),
      assessImageHealth: (entry) => assessRecipeImageHealth({ image: entry.image }, { asset }),
    });
    const result = await capability.inventoryImages!({ status: 'missing' });
    expect(result.entries).toEqual([
      expect.objectContaining({ recipe_id: 'real-missing', title: 'No Photo Soup' }),
      expect.objectContaining({ recipe_id: 'real-missing-2', title: 'No Photo Stew' }),
    ]);
    expect(result.counts).toEqual({ missing: 2, broken: 1, valid: 1, external: 1, unknown: 0 });
  });

  it('reports unknown rather than missing when image-health authority is unavailable', async () => {
    const capability = createShisoVaultCapability({
      ...source(),
      assessImageHealth: undefined,
    });
    const result = await capability.inventoryImages!({ status: 'all' });
    expect(result.counts).toEqual({ missing: 0, broken: 0, valid: 0, external: 0, unknown: 5 });
    expect(result.entries.every((entry) => entry.status === 'unknown')).toBe(true);
  });

  it('paginates bounded results without losing total counts', async () => {
    const capability = createShisoVaultCapability(source());
    const first = await capability.inventoryImages!({ status: 'all', limit: 2, offset: 0 });
    const second = await capability.inventoryImages!({ status: 'all', limit: 2, offset: 2 });
    expect(first.entries.map((entry) => entry.recipe_id)).toEqual(['r-missing', 'r-broken']);
    expect(second.entries.map((entry) => entry.recipe_id)).toEqual(['r-valid', 'r-remote']);
    expect(first.has_more).toBe(true);
    expect(first.counts).toEqual({ missing: 1, broken: 1, valid: 1, external: 1, unknown: 1 });
  });

  it('respects cancellation and never fabricates missing results', async () => {
    const capability = createShisoVaultCapability(source());
    const controller = new AbortController();
    controller.abort();
    const result = await capability.inventoryImages!({ status: 'missing' }, controller.signal);
    expect(result.cancelled).toBe(true);
    expect(result.entries).toEqual([]);
    expect(result.counts).toEqual({ missing: 0, broken: 0, valid: 0, external: 0, unknown: 0 });
  });

  it('cancels when the Vault session changes during the scan', async () => {
    let identity = 'vault-before';
    let calls = 0;
    const capability = createShisoVaultCapability({
      getRecipes: () => RECIPES,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: identity, source: 'personal' }),
      assessImageHealth: async () => {
        calls += 1;
        if (calls === 1) identity = 'vault-after';
        return { kind: 'missing', deterministic: true, reason: 'No image' };
      },
    });
    const result = await capability.inventoryImages!({ status: 'missing' });
    expect(result.cancelled).toBe(true);
    expect(result.entries).toEqual([]);
  });

  it('executes through the closed SHISO tool with a truthful summary', async () => {
    const capability = createShisoVaultCapability(source());
    const observation = await executeShisoTool(
      { tool: 'inventory_vault_images', status: 'missing', offset: 0, limit: 20 },
      { vault: capability, recipe: null, session: null, nutrition: null },
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) throw new Error('expected inventory success');
    expect(observation.summary).toContain('1 missing');
    expect(observation.data).toMatchObject({
      counts: { missing: 1, broken: 1, valid: 1, external: 1, unknown: 1 },
      total_recipes: 5,
      status_filter: 'missing',
    });
  });

  it('validates the structured inventory arguments and prompt guidance', () => {
    const parsed = parseShisoDecision({
      kind: 'tool_request',
      tool: 'inventory_vault_images',
      args: { status: 'missing', limit: 5, offset: 2 },
    });
    expect(parsed).toMatchObject({
      kind: 'tool_request',
      tool: 'inventory_vault_images',
      args: { status: 'missing', limit: 5, offset: 2 },
    });
    expect(SHISO_SYSTEM_PROMPT).toContain('inventory_vault_images');
    expect(SHISO_SYSTEM_PROMPT).toContain("Never answer that structured");
    expect(SHISO_SYSTEM_PROMPT).toContain("'no image'");
  });

  it('starts the existing image controller through the closed generation tool without saving', async () => {
    const generate = vi.fn(async () => ({
      ok: true as const,
      status: 'preview' as const,
      message: 'The image preview is ready. Nothing has been saved.',
      provider: 'openrouter-image',
      model: 'google/gemini-2.5-flash-image',
    }));
    const observation = await executeShisoTool(
      { tool: 'generate_recipe_image' },
      { recipe: { title: 'No Photo Soup', servings: 4, ingredients: [], instructions: [] }, session: null, nutrition: null, generateRecipeImage: generate },
    );
    expect(observation.ok).toBe(true);
    if (!observation.ok) throw new Error('expected image generation success');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(observation.data).toMatchObject({ status: 'preview', provider: 'openrouter-image' });
    expect(JSON.stringify(observation.data)).not.toContain('token');
    expect(JSON.stringify(observation.data)).not.toContain('Assets/');
  });
});
