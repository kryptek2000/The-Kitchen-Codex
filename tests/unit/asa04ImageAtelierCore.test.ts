import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AssetAdapter, RemoteImageDownloader } from '../../src/application/adapters/AssetAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';
import { createShisoVaultCapability, type ShisoVaultCapabilitySource } from '../../src/application/shisoVaultCapabilities';
import { executeShisoTool } from '../../src/application/shisoTools';
import { classifyImageOperationRequest, classifyImageFollowUpScope } from '../../src/core/shiso/imageGenerationAuthorization';
import { classifyCreationMessage } from '../../src/core/shiso/creationIntent';
import { createTaskIdentity } from '../../src/core/shiso/creationTaskIdentity';
import { resolveShisoImageTask } from '../../src/application/shisoImageTaskResolution';
import { attachImageTaskProvider, createShisoImageTask, imageStatusEligibleForOperation, shisoImageStatusOfHealth } from '../../src/core/shiso/imageTask';
import { RecipeImageBatchController } from '../../src/application/recipeImageBatch';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { assessRecipeImageHealth, MAX_GENERATED_IMAGE_BYTES } from '../../src/core/recipeImage';
import { hashCanonicalMarkdown, saveGeneratedRecipeImageToVault, type RecipeImagePreviewRecord } from '../../src/application/recipeImageSave';
import { localizeRecipeImageToVault, RecipeImageLocalizationConflictError } from '../../src/application/recipeImageLocalization';
import { parseShisoDecision, SHISO_SYSTEM_PROMPT } from '../../server/shiso/conversationTurn';
import {
  buildRecipeImagePrompt,
  canonicalImageRequestBinding,
  validateGenerateRecipeImageRequest,
  validateImageQuoteRequest,
} from '../../server/recipeImage';

const PNG_BYTES = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));
const PNG_BYTES_2 = new Uint8Array([...PNG_BYTES, 0]);

function recipe(id: string, title: string, image?: string, extra: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  const rawMarkdown = extra.rawMarkdown ?? `---\ntitle: ${title}\n---\n# ${title}\n`;
  return {
    id,
    fileName: `${title}.md`,
    filePath: `${title}.md`,
    rawMarkdown,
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
    ...extra,
  } as ObsidianRecipe;
}

