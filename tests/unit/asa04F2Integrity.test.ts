import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import type { AssetAdapter, RemoteImageDownloader } from '../../src/application/adapters/AssetAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import { hydrateAiSelections, saveAiSelection, resetAiSelection } from '../../src/application/aiSelection';
import { RecipeImageRecoveryController } from '../../src/application/recipeImageRecovery';
import { RecipeImageBatchController } from '../../src/application/recipeImageBatch';
import { createShisoImageTask, type ShisoImageTaskTarget } from '../../src/core/shiso/imageTask';
import {
  validateGeneratedImageDecodable,
  assessRecipeImageHealth,
} from '../../src/core/recipeImage';
import {
  hashCanonicalMarkdown,
  saveGeneratedRecipeImageToVault,
  type RecipeImagePreviewRecord,
} from '../../src/application/recipeImageSave';
import { localizeRecipeImageToVault } from '../../src/application/recipeImageLocalization';
import { BrowserFsaVaultAdapter } from '../../src/platform/browser/BrowserFsaVaultAdapter';
import { ObsidianVaultAdapter } from '../../src/platform/obsidian/ObsidianVaultAdapter';

const AUDIT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_VALID = new Uint8Array(Buffer.from(AUDIT_PNG_BASE64, 'base64'));
const TRUNCATED_PNG = PNG_VALID.slice(0, 33);
const TRUNCATED_JPEG = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
const SESSION = 'vault-session-f2';
const EXTERNAL = 'https://assets.example.test/bean.png';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

class MemoryAsset implements AssetAdapter {
  files = new Map<string, Uint8Array>();
  writeCalls: string[] = [];
  deleteCalls: string[] = [];
  constructor(initial: Record<string, Uint8Array> = {}) {
    for (const [key, value] of Object.entries(initial)) this.files.set(key, new Uint8Array(value));
  }
  async read(p: string): Promise<Uint8Array> {
    const value = this.files.get(p);
    if (!value) throw new Error(`ENOENT: ${p}`);
    return new Uint8Array(value);
  }
  async write(p: string, data: Uint8Array): Promise<void> {
    this.writeCalls.push(p);
    this.files.set(p, new Uint8Array(data));
  }
  async writeExclusive(p: string, data: Uint8Array): Promise<void> {
    if (this.files.has(p)) {
      const error = new Error(`exists: ${p}`) as Error & { code?: string };
      error.code = 'ASSET_PATH_COLLISION';
      throw error;
    }
    await this.write(p, data);
  }
  async exists(p: string): Promise<boolean> {
    return this.files.has(p);
  }
  async delete(p: string): Promise<void> {
    this.deleteCalls.push(p);
    this.files.delete(p);
  }
}

function recipeAt(filePath: string, title: string, image?: string, body = 'Cook beans.'): ObsidianRecipe {
  return {
    id: filePath,
    fileName: filePath.split('/').pop() || filePath,
    filePath,
    rawMarkdown: `---\ntitle: ${title}\n${image ? `image: ${image}\n` : ''}other: untouched\nnutrition:\n  kcal: 321\n---\n\n# ${title}\n\n${body}\n`,
    title,
    servings: 2,
    ingredients: [{ original: '1 cup beans', name: 'beans' }],
    instructions: [{ stepNumber: 1, text: body }],
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
    ...(image !== undefined ? { image } : {}),
  } as unknown as ObsidianRecipe;
}

