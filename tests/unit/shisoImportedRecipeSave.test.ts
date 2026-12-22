import { describe, expect, it } from 'vitest';
import { createImportedWorkingState, draftFromImportedRecipe, resolveImportedRecipeForSave } from '../../src/application/recipeImport';
import { saveWorkingRecipeWithStagedImageToVault } from '../../src/application/shisoWorkingRecipeSave';
import { hashWorkingRecipeDraft } from '../../src/application/shisoWorkingRecipe';
import type { AssetAdapter } from '../../src/application/adapters/AssetAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';

const PNG = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));
const SOURCE_URL = 'https://www.example-kitchen.test/recipes/lasagna';
const SESSION = 'session-test-1234567890';

function importedRecipe(): ObsidianRecipe {
  const origin = { kind: 'direct_url' as const, requestedUrl: SOURCE_URL, sourceUrl: SOURCE_URL };
  const recipe: ObsidianRecipe = {
    id: 'Authentic Italian Lasagna.md',
    fileName: 'Authentic Italian Lasagna.md',
    filePath: 'Authentic Italian Lasagna.md',
    rawMarkdown: '',
    title: 'Authentic Italian Lasagna',
    tags: ['italian', 'lasagna'],
    category: 'Main Course',
    cuisine: 'Italian',
    prepTime: '25 mins',
    cookTime: '50 mins',
    totalTime: '1 hr 15 mins',
    yieldLabel: '3 to 6 servings',
    difficulty: 'Medium',
    rating: 4,
    ratingExplicit: true,
    ratingSource: 'imported',
    source: 'Example Kitchen',
    image: 'https://cdn.example-kitchen.test/lasagna.jpg',
    ingredients: [
      { original: '250 g all-purpose flour', amount: 250, unit: 'g', name: 'all-purpose flour' },
      { original: '1 1/2 cups (360 ml) whole milk', amount: 1.5, unit: 'cups', name: 'whole milk' },
    ],
    instructions: [
      { stepNumber: 1, text: 'Whisk the flour and milk into a smooth batter.' },
      { stepNumber: 2, text: 'Bake until golden and bubbling.' },
    ],
    description: 'Layered lasagna from the published source.',
    notes: 'Rest 10 minutes before slicing.',
    callouts: [{ type: 'note', title: 'Source attribution', content: 'Example Kitchen' }],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: { source_url: SOURCE_URL, author: 'Chef Example' },
  };
  const created = createImportedWorkingState({
    imported: {
      recipe,
      extractionStatus: 'complete',
      extractionIssues: [],
      ingredientChoices: [],
      sourceUrl: SOURCE_URL,
      sourceAttribution: 'Example Kitchen',
      author: 'Chef Example',
      authorEvidence: [{ name: 'Chef Example', source: 'meta_author' }],
    },
    origin,
  });
  const prepared = resolveImportedRecipeForSave(created.imported);
  if (prepared.ok === false) {
    throw new Error((prepared as Extract<typeof prepared, { readonly ok: false }>).message);
  }
  return prepared.recipe;
}

describe('KCI-01 — imported recipe canonical save with a staged generated image', () => {
  it('commits prepared imported metadata plus the staged image atomically and verifies readback', async () => {
    const prepared = importedRecipe();
    const draft = draftFromImportedRecipe(prepared);
    const revisionHash = await hashWorkingRecipeDraft(draft);
    const files = new Map<string, string>();
    const assets = new Map<string, Uint8Array>();
    const vault = {
      exists: async (path: string) => files.has(path),
      readText: async (path: string) => files.get(path) ?? '',
      writeText: async (path: string, content: string) => { files.set(path, content); },
      delete: async (path: string) => { files.delete(path); },
    } as unknown as VaultAdapter;
    const asset = {
      exists: async (path: string) => assets.has(path),
      writeExclusive: async (path: string, bytes: Uint8Array) => { assets.set(path, new Uint8Array(bytes)); },
      write: async (path: string, bytes: Uint8Array) => { assets.set(path, new Uint8Array(bytes)); },
      read: async (path: string) => assets.get(path) ?? null,
      delete: async (path: string) => { assets.delete(path); },
    } as unknown as AssetAdapter;
    const previewSource = {
      resolvePreview: async (token: string) => token === 'preview-token'
        ? {
            token: 'preview-token',
            bytes: PNG,
            contentType: 'image/png',
            provider: 'fixture-image',
            model: 'fixture-model',
            recipeContentHash: revisionHash,
            vaultSessionId: SESSION,
          }
        : undefined,
    };

    const result = await saveWorkingRecipeWithStagedImageToVault(
      { vault, asset, previewSource },
      {
        draft,
        provenance: { generated: true, providerId: 'recipe-grabber', model: 'source-extraction' },
        expectedRevisionHash: revisionHash,
        token: 'preview-token',
        activeVaultSessionId: SESSION,
        approved: true,
        preparedRecipe: prepared,
      },
    );

    expect(result.recipe.filePath).toBe('Authentic Italian Lasagna.md');
    expect(result.image.imagePath).toBe('Assets/Authentic Italian Lasagna.png');
    expect(files.has('Authentic Italian Lasagna.md')).toBe(true);
    const markdown = files.get('Authentic Italian Lasagna.md')!;
    expect(markdown).toContain(`source_url: ${SOURCE_URL}`);
    expect(markdown).toContain('author: Chef Example');
    expect(markdown).toContain('yield: 3 to 6 servings');
    expect(markdown).toContain('source: Example Kitchen');
    expect(markdown).toContain('- [ ] 250 g all-purpose flour');
    expect(markdown).toContain('- [ ] 1 1/2 cups (360 ml) whole milk');
    expect(markdown).toContain('image: Assets/Authentic Italian Lasagna.png');
    expect(markdown).toContain('codex_generated_image:');
    expect(markdown).not.toContain('codex_generated: true');
    expect(assets.get('Assets/Authentic Italian Lasagna.png')).toEqual(PNG);

    const parsed = parseObsidianRecipeMarkdown(markdown, 'Authentic Italian Lasagna.md', 'Authentic Italian Lasagna.md');
    expect(parsed.yieldLabel).toBe('3 to 6 servings');
    expect(parsed.servings).toBeUndefined();
    expect(parsed.source).toBe('Example Kitchen');
    expect(parsed.image).toBe('Assets/Authentic Italian Lasagna.png');
    expect(parsed.frontmatter).toMatchObject({ source_url: SOURCE_URL, author: 'Chef Example' });
    expect(parsed.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '250 g all-purpose flour',
      '1 1/2 cups (360 ml) whole milk',
    ]);
  });
});