class MemoryAsset implements AssetAdapter {
  readonly files = new Map<string, Uint8Array>();
  readonly contentTypes = new Map<string, string>();
  writeCalls: string[] = [];
  deleteCalls: string[] = [];
  constructor(initial: Record<string, Uint8Array> = {}) {
    for (const [path, bytes] of Object.entries(initial)) this.files.set(path, new Uint8Array(bytes));
  }
  async read(path: string): Promise<Uint8Array> {
    const bytes = this.files.get(path);
    if (!bytes) throw new Error(`ENOENT: ${path}`);
    return new Uint8Array(bytes);
  }
  async write(path: string, data: Uint8Array, contentType?: string): Promise<void> {
    this.writeCalls.push(path);
    this.files.set(path, new Uint8Array(data));
    if (contentType) this.contentTypes.set(path, contentType);
  }
  async writeExclusive(path: string, data: Uint8Array, contentType?: string): Promise<void> {
    if (this.files.has(path)) {
      const error = new Error(`exists: ${path}`) as Error & { code: string };
      error.code = 'ASSET_PATH_COLLISION';
      throw error;
    }
    await this.write(path, data, contentType);
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  async delete(path: string): Promise<void> {
    this.deleteCalls.push(path);
    this.files.delete(path);
  }
}

class MemoryVault implements VaultAdapter {
  readonly files = new Map<string, string>();
  events: string[] = [];
  corruptNextWrite = false;
  private corruptRemaining = 0;
  constructor(initial: Record<string, string> = {}) {
    for (const [path, markdown] of Object.entries(initial)) this.files.set(path, markdown);
  }
  async listMarkdownFiles() {
    return [...this.files.keys()].map((path) => ({ path, name: path.split('/').pop() || path }));
  }
  async readText(path: string): Promise<string> {
    const value = this.files.get(path);
    if (value === undefined) throw new Error(`ENOENT: ${path}`);
    return value;
  }
  async writeText(path: string, content: string): Promise<void> {
    this.events.push(`writeText:${path}`);
    if (this.corruptNextWrite) {
      this.corruptNextWrite = false;
      this.corruptRemaining = 1;
      this.files.set(path, content.replace(/image: .*/g, 'image: Assets/Corrupted.png'));
      return;
    }
    this.files.set(path, content);
  }
  async writeTextIfUnchanged(path: string, content: string, expected: string): Promise<void> {
    this.events.push(`writeTextIfUnchanged:${path}`);
    if (this.files.get(path) !== expected) throw new Error('changed on disk');
    await this.writeText(path, content);
  }
  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
}

function captureNetwork() {
  const calls: Array<{ path: string; body?: unknown }> = [];
  const adapter = {
    post: async (path: string, body?: unknown) => {
      calls.push({ path, body });
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    request: async () => ({ status: 404, ok: false, data: {} }),
  };
  return { adapter, calls };
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ASA-04A inventory truth and coverage', () => {
  it('distinguishes healthy, missing, broken, external and unknown without probing or generating', async () => {
    const asset = new MemoryAsset({ 'Assets/valid.png': PNG_BYTES });
    const existsSpy = vi.spyOn(asset, 'exists');
    const recipes = [
      recipe('r-missing', 'Missing Soup'),
      recipe('r-broken', 'Broken Pie', 'Assets/broken.png'),
      recipe('r-valid', 'Valid Salad', 'Assets/valid.png'),
      recipe('r-external', 'External Bowl', 'https://example.com/bowl.jpg'),
      recipe('r-invalid-remote', 'Bad Link Stew', 'data:image/png;base64,AAAA'),
      recipe('r-unknown', 'Unknown Toast', 'Assets/unreadable.png'),
    ];
    const source: ShisoVaultCapabilitySource = {
      getRecipes: () => recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'vault-asa04', source: 'personal' }),
      assessImageHealth: async (entry) => {
        if (entry.image === 'Assets/unreadable.png') {
          return { kind: 'unverifiable_local', deterministic: true, reason: 'read failed' };
        }
        return assessRecipeImageHealth({ image: entry.image }, { asset });
      },
    };
    const capability = createShisoVaultCapability(source);
    const external = await capability.inventoryImages!({ status: 'external' });
    expect(external.entries).toEqual([
      expect.objectContaining({ recipe_id: 'r-external', title: 'External Bowl', status: 'external' }),
    ]);
    expect(external.counts).toEqual({ missing: 1, broken: 2, valid: 1, external: 1, unknown: 1 });
    expect(external.scanned_recipes).toBe(6);
    expect(external.coverage_complete).toBe(true);
    // Remote/data references are classified by syntax only; no local asset read
    // or remote probe happens for them.
    expect(existsSpy.mock.calls.map((call) => call[0])).not.toContain('https://example.com/bowl.jpg');
    expect(shisoImageStatusOfHealth({ kind: 'remote_present', deterministic: true })).toBe('external');
    expect(shisoImageStatusOfHealth({ kind: 'unverifiable_local', deterministic: true })).toBe('unknown');
    expect(imageStatusEligibleForOperation('generate', 'unknown')).toBe(false);
    expect(imageStatusEligibleForOperation('generate', 'external')).toBe(false);
    expect(imageStatusEligibleForOperation('localize', 'external')).toBe(true);
    expect(imageStatusEligibleForOperation('replace', 'valid')).toBe(true);
    expect(imageStatusEligibleForOperation('replace', 'unknown')).toBe(false);

    const fetchSpy = vi.spyOn(globalThis as unknown as { fetch: typeof fetch }, 'fetch').mockImplementation((() => {
      throw new Error('network forbidden during inventory');
    }) as unknown as typeof fetch);
    const generate = vi.fn();
    const obs = await executeShisoTool(
      { tool: 'inventory_vault_images', status: 'all', offset: 0, limit: 20 },
      { vault: capability, recipe: null, session: null, nutrition: null, generateRecipeImage: generate as never },
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(obs.ok).toBe(true);
    if (!obs.ok) throw new Error('expected inventory success');
    expect(obs.summary).toContain('1 external');
    expect(obs.summary).toContain('2 broken');
    expect(obs.data).toMatchObject({
      counts: { missing: 1, broken: 2, valid: 1, external: 1, unknown: 1 },
      scanned_recipes: 6,
      coverage_complete: true,
    });
  });

  it('reports incomplete coverage truthfully when the scan ceiling is exceeded', async () => {
    const recipes = Array.from({ length: 1005 }, (_, index) => recipe(`r-${index}`, `Recipe ${index}`));
    const capability = createShisoVaultCapability({
      getRecipes: () => recipes,
      getNoteCount: () => 0,
      getIdentity: () => ({ id: 'vault-big', source: 'personal' }),
      assessImageHealth: async () => ({ kind: 'missing', deterministic: true, reason: 'No image' }),
    });
    const obs = await executeShisoTool(
      { tool: 'inventory_vault_images', status: 'all', offset: 0, limit: 20 },
      { vault: capability, recipe: null, session: null, nutrition: null },
    );
    expect(obs.ok).toBe(true);
    if (!obs.ok) throw new Error('expected inventory success');
    expect(obs.data).toMatchObject({
      total_recipes: 1005,
      scanned_recipes: 1000,
      coverage_complete: false,
      truncated: true,
      total_matches: 1000,
      counts: { missing: 1000, broken: 0, valid: 0, external: 0, unknown: 0 },
    });
    expect(obs.summary).toContain('Coverage is INCOMPLETE');
    expect(obs.summary).toContain('1000 of 1005');
  });
});