function providerNet() {
  const quoteBodies: Record<string, unknown>[] = [];
  const generateBodies: Record<string, unknown>[] = [];
  let providerCalls = 0;
  const net = {
    get quoteBodies() { return quoteBodies; },
    get generateBodies() { return generateBodies; },
    get providerCalls() { return providerCalls; },
    post: async (p: string, body?: unknown) => {
      const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      if (p === '/api/recipes/image/quote') {
        quoteBodies.push(record);
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            provider: { id: 'synthetic-image', name: 'Synthetic Image' },
            model: 'synthetic-model',
            credentialSource: 'server_environment',
            costClass: 'paid',
            costLabel: 'Synthetic charge',
            requiresConfirmation: true,
            confirmationToken: `token-${quoteBodies.length}`,
            confirmationExpiresAt: Date.now() + 120_000,
          },
        };
      }
      if (p === '/api/recipes/image/generate') {
        providerCalls += 1;
        generateBodies.push(record);
        return {
          status: 200,
          ok: true,
          data: {
            token: `preview-${providerCalls}`,
            contentType: 'image/png',
            provider: 'synthetic-image',
            model: 'synthetic-model',
            recipeContentHash: String(record['recipeContentHash'] ?? ''),
            vaultSessionId: String(record['vaultSessionId'] ?? SESSION),
            expiresAt: Date.now() + 120_000,
          },
        };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    request: async () => ({ status: 200, ok: true, data: { ok: true } }),
  };
  return net;
}

interface StorageSupportOptions {
  readonly disk: Map<string, string>;
  readonly live: Map<string, ObsidianRecipe>;
  readonly api: Map<string, ObsidianRecipe> | null;
  readonly lifecycle?: () => string;
  readonly readImpl?: (path: string, disk: Map<string, string>) => Promise<string>;
  readonly reads?: Array<{ path: string; markdownHash?: string }>;
}

function storageSupport(options: StorageSupportOptions): RecipeImageRecoverySupport {
  const reads = options.reads ?? [];
  return {
    vaultSessionId: SESSION,
    asset: new MemoryAsset(),
    computeContentHash: (entry) => hashCanonicalMarkdown(entry.rawMarkdown || ''),
    resolveCurrentRecipe: (entry) => options.live.get(entry.id) ?? null,
    ...(options.lifecycle ? { getVaultLifecycle: options.lifecycle } : {}),
    readCanonicalRecipeMarkdown: async (recipePath) => {
      const record: { path: string; markdownHash?: string } = { path: recipePath };
      reads.push(record);
      let markdown: string;
      if (options.readImpl) {
        markdown = await options.readImpl(recipePath, options.disk);
      } else {
        const value = options.disk.get(recipePath);
        if (value === undefined) throw new Error(`missing canonical markdown: ${recipePath}`);
        markdown = value;
      }
      record.markdownHash = await hashCanonicalMarkdown(markdown);
      return markdown;
    },
    saveImage: async (input) => ({
      imagePath: `Assets/${input.recipeTitle}.png`,
      provider: 'synthetic',
      model: 'synthetic-model',
      generatedAt: '2026-12-15T00:00:00.000Z',
    }),
  };
}

