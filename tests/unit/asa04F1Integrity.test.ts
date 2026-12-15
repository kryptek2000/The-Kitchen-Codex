import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { AssetAdapter, RemoteImageDownloader } from '../../src/application/adapters/AssetAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import { hydrateAiSelections, saveAiSelection, resetAiSelection } from '../../src/application/aiSelection';
import { RecipeImageRecoveryController } from '../../src/application/recipeImageRecovery';
import { RecipeImageBatchController } from '../../src/application/recipeImageBatch';
import { createShisoImageTask, type ShisoImageTaskTarget } from '../../src/core/shiso/imageTask';
import { resolveShisoImageTask } from '../../src/application/shisoImageTaskResolution';
import {
  validateGeneratedImageDecodable,
  assessRecipeImageHealth,
  readSupportedRasterDimensions,
  MAX_GENERATED_IMAGE_PIXELS,
  type GeneratedImageMime,
} from '../../src/core/recipeImage';
import {
  hashCanonicalMarkdown,
  saveGeneratedRecipeImageToVault,
  type RecipeImagePreviewRecord,
} from '../../src/application/recipeImageSave';
import {
  localizeRecipeImageToVault,
  RecipeImageLocalizationConflictError,
} from '../../src/application/recipeImageLocalization';
import { DesktopDirectoryHandle, type DesktopBridge } from '../../src/platform/desktop';
import { BrowserFsaVaultAdapter } from '../../src/platform/browser/BrowserFsaVaultAdapter';
import { BrowserAssetAdapter } from '../../src/platform/browser/BrowserAssetAdapter';

const AUDIT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_VALID = new Uint8Array(Buffer.from(AUDIT_PNG_BASE64, 'base64'));
const TRUNCATED_PNG = PNG_VALID.slice(0, 33);
const TRUNCATED_JPEG = new Uint8Array([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1]);
const SESSION = 'vault-session-f1';
const EXTERNAL = 'https://assets.example.test/bean.png';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function recipe(id: string, title: string, image?: string, body = 'Cook beans.'): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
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
  async write(p: string, data: Uint8Array, contentType?: string): Promise<void> {
    this.writeCalls.push(p);
    this.files.set(p, new Uint8Array(data));
    if (contentType) this.files.set(`${p}::${contentType}`, new Uint8Array());
  }
  async writeExclusive(p: string, data: Uint8Array, contentType?: string): Promise<void> {
    if (this.files.has(p)) {
      const error = new Error(`exists: ${p}`) as Error & { code?: string };
      error.code = 'ASSET_PATH_COLLISION';
      throw error;
    }
    await this.write(p, data, contentType);
  }
  async exists(p: string): Promise<boolean> {
    return this.files.has(p) && !p.includes('::');
  }
  async delete(p: string): Promise<void> {
    this.deleteCalls.push(p);
    this.files.delete(p);
  }
}

class MemoryVault implements VaultAdapter {
  files = new Map<string, string>();
  events: string[] = [];
  constructor(initial: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(initial)) this.files.set(key, value);
  }
  async listMarkdownFiles() {
    return [...this.files.keys()].map((p) => ({ path: p, name: p.split('/').pop() || p }));
  }
  async readText(p: string): Promise<string> {
    const value = this.files.get(p);
    if (value === undefined) throw new Error(`ENOENT: ${p}`);
    return value;
  }
  async writeText(p: string, content: string): Promise<void> {
    this.events.push(`plain:${p}`);
    this.files.set(p, content);
  }
  async writeTextIfUnchanged(p: string, content: string, expected: string): Promise<void> {
    this.events.push(`cas:${p}`);
    if (this.files.get(p) !== expected) throw new Error('changed on disk');
    this.files.set(p, content);
  }
  async delete(p: string): Promise<void> {
    this.files.delete(p);
  }
  async exists(p: string): Promise<boolean> {
    return this.files.has(p);
  }
}