describe('ASA-04 image task identity and creation-vs-image routing', () => {
  it('keeps image operations out of new-recipe creation while preserving recipe creation requests', () => {
    for (const message of [
      'generate them.',
      'generate the missing images.',
      'replace the image for this recipe.',
      'localize the external images.',
      'generate an image for this recipe.',
    ]) {
      expect(classifyCreationMessage(message, false).kind).not.toBe('create');
    }
    expect(createTaskIdentity('generate them.')).toBeNull();
    expect(createTaskIdentity('generate the missing images.')).toBeNull();
    expect(classifyCreationMessage('Generate a recipe for Mango Habanero Wings, with recipe image.', false)).toEqual({
      kind: 'create',
      imageRequested: true,
    });
    expect(classifyImageOperationRequest('generate them.')).toMatchObject({
      authorized: true,
      operations: ['generate'],
      scope: 'set',
    });
    expect(classifyImageOperationRequest('replace the image for this recipe.')).toMatchObject({
      authorized: true,
      operations: ['replace'],
      scope: 'single',
    });
    expect(classifyImageOperationRequest('localize the external images.')).toMatchObject({
      authorized: true,
      operations: ['localize'],
      scope: 'set',
    });
    expect(classifyImageFollowUpScope('generate them.')).toBe('set');
    expect(classifyImageFollowUpScope('generate one for it')).toBe('single');
    // Read-only and how-to questions never authorize an image operation.
    for (const message of [
      'Which recipes have no images?',
      'Show me recipes with missing images.',
      'Can you make it spicier?',
      'Would you make it serve six?',
    ]) {
      expect(classifyImageFollowUpScope(message)).toBeNull();
    }
    expect(classifyImageOperationRequest('localize the external images').operations).toEqual(['localize']);
    expect(classifyImageOperationRequest('Which recipes have no images?').authorized).toBe(false);
    expect(classifyImageOperationRequest('Can you make it spicier?').authorized).toBe(false);
    expect(classifyImageOperationRequest('Would you make it serve six?').authorized).toBe(false);
  });

  it('binds exact canonical targets, revisions, operation, Vault and provider assignment; unknown is never missing', async () => {
    const missing = recipe('r-missing', 'Missing Soup', undefined, { rawMarkdown: '---\ntitle: Missing Soup\n---\nbody\n' });
    const external = recipe('r-external', 'External Bowl', 'https://example.com/bowl.jpg', { rawMarkdown: '---\ntitle: External Bowl\nimage: https://example.com/bowl.jpg\n---\nbody\n' });
    const unknown = recipe('r-unknown', 'Unknown Toast', 'Assets/unreadable.png', { rawMarkdown: '---\ntitle: Unknown Toast\nimage: Assets/unreadable.png\n---\nbody\n' });
    const byId = new Map([missing, external, unknown].map((entry) => [entry.id, entry]));
    const asset = new MemoryAsset();
    const computeContentHash = async (entry: ObsidianRecipe) => hashCanonicalMarkdown(entry.rawMarkdown || '');
    const survey = {
      sessionId: 'session-1',
      epoch: 1,
      turn: 1,
      imageRevision: 1,
      statusFilter: 'all' as const,
      entries: [
        { recipeId: missing.id, title: missing.title, status: 'missing' as const, imageRef: '' },
        { recipeId: external.id, title: external.title, status: 'external' as const, imageRef: 'https://example.com/bowl.jpg' },
        { recipeId: unknown.id, title: unknown.title, status: 'unknown' as const, imageRef: 'Assets/unreadable.png' },
      ],
      totalMatches: 3,
      hasMore: false,
      truncated: false,
      scannedRecipes: 3,
      totalRecipes: 3,
      coverageComplete: true,
    };
    const resolved = await resolveShisoImageTask({
      taskId: 'task-1',
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'generate',
      survey,
      getRecipeById: (id) => byId.get(id) ?? null,
      asset,
      computeContentHash,
      visualDirection: '  moody daylight, no text  ',
      providerAssignment: { mode: 'user_selected', providerId: 'gemini-image', modelId: 'gemini-2.5-flash-image', credentialSource: 'session_environment' },
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error('expected task resolution');
    expect(resolved.task.targets).toHaveLength(1);
    expect(resolved.task.targets[0]).toMatchObject({
      recipeId: missing.id,
      title: missing.title,
      filePath: missing.filePath,
      imageRef: '',
      imageStatus: 'missing',
      recipeRevision: await computeContentHash(missing),
    });
    expect(resolved.task).toMatchObject({
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'generate',
      visualDirection: 'moody daylight, no text',
      providerAssignment: {
        mode: 'user_selected',
        providerId: 'gemini-image',
        modelId: 'gemini-2.5-flash-image',
      },
    });
    expect(resolved.task.fingerprint).not.toBe(createShisoImageTask({
      taskId: 'task-1',
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'generate',
      targets: resolved.task.targets,
      visualDirection: 'different direction',
      providerAssignment: resolved.task.providerAssignment,
    }).fingerprint);
    // Unknown is not eligible for generation.
    const rejectedUnknown = await resolveShisoImageTask({
      taskId: 'task-2',
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'generate',
      recipeIds: [unknown.id],
      getRecipeById: (id) => byId.get(id) ?? null,
      computeContentHash,
    });
    expect(rejectedUnknown).toMatchObject({ ok: false, reason: 'operation_mismatch' });
    // Localization resolves only external refs and binds the exact URL/ref.
    const localize = await resolveShisoImageTask({
      taskId: 'task-3',
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'localize',
      recipeIds: [external.id],
      getRecipeById: (id) => byId.get(id) ?? null,
      asset,
      computeContentHash,
    });
    expect(localize.ok).toBe(true);
    if (!localize.ok) throw new Error('expected localization task');
    expect(localize.task.targets[0]).toMatchObject({
      recipeId: external.id,
      imageRef: 'https://example.com/bowl.jpg',
      imageStatus: 'external',
    });
    // Incomplete survey / stale image reference fail closed.
    const incomplete = await resolveShisoImageTask({
      taskId: 'task-4',
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'generate',
      survey: { ...survey, hasMore: true },
      getRecipeById: (id) => byId.get(id) ?? null,
      asset,
      computeContentHash,
    });
    expect(incomplete).toMatchObject({ ok: false, reason: 'no_targets' });
    const stale = await resolveShisoImageTask({
      taskId: 'task-5',
      conversationKey: 'global',
      vaultId: 'vault-1',
      vaultLifecycle: 'life-1',
      operation: 'localize',
      survey: {
        ...survey,
        entries: [{ recipeId: external.id, title: external.title, status: 'external', imageRef: 'https://example.com/old.jpg' }],
        totalMatches: 1,
      },
      getRecipeById: (id) => byId.get(id) ?? null,
      asset,
      computeContentHash,
    });
    expect(stale).toMatchObject({ ok: false, reason: 'stale_recipe' });
  });
});

describe('ASA-04A batch controller paid-call guard', () => {
  it('executes at most one provider call per recipe even if confirm is invoked concurrently', async () => {
    const r1 = recipe('m1.md', 'Missing Soup');
    const r2 = recipe('m2.md', 'Missing Stew');
    const targets = [];
    for (const entry of [r1, r2]) {
      targets.push({
        recipeId: entry.id,
        title: entry.title,
        filePath: entry.filePath,
        recipeRevision: await hashCanonicalMarkdown(entry.rawMarkdown || ''),
        imageRef: '',
        imageStatus: 'missing' as const,
      });
    }
    const task = createShisoImageTask({
      taskId: 'batch-1',
      conversationKey: 'global',
      vaultId: 'vault-batch',
      vaultLifecycle: 'life-batch',
      operation: 'generate',
      targets,
    });
    const bound = attachImageTaskProvider(task, {
      mode: 'server_default',
      providerId: 'gemini-image',
      modelId: 'gemini-image-model',
    });
    expect(bound.fingerprint).not.toBe(task.fingerprint);
    expect(bound.taskId).toBe(task.taskId);
    let quoteCalls = 0;
    const generateTitles: string[] = [];
    const network = {
      post: async (path: string, body: unknown) => {
        const record = body as Record<string, unknown>;
        if (path === '/api/recipes/image/quote') {
          quoteCalls += 1;
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              provider: { id: 'gemini-image', name: 'Gemini Image' },
              model: 'gemini-image-model',
              credentialSource: 'server_environment',
              costClass: 'paid',
              costLabel: 'Paid image',
              requiresConfirmation: true,
              confirmationToken: `batch-token-${quoteCalls}`,
              confirmationExpiresAt: Date.now() + 60000,
            },
          };
        }
        if (path === '/api/recipes/image/generate') {
          generateTitles.push(String(record['title']));
          return {
            status: 200,
            ok: true,
            data: {
              token: `preview-${generateTitles.length}`,
              contentType: 'image/png',
              provider: 'gemini-image',
              model: 'gemini-image-model',
              recipeContentHash: String(record['recipeContentHash'] ?? ''),
              vaultSessionId: 'vault-session-batch',
              expiresAt: Date.now() + 60000,
            },
          };
        }
        return { status: 404, ok: false, data: {} };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 200, ok: true, data: { ok: true } }),
    };
    const support = {
      vaultSessionId: 'vault-session-batch',
      asset: new MemoryAsset(),
      computeContentHash: async (entry: ObsidianRecipe) => hashCanonicalMarkdown(entry.rawMarkdown || ''),
      saveImage: async () => ({ imagePath: 'Assets/x.png', provider: 'gemini-image', model: 'gemini-image-model', generatedAt: '2026-12-15T00:00:00Z' }),
    };
    const controller = new RecipeImageBatchController({
      network: network as never,
      support,
      onState: () => {},
    });
    await controller.start(bound, [r1, r2]);
    expect(controller.getState().phase).toBe('confirming');
    expect(quoteCalls).toBe(2);
    expect(generateTitles).toEqual([]);
    await Promise.all([controller.confirm(), controller.confirm()]);
    expect(controller.getState().phase).toBe('preview');
    expect(generateTitles).toEqual(['Missing Soup', 'Missing Stew']);
    await controller.confirm();
    expect(generateTitles).toEqual(['Missing Soup', 'Missing Stew']);
    controller.close();
  });
});