describe('ASA-04-F2 F2-01 — direct canonical storage authority before generation', () => {
  it('single recipe: disk image/body change, removal and unreadable storage make ZERO provider calls; unchanged makes exactly one', async () => {
    const modes = ['unchanged', 'image', 'body', 'removed', 'unreadable'] as const;
    for (const mode of modes) {
      const filePath = 'Recipes/Lemon Herb Trout.md';
      const base = recipeAt(filePath, 'Lemon Herb Trout');
      const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
      const disk = new Map<string, string>([[filePath, base.rawMarkdown]]);
      const reads: Array<{ path: string; markdownHash?: string }> = [];
      const unreadablePaths = new Set<string>();
      const support = storageSupport({
        disk,
        live,
        api: live,
        lifecycle: () => 'life-f2-single',
        reads,
        readImpl: async (path, files) => {
          if (unreadablePaths.has(path)) throw new Error('EACCES: unreadable canonical Markdown');
          const value = files.get(path);
          if (value === undefined) throw new Error('ENOENT: removed canonical Markdown');
          return value;
        },
      });
      const net = providerNet();
      const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
      await controller.generate(base);
      expect(net.quoteBodies, mode).toHaveLength(1);
      expect(net.providerCalls, mode).toBe(0);
      expect(net.quoteBodies[0], mode).toMatchObject({
        title: 'Lemon Herb Trout',
        recipeId: filePath,
        recipePath: filePath,
        vaultSessionId: SESSION,
      });

      if (mode === 'image') {
        disk.set(filePath, base.rawMarkdown.replace('other: untouched', 'other: untouched\nimage: Assets/Trout.png'));
      } else if (mode === 'body') {
        disk.set(filePath, base.rawMarkdown.replace('Cook beans.', 'OWNER DISK BODY EDIT.'));
      } else if (mode === 'removed') {
        disk.delete(filePath);
      } else if (mode === 'unreadable') {
        unreadablePaths.add(filePath);
      }
      await controller.confirm(base);
      expect(reads.length, mode).toBeGreaterThanOrEqual(1);
      expect(reads[0]?.path, mode).toBe(filePath);
      if (mode === 'unchanged') {
        expect(net.providerCalls, mode).toBe(1);
        expect(net.generateBodies[0], mode).toMatchObject({ recipeId: filePath, recipePath: filePath });
        expect(controller.getState().phase, mode).toBe('preview');
        // A duplicate confirmation cannot dispatch again.
        await controller.confirm(base);
        expect(net.providerCalls, mode).toBe(1);
      } else {
        expect(net.providerCalls, mode).toBe(0);
        expect(controller.getState().messageKind, mode).toBe('error');
        expect(controller.getState().message, mode).toMatch(/No provider call was made/i);
      }
      controller.close();
    }
  });

  it('unsaved draft recipe without canonical filePath keeps its draft identity and does not read nonexistent storage', async () => {
    const draft = {
      id: 'draft-mango-wings',
      fileName: 'Mango Habanero Wings.md',
      rawMarkdown: '---\ntitle: Mango Habanero Wings\n---\n# Mango Habanero Wings\n',
      title: 'Mango Habanero Wings',
      servings: 2,
      ingredients: [],
      instructions: [],
      tags: ['food/recipes'],
      callouts: [],
      wikilinks: [],
      dataviewFields: {},
    } as unknown as ObsidianRecipe;
    const live = new Map<string, ObsidianRecipe>([[draft.id, draft]]);
    const disk = new Map<string, string>();
    const reads: Array<{ path: string; markdownHash?: string }> = [];
    const support = storageSupport({
      disk,
      live,
      api: live,
      lifecycle: () => 'life-f2-draft',
      reads,
    });
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    await controller.generate(draft);
    await controller.confirm(draft);
    expect(net.quoteBodies).toHaveLength(1);
    expect(net.providerCalls).toBe(1);
    expect(reads).toHaveLength(0);
    expect(controller.getState().phase).toBe('preview');
    controller.close();
  });

  it('batch: stale disk target is skipped with zero provider calls while unchanged target continues exactly once', async () => {
    for (const mode of ['image', 'removed', 'unreadable'] as const) {
      const first = recipeAt('Recipes/Basil Beans.md', 'Basil Beans');
      const second = recipeAt('Recipes/Cumin Rice.md', 'Cumin Rice');
      const live = new Map<string, ObsidianRecipe>([[first.id, first], [second.id, second]]);
      const disk = new Map<string, string>([[first.filePath, first.rawMarkdown], [second.filePath, second.rawMarkdown]]);
      const reads: Array<{ path: string; markdownHash?: string }> = [];
      const unreadable = new Set<string>();
      const support = storageSupport({
        disk,
        live,
        api: live,
        lifecycle: () => 'life-f2-batch',
        reads,
        readImpl: async (path, files) => {
          if (unreadable.has(path)) throw new Error('EACCES: unreadable');
          const value = files.get(path);
          if (value === undefined) throw new Error('ENOENT: removed');
          return value;
        },
      });
      const targets: ShisoImageTaskTarget[] = [];
      for (const entry of [first, second]) {
        targets.push({
          recipeId: entry.id,
          title: entry.title,
          filePath: entry.filePath,
          recipeRevision: await hashCanonicalMarkdown(entry.rawMarkdown || ''),
          imageRef: '',
          imageStatus: 'missing',
        });
      }
      const task = createShisoImageTask({
        taskId: 'batch-f2-storage',
        conversationKey: 'global',
        vaultId: SESSION,
        vaultLifecycle: 'life-f2-batch',
        operation: 'generate',
        targets,
      });
      const net = providerNet();
      const controller = new RecipeImageBatchController({ network: net as never, support, onState: () => {} });
      await controller.start(task, [first, second]);
      expect(net.quoteBodies, mode).toHaveLength(2);
      expect(net.providerCalls, mode).toBe(0);
      if (mode === 'image') {
        disk.set(first.filePath, first.rawMarkdown.replace('other: untouched', 'other: untouched\nimage: Assets/Trout.png'));
      } else if (mode === 'removed') {
        disk.delete(first.filePath);
      } else {
        unreadable.add(first.filePath);
      }
      await controller.confirm();
      expect(net.providerCalls, mode).toBe(1);
      expect(net.generateBodies[0]?.['title'], mode).toBe('Cumin Rice');
      const state = controller.getState();
      const staleItem = state.batch?.items.find((item) => item.recipeId === first.id);
      const goodItem = state.batch?.items.find((item) => item.recipeId === second.id);
      expect(staleItem?.phase, mode).toBe('failed');
      expect(staleItem?.message, mode).toMatch(/No provider call was made/i);
      expect(goodItem?.phase, mode).toBe('preview');
      expect(reads.some((entry) => entry.path === first.filePath), mode).toBe(true);
      expect(reads.some((entry) => entry.path === second.filePath), mode).toBe(true);
      await controller.confirm();
      expect(net.providerCalls, mode).toBe(1);
      controller.close();
    }
  });

  it('rechecks Vault lifecycle after an asynchronous canonical storage read with zero provider calls', async () => {
    const filePath = 'Recipes/Lemon Herb Trout.md';
    const base = recipeAt(filePath, 'Lemon Herb Trout');
    const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
    const disk = new Map<string, string>([[filePath, base.rawMarkdown]]);
    let lifecycle = 'life-before-read';
    let releaseRead!: (value: string) => void;
    const readStarted = new Promise<void>((resolve) => {
      // resolved below when read begins
      (globalThis as unknown as { __readStarted?: () => void }).__readStarted = resolve;
    });
    let readGate = new Promise<string>((resolve) => { releaseRead = resolve; });
    const support = storageSupport({
      disk,
      live,
      api: live,
      lifecycle: () => lifecycle,
      readImpl: async () => {
        (globalThis as unknown as { __readStarted?: () => void }).__readStarted?.();
        return await readGate;
      },
    });
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    await controller.generate(base);
    const pendingConfirm = controller.confirm(base);
    await readStarted;
    lifecycle = 'life-after-read';
    releaseRead(base.rawMarkdown);
    await pendingConfirm;
    expect(net.providerCalls).toBe(0);
    expect(controller.getState().messageKind).toBe('error');
    expect(controller.getState().message).toMatch(/Vault changed|No provider call was made/i);
    controller.close();
    void readGate;
  });

  it('cancellation during an asynchronous canonical storage read prevents provider dispatch', async () => {
    const filePath = 'Recipes/Lemon Herb Trout.md';
    const base = recipeAt(filePath, 'Lemon Herb Trout');
    const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
    const disk = new Map<string, string>([[filePath, base.rawMarkdown]]);
    let releaseRead!: (value: string) => void;
    let markReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => { markReadStarted = resolve; });
    const readGate = new Promise<string>((resolve) => { releaseRead = resolve; });
    const support = storageSupport({
      disk,
      live,
      api: live,
      lifecycle: () => 'life-cancel-read',
      readImpl: async () => {
        markReadStarted();
        return await readGate;
      },
    });
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    await controller.generate(base);
    const pendingConfirm = controller.confirm(base);
    await readStarted;
    const cancelPromise = controller.cancel();
    releaseRead(base.rawMarkdown);
    await Promise.all([pendingConfirm, cancelPromise]);
    expect(net.providerCalls).toBe(0);
    expect(controller.getState().phase).toBe('idle');
    controller.close();
  });

  it('provider/model change during an asynchronous storage read prevents provider dispatch', async () => {
    const filePath = 'Recipes/Lemon Herb Trout.md';
    const base = recipeAt(filePath, 'Lemon Herb Trout');
    const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
    const disk = new Map<string, string>([[filePath, base.rawMarkdown]]);
    let releaseRead!: (value: string) => void;
    let markReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => { markReadStarted = resolve; });
    const readGate = new Promise<string>((resolve) => { releaseRead = resolve; });
    const support = storageSupport({
      disk,
      live,
      api: live,
      lifecycle: () => 'life-selection-read',
      readImpl: async () => {
        markReadStarted();
        return await readGate;
      },
    });
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    const settings = { set: async () => {} } as never;
    try {
      await controller.generate(base);
      const pendingConfirm = controller.confirm(base);
      await readStarted;
      await saveAiSelection(settings, 'image', 'user_selected', 'openrouter-image', 'changed-model', 'server_environment', 'paid');
      releaseRead(base.rawMarkdown);
      await pendingConfirm;
      expect(net.providerCalls).toBe(0);
      expect(controller.getState().messageKind).toBe('error');
      expect(controller.getState().message).toMatch(/provider or model/i);
    } finally {
      await resetAiSelection(settings, 'image');
      controller.close();
    }
  });
});