function supportFor(
  liveMap: Map<string, ObsidianRecipe>,
  options: {
    asset?: AssetAdapter;
    lifecycle?: () => string;
    resolver?: boolean;
    saveImage?: RecipeImageRecoverySupport['saveImage'];
  } = {},
): RecipeImageRecoverySupport {
  const asset = options.asset ?? new MemoryAsset();
  return {
    vaultSessionId: SESSION,
    asset,
    computeContentHash: (entry) => hashCanonicalMarkdown(entry.rawMarkdown || ''),
    ...(options.resolver === false
      ? {}
      : { resolveCurrentRecipe: (entry: ObsidianRecipe) => liveMap.get(entry.id) ?? null }),
    ...(options.lifecycle ? { getVaultLifecycle: options.lifecycle } : {}),
    saveImage: options.saveImage ?? (async (input) => ({
      imagePath: `Assets/${input.recipeTitle}.png`,
      provider: 'synthetic',
      model: 'synthetic-model',
      generatedAt: '2026-12-15T00:00:00.000Z',
    })),
  };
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

describe('ASA-04-F1 IA-01 — live generation target and authorization binding', () => {
  it('single generation: owner-image acquisition, removal, in-place mutation and Vault change make ZERO provider calls; unchanged works once', async () => {
    const base = recipe('r1', 'Basil Beans');
    const ownerEdited = recipe('r1', 'Basil Beans', 'Assets/owner.png', 'Changed body.');
    for (const mode of ['owner', 'removed', 'inplace', 'vault', 'unchanged'] as const) {
      const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
      let lifecycle = 'life-1';
      const support = supportFor(live, { lifecycle: () => lifecycle });
      const net = providerNet();
      const controller = new RecipeImageRecoveryController({
        network: net as never,
        support,
        onState: () => {},
      });
      await controller.generate(base);
      expect(net.quoteBodies).toHaveLength(1);
      expect(net.providerCalls).toBe(0);
      if (mode === 'owner') live.set(base.id, ownerEdited);
      if (mode === 'removed') live.delete(base.id);
      if (mode === 'inplace') {
        // In-place mutation of the captured object (same reference).
        base.rawMarkdown = base.rawMarkdown.replace('Cook beans.', 'OWNER MUTATED BODY.');
      }
      if (mode === 'vault') lifecycle = 'life-2';
      if (mode === 'unchanged') {
        await controller.confirm(base);
        expect(net.providerCalls).toBe(1);
        expect(controller.getState().phase).toBe('preview');
        // Duplicate confirmation cannot spend again.
        await controller.confirm(base);
        expect(net.providerCalls).toBe(1);
      } else {
        await controller.confirm(base);
        expect(net.providerCalls).toBe(0);
        expect(controller.getState().phase).not.toBe('preview');
        expect(controller.getState().messageKind).toBe('error');
      }
      controller.close();
      if (mode === 'inplace') {
        // Restore fixture for the next iteration.
        base.rawMarkdown = recipe('r1', 'Basil Beans').rawMarkdown;
      }
    }
  });

  it('in-place mutation without a resolver still invalidates the stale authority', async () => {
    const captured = recipe('r1', 'Basil Beans');
    const support = supportFor(new Map(), { resolver: false });
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    await controller.generate(captured);
    captured.rawMarkdown = captured.rawMarkdown.replace('Cook beans.', 'CHANGED IN PLACE.');
    await controller.confirm(captured);
    expect(net.providerCalls).toBe(0);
    expect(controller.getState().messageKind).toBe('error');
  });

  it('batch: changed/removed/replaced targets are skipped with truthful per-item results while unchanged targets continue', async () => {
    for (const mode of ['owner', 'removed', 'inplace'] as const) {
      const first = recipe('a', 'Basil Beans');
      const second = recipe('b', 'Cumin Rice');
      const live = new Map<string, ObsidianRecipe>([[first.id, first], [second.id, second]]);
      const support = supportFor(live, { lifecycle: () => 'life-batch' });
      const net = providerNet();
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
        taskId: 'batch-live',
        conversationKey: 'global',
        vaultId: SESSION,
        vaultLifecycle: 'life-batch',
        operation: 'generate',
        targets,
      });
      const controller = new RecipeImageBatchController({
        network: net as never,
        support,
        onState: () => {},
      });
      await controller.start(task, [first, second]);
      expect(net.quoteBodies).toHaveLength(2);
      expect(net.providerCalls).toBe(0);
      if (mode === 'owner') live.set(first.id, recipe('a', 'Basil Beans', 'Assets/owner.png', 'Owner edit.'));
      if (mode === 'removed') live.delete(first.id);
      if (mode === 'inplace') first.rawMarkdown = first.rawMarkdown.replace('Cook beans.', 'MUTATED IN PLACE.');
      await Promise.all([controller.confirm(), controller.confirm()]);
      expect(net.providerCalls).toBe(1);
      expect(net.generateBodies.map((body) => body['title'])).toEqual(['Cumin Rice']);
      const state = controller.getState();
      const staleItem = state.batch?.items.find((item) => item.recipeId === first.id);
      const goodItem = state.batch?.items.find((item) => item.recipeId === second.id);
      expect(staleItem?.phase).toBe('failed');
      expect(staleItem?.message).toMatch(/no provider call was made|recipe changed|image/i);
      expect(goodItem?.phase).toBe('preview');
      // Duplicate confirmation cannot spend again.
      await controller.confirm();
      expect(net.providerCalls).toBe(1);
      controller.close();
    }
  });

  it('a Vault lifecycle or session change while a quote is in flight fails closed with zero provider calls', async () => {
    for (const mode of ['lifecycle', 'session'] as const) {
      const base = recipe('r1', 'Basil Beans');
      const live = new Map<string, ObsidianRecipe>([[base.id, base]]);
      let lifecycle = 'life-quote-start';
      const support = supportFor(live, { lifecycle: () => lifecycle });
      const net = providerNet();
      const originalPost = net.post;
      net.post = async (p: string, body?: unknown) => {
        const response = await originalPost(p, body);
        if (p === '/api/recipes/image/quote') {
          if (mode === 'lifecycle') lifecycle = 'life-quote-changed';
          else (support as { vaultSessionId: string }).vaultSessionId = 'vault-session-changed';
        }
        return response;
      };
      const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
      await controller.generate(base);
      expect(net.quoteBodies).toHaveLength(1);
      expect(net.providerCalls).toBe(0);
      expect(controller.getState().messageKind).toBe('error');
      expect(controller.getState().message).toMatch(/Vault changed/i);
      await controller.confirm(base);
      expect(net.providerCalls).toBe(0);
      controller.close();
    }
  });

  it('a provider/model assignment change between quote and confirm makes zero provider calls', async () => {
    const entry = recipe('r1', 'Basil Beans');
    const live = new Map<string, ObsidianRecipe>([[entry.id, entry]]);
    const support = supportFor(live, { lifecycle: () => 'life-selection' });
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    const settings = { set: async () => {} } as never;
    try {
      await controller.generate(entry);
      expect(net.providerCalls).toBe(0);
      await saveAiSelection(settings, 'image', 'user_selected', 'openrouter-image', 'changed-model', 'server_environment', 'paid');
      await controller.confirm(entry);
      expect(net.providerCalls).toBe(0);
      expect(controller.getState().messageKind).toBe('error');
      expect(controller.getState().message).toMatch(/provider or model/i);
    } finally {
      await resetAiSelection(settings, 'image');
      controller.close();
    }
  });

  it('quote and generate carry canonical recipe identity/revision binding fields', async () => {
    const entry = recipe('r1', 'Basil Beans');
    const live = new Map([[entry.id, entry]]);
    const support = supportFor(live);
    const net = providerNet();
    const controller = new RecipeImageRecoveryController({ network: net as never, support, onState: () => {} });
    await controller.generate(entry);
    expect(net.quoteBodies[0]).toMatchObject({
      recipeId: entry.id,
      recipePath: entry.filePath,
      recipeContentHash: await hashCanonicalMarkdown(entry.rawMarkdown || ''),
      vaultSessionId: SESSION,
    });
    await controller.confirm(entry);
    expect(net.generateBodies[0]).toMatchObject({
      recipeId: entry.id,
      recipePath: entry.filePath,
      recipeContentHash: net.quoteBodies[0]?.['recipeContentHash'],
      vaultSessionId: SESSION,
    });
  });
});