describe('ASA-04A replacement save', () => {
  const SESSION = 'vault-session-asa04';

  function preview(hash: string): RecipeImagePreviewRecord {
    return {
      token: 'tok',
      bytes: PNG_BYTES_2,
      contentType: 'image/png',
      provider: 'gemini-image',
      model: 'gemini-2.5-flash-image',
      recipeContentHash: hash,
      vaultSessionId: SESSION,
    };
  }

  it('replaces a valid image only when explicitly authorized, preserving the old asset and unrelated content', async () => {
    const oldAsset = 'Assets/Old Soup.png';
    const markdown = `---\ntitle: Test Soup\nimage: ${oldAsset}\ncustom: keep-me\n---\n\n# Test Soup\n\nUnrelated body with ![note](Assets/note.png).\n`;
    const vault = new MemoryVault({ 'Test Soup.md': markdown });
    const asset = new MemoryAsset({
      [oldAsset]: PNG_BYTES,
      'Assets/Test Soup.png': PNG_BYTES,
      'Assets/note.png': PNG_BYTES,
    });
    const hash = await hashCanonicalMarkdown(markdown);
    const deps = {
      vault,
      asset,
      previewSource: { resolvePreview: async () => preview(hash) },
    };
    await expect(saveGeneratedRecipeImageToVault(deps, {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      token: 'tok',
      activeVaultSessionId: SESSION,
      approved: true,
    })).rejects.toMatchObject({ reason: 'IMAGE_ALREADY_PRESENT' });
    expect(asset.writeCalls).toEqual([]);
    expect(vault.events).toEqual([]);

    const result = await saveGeneratedRecipeImageToVault(deps, {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      token: 'tok',
      activeVaultSessionId: SESSION,
      approved: true,
      replaceExisting: true,
    });
    // Collision-free next name; existing assets are preserved byte-identical.
    expect(result.imagePath).toBe('Assets/Test Soup (1).png');
    expect(result.previousImageRef).toBe(oldAsset);
    expect(asset.files.get(oldAsset)).toEqual(PNG_BYTES);
    expect(asset.files.get('Assets/Test Soup.png')).toEqual(PNG_BYTES);
    expect(asset.files.get(result.imagePath)).toEqual(PNG_BYTES_2);
    expect(asset.deleteCalls).toEqual([]);
    const saved = vault.files.get('Test Soup.md') || '';
    expect(saved).toContain(`image: ${result.imagePath}`);
    expect(saved).toContain('custom: keep-me');
    expect(saved).toContain('Unrelated body with ![note](Assets/note.png).');
    expect(saved).not.toContain(`image: ${oldAsset}`);
  });

  it('restores the previous image/recipe relationship when post-write verification fails and transaction content is still current', async () => {
    const oldAsset = 'Assets/Old Soup.png';
    const markdown = `---\ntitle: Test Soup\nimage: ${oldAsset}\n---\nbody\n`;
    const vault = new MemoryVault({ 'Test Soup.md': markdown });
    const asset = new MemoryAsset({ [oldAsset]: PNG_BYTES });
    const hash = await hashCanonicalMarkdown(markdown);
    const originalWrite = asset.write.bind(asset);
    let writes = 0;
    asset.write = async (path, data, contentType) => {
      writes += 1;
      await originalWrite(path, data, contentType);
    };
    // Let the new asset be written/verified, then make the post-Markdown health
    // read fail while the transaction Markdown is still the exact current file.
    const originalRead = asset.read.bind(asset);
    let corruptReads = false;
    asset.read = async (path) => {
      if (corruptReads && path.includes('Test Soup')) throw new Error('asset read unavailable');
      return originalRead(path);
    };
    const originalVerify = vault.writeTextIfUnchanged!.bind(vault);
    vault.writeTextIfUnchanged = async (path, content, expected) => {
      const result = await originalVerify(path, content, expected);
      if (content !== markdown) corruptReads = true;
      return result;
    };
    await expect(saveGeneratedRecipeImageToVault(
      { vault, asset, previewSource: { resolvePreview: async () => preview(hash) } },
      {
        recipePath: 'Test Soup.md',
        recipeTitle: 'Test Soup',
        token: 'tok',
        activeVaultSessionId: SESSION,
        approved: true,
        replaceExisting: true,
      },
    )).rejects.toMatchObject({ reason: 'ASSET_WRITE_UNVERIFIED' });
    expect(writes).toBeGreaterThan(0);
    expect(vault.files.get('Test Soup.md')).toBe(markdown);
    expect(asset.files.get(oldAsset)).toEqual(PNG_BYTES);
    expect(asset.deleteCalls).toEqual([]);
  });
});