describe('ASA-04-F2 F2-02 — authoritative conditional image persistence', () => {
  const originalMarkdown = (ref = EXTERNAL) => `---\ntitle: Bean\nimage: ${ref}\nother: untouched\nnutrition:\n  kcal: 321\n---\n\n# Bean\n\nCook beans.\n`;
  const ownerEditedMarkdown = (ref = 'Assets/new-owner.png') =>
    originalMarkdown(ref).replace('Cook beans.', 'OWNER EDIT: simmer beans for 45 minutes.');

  function previewRecord(hash: string): RecipeImagePreviewRecord {
    return {
      token: 'tok',
      bytes: PNG_VALID,
      contentType: 'image/png',
      provider: 'synthetic',
      model: 'stub',
      recipeContentHash: hash,
      vaultSessionId: SESSION,
    };
  }

  it('browser FSA: generated-image save rejects before preview fetch/asset allocation and leaves Markdown byte-identical', async () => {
    const files = new Map<string, string>([['Bean.md', originalMarkdown('Assets/old.png')]]);
    const ownerNew = ownerEditedMarkdown();
    const events: string[] = [];
    const root = {
      kind: 'directory' as const,
      name: 'Browser Vault',
      async *values() {
        for (const name of files.keys()) {
          yield {
            kind: 'file' as const,
            name,
            getFile: async () => ({ text: async () => files.get(name) ?? '' }),
            createWritable: async () => {
              events.push('createWritable');
              let pending = '';
              return {
                write: async (data: string) => {
                  pending = data;
                  events.push('write');
                },
                close: async () => {
                  // This is the exact lost-edit timing from Astra's probe: a
                  // competing commit lands before the browser write commits.
                  files.set('Bean.md', ownerNew);
                  events.push('other writer committed during browser createWritable');
                  files.set('Bean.md', pending);
                  events.push('browser write committed');
                },
                abort: async () => {},
              };
            },
          };
        }
      },
      async getFileHandle(name: string) {
        if (!files.has(name)) {
          const error = new Error(`Missing file: ${name}`);
          Object.defineProperty(error, 'name', { value: 'NotFoundError' });
          throw error;
        }
        return {
          kind: 'file' as const,
          name,
          getFile: async () => ({ text: async () => files.get(name) ?? '' }),
          createWritable: async () => {
            events.push('createWritable');
            let pending = '';
            return {
              write: async (data: string) => {
                pending = data;
                events.push('write');
              },
              close: async () => {
                files.set('Bean.md', ownerNew);
                events.push('other writer committed during browser createWritable');
                files.set('Bean.md', pending);
                events.push('browser write committed');
              },
              abort: async () => {},
            };
          },
        };
      },
      async getDirectoryHandle() { throw new Error('no subdirectories in flat fixture'); },
      async removeEntry() { events.push('removeEntry'); },
    };
    const vault = new BrowserFsaVaultAdapter(root as never);
    expect(vault.supportsAuthoritativeConditionalWrite()).toBe(false);
    // Generic recipe editing still has the adapter's existing conditional method.
    expect(typeof vault.writeTextIfUnchanged).toBe('function');

    const asset = new MemoryAsset({ 'Assets/old.png': PNG_VALID, 'Assets/Bean.png': PNG_VALID });
    const hash = await hashCanonicalMarkdown(originalMarkdown('Assets/old.png'));
    let previewFetches = 0;
    await expect(saveGeneratedRecipeImageToVault(
      {
        vault,
        asset,
        previewSource: {
          resolvePreview: async () => {
            previewFetches += 1;
            return previewRecord(hash);
          },
        },
      },
      {
        recipePath: 'Bean.md',
        recipeTitle: 'Bean',
        token: 'tok',
        activeVaultSessionId: SESSION,
        approved: true,
        replaceExisting: true,
      },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(previewFetches).toBe(0);
    expect(asset.writeCalls).toEqual([]);
    expect(asset.deleteCalls).toEqual([]);
    expect(events).toEqual([]);
    expect(files.get('Bean.md')).toBe(originalMarkdown('Assets/old.png'));
  });

  it('browser FSA: localization rejects before download/asset allocation and leaves Markdown byte-identical', async () => {
    const files = new Map<string, string>([['Bean.md', originalMarkdown(EXTERNAL)]]);
    const ownerNew = ownerEditedMarkdown();
    const events: string[] = [];
    const root = {
      kind: 'directory' as const,
      name: 'Browser Vault',
      async *values() { /* unused */ },
      async getFileHandle(name: string) {
        if (!files.has(name)) {
          const error = new Error(`Missing file: ${name}`);
          Object.defineProperty(error, 'name', { value: 'NotFoundError' });
          throw error;
        }
        return {
          kind: 'file' as const,
          name,
          getFile: async () => ({ text: async () => files.get(name) ?? '' }),
          createWritable: async () => {
            events.push('createWritable');
            let pending = '';
            return {
              write: async (data: string) => { pending = data; events.push('write'); },
              close: async () => {
                files.set('Bean.md', ownerNew);
                events.push('other writer committed during browser createWritable');
                files.set('Bean.md', pending);
                events.push('browser write committed');
              },
              abort: async () => {},
            };
          },
        };
      },
      async getDirectoryHandle() { throw new Error('no subdirectories in flat fixture'); },
      async removeEntry() { events.push('removeEntry'); },
    };
    const vault = new BrowserFsaVaultAdapter(root as never);
    const asset = new MemoryAsset({ 'Assets/Bean.png': PNG_VALID });
    const hash = await hashCanonicalMarkdown(originalMarkdown(EXTERNAL));
    const downloader: RemoteImageDownloader = {
      downloadRemoteImage: async () => {
        throw new Error('download must not be contacted');
      },
    };
    let downloads = 0;
    await expect(localizeRecipeImageToVault(
      {
        vault,
        asset,
        downloadRemoteImage: {
          downloadRemoteImage: async (...args) => {
            downloads += 1;
            return await downloader.downloadRemoteImage(...args);
          },
        },
      },
      {
        recipePath: 'Bean.md',
        recipeTitle: 'Bean',
        expectedImageRef: EXTERNAL,
        expectedRecipeContentHash: hash,
        activeVaultSessionId: SESSION,
        approved: true,
      },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(downloads).toBe(0);
    expect(asset.writeCalls).toEqual([]);
    expect(asset.deleteCalls).toEqual([]);
    expect(events).toEqual([]);
    expect(files.get('Bean.md')).toBe(originalMarkdown(EXTERNAL));
  });

  it('Obsidian adapter: both generated-image save and localization reject before modify/asset/download with Desktop Vault guidance', async () => {
    for (const kind of ['save', 'localize'] as const) {
      const initial = kind === 'save' ? originalMarkdown('Assets/old.png') : originalMarkdown(EXTERNAL);
      const ownerNew = ownerEditedMarkdown();
      const files = new Map<string, string>([['Bean.md', initial]]);
      const events: string[] = [];
      const file = { path: 'Bean.md', name: 'Bean.md', extension: 'md' };
      const adapter = new ObsidianVaultAdapter({
        getAbstractFileByPath: (path: string) => (path === 'Bean.md' ? file : null),
        read: async () => files.get('Bean.md') || '',
        modify: async (_file: unknown, content: string) => {
          files.set('Bean.md', ownerNew);
          events.push('other writer committed inside modify');
          files.set('Bean.md', content);
          events.push('modify');
        },
      } as never);
      expect(adapter.supportsAuthoritativeConditionalWrite()).toBe(false);
      // Generic Obsidian recipe editing remains available.
      expect(typeof adapter.writeTextIfUnchanged).toBe('function');
      const asset = new MemoryAsset({ 'Assets/old.png': PNG_VALID, 'Assets/Bean.png': PNG_VALID });
      const hash = await hashCanonicalMarkdown(initial);
      if (kind === 'save') {
        await expect(saveGeneratedRecipeImageToVault(
          {
            vault: adapter,
            asset,
            previewSource: { resolvePreview: async () => previewRecord(hash) },
          },
          {
            recipePath: 'Bean.md',
            recipeTitle: 'Bean',
            token: 'tok',
            activeVaultSessionId: SESSION,
            approved: true,
            replaceExisting: true,
          },
        )).rejects.toMatchObject({
          reason: 'PERSISTENCE_FAILED',
          message: expect.stringMatching(/Desktop Vault workflow/i),
        });
      } else {
        let downloads = 0;
        await expect(localizeRecipeImageToVault(
          {
            vault: adapter,
            asset,
            downloadRemoteImage: {
              downloadRemoteImage: async () => {
                downloads += 1;
                return { bytes: PNG_VALID, contentType: 'image/png' };
              },
            },
          },
          {
            recipePath: 'Bean.md',
            recipeTitle: 'Bean',
            expectedImageRef: EXTERNAL,
            expectedRecipeContentHash: hash,
            activeVaultSessionId: SESSION,
            approved: true,
          },
        )).rejects.toMatchObject({
          reason: 'PERSISTENCE_FAILED',
          message: expect.stringMatching(/Desktop Vault workflow/i),
        });
        expect(downloads).toBe(0);
      }
      expect(asset.writeCalls).toEqual([]);
      expect(asset.deleteCalls).toEqual([]);
      expect(events).toEqual([]);
      expect(files.get('Bean.md')).toBe(initial);
    }
  });

  it('controller refuses existing-recipe generation and save before dispatch when persistence authority is unavailable', async () => {
    const filePath = 'Recipes/Lemon Herb Trout.md';
    const base = recipeAt(filePath, 'Lemon Herb Trout');
    const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
    const support: RecipeImageRecoverySupport = {
      vaultSessionId: SESSION,
      asset: new MemoryAsset(),
      computeContentHash: (entry) => hashCanonicalMarkdown(entry.rawMarkdown || ''),
      resolveCurrentRecipe: (entry) => live.get(entry.id) ?? null,
      supportsAuthoritativeImagePersistence: false,
      imagePersistenceUnavailableReason:
        'Image changes require the Desktop Vault workflow, which provides authoritative conditional writes that protect newer recipe edits. Browser Vault and Obsidian image mutations are unavailable. Existing-recipe image generation was not started.',
      saveImage: async () => {
        throw new Error('saveImage must not be invoked');
      },
    };
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    await controller.generate(base);
    expect(net.quoteBodies).toHaveLength(0);
    expect(net.providerCalls).toBe(0);
    expect(controller.getState().phase).toBe('idle');
    expect(controller.getState().messageKind).toBe('error');
    expect(controller.getState().message).toMatch(/Desktop Vault workflow/i);
    controller.close();

    const first = recipeAt('Recipes/Basil Beans.md', 'Basil Beans');
    const second = recipeAt('Recipes/Cumin Rice.md', 'Cumin Rice');
    const targets: ShisoImageTaskTarget[] = [];
    for (const entry of [first, second]) {
      targets.push({
        recipeId: entry.id,
        title: entry.title,
        filePath: entry.filePath,
        recipeRevision: await hashCanonicalMarkdown(entry.rawMarkdown || ''),
        imageRef: '',
        imageStatus: 'missing',
      });
    }
    const task = createShisoImageTask({
      taskId: 'batch-f2-unsupported',
      conversationKey: 'global',
      vaultId: SESSION,
      vaultLifecycle: 'life-unsupported',
      operation: 'generate',
      targets,
    });
    const batchNet = providerNet();
    const batch = new RecipeImageBatchController({ network: batchNet as never, support: { ...support, asset: new MemoryAsset() }, onState: () => {} });
    await batch.start(task, [first, second]);
    expect(batchNet.quoteBodies).toHaveLength(0);
    expect(batchNet.providerCalls).toBe(0);
    expect(batch.getState().phase).toBe('idle');
    expect(batch.getState().messageKind).toBe('error');
    expect(batch.getState().message).toMatch(/Desktop Vault workflow/i);
    batch.close();
  });
});

describe('ASA-04-F2 F2-03 — runtime-independent raster decoding health', () => {
  it('decodes all supported formats with @jsquash WASM, rejects truncated fixtures, and remains healthy afterward', async () => {
    for (const fmt of ['png', 'jpeg', 'webp', 'avif'] as const) {
      const bytes = new Uint8Array(await sharp({
        create: { width: 8, height: 6, channels: 3, background: { r: 200, g: 30, b: 10 } },
      }).toFormat(fmt).toBuffer());
      const mime = fmt === 'jpeg' ? 'image/jpeg' : `image/${fmt}`;
      expect((await validateGeneratedImageDecodable({ bytes, contentType: mime })).valid, fmt).toBe(true);
    }
    const exact = await validateGeneratedImageDecodable({ bytes: PNG_VALID, contentType: 'image/png' });
    expect(exact.valid).toBe(true);
    expect((await validateGeneratedImageDecodable({ bytes: TRUNCATED_PNG, contentType: 'image/png' })).valid).toBe(false);
    expect((await validateGeneratedImageDecodable({ bytes: TRUNCATED_JPEG, contentType: 'image/jpeg' })).valid).toBe(false);
    // Server remains healthy after malformed-byte rejection.
    const jpegValid = new Uint8Array(await sharp({
      create: { width: 8, height: 6, channels: 3, background: { r: 20, g: 30, b: 200 } },
    }).jpeg().toBuffer());
    expect((await validateGeneratedImageDecodable({ bytes: jpegValid, contentType: 'image/jpeg' })).valid).toBe(true);
    expect((await validateGeneratedImageDecodable({ bytes: PNG_VALID, contentType: 'image/png' })).valid).toBe(true);
    // Health classification uses the same decodable boundary.
    const asset = new MemoryAsset({ 'Assets/valid.png': PNG_VALID, 'Assets/truncated.png': TRUNCATED_PNG });
    expect(await assessRecipeImageHealth({ image: 'Assets/valid.png' }, { asset })).toMatchObject({ kind: 'valid_local' });
    expect(await assessRecipeImageHealth({ image: 'Assets/truncated.png' }, { asset })).toMatchObject({ kind: 'broken_local' });
  });
});
