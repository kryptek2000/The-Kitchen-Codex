import { describe, it, expect } from 'vitest';
import type { AssetAdapter } from '../../src/application/adapters/AssetAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import {
  saveWorkingRecipeWithStagedImageToVault,
} from '../../src/application/shisoWorkingRecipeSave';
import {
  RecipeImageSaveConflictError,
  type RecipeImagePreviewRecord,
  type RecipeImagePreviewSource,
} from '../../src/application/recipeImageSave';
import { GeneratedRecipePathCollisionError, resetGeneratedSaveLocks } from '../../src/application/createForMe';
import { hashWorkingRecipeDraft } from '../../src/application/shisoWorkingRecipe';
import { generatedDraftToObsidianRecipe } from '../../src/application/createForMe';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';

const PNG = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

const DRAFT: GeneratedRecipeDraft = {
  title: 'Smoked Tomato Soup',
  description: 'Silky roasted tomato soup.',
  servings: 4,
  prepTime: '10 mins',
  cookTime: '30 mins',
  cuisine: 'Italian',
  course: 'Main',
  ingredients: [
    { amount: 2, unit: 'lb', name: 'ripe tomatoes', preparation: 'halved' },
    { amount: 1, unit: 'cup', name: 'stock' },
    { amount: 1, unit: 'tsp', name: 'smoked paprika', optional: true },
  ],
  steps: [
    { text: 'Roast the tomatoes until lightly charred.', timerMinutes: 20 },
    { text: 'Simmer with the stock and blend until silky.' },
  ],
};

const PROVENANCE = { generated: true as const, providerId: 'fixture', model: 'fixture-image' };
const PREVIEW_TOKEN = 'preview-token-1';
const SESSION = 'vault-session-ui04';

function makeFixture(options: {
  existingFiles?: Record<string, string>;
  existingAssets?: Record<string, Uint8Array>;
  failVaultWrite?: boolean;
  corruptReadback?: boolean;
  preview?: RecipeImagePreviewRecord | null;
} = {}) {
  const files = new Map<string, string>(Object.entries(options.existingFiles ?? {}));
  const assets = new Map<string, Uint8Array>(Object.entries(options.existingAssets ?? {}));
  const events: string[] = [];
  let invalidatedToken: string | undefined;
  const vault: VaultAdapter = {
    listMarkdownFiles: async () => [...files.keys()].map((path) => ({ path, name: path })),
    readText: async (path) => {
      if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
      const text = files.get(path)!;
      return options.corruptReadback ? `${text}\n<!-- corrupted -->` : text;
    },
    writeText: async (path, content) => {
      events.push(`vault:write:${path}`);
      if (options.failVaultWrite) throw new Error('disk full');
      files.set(path, content);
    },
    delete: async (path) => { files.delete(path); },
    exists: async (path) => files.has(path),
  };
  const asset: AssetAdapter = {
    read: async (path) => {
      if (!assets.has(path)) throw new Error(`ENOENT: ${path}`);
      return new Uint8Array(assets.get(path)!);
    },
    write: async (path, bytes) => {
      events.push(`asset:write:${path}`);
      assets.set(path, new Uint8Array(bytes));
    },
    writeExclusive: async (path, bytes) => {
      events.push(`asset:write-exclusive:${path}`);
      if (assets.has(path)) {
        const error = new Error('exists');
        (error as { code?: string }).code = 'ASSET_PATH_COLLISION';
        throw error;
      }
      assets.set(path, new Uint8Array(bytes));
    },
    exists: async (path) => assets.has(path),
    delete: async (path) => { events.push(`asset:delete:${path}`); assets.delete(path); },
  };
  let previewRecord = options.preview === undefined ? null : options.preview;
  const previewSource: RecipeImagePreviewSource = {
    resolvePreview: async (token) => {
      if (token !== PREVIEW_TOKEN) return undefined;
      return previewRecord ?? undefined;
    },
    invalidatePreview: async (token) => { invalidatedToken = token; },
  };
  return {
    vault, asset, previewSource, files, assets, events,
    get invalidatedToken() { return invalidatedToken; },
    setPreview(record: RecipeImagePreviewRecord | null) { previewRecord = record; },
  };
}

async function previewFor(hash: string): Promise<RecipeImagePreviewRecord> {
  return {
    token: PREVIEW_TOKEN,
    bytes: PNG,
    contentType: 'image/png',
    provider: 'fixture',
    model: 'fixture-image',
    recipeContentHash: hash,
    vaultSessionId: '',
  };
}