describe('ASA-04B external image localization', () => {
  const EXTERNAL = 'https://images.example.test/soup.png';

  function markdownWithExternal(image = EXTERNAL): string {
    return `---\ntitle: Test Soup\nimage: ${image}\ncustomField: preserved-value\n---\n\n# Test Soup\n\nA warm bowl.\n`;
  }

  function memoryDeps(download: RemoteImageDownloader, vault = new MemoryVault({ 'Test Soup.md': markdownWithExternal() }), asset = new MemoryAsset()) {
    return { vault, asset, downloadRemoteImage: download };
  }

  it('requires explicit approval and contacts no host without it', async () => {
    const download = vi.fn(async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }));
    const deps = memoryDeps({ downloadRemoteImage: download });
    const hash = await hashCanonicalMarkdown(markdownWithExternal());
    await expect(localizeRecipeImageToVault(deps, {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      expectedImageRef: EXTERNAL,
      expectedRecipeContentHash: hash,
      activeVaultSessionId: 'vault-session-asa04',
      approved: false as never,
    })).rejects.toMatchObject({ reason: 'NOT_APPROVED' });
    expect(download).not.toHaveBeenCalled();
    expect(deps.vault.files.get('Test Soup.md')).toBe(markdownWithExternal());
  });

  it('downloads through the injected proxy port, validates raster bytes, writes collision-free and verifies Markdown readback', async () => {
    const fetchSpy = vi.spyOn(globalThis as unknown as { fetch: typeof fetch }, 'fetch').mockImplementation((() => {
      throw new Error('direct fetch forbidden');
    }) as unknown as typeof fetch);
    const calls: Array<{ url: string; signal?: AbortSignal }> = [];
    const download: RemoteImageDownloader = {
      downloadRemoteImage: async (url, options) => {
        calls.push({ url, ...(options?.signal ? { signal: options.signal } : {}) });
        return { bytes: PNG_BYTES, contentType: 'image/png' };
      },
    };
    const vault = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
    const asset = new MemoryAsset({ 'Assets/Test Soup.png': PNG_BYTES_2 });
    const hash = await hashCanonicalMarkdown(markdownWithExternal());
    const result = await localizeRecipeImageToVault(memoryDeps(download, vault, asset), {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      expectedImageRef: EXTERNAL,
      expectedRecipeContentHash: hash,
      activeVaultSessionId: 'vault-session-asa04',
      approved: true,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(EXTERNAL);
    expect(result.imagePath).toBe('Assets/Test Soup (1).png');
    expect(result.previousImageRef).toBe(EXTERNAL);
    expect(result.contentType).toBe('image/png');
    expect(result.bytes).toBe(PNG_BYTES.length);
    expect(asset.files.get('Assets/Test Soup.png')).toEqual(PNG_BYTES_2);
    expect(asset.files.get(result.imagePath)).toEqual(PNG_BYTES);
    const saved = vault.files.get('Test Soup.md') || '';
    expect(saved).toContain(`image: ${result.imagePath}`);
    expect(saved).toContain('customField: preserved-value');
    expect(saved).toContain('A warm bowl.');
    expect(saved).not.toContain(EXTERNAL);
    expect(await assessRecipeImageHealth({ image: result.imagePath }, { asset })).toMatchObject({ kind: 'valid_local' });
  });

  it('rejects stale revisions/changed refs before contacting the host', async () => {
    const download = vi.fn(async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }));
    const deps = memoryDeps({ downloadRemoteImage: download });
    const staleHash = await hashCanonicalMarkdown('different markdown');
    await expect(localizeRecipeImageToVault(deps, {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      expectedImageRef: EXTERNAL,
      expectedRecipeContentHash: staleHash,
      activeVaultSessionId: 'vault-session-asa04',
      approved: true,
    })).rejects.toMatchObject({ reason: 'RECIPE_CHANGED' });
    const actualHash = await hashCanonicalMarkdown(markdownWithExternal());
    await expect(localizeRecipeImageToVault(deps, {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      expectedImageRef: 'https://images.example.test/other.png',
      expectedRecipeContentHash: actualHash,
      activeVaultSessionId: 'vault-session-asa04',
      approved: true,
    })).rejects.toMatchObject({ reason: 'IMAGE_CHANGED' });
    expect(download).not.toHaveBeenCalled();
    expect(deps.vault.files.get('Test Soup.md')).toBe(markdownWithExternal());
  });

  it('preserves the original external URL on download, byte-validation, conditional-write and verification failures', async () => {
    const hash = await hashCanonicalMarkdown(markdownWithExternal());
    const input = {
      recipePath: 'Test Soup.md',
      recipeTitle: 'Test Soup',
      expectedImageRef: EXTERNAL,
      expectedRecipeContentHash: hash,
      activeVaultSessionId: 'vault-session-asa04',
      approved: true as const,
    };
    // Download failure.
    const vault1 = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
    const asset1 = new MemoryAsset();
    await expect(localizeRecipeImageToVault(
      memoryDeps({ downloadRemoteImage: async () => { throw new Error('blocked'); } }, vault1, asset1),
      input,
    )).rejects.toMatchObject({ reason: 'DOWNLOAD_FAILED' });
    expect(vault1.files.get('Test Soup.md')).toBe(markdownWithExternal());
    expect(asset1.writeCalls).toEqual([]);

    // Invalid bytes / SVG / mismatched MIME.
    for (const bad of [
      { bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), contentType: 'image/png' },
      { bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), contentType: 'image/svg+xml' },
      { bytes: PNG_BYTES, contentType: 'image/jpeg' },
      { bytes: PNG_BYTES.slice(0, 4), contentType: 'image/png' },
    ]) {
      const vault = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
      const asset = new MemoryAsset();
      await expect(localizeRecipeImageToVault(
        memoryDeps({ downloadRemoteImage: async () => bad }, vault, asset),
        input,
      )).rejects.toBeInstanceOf(RecipeImageLocalizationConflictError);
      expect(vault.files.get('Test Soup.md')).toBe(markdownWithExternal());
      expect(asset.writeCalls).toEqual([]);
    }

    // Conditional write conflict / changed file during localization.
    const vaultWrite = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
    vaultWrite.writeTextIfUnchanged = async () => { throw new Error('changed on disk'); };
    await expect(localizeRecipeImageToVault(
      memoryDeps({ downloadRemoteImage: async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }) }, vaultWrite, new MemoryAsset()),
      input,
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(vaultWrite.files.get('Test Soup.md')).toBe(markdownWithExternal());

    // Vault without conditional writes fails closed BEFORE contacting the host.
    const download = vi.fn(async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }));
    const vaultNoConditional = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
    (vaultNoConditional as unknown as { writeTextIfUnchanged?: unknown }).writeTextIfUnchanged = undefined;
    await expect(localizeRecipeImageToVault(
      memoryDeps({ downloadRemoteImage: download }, vaultNoConditional, new MemoryAsset()),
      input,
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(download).not.toHaveBeenCalled();
    expect(vaultNoConditional.files.get('Test Soup.md')).toBe(markdownWithExternal());

    // Concurrent writer change after our write is preserved, never overwritten.
    const vaultConcurrent = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
    const newerMarkdown = markdownWithExternal().replace('A warm bowl.', 'OWNER EDIT.').replace(EXTERNAL, 'Assets/owner.png');
    vaultConcurrent.writeTextIfUnchanged = async (path, content, expected) => {
      if (vaultConcurrent.files.get(path) !== expected) throw new Error('changed on disk');
      vaultConcurrent.files.set(path, content);
      vaultConcurrent.files.set(path, newerMarkdown);
    };
    await expect(localizeRecipeImageToVault(
      memoryDeps({ downloadRemoteImage: async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }) }, vaultConcurrent, new MemoryAsset()),
      input,
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(vaultConcurrent.files.get('Test Soup.md')).toBe(newerMarkdown);

    // Readback failure after commit reports an unverified outcome and never
    // claims the original reference was retained.
    const vaultReadFail = new MemoryVault({ 'Test Soup.md': markdownWithExternal() });
    const originalReadText = vaultReadFail.readText.bind(vaultReadFail);
    let readFailsAfterWrite = false;
    const originalWriteIfUnchanged = vaultReadFail.writeTextIfUnchanged!.bind(vaultReadFail);
    vaultReadFail.writeTextIfUnchanged = async (path, content, expected) => {
      await originalWriteIfUnchanged(path, content, expected);
      readFailsAfterWrite = true;
    };
    vaultReadFail.readText = async (path) => {
      if (readFailsAfterWrite) throw new Error('readback unavailable');
      return originalReadText(path);
    };
    await expect(localizeRecipeImageToVault(
      memoryDeps({ downloadRemoteImage: async () => ({ bytes: PNG_BYTES, contentType: 'image/png' }) }, vaultReadFail, new MemoryAsset()),
      input,
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_UNVERIFIED' });
    expect(vaultReadFail.files.get('Test Soup.md')).toContain('Assets/Test Soup.png');
  });
});

