import { describe, expect, it } from 'vitest';

import type { ObsidianRecipe } from '../../src/types';
import { createShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';

function recipe(overrides: Partial<ObsidianRecipe> & Pick<ObsidianRecipe, 'id' | 'title'>): ObsidianRecipe {
  return {
    fileName: `${overrides.title}.md`,
    filePath: `Recipes/${overrides.title}.md`,
    rawMarkdown: '',
    tags: [],
    ingredients: [],
    instructions: [],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    ...overrides,
  } as ObsidianRecipe;
}

describe('SIR-01 complete Vault index', () => {
  it('returns whole-collection cuisine aggregates while paginating compact rows', async () => {
    const recipes = [
      recipe({ id: '1', title: 'Italian One', cuisine: 'Italian', category: 'Dinner', tags: ['cuisine/italian'], servings: 4, totalTime: '30 mins' }),
      recipe({ id: '2', title: 'Italian Two', cuisine: 'Italian', category: 'Dinner', servings: 2 }),
      recipe({ id: '3', title: 'Unknown One', cuisine: 'General', category: 'Dinner' }),
      recipe({ id: '4', title: 'Unknown Two', cuisine: '', category: 'Lunch' }),
      recipe({ id: '5', title: 'Mexican One', cuisine: 'Mexican', category: 'Dinner' }),
    ];
    const capability = createShisoVaultCapability({
      getRecipes: () => recipes,
      getNoteCount: () => 5,
      getIdentity: () => ({ id: 'vault-1', source: 'personal' }),
    });
    const context = {
      vault: capability,
      session: null,
      recipe: null,
      nutrition: null,
    } as unknown as ShisoToolContext;

    const page = await executeShisoTool({ tool: 'get_vault_index', offset: 0, limit: 2 }, context);
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.data['total_recipes']).toBe(5);
    expect(page.data['entries']).toHaveLength(2);
    expect(page.data['has_more']).toBe(true);
    expect(page.data['complete']).toBe(false);
    expect(page.data['unknown_cuisine_count']).toBe(2);
    expect(page.data['cuisines']).toEqual([
      { value: 'Italian', known: true, count: 2 },
      { value: 'Mexican', known: true, count: 1 },
      { value: null, known: false, count: 2 },
    ]);

    const all = await executeShisoTool({ tool: 'get_vault_index', limit: 10 }, context);
    expect(all.ok).toBe(true);
    if (!all.ok) return;
    expect(all.data['entries']).toHaveLength(5);
    expect(all.data['has_more']).toBe(false);
    expect(all.data['complete']).toBe(true);
  });

  it('treats a parser-default General cuisine as unknown authored metadata', async () => {
    const capability = createShisoVaultCapability({
      getRecipes: () => [recipe({ id: '1', title: 'Unlabelled', cuisine: 'General' })],
      getNoteCount: () => 1,
      getIdentity: () => ({ id: 'vault-1', source: 'personal' }),
    });
    const context = { vault: capability, session: null, recipe: null, nutrition: null } as unknown as ShisoToolContext;
    const result = await executeShisoTool({ tool: 'get_vault_index' }, context);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const entry = (result.data['entries'] as Array<Record<string, unknown>>)[0]!;
    expect(entry['cuisine']).toBeNull();
    expect(entry['cuisine_known']).toBe(false);
  });
});