describe('UI-04 staged working-recipe save transaction', () => {
  it('writes the complete recipe and staged image atomically, verifies readback, and reports saved only after verification', async () => {
    resetGeneratedSaveLocks();
    const hash = await hashWorkingRecipeDraft(DRAFT);
    const fixture = makeFixture({ preview: await previewFor(hash) });
    const result = await saveWorkingRecipeWithStagedImageToVault(
      { vault: fixture.vault, asset: fixture.asset, previewSource: fixture.previewSource },
      {
        draft: DRAFT,
        provenance: PROVENANCE,
        expectedRevisionHash: hash,
        token: PREVIEW_TOKEN,
        activeVaultSessionId: SESSION,
        approved: true,
      },
    );
    expect(result.image.imagePath).toBe('Assets/Smoked Tomato Soup.png');
    expect(result.recipe.image).toBe('Assets/Smoked Tomato Soup.png');
    expect(fixture.invalidatedToken).toBe(PREVIEW_TOKEN);
    const markdown = fixture.files.get('Smoked Tomato Soup.md')!;
    expect(markdown).toContain('image: Assets/Smoked Tomato Soup.png');
    expect(markdown).toContain('codex_generated_image');
    expect(markdown).toContain('smoked paprika (optional)');
    expect(markdown).toContain('Roast the tomatoes until lightly charred (20 min)');
    expect(markdown).toContain('Simmer with the stock and blend until silky.');
    const parsed = parseObsidianRecipeMarkdown(markdown, 'Smoked Tomato Soup.md', 'Smoked Tomato Soup.md');
    expect(parsed.title).toBe('Smoked Tomato Soup');
    expect(parsed.servings).toBe(4);
    expect(parsed.image).toBe('Assets/Smoked Tomato Soup.png');
    expect(fixture.assets.get('Assets/Smoked Tomato Soup.png')).toEqual(PNG);
  });

  it('chooses a collision-free asset name without overwriting an existing asset, and refuses an existing recipe path before writing anything', async () => {
    resetGeneratedSaveLocks();
    const hash = await hashWorkingRecipeDraft(DRAFT);
    const fixture = makeFixture({
      preview: await previewFor(hash),
      existingAssets: { 'Assets/Smoked Tomato Soup.png': Uint8Array.from([1, 2, 3]) },
    });
    const result = await saveWorkingRecipeWithStagedImageToVault(
      { vault: fixture.vault, asset: fixture.asset, previewSource: fixture.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    );
    expect(result.image.imagePath).toBe('Assets/Smoked Tomato Soup (1).png');
    expect(fixture.assets.get('Assets/Smoked Tomato Soup.png')).toEqual(Uint8Array.from([1, 2, 3]));

    resetGeneratedSaveLocks();
    const collision = makeFixture({
      preview: await previewFor(hash),
      existingFiles: { 'Smoked Tomato Soup.md': '---\ntitle: Existing\n---\n' },
    });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: collision.vault, asset: collision.asset, previewSource: collision.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    )).rejects.toBeInstanceOf(GeneratedRecipePathCollisionError);
    expect(collision.events).toEqual([]);
    expect(collision.files.get('Smoked Tomato Soup.md')).toContain('Existing');
  });

  it('removes its own staged asset when the Markdown write fails, leaving no orphan and reporting failure', async () => {
    resetGeneratedSaveLocks();
    const hash = await hashWorkingRecipeDraft(DRAFT);
    const fixture = makeFixture({ preview: await previewFor(hash), failVaultWrite: true });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: fixture.vault, asset: fixture.asset, previewSource: fixture.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(fixture.files.has('Smoked Tomato Soup.md')).toBe(false);
    expect(fixture.assets.has('Assets/Smoked Tomato Soup.png')).toBe(false);
    expect(fixture.events).toContain('asset:delete:Assets/Smoked Tomato Soup.png');
  });

  it('reports unverified persistence (never success) on readback mismatch and preserves the asset referenced by the written file', async () => {
    resetGeneratedSaveLocks();
    const hash = await hashWorkingRecipeDraft(DRAFT);
    const fixture = makeFixture({ preview: await previewFor(hash), corruptReadback: true });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: fixture.vault, asset: fixture.asset, previewSource: fixture.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_UNVERIFIED' });
    expect(fixture.files.has('Smoked Tomato Soup.md')).toBe(true);
    expect(fixture.assets.has('Assets/Smoked Tomato Soup.png')).toBe(true);
  });

  it('fails closed before any write when the preview is expired, missing, or belongs to a different recipe revision', async () => {
    resetGeneratedSaveLocks();
    const hash = await hashWorkingRecipeDraft(DRAFT);
    const staleHash = 'f'.repeat(64);
    const expired = makeFixture({ preview: null });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: expired.vault, asset: expired.asset, previewSource: expired.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    )).rejects.toBeInstanceOf(RecipeImageSaveConflictError);
    expect(expired.events).toEqual([]);

    resetGeneratedSaveLocks();
    const stale = makeFixture({ preview: await previewFor(staleHash) });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: stale.vault, asset: stale.asset, previewSource: stale.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    )).rejects.toMatchObject({ reason: 'RECIPE_CHANGED' });
    expect(stale.events).toEqual([]);

    resetGeneratedSaveLocks();
    const changed = makeFixture({ preview: await previewFor(hash) });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: changed.vault, asset: changed.asset, previewSource: changed.previewSource },
      {
        draft: { ...DRAFT, title: 'Changed Soup' }, provenance: PROVENANCE,
        expectedRevisionHash: hash, token: PREVIEW_TOKEN, activeVaultSessionId: SESSION, approved: true,
      },
    )).rejects.toMatchObject({ reason: 'RECIPE_CHANGED' });
    expect(changed.events).toEqual([]);
  });

  it('refuses an unapproved save before touching the Vault', async () => {
    resetGeneratedSaveLocks();
    const hash = await hashWorkingRecipeDraft(DRAFT);
    const fixture = makeFixture({ preview: await previewFor(hash) });
    await expect(saveWorkingRecipeWithStagedImageToVault(
      { vault: fixture.vault, asset: fixture.asset, previewSource: fixture.previewSource },
      {
        draft: DRAFT, provenance: PROVENANCE, expectedRevisionHash: hash,
        token: PREVIEW_TOKEN, activeVaultSessionId: SESSION,
        approved: false as unknown as true,
      },
    )).rejects.toMatchObject({ reason: 'NOT_APPROVED' });
    expect(fixture.events).toEqual([]);
    expect(generatedDraftToObsidianRecipe({ draft: DRAFT, provenance: PROVENANCE }).title).toBe(DRAFT.title);
  });
});