describe('ASA-04 server tool contract and culinary prompt guidance', () => {
  it('parses exact bounded image/localization args and rejects oversized target lists', () => {
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'generate_recipe_image',
      args: {
        recipe_ids: ['a.md', 'b.md'],
        operation: 'replace',
        visual_direction: '  warm evening light  ',
      },
    })).toMatchObject({
      kind: 'tool_request',
      tool: 'generate_recipe_image',
      args: {
        tool: 'generate_recipe_image',
        recipe_ids: ['a.md', 'b.md'],
        operation: 'replace',
        visual_direction: 'warm evening light',
      },
    });
    expect(parseShisoDecision({
      kind: 'tool_request',
      tool: 'localize_recipe_images',
      args: { recipe_ids: ['ext-a.md'] },
    })).toMatchObject({
      kind: 'tool_request',
      tool: 'localize_recipe_images',
      args: { tool: 'localize_recipe_images', recipe_ids: ['ext-a.md'] },
    });
    const tooMany = parseShisoDecision({
      kind: 'tool_request',
      tool: 'generate_recipe_image',
      args: { recipe_ids: Array.from({ length: 9 }, (_, index) => `r-${index}.md`) },
    });
    expect(tooMany).toMatchObject({ kind: 'tool_request', tool: 'generate_recipe_image' });
    if (tooMany?.kind === 'tool_request') {
      expect((tooMany.args as { recipe_ids?: unknown }).recipe_ids).toBeUndefined();
    }
    expect(SHISO_SYSTEM_PROMPT).toContain('localize_recipe_images');
    expect(SHISO_SYSTEM_PROMPT).toContain('Generating, replacing or localizing images is NOT creating a new recipe');
  });

  it('binds visual direction into quote/generate validation and keeps prompt safety', () => {
    const base = { title: 'Test Soup', ingredients: ['water'], cuisine: 'French', course: 'Soup', description: 'Warm.' };
    const identity = {
      recipeId: 'r-test-soup',
      recipePath: 'Recipes/Test Soup.md',
      recipeContentHash: 'a'.repeat(64),
    };
    const quote = validateImageQuoteRequest({ ...base, ...identity, visualDirection: '  rustic table  ', vaultSessionId: 'vault-session-asa04' });
    expect(quote.ok).toBe(true);
    if (!quote.ok || !quote.value) throw new Error('expected quote validation');
    expect(quote.value.visualDirection).toBe('rustic table');
    expect(canonicalImageRequestBinding(base)).not.toBe(canonicalImageRequestBinding(quote.value));
    const generated = validateGenerateRecipeImageRequest({ ...base, ...identity, visualDirection: 'rustic table' });
    expect(generated.ok).toBe(true);
    if (!generated.ok || !generated.value) throw new Error('expected generate validation');
    expect(canonicalImageRequestBinding(generated.value)).toBe(canonicalImageRequestBinding(quote.value));
    expect(canonicalImageRequestBinding({ ...identity, recipeContentHash: 'b'.repeat(64), ...base, visualDirection: 'rustic table' }))
      .not.toBe(canonicalImageRequestBinding(quote.value));
    expect(canonicalImageRequestBinding({ ...identity, recipeId: 'r-other', ...base, visualDirection: 'rustic table' }))
      .not.toBe(canonicalImageRequestBinding(quote.value));
    expect(canonicalImageRequestBinding({ ...identity, recipePath: 'Recipes/Other.md', ...base, visualDirection: 'rustic table' }))
      .not.toBe(canonicalImageRequestBinding(quote.value));
    expect(validateGenerateRecipeImageRequest({ ...base, visualDirection: 'x'.repeat(501) }).value?.visualDirection).toHaveLength(500);
    const prompt = buildRecipeImagePrompt({ ...base, visualDirection: 'rustic table' });
    expect(prompt).toContain('Owner visual direction (styling guidance only');
    expect(prompt).toContain('Do NOT depict ingredients that are not in the recipe.');
    expect(MAX_GENERATED_IMAGE_BYTES).toBeGreaterThan(PNG_BYTES.length);
  });
});