function previewRecord(hash: string, bytes = PNG_VALID, contentType = 'image/png'): RecipeImagePreviewRecord {
  return {
    token: 'tok',
    bytes,
    contentType,
    provider: 'synthetic',
    model: 'stub',
    recipeContentHash: hash,
    vaultSessionId: SESSION,
  };
}

describe('ASA-04-F1 IA-02 — conditional persistence and nondestructive recovery', () => {
  const replacementMd = (ref = 'Assets/old.png') => `---\ntitle: Bean\nimage: ${ref}\nother: untouched\nnutrition:\n  kcal: 321\n---\n\n# Bean\n\nCook beans.\n`;
  const newerMd = (ref = 'Assets/new-owner.png') => replacementMd(ref).replace('Cook beans.', 'OWNER EDIT: simmer beans for 45 minutes.');
  const externalMd = () => replacementMd(EXTERNAL);

  it('replaceConflict and localConflict preserve the concurrent owner Markdown and do NOT restore over it', async () => {
    // Replacement conflict.
    const oldAsset = 'Assets/old.png';
    const newer = newerMd();
    const markdown = replacementMd(oldAsset);
    const hash = await hashCanonicalMarkdown(markdown);
    const vault = new MemoryVault({ 'Bean.md': markdown });
    const asset = new MemoryAsset({ [oldAsset]: PNG_VALID, 'Assets/Bean.png': PNG_VALID, 'Assets/new-owner.png': PNG_VALID });
    const originalCasWrite = vault.writeTextIfUnchanged.bind(vault);
    vault.writeTextIfUnchanged = async (p, c, expected) => {
      await originalCasWrite(p, c, expected);
      if (p === 'Bean.md') vault.files.set(p, newer);
    };
    await expect(saveGeneratedRecipeImageToVault(
      { vault, asset, previewSource: { resolvePreview: async () => previewRecord(hash) } },
      { recipePath: 'Bean.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
    )).rejects.toMatchObject({ reason: 'RECIPE_CHANGED' });
    expect(vault.files.get('Bean.md')).toBe(newer);
    expect(asset.files.get(oldAsset)).toEqual(PNG_VALID);
    expect(asset.deleteCalls).toEqual([]);
    // No rollback/restore write after the concurrent change.
    expect(vault.events.filter((e) => e === 'cas:Bean.md')).toHaveLength(1);
    expect(vault.events.filter((e) => e === 'plain:Bean.md')).toHaveLength(0);

    // Localization conflict.
    const lvault = new MemoryVault({ 'Bean.md': externalMd() });
    const lasset = new MemoryAsset({ 'Assets/Bean.png': PNG_VALID, 'Assets/new-owner.png': PNG_VALID });
    const lhash = await hashCanonicalMarkdown(externalMd());
    const loriginalCas = lvault.writeTextIfUnchanged.bind(lvault);
    lvault.writeTextIfUnchanged = async (p, c, expected) => {
      await loriginalCas(p, c, expected);
      if (p === 'Bean.md') lvault.files.set(p, newer);
    };
    await expect(localizeRecipeImageToVault(
      { vault: lvault, asset: lasset, downloadRemoteImage: { downloadRemoteImage: async () => ({ bytes: PNG_VALID, contentType: 'image/png' }) } },
      { recipePath: 'Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: lhash, activeVaultSessionId: SESSION, approved: true },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(lvault.files.get('Bean.md')).toBe(newer);
    expect(lasset.files.get('Assets/new-owner.png')).toEqual(PNG_VALID);
    expect(lvault.events.filter((e) => e === 'cas:Bean.md')).toHaveLength(1);
    expect(lvault.events.filter((e) => e === 'plain:Bean.md')).toHaveLength(0);
  });

  it('replaceDuringAsset and beforeCAS preserve an edit committed during asset allocation/before CAS', async () => {
    const oldAsset = 'Assets/old.png';
    const newer = newerMd();
    const markdown = replacementMd(oldAsset);
    const hash = await hashCanonicalMarkdown(markdown);
    const vault = new MemoryVault({ 'Bean.md': markdown });
    const asset = new MemoryAsset({ [oldAsset]: PNG_VALID });
    const originalWriteExclusive = asset.writeExclusive!.bind(asset);
    asset.writeExclusive = async (p, data, contentType) => {
      await originalWriteExclusive(p, data, contentType);
      vault.files.set('Bean.md', newer);
    };
    await expect(saveGeneratedRecipeImageToVault(
      { vault, asset, previewSource: { resolvePreview: async () => previewRecord(hash) } },
      { recipePath: 'Bean.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
    )).rejects.toMatchObject({ reason: 'RECIPE_CHANGED' });
    expect(vault.files.get('Bean.md')).toBe(newer);
    expect(vault.events.some((e) => e.startsWith('cas:'))).toBe(true);
    expect(vault.events.some((e) => e.startsWith('plain:'))).toBe(false);
    expect(asset.files.get(oldAsset)).toEqual(PNG_VALID);

    // beforeCAS localization.
    const lvault = new MemoryVault({ 'Bean.md': externalMd() });
    const lasset = new MemoryAsset({ 'Assets/Bean.png': PNG_VALID });
    const lhash = await hashCanonicalMarkdown(externalMd());
    const originalCas = lvault.writeTextIfUnchanged!.bind(lvault);
    lvault.writeTextIfUnchanged = async (p, c, expected) => {
      lvault.files.set(p, newer);
      lvault.events.push('other-writer-committed');
      return originalCas(p, c, expected);
    };
    await expect(localizeRecipeImageToVault(
      { vault: lvault, asset: lasset, downloadRemoteImage: { downloadRemoteImage: async () => ({ bytes: PNG_VALID, contentType: 'image/png' }) } },
      { recipePath: 'Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: lhash, activeVaultSessionId: SESSION, approved: true },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(lvault.files.get('Bean.md')).toBe(newer);
    expect(lvault.events.some((e) => e === 'other-writer-committed')).toBe(true);
    expect(lvault.events.some((e) => e.startsWith('plain:'))).toBe(false);
    expect(lasset.files.get('Assets/Bean.png')).toEqual(PNG_VALID);
  });

  it('localReadFail and replaceReadFail report an UNVERIFIED outcome and never claim the original reference was retained', async () => {
    const oldAsset = 'Assets/old.png';
    const markdown = replacementMd(oldAsset);
    const hash = await hashCanonicalMarkdown(markdown);
    for (const kind of ['replace', 'local'] as const) {
      const initial = kind === 'replace' ? markdown : externalMd();
      const hashForRun = await hashCanonicalMarkdown(initial);
      const vault = new MemoryVault({ 'Bean.md': initial });
      const asset = new MemoryAsset({ [oldAsset]: PNG_VALID, 'Assets/Bean.png': PNG_VALID });
      const originalWrite = vault.writeTextIfUnchanged!.bind(vault);
      let wroteOnce = false;
      vault.writeTextIfUnchanged = async (p, c, expected) => {
        await originalWrite(p, c, expected);
        wroteOnce = true;
      };
      const originalRead = vault.readText.bind(vault);
      vault.readText = async (p) => {
        if (wroteOnce) throw new Error('readback unavailable');
        return originalRead(p);
      };
      let error: unknown;
      try {
        if (kind === 'replace') {
          await saveGeneratedRecipeImageToVault(
            { vault, asset, previewSource: { resolvePreview: async () => previewRecord(hashForRun) } },
            { recipePath: 'Bean.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
          );
        } else {
          await localizeRecipeImageToVault(
            { vault, asset, downloadRemoteImage: { downloadRemoteImage: async () => ({ bytes: PNG_VALID, contentType: 'image/png' }) } },
            { recipePath: 'Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: hashForRun, activeVaultSessionId: SESSION, approved: true },
          );
        }
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeDefined();
      expect(error).toMatchObject({ reason: 'PERSISTENCE_UNVERIFIED' });
      const message = error instanceof Error ? error.message : '';
      expect(message).toMatch(/could not be verified|could not be confirmed/i);
      expect(message).not.toMatch(/original (external )?(image )?reference (was )?retained/i);
      // The transaction did commit before readback failed; no blind restore write.
      expect(vault.files.get('Bean.md')).toContain('Assets/Bean');
      expect(vault.files.get('Bean.md')).not.toBe(initial);
      expect(vault.events.filter((e) => e.startsWith('cas:'))).toHaveLength(1);
      expect(vault.events.filter((e) => e.startsWith('plain:'))).toHaveLength(0);
      expect(asset.files.get(oldAsset)).toEqual(PNG_VALID);
      void hash;
    }
  });

  it('legitimate rollback control: restores the exact pre-transaction Markdown only when our own written content is unchanged', async () => {
    const oldAsset = 'Assets/old.png';
    const markdown = replacementMd(oldAsset);
    const hash = await hashCanonicalMarkdown(markdown);
    const vault = new MemoryVault({ 'Bean.md': markdown });
    const asset = new MemoryAsset({ [oldAsset]: PNG_VALID });
    const originalAssetRead = asset.read.bind(asset);
    const originalCas = vault.writeTextIfUnchanged!.bind(vault);
    let transactionMarkdownWritten = false;
    vault.writeTextIfUnchanged = async (p, c, expected) => {
      await originalCas(p, c, expected);
      if (c.includes('Assets/Bean')) transactionMarkdownWritten = true;
    };
    // Byte verification of the new asset before Markdown succeeds; the health
    // read AFTER the transaction Markdown commit fails while our exact written
    // Markdown is still the current canonical content.
    asset.read = async (readPath) => {
      if (transactionMarkdownWritten && readPath === 'Assets/Bean.png') {
        throw new Error('asset health read failed');
      }
      return originalAssetRead(readPath);
    };
    await expect(saveGeneratedRecipeImageToVault(
      { vault, asset, previewSource: { resolvePreview: async () => previewRecord(hash) } },
      { recipePath: 'Bean.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
    )).rejects.toMatchObject({ reason: 'ASSET_WRITE_UNVERIFIED' });
    expect(vault.files.get('Bean.md')).toBe(markdown);
    expect(asset.files.get(oldAsset)).toEqual(PNG_VALID);
    expect(asset.deleteCalls).toEqual([]);
    // Two conditional writes: the transaction + the verified rollback; zero plain writes.
    expect(vault.events.filter((e) => e.startsWith('cas:'))).toHaveLength(2);
    expect(vault.events.filter((e) => e.startsWith('plain:'))).toHaveLength(0);
  });
});

function makeFsDesktopBridge(root: string, options: { conditional?: boolean } = {}) {
  const counters = {
    nativeCasCalls: 0,
    plainTextCalls: 0,
    binaryCalls: 0,
    lastCasExpected: undefined as string | undefined,
    afterBinaryHook: undefined as (() => void) | undefined,
    beforeCasHook: undefined as (() => void) | undefined,
  };
  const abs = (relative: string) => path.join(root, relative);
  const ensureParents = (file: string) => fs.mkdirSync(path.dirname(file), { recursive: true });
  const bridge = {
    isDesktop: true as const,
    platform: 'linux',
    getAppInfo: async () => ({ version: 'test', platform: 'linux', isPackaged: false, userData: root }),
    getVaultInfo: async () => null,
    ensureManagedVault: async () => ({ path: root, exists: true, initialized: true, isManaged: true, name: 'Vault' }),
    chooseVaultDirectory: async () => null,
    setActiveVault: async () => ({ path: root, exists: true, initialized: true, isManaged: true, name: 'Vault' }),
    openVaultFolder: async () => ({ opened: true }),
    beginInitialization: async () => ({ action: 'already' as const, root }),
    completeInitialization: async () => ({ completed: true }),
    list: async (_root: string, relative: string) => {
      const dir = abs(relative);
      if (!fs.existsSync(dir)) throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
      return fs.readdirSync(dir, { withFileTypes: true }).map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? 'directory' as const : 'file' as const,
      }));
    },
    stat: async (_root: string, relative: string) => {
      const target = abs(relative);
      if (!fs.existsSync(target)) throw Object.assign(new Error('NotFoundError'), { name: 'NotFoundError' });
      const stat = fs.statSync(target);
      return { kind: stat.isDirectory() ? 'directory' as const : 'file' as const, size: stat.size, mtimeMs: stat.mtimeMs };
    },
    exists: async (_root: string, relative: string) => fs.existsSync(abs(relative)),
    readText: async (_root: string, relative: string) => fs.readFileSync(abs(relative), 'utf8'),
    readBinary: async (_root: string, relative: string) => fs.readFileSync(abs(relative)).toString('base64'),
    writeText: async (_root: string, relative: string, content: string) => {
      counters.plainTextCalls += 1;
      ensureParents(abs(relative));
      fs.writeFileSync(abs(relative), content, 'utf8');
      return { written: true };
    },
    ...(options.conditional === false
      ? {}
      : {
          writeTextIfUnchanged: async (_root: string, relative: string, content: string, expected: string) => {
            counters.nativeCasCalls += 1;
            counters.lastCasExpected = expected;
            counters.beforeCasHook?.();
            const current = fs.readFileSync(abs(relative), 'utf8');
            if (current !== expected) {
              throw Object.assign(new Error('The recipe changed on disk since it was opened. The save was not applied.'), { code: 'ESTALE' });
            }
            fs.writeFileSync(abs(relative), content, 'utf8');
            return { written: true };
          },
        }),
    writeBinary: async (_root: string, relative: string, base64: string) => {
      counters.binaryCalls += 1;
      ensureParents(abs(relative));
      fs.writeFileSync(abs(relative), Buffer.from(base64, 'base64'));
      counters.afterBinaryHook?.();
      return { written: true };
    },
    mkdir: async (_root: string, relative: string) => {
      fs.mkdirSync(abs(relative), { recursive: true });
      return { created: true };
    },
    remove: async (_root: string, relative: string) => {
      fs.rmSync(abs(relative), { recursive: true, force: true });
      return { removed: true };
    },
  } as unknown as DesktopBridge;
  return { bridge, counters };
}

describe('ASA-04-F1 IA-03 — native desktop conditional-write authority', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  function setup(options: { conditional?: boolean } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tkc-asa04f1-desktop-'));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, 'Recipes'), { recursive: true });
    fs.mkdirSync(path.join(root, 'Assets'), { recursive: true });
    const markdown = `---\ntitle: Bean\nimage: ${EXTERNAL}\nother: untouched\nnutrition:\n  kcal: 321\n---\n\n# Bean\n\nCook beans.\n`;
    fs.writeFileSync(path.join(root, 'Recipes', 'Bean.md'), markdown, 'utf8');
    fs.writeFileSync(path.join(root, 'Assets', 'Bean.png'), Buffer.from(PNG_VALID));
    const { bridge, counters } = makeFsDesktopBridge(root, options);
    const handle = new DesktopDirectoryHandle(bridge, root, '', 'Vault');
    const vault = new BrowserFsaVaultAdapter(handle as never);
    const asset = new BrowserAssetAdapter(handle as never);
    return { root, markdown, bridge, counters, handle, vault, asset };
  }

  it('normal desktop localization calls the native conditional method with the exact expected Markdown and zero plain IPC text writes', async () => {
    const { root, markdown, counters, vault, asset } = setup();
    const downloads: string[] = [];
    const downloader: RemoteImageDownloader = {
      downloadRemoteImage: async (url) => {
        downloads.push(url);
        return { bytes: PNG_VALID, contentType: 'image/png' };
      },
    };
    const hash = await hashCanonicalMarkdown(markdown);
    const result = await localizeRecipeImageToVault(
      { vault, asset, downloadRemoteImage: downloader },
      { recipePath: 'Recipes/Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: hash, activeVaultSessionId: SESSION, approved: true },
    );
    expect(result.imagePath).toBe('Assets/Bean (1).png');
    expect(downloads).toEqual([EXTERNAL]);
    expect(counters.nativeCasCalls).toBe(1);
    expect(counters.plainTextCalls).toBe(0);
    expect(counters.lastCasExpected).toBe(markdown);
    expect(counters.binaryCalls).toBe(1);
    const final = fs.readFileSync(path.join(root, 'Recipes', 'Bean.md'), 'utf8');
    expect(final).toContain('image: Assets/Bean (1).png');
    expect(final).toContain('other: untouched');
    expect(final).toContain('kcal: 321');
    expect(final).toContain('Cook beans.');
    expect(fs.readFileSync(path.join(root, 'Assets', 'Bean.png'))).toEqual(Buffer.from(PNG_VALID));
    expect(fs.readFileSync(path.join(root, 'Assets', 'Bean (1).png'))).toEqual(Buffer.from(PNG_VALID));
  });

  it('desktop conflict: an intervening owner edit before the native CAS survives and is reported truthfully, with zero plain writes', async () => {
    const { root, markdown, counters, vault, asset } = setup();
    const newer = markdown
      .replace(EXTERNAL, 'Assets/new-owner.png')
      .replace('Cook beans.', 'OWNER EDIT: simmer beans for 45 minutes.');
    counters.afterBinaryHook = () => {
      fs.writeFileSync(path.join(root, 'Recipes', 'Bean.md'), newer, 'utf8');
    };
    const hash = await hashCanonicalMarkdown(markdown);
    const result = localizeRecipeImageToVault(
      { vault, asset, downloadRemoteImage: { downloadRemoteImage: async () => ({ bytes: PNG_VALID, contentType: 'image/png' }) } },
      { recipePath: 'Recipes/Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: hash, activeVaultSessionId: SESSION, approved: true },
    );
    await expect(result).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(counters.nativeCasCalls).toBe(1);
    expect(counters.plainTextCalls).toBe(0);
    expect(counters.lastCasExpected).toBe(markdown);
    expect(fs.readFileSync(path.join(root, 'Recipes', 'Bean.md'), 'utf8')).toBe(newer);
    expect(fs.existsSync(path.join(root, 'Assets', 'Bean.png'))).toBe(true);
  });

  it('missing native conditional capability fails closed BEFORE download/asset writes for localization and generated save', async () => {
    const { root, markdown, counters, vault, asset } = setup({ conditional: false });
    const hash = await hashCanonicalMarkdown(markdown);
    let downloadCalls = 0;
    await expect(localizeRecipeImageToVault(
      { vault, asset, downloadRemoteImage: { downloadRemoteImage: async () => { downloadCalls += 1; return { bytes: PNG_VALID, contentType: 'image/png' }; } } },
      { recipePath: 'Recipes/Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: hash, activeVaultSessionId: SESSION, approved: true },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(downloadCalls).toBe(0);
    expect(counters.plainTextCalls).toBe(0);
    expect(counters.nativeCasCalls).toBe(0);
    expect(counters.binaryCalls).toBe(0);
    expect(fs.readFileSync(path.join(root, 'Recipes', 'Bean.md'), 'utf8')).toBe(markdown);

    const replaceMd = `---\ntitle: Bean\nimage: Assets/old.png\n---\nbody\n`;
    fs.writeFileSync(path.join(root, 'Recipes', 'Replace.md'), replaceMd, 'utf8');
    const replaceHash = await hashCanonicalMarkdown(replaceMd);
    await expect(saveGeneratedRecipeImageToVault(
      { vault, asset, previewSource: { resolvePreview: async () => ({ ...previewRecord(replaceHash), vaultSessionId: SESSION }) } },
      { recipePath: 'Recipes/Replace.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
    )).rejects.toMatchObject({ reason: 'PERSISTENCE_FAILED' });
    expect(counters.binaryCalls).toBe(0);
    expect(counters.plainTextCalls).toBe(0);
    expect(fs.readFileSync(path.join(root, 'Recipes', 'Replace.md'), 'utf8')).toBe(replaceMd);
  });

  it('normal desktop generated-image save also uses the native conditional method with zero plain IPC writes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tkc-asa04f1-desktop-save-'));
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, 'Assets'), { recursive: true });
    fs.mkdirSync(path.join(root, 'Recipes'), { recursive: true });
    const markdown = `---\ntitle: Bean\nimage: Assets/old.png\nother: untouched\n---\n\n# Bean\n\nCook beans.\n`;
    fs.writeFileSync(path.join(root, 'Recipes', 'Bean.md'), markdown, 'utf8');
    fs.writeFileSync(path.join(root, 'Assets', 'old.png'), Buffer.from(PNG_VALID));
    const { bridge, counters } = makeFsDesktopBridge(root);
    const handle = new DesktopDirectoryHandle(bridge, root, '', 'Vault');
    const vault = new BrowserFsaVaultAdapter(handle as never);
    const asset = new BrowserAssetAdapter(handle as never);
    const hash = await hashCanonicalMarkdown(markdown);
    const result = await saveGeneratedRecipeImageToVault(
      { vault, asset, previewSource: { resolvePreview: async () => previewRecord(hash) } },
      { recipePath: 'Recipes/Bean.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
    );
    expect(counters.nativeCasCalls).toBe(1);
    expect(counters.plainTextCalls).toBe(0);
    expect(counters.lastCasExpected).toBe(markdown);
    expect(fs.readFileSync(path.join(root, 'Recipes', 'Bean.md'), 'utf8')).toContain(`image: ${result.imagePath}`);
    expect(fs.readFileSync(path.join(root, 'Assets', 'old.png'))).toEqual(Buffer.from(PNG_VALID));
  });
});

describe('ASA-04-F1 IA-04 — resource-bounded raster decoding', () => {
  it('rejects Astra exact truncated PNG (33 bytes) and truncated JPEG (12 bytes) before asset/Markdown writes, preserving the external reference', async () => {
    expect((await validateGeneratedImageDecodable({ bytes: TRUNCATED_PNG, contentType: 'image/png' })).valid).toBe(false);
    expect((await validateGeneratedImageDecodable({ bytes: TRUNCATED_JPEG, contentType: 'image/jpeg' })).valid).toBe(false);
    for (const fixture of [
      { bytes: TRUNCATED_PNG, contentType: 'image/png' },
      { bytes: TRUNCATED_JPEG, contentType: 'image/jpeg' },
    ]) {
      const markdown = `---\ntitle: Bean\nimage: ${EXTERNAL}\nother: untouched\n---\n\n# Bean\n\nCook beans.\n`;
      const vault = new MemoryVault({ 'Bean.md': markdown });
      const asset = new MemoryAsset({ 'Assets/Bean.png': PNG_VALID });
      const hash = await hashCanonicalMarkdown(markdown);
      let downloadCalls = 0;
      await expect(localizeRecipeImageToVault(
        { vault, asset, downloadRemoteImage: { downloadRemoteImage: async () => { downloadCalls += 1; return fixture; } } },
        { recipePath: 'Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: hash, activeVaultSessionId: SESSION, approved: true },
      )).rejects.toMatchObject({ reason: 'INVALID_IMAGE' });
      expect(downloadCalls).toBe(1);
      expect(asset.writeCalls).toEqual([]);
      expect(vault.events).toEqual([]);
      expect(vault.files.get('Bean.md')).toBe(markdown);
      // Generated-image save applies the same decode boundary.
      const tvault = new MemoryVault({ 'Bean.md': markdown });
      const tasset = new MemoryAsset({ 'Assets/old.png': PNG_VALID });
      const replaceMd = `---\ntitle: Bean\nimage: Assets/old.png\n---\nbody\n`;
      const thash = await hashCanonicalMarkdown(replaceMd);
      tvault.files.set('Bean.md', replaceMd);
      await expect(saveGeneratedRecipeImageToVault(
        { vault: tvault, asset: tasset, previewSource: { resolvePreview: async () => previewRecord(thash, fixture.bytes, fixture.contentType) } },
        { recipePath: 'Bean.md', recipeTitle: 'Bean', token: 'tok', activeVaultSessionId: SESSION, approved: true, replaceExisting: true },
      )).rejects.toMatchObject({ reason: 'PREVIEW_INVALID' });
      expect(tasset.writeCalls).toEqual([]);
      expect(tvault.events).toEqual([]);
      expect(tvault.files.get('Bean.md')).toBe(replaceMd);
    }
  });

  it('the exact valid 68-byte PNG control succeeds and all supported raster formats decode under bounds', async () => {
    const decoded = await validateGeneratedImageDecodable({ bytes: PNG_VALID, contentType: 'image/png' });
    expect(decoded.valid).toBe(true);
    for (const fmt of ['png', 'jpeg', 'webp', 'avif'] as const) {
      const bytes = new Uint8Array(await sharp({ create: { width: 2, height: 2, channels: 3, background: { r: 120, g: 40, b: 20 } } }).toFormat(fmt).toBuffer());
      const mime = fmt === 'jpeg' ? 'image/jpeg' : `image/${fmt}`;
      const result = await validateGeneratedImageDecodable({ bytes, contentType: mime });
      expect(result.valid, fmt).toBe(true);
    }
    const markdown = `---\ntitle: Bean\nimage: ${EXTERNAL}\n---\nbody\n`;
    const vault = new MemoryVault({ 'Bean.md': markdown });
    const asset = new MemoryAsset();
    const hash = await hashCanonicalMarkdown(markdown);
    const result = await localizeRecipeImageToVault(
      { vault, asset, downloadRemoteImage: { downloadRemoteImage: async () => ({ bytes: PNG_VALID, contentType: 'image/png' }) } },
      { recipePath: 'Bean.md', recipeTitle: 'Bean', expectedImageRef: EXTERNAL, expectedRecipeContentHash: hash, activeVaultSessionId: SESSION, approved: true },
    );
    expect(result.imagePath).toBe('Assets/Bean.png');
    expect(result.bytes).toBe(PNG_VALID.length);
    expect(asset.files.get(result.imagePath)).toEqual(PNG_VALID);
    expect(await assessRecipeImageHealth({ image: result.imagePath }, { asset })).toMatchObject({ kind: 'valid_local' });
  });

  it('oversized dimensions, MIME mismatch, SVG, unsupported formats and unreadable/truncated images fail safely', async () => {
    const dimension = new Uint8Array(PNG_VALID);
    new DataView(dimension.buffer).setUint32(16, 100000);
    expect((await validateGeneratedImageDecodable({ bytes: dimension, contentType: 'image/png' })).valid).toBe(false);
    const pixelBombHeader = new Uint8Array(PNG_VALID);
    new DataView(pixelBombHeader.buffer).setUint32(16, 6000);
    new DataView(pixelBombHeader.buffer).setUint32(20, 6000);
    expect(MAX_GENERATED_IMAGE_PIXELS).toBeLessThan(6000 * 6000);
    expect((await validateGeneratedImageDecodable({ bytes: pixelBombHeader, contentType: 'image/png' })).valid).toBe(false);
    const svg = new Uint8Array(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'));
    expect((await validateGeneratedImageDecodable({ bytes: svg, contentType: 'image/svg+xml' })).valid).toBe(false);
    expect((await validateGeneratedImageDecodable({ bytes: svg, contentType: 'image/png' })).valid).toBe(false);
    expect((await validateGeneratedImageDecodable({ bytes: PNG_VALID, contentType: 'image/jpeg' })).valid).toBe(false);
    expect((await validateGeneratedImageDecodable({ bytes: PNG_VALID, contentType: 'image/gif' })).valid).toBe(false);
    expect((await validateGeneratedImageDecodable({ bytes: new Uint8Array(64), contentType: 'image/png' })).valid).toBe(false);
    // Local health also reports truncated bytes broken, not healthy.
    const brokenAsset = new MemoryAsset({ 'Assets/truncated.png': TRUNCATED_PNG });
    expect(await assessRecipeImageHealth({ image: 'Assets/truncated.png' }, { asset: brokenAsset })).toMatchObject({ kind: 'broken_local' });
  });

  it('browser-path container dimension parsing covers every supported format before decoder allocation', async () => {
    for (const fmt of ['png', 'jpeg', 'webp', 'avif'] as const) {
      const bytes = new Uint8Array(await sharp({ create: { width: 7, height: 5, channels: 3, background: { r: 1, g: 2, b: 3 } } }).toFormat(fmt).toBuffer());
      const mime: GeneratedImageMime = fmt === 'jpeg' ? 'image/jpeg' : `image/${fmt}`;
      expect(readSupportedRasterDimensions(bytes, mime), fmt).toEqual({ width: 7, height: 5 });
    }
    // The exact 33-byte truncated PNG has a complete IHDR header (dimensions are
    // readable), but its missing image data must fail the actual decode step.
    expect(readSupportedRasterDimensions(TRUNCATED_PNG, 'image/png')).toEqual({ width: 1, height: 1 });
    expect(readSupportedRasterDimensions(TRUNCATED_JPEG, 'image/jpeg')).toBeNull();

    // Browser decoder path exercises real decode failure for truncated bytes and
    // rejects out-of-bounds dimensions BEFORE createImageBitmap allocates.
    const close = vi.fn();
    const createImageBitmap = vi.fn(async (blob: Blob) => {
      const decoded = new Uint8Array(await blob.arrayBuffer());
      if (decoded.length < PNG_VALID.length) throw new Error('corrupt truncated PNG');
      return { width: 1, height: 1, close };
    });
    vi.stubGlobal('createImageBitmap', createImageBitmap);
    expect((await validateGeneratedImageDecodable({ bytes: TRUNCATED_PNG, contentType: 'image/png' })).valid).toBe(false);
    expect(createImageBitmap).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect((await validateGeneratedImageDecodable({ bytes: PNG_VALID, contentType: 'image/png' })).valid).toBe(true);
    expect(createImageBitmap).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    const oversizedHeader = new Uint8Array(PNG_VALID);
    new DataView(oversizedHeader.buffer).setUint32(16, 100000);
    expect((await validateGeneratedImageDecodable({ bytes: oversizedHeader, contentType: 'image/png' })).valid).toBe(false);
    expect(createImageBitmap).toHaveBeenCalledTimes(2);
  });

  it('server generated-preview allocation rejects truncated provider bytes before preview-store insertion', async () => {
    const { generateRecipeImagePreview } = await import('../../server/recipeImage');
    const { ImagePreviewStore } = await import('../../server/imagePreviewStore');
    const store = new ImagePreviewStore();
    const provider = {
      id: 'synthetic-provider',
      name: 'Synthetic Provider',
      isAvailable: () => true,
      generateImage: async () => ({
        bytes: TRUNCATED_PNG,
        contentType: 'image/png',
        provider: 'synthetic-provider',
        model: 'synthetic-model',
      }),
    };
    await expect(generateRecipeImagePreview(
      { title: 'Bean' },
      provider as never,
      store,
      { model: 'synthetic-model' },
    )).rejects.toThrow(/could not be decoded/i);
    expect(store.stats().count).toBe(0);
    expect(store.stats().reservedCount).toBe(0);
  });
});
