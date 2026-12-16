// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ShisoModal } from '../../src/components/ShisoModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { AssetAdapter, RemoteImageDownloader } from '../../src/application/adapters/AssetAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import type { ShisoVaultCapability, ShisoVaultImageInventoryEntry } from '../../src/application/shisoVaultCapabilities';
import type { ObsidianRecipe } from '../../src/types';
import { hashCanonicalMarkdown } from '../../src/application/recipeImageSave';
import {
  localizeRecipeImageToVault,
  RecipeImageLocalizationConflictError,
} from '../../src/application/recipeImageLocalization';

const PNG_BYTES = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

const SESSION = 'vault-session-asa04';

interface RecipeFixture {
  readonly recipe: ObsidianRecipe;
  readonly status: 'missing' | 'broken' | 'valid' | 'external' | 'unknown';
  readonly imageRef: string;
}

function makeRecipe(id: string, title: string, image?: string, body = 'Cook gently.'): ObsidianRecipe {
  return {
    id,
    fileName: `${title}.md`,
    filePath: `Recipes/${title}.md`,
    rawMarkdown: `---\ntitle: ${title}\n${image ? `image: ${image}\n` : ''}custom: kept\n---\n\n# ${title}\n\n${body}\n`,
    title,
    servings: 2,
    ingredients: [{ original: '1 cup water', name: 'water' }],
    instructions: [{ stepNumber: 1, text: body }],
    callouts: [],
    wikilinks: [],
    dataviewFields: {},
    ...(image !== undefined ? { image } : {}),
  } as unknown as ObsidianRecipe;
}

function inventoryVault(fixtures: readonly RecipeFixture[]): ShisoVaultCapability {
  const entries: ShisoVaultImageInventoryEntry[] = fixtures.map((fixture) => ({
    recipe_id: fixture.recipe.id,
    title: fixture.recipe.title,
    status: fixture.status,
  }));
  const counts = {
    missing: fixtures.filter((entry) => entry.status === 'missing').length,
    broken: fixtures.filter((entry) => entry.status === 'broken').length,
    valid: fixtures.filter((entry) => entry.status === 'valid').length,
    external: fixtures.filter((entry) => entry.status === 'external').length,
    unknown: fixtures.filter((entry) => entry.status === 'unknown').length,
  };
  return {
    getStatus: () => ({ vault_id: 'vault-asa04', source: 'personal', recipe_count: fixtures.length, note_count: 0, connected: true }),
    searchRecipes: () => ({ query: '', field: 'all', results: [], total_matches: 0, truncated: false }),
    getRecipe: () => null,
    selectRecipe: () => null,
    getSelectedRecipe: () => null,
    inventoryImages: async (request) => {
      const status = request.status ?? 'all';
      const filtered = status === 'all' ? entries : entries.filter((entry) => entry.status === status);
      const offset = request.offset ?? 0;
      const limit = request.limit ?? 20;
      const page = filtered.slice(offset, offset + limit);
      return {
        entries: page,
        counts,
        scanned_recipes: fixtures.length,
        coverage_complete: true,
        total_recipes: fixtures.length,
        total_matches: filtered.length,
        offset,
        limit,
        has_more: offset + page.length < filtered.length,
        truncated: false,
      };
    },
  } as unknown as ShisoVaultCapability;
}

class MemoryAsset implements AssetAdapter {
  readonly files = new Map<string, Uint8Array>();
  readonly writes: string[] = [];
  constructor(initial: Record<string, Uint8Array> = {}) {
    for (const [path, bytes] of Object.entries(initial)) this.files.set(path, new Uint8Array(bytes));
  }
  async read(path: string): Promise<Uint8Array> {
    const value = this.files.get(path);
    if (!value) throw new Error(`ENOENT: ${path}`);
    return new Uint8Array(value);
  }
  async write(path: string, data: Uint8Array): Promise<void> {
    this.writes.push(path);
    this.files.set(path, new Uint8Array(data));
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }
}

class MemoryVault implements VaultAdapter {
  readonly files = new Map<string, string>();
  readonly writes: string[] = [];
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
    this.writes.push(path);
    this.files.set(path, content);
  }
  async writeTextIfUnchanged(path: string, content: string, expected: string): Promise<void> {
    if (this.files.get(path) !== expected) throw new Error('changed on disk');
    this.writes.push(path);
    this.files.set(path, content);
  }
  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }
  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }
}

interface NetworkHarnessOptions {
  readonly paid?: boolean;
  readonly failGenerateOnCall?: number;
  readonly decision?: (body: Record<string, unknown>) => Record<string, unknown>;
}

function makeNetwork(options: NetworkHarnessOptions = {}) {
  const quotes: Array<Record<string, unknown>> = [];
  const generateBodies: Array<Record<string, unknown>> = [];
  const deletedTokens: string[] = [];
  const turnBodies: Array<Record<string, unknown>> = [];
  let generateCalls = 0;
  const defaultDecision = (body: Record<string, unknown>): Record<string, unknown> => {
    const userMessage = typeof body['user_message'] === 'string' ? body['user_message'] : '';
    const observation = body['observation'] as { tool?: string; ok?: boolean; summary?: string; message?: string } | undefined;
    if (observation !== undefined) {
      if (observation.tool === 'inventory_vault_images') {
        return { kind: 'reply', text: 'Inventory complete.' };
      }
      if (observation.tool === 'generate_recipe_image') {
        return { kind: 'reply', text: observation.ok ? `Image workflow: ${observation.summary}` : `Image request failed: ${observation.message}` };
      }
      if (observation.tool === 'localize_recipe_images') {
        return { kind: 'reply', text: observation.ok ? `Localization: ${observation.summary}` : `Localization failed: ${observation.message}` };
      }
      return { kind: 'reply', text: 'Done.' };
    }
    if (/which recipes have (?:no|missing) images\?/i.test(userMessage)) {
      return { kind: 'tool_request', tool: 'inventory_vault_images', args: { tool: 'inventory_vault_images', status: 'missing', offset: 0, limit: 20 } };
    }
    if (/which recipes have external images\?/i.test(userMessage)) {
      return { kind: 'tool_request', tool: 'inventory_vault_images', args: { tool: 'inventory_vault_images', status: 'external', offset: 0, limit: 20 } };
    }
    if (/generate them/i.test(userMessage)) {
      return { kind: 'tool_request', tool: 'generate_recipe_image', args: { tool: 'generate_recipe_image', operation: 'generate' } };
    }
    if (/localize the external images/i.test(userMessage)) {
      return { kind: 'tool_request', tool: 'localize_recipe_images', args: { tool: 'localize_recipe_images' } };
    }
    if (/replace the image for this recipe/i.test(userMessage)) {
      return {
        kind: 'tool_request',
        tool: 'generate_recipe_image',
        args: { tool: 'generate_recipe_image', operation: 'replace', visual_direction: 'cozy winter light' },
      };
    }
    if (/generate an image for this recipe/i.test(userMessage)) {
      return { kind: 'tool_request', tool: 'generate_recipe_image', args: { tool: 'generate_recipe_image' } };
    }
    return { kind: 'reply', text: `Reply: ${userMessage}` };
  };
  const decision = options.decision ?? defaultDecision;
  const adapter = {
    get quotes() { return quotes; },
    get generateBodies() { return generateBodies; },
    get generateCalls() { return generateCalls; },
    deletedTokens,
    turnBodies,
    post: async (path: string, body?: unknown) => {
      if (path === '/api/shiso/turn') {
        const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        turnBodies.push(record);
        const decisionValue = decision(record);
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            ...decisionValue,
            proposals: [],
            model_invocations_used: 1,
            tool_calls_used: decisionValue['kind'] === 'tool_request' ? 1 : 0,
          },
        };
      }
      if (path === '/api/recipes/image/quote') {
        const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        quotes.push(record);
        const tokenNumber = quotes.length;
        const paid = options.paid !== false;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
            model: 'google/gemini-2.5-flash-image',
            credentialSource: 'session_only',
            costClass: paid ? 'paid' : 'zero',
            costLabel: paid ? 'Estimated provider charge' : 'Verified zero price',
            requiresConfirmation: paid,
            ...(paid ? { confirmationToken: `quote-token-${tokenNumber}`, confirmationExpiresAt: Date.now() + 120_000 } : {}),
          },
        };
      }
      if (path === '/api/recipes/image/generate') {
        generateCalls += 1;
        const record = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
        generateBodies.push(record);
        if (options.failGenerateOnCall === generateCalls) {
          return {
            status: 503,
            ok: false,
            data: { code: 'IMAGE_PROVIDER_QUOTA', error: 'The image provider account has insufficient credits or quota.' },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            token: `preview-token-${generateCalls}`,
            contentType: 'image/png',
            provider: 'openrouter-image',
            model: 'google/gemini-2.5-flash-image',
            recipeContentHash: String(record['recipeContentHash'] ?? ''),
            vaultSessionId: String(record['vaultSessionId'] ?? SESSION),
            expiresAt: Date.now() + 120_000,
          },
        };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    getBytes: async () => ({ status: 200, ok: true, bytes: PNG_BYTES, contentType: 'image/png' }),
    request: async (request: { method: string; path: string }) => {
      if (request.method === 'DELETE' && request.path.startsWith('/api/recipes/image/preview/')) {
        deletedTokens.push(request.path.split('/').pop() || '');
      }
      return { status: 200, ok: true, data: { ok: true } };
    },
  } as unknown as NetworkAdapter & {
    quotes: Array<Record<string, unknown>>;
    generateBodies: Array<Record<string, unknown>>;
    generateCalls: number;
    deletedTokens: string[];
    turnBodies: Array<Record<string, unknown>>;
  };
  return adapter;
}

function hashForId(id: string): string {
  const suffix = Array.from(id).reduce((sum, char) => (sum + char.charCodeAt(0)) % 16, 0).toString(16);
  return `${'a'.repeat(63)}${suffix}`;
}

function makeSupport(overrides: Partial<RecipeImageRecoverySupport> = {}) {
  const saved: Array<Record<string, unknown>> = [];
  const support: RecipeImageRecoverySupport = {
    vaultSessionId: SESSION,
    asset: new MemoryAsset(),
    computeContentHash: async (recipe) => hashCanonicalMarkdown(recipe.rawMarkdown || ''),
    saveImage: async (input) => {
      saved.push(input as unknown as Record<string, unknown>);
      return {
        imagePath: `Assets/${String(input.recipeTitle).replace(/[\\/?%*:|"<>]/g, '-')}.png`,
        provider: 'openrouter-image',
        model: 'google/gemini-2.5-flash-image',
        generatedAt: '2026-12-15T12:00:00.000Z',
        registration: 'registered',
      };
    },
    ...overrides,
  };
  return { support, saved };
}

async function sendMessage(text: string) {
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
  const composer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ASA-04A SHISO contextual batch generation', () => {
  it('binds inventoried missing targets and requires one consolidated approval for the exact set', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:asa04-preview'), revokeObjectURL: vi.fn() });
    const first = makeRecipe('m1.md', 'Missing Soup');
    const second = makeRecipe('m2.md', 'Missing Stew');
    const external = makeRecipe('ext.md', 'External Bowl', 'https://images.example.test/bowl.png');
    const fixtures: RecipeFixture[] = [
      { recipe: first, status: 'missing', imageRef: '' },
      { recipe: second, status: 'missing', imageRef: '' },
      { recipe: external, status: 'external', imageRef: 'https://images.example.test/bowl.png' },
    ];
    const byId = new Map(fixtures.map((entry) => [entry.recipe.id, entry.recipe]));
    const { support, saved } = makeSupport({
      computeContentHash: async (recipe) => hashForId(recipe.id),
    });
    const net = makeNetwork({ paid: true });
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={null}
        vaultCapabilities={inventoryVault(fixtures)}
        getImageRecipe={() => null}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );

    await sendMessage('Which recipes have missing images?');
    await screen.findByText('Inventory complete.');
    await sendMessage('generate them.');
    await screen.findByTestId('shiso-image-batch-approval');
    const approval = screen.getByTestId('shiso-image-batch-approval');
    expect(approval.textContent).toContain('2 recipes');
    expect(approval.textContent).toContain('Missing Soup');
    expect(approval.textContent).toContain('Missing Stew');
    expect(approval.textContent).not.toContain('External Bowl');
    expect(net.quotes).toHaveLength(2);
    expect(net.quotes.map((quote) => quote['title'])).toEqual(['Missing Soup', 'Missing Stew']);
    expect(net.generateCalls).toBe(0);
    expect(saved).toHaveLength(0);

    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-save-all');
    expect(net.generateCalls).toBe(2);
    expect(net.generateBodies.map((body) => body['title'])).toEqual(['Missing Soup', 'Missing Stew']);
    expect(net.generateBodies.map((body) => body['confirmationToken'])).toEqual(['quote-token-1', 'quote-token-2']);
    expect(net.generateBodies.every((body) => body['visualDirection'] === undefined)).toBe(true);
    expect(saved).toHaveLength(0);

    fireEvent.click(screen.getByTestId('shiso-image-save-all'));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved.map((entry) => entry['recipeTitle'])).toEqual(['Missing Soup', 'Missing Stew']);
    expect(saved.map((entry) => entry['recipePath'])).toEqual(['Recipes/Missing Soup.md', 'Recipes/Missing Stew.md']);
    expect(saved.every((entry) => entry['replaceExisting'] === undefined)).toBe(true);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
    expect(net.generateCalls).toBe(2);
  });

  it('reports a partial batch truthfully without retrying a paid call', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:asa04-preview'), revokeObjectURL: vi.fn() });
    const first = makeRecipe('m1.md', 'Missing Soup');
    const second = makeRecipe('m2.md', 'Missing Stew');
    const fixtures: RecipeFixture[] = [
      { recipe: first, status: 'missing', imageRef: '' },
      { recipe: second, status: 'missing', imageRef: '' },
    ];
    const byId = new Map(fixtures.map((entry) => [entry.recipe.id, entry.recipe]));
    const { support, saved } = makeSupport({ computeContentHash: async (recipe) => hashForId(recipe.id) });
    const net = makeNetwork({ paid: true, failGenerateOnCall: 2 });
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={null}
        vaultCapabilities={inventoryVault(fixtures)}
        getImageRecipe={() => null}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('Which recipes have missing images?');
    await screen.findByText('Inventory complete.');
    await sendMessage('generate them.');
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByText(/Generated previews for 1 of 2 recipes; 1 failed/i);
    expect(net.generateCalls).toBe(2);
    const items = screen.getByTestId('shiso-image-batch-targets');
    expect(items.textContent).toContain('Missing Soup');
    expect(items.textContent).toContain('Missing Stew');
    expect(items.textContent).toContain('insufficient credits or quota');
    // Only the successful preview is offered for save; the failed item is not retried.
    const saveButtons = screen.getAllByTestId('shiso-image-save');
    expect(saveButtons).toHaveLength(1);
    fireEvent.click(saveButtons[0]);
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]?.['recipeTitle']).toBe('Missing Soup');
    expect(net.generateCalls).toBe(2);
  });
});

describe('ASA-04A single-recipe replacement and non-replacement guard', () => {
  it('routes an explicit replacement through the existing quote/confirm/preview/save flow with replaceExisting', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:asa04-preview'), revokeObjectURL: vi.fn() });
    const valid = makeRecipe('valid.md', 'Valid Salad', 'Assets/Valid.png');
    const fixtures: RecipeFixture[] = [{ recipe: valid, status: 'valid', imageRef: 'Assets/Valid.png' }];
    const byId = new Map([[valid.id, valid]]);
    const { support, saved } = makeSupport({ computeContentHash: async (recipe) => hashForId(recipe.id) });
    const net = makeNetwork({ paid: true });
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={valid}
        getImageRecipe={() => valid}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('Replace the image for this recipe.');
    await screen.findByTestId('shiso-image-confirm');
    expect(net.quotes).toHaveLength(1);
    expect(net.quotes[0]?.['visualDirection']).toBe('cozy winter light');
    expect(net.generateCalls).toBe(0);
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-preview');
    expect(net.generateCalls).toBe(1);
    expect(net.generateBodies[0]?.['visualDirection']).toBe('cozy winter light');
    expect(saved).toHaveLength(0);
    fireEvent.click(screen.getByTestId('shiso-image-save'));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({
      recipePath: 'Recipes/Valid Salad.md',
      recipeTitle: 'Valid Salad',
      replaceExisting: true,
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('does not generate for a recipe that already has a valid image unless replacement is explicitly requested', async () => {
    const valid = makeRecipe('valid.md', 'Valid Salad', 'Assets/Valid.png');
    const fixtures: RecipeFixture[] = [{ recipe: valid, status: 'valid', imageRef: 'Assets/Valid.png' }];
    const byId = new Map([[valid.id, valid]]);
    const { support, saved } = makeSupport({
      asset: new MemoryAsset({ 'Assets/Valid.png': PNG_BYTES }),
      computeContentHash: async (recipe) => hashForId(recipe.id),
    });
    const net = makeNetwork({ paid: true });
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={valid}
        getImageRecipe={() => valid}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('generate an image for this recipe.');
    await screen.findByText(/already has an image|not eligible/i);
    expect(net.quotes).toHaveLength(0);
    expect(net.generateCalls).toBe(0);
    expect(saved).toHaveLength(0);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  });
});

describe('ASA-04B SHISO external image localization', () => {
  it('shows the resolved target approval before contacting any host and does nothing when declined', async () => {
    const external = makeRecipe('ext.md', 'External Soup', 'https://images.example.test/soup.png');
    const fixtures: RecipeFixture[] = [{ recipe: external, status: 'external', imageRef: 'https://images.example.test/soup.png' }];
    const byId = new Map([[external.id, external]]);
    const localizeImage = vi.fn();
    const { support } = makeSupport({
      localizeImage,
      computeContentHash: async (recipe) => hashForId(recipe.id),
    });
    const net = makeNetwork({ paid: true });
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={null}
        vaultCapabilities={inventoryVault(fixtures)}
        getImageRecipe={() => null}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('Which recipes have external images?');
    await screen.findByText('Inventory complete.');
    await sendMessage('localize the external images.');
    await screen.findByTestId('shiso-image-localization-approval');
    const approval = screen.getByTestId('shiso-image-localization-approval');
    expect(approval.textContent).toContain('External Soup');
    expect(approval.textContent).toContain('https://images.example.test/soup.png');
    expect(approval.textContent).toContain('1 external image');
    expect(localizeImage).not.toHaveBeenCalled();
    expect(net.generateCalls).toBe(0);
    fireEvent.click(screen.getByTestId('shiso-image-localization-cancel'));
    await waitFor(() => expect(screen.queryByTestId('shiso-image-localization-approval')).toBeNull());
    expect(localizeImage).not.toHaveBeenCalled();
    expect(net.generateCalls).toBe(0);
    expect(net.quotes).toHaveLength(0);
  });

  it('localizes approved external targets through the canonical conditional flow, reports partial failures, and never generates', async () => {
    const first = makeRecipe('ext1.md', 'External Soup', 'https://images.example.test/soup.png');
    const second = makeRecipe('ext2.md', 'External Stew', 'https://images.example.test/stew.png');
    const fixtures: RecipeFixture[] = [
      { recipe: first, status: 'external', imageRef: 'https://images.example.test/soup.png' },
      { recipe: second, status: 'external', imageRef: 'https://images.example.test/stew.png' },
    ];
    const byId = new Map(fixtures.map((entry) => [entry.recipe.id, entry.recipe]));
    const vault = new MemoryVault({
      [first.filePath]: first.rawMarkdown,
      [second.filePath]: second.rawMarkdown,
    });
    const asset = new MemoryAsset({ 'Assets/External Soup.png': PNG_BYTES });
    const downloadCalls: string[] = [];
    const downloader: RemoteImageDownloader = {
      downloadRemoteImage: async (url) => {
        downloadCalls.push(url);
        if (url.endsWith('stew.png')) {
          return { bytes: new TextEncoder().encode('<svg></svg>'), contentType: 'image/png' };
        }
        return { bytes: PNG_BYTES, contentType: 'image/png' };
      },
    };
    const hashes = new Map<string, string>();
    for (const fixture of fixtures) {
      hashes.set(fixture.recipe.id, await hashCanonicalMarkdown(fixture.recipe.rawMarkdown || ''));
    }
    const localizeInputs: Array<Record<string, unknown>> = [];
    const { support } = makeSupport({
      asset,
      computeContentHash: async (recipe) => hashes.get(recipe.id) ?? hashCanonicalMarkdown(recipe.rawMarkdown || ''),
      localizeImage: async (input) => {
        localizeInputs.push(input as unknown as Record<string, unknown>);
        return localizeRecipeImageToVault(
          { vault, asset, downloadRemoteImage: downloader },
          input,
        );
      },
    });
    const net = makeNetwork({ paid: true });
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={null}
        vaultCapabilities={inventoryVault(fixtures)}
        getImageRecipe={() => null}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('Which recipes have external images?');
    await screen.findByText('Inventory complete.');
    await sendMessage('localize the external images.');
    await screen.findByTestId('shiso-image-localization-approval');
    expect(downloadCalls).toEqual([]);
    expect(localizeInputs).toEqual([]);
    fireEvent.click(screen.getByTestId('shiso-image-localization-approve'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    await screen.findByText(/Localized 1 of 2 external recipe images; 1 failed/i);
    expect(localizeInputs.map((input) => input['expectedImageRef'])).toEqual([
      'https://images.example.test/soup.png',
      'https://images.example.test/stew.png',
    ]);
    expect(localizeInputs.every((input) => input['approved'] === true)).toBe(true);
    expect(downloadCalls).toEqual([
      'https://images.example.test/soup.png',
      'https://images.example.test/stew.png',
    ]);
    // First target updated conditionally with collision-safe asset, unrelated content preserved.
    const savedFirst = vault.files.get(first.filePath) || '';
    expect(savedFirst).toContain('image: Assets/External Soup (1).png');
    expect(savedFirst).toContain('custom: kept');
    expect(savedFirst).toContain('Cook gently.');
    expect(savedFirst).not.toContain('https://images.example.test/soup.png');
    expect(asset.files.get('Assets/External Soup.png')).toEqual(PNG_BYTES);
    expect(asset.files.get('Assets/External Soup (1).png')).toEqual(PNG_BYTES);
    // Second target failed raster validation; original external URL preserved.
    const savedSecond = vault.files.get(second.filePath) || '';
    expect(savedSecond).toBe(second.rawMarkdown);
    expect(savedSecond).toContain('image: https://images.example.test/stew.png');
    // Localization never falls back to image generation.
    expect(net.quotes).toHaveLength(0);
    expect(net.generateCalls).toBe(0);
  });

  it('rejects model-initiated localization for a read-only inventory question without approval or download', async () => {
    const external = makeRecipe('ext.md', 'External Soup', 'https://images.example.test/soup.png');
    const fixtures: RecipeFixture[] = [{ recipe: external, status: 'external', imageRef: 'https://images.example.test/soup.png' }];
    const byId = new Map([[external.id, external]]);
    const localizeImage = vi.fn();
    const { support } = makeSupport({
      localizeImage,
      computeContentHash: async (recipe) => hashForId(recipe.id),
    });
    const net = makeNetwork({
      paid: true,
      decision: (body) => {
        const observation = body['observation'] as { tool?: string; ok?: boolean; message?: string } | undefined;
        if (observation !== undefined) {
          return { kind: 'reply', text: observation.ok ? 'done' : `Localization failed: ${observation.message}` };
        }
        return { kind: 'tool_request', tool: 'localize_recipe_images', args: { tool: 'localize_recipe_images' } };
      },
    });
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={null}
        vaultCapabilities={inventoryVault(fixtures)}
        getImageRecipe={() => null}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('Which recipes have external images?');
    await screen.findByText(/explicit user request to localize external recipe images is required/i);
    expect(screen.queryByTestId('shiso-image-localization-approval')).toBeNull();
    expect(localizeImage).not.toHaveBeenCalled();
    expect(net.generateCalls).toBe(0);
  });

  it('preserves the original reference when localization is unavailable (no generation fallback)', async () => {
    const external = makeRecipe('ext.md', 'External Soup', 'https://images.example.test/soup.png');
    const fixtures: RecipeFixture[] = [{ recipe: external, status: 'external', imageRef: 'https://images.example.test/soup.png' }];
    const byId = new Map([[external.id, external]]);
    const { support } = makeSupport({ computeContentHash: async (recipe) => hashForId(recipe.id) });
    const net = makeNetwork({ paid: true });
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={null}
        vaultCapabilities={inventoryVault(fixtures)}
        getImageRecipe={() => null}
        getImageRecipeById={(id) => byId.get(id) ?? null}
        imageRecovery={support}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    await sendMessage('Which recipes have external images?');
    await screen.findByText('Inventory complete.');
    await sendMessage('localize the external images.');
    await screen.findByText(/Image localization is not available on this SHISO surface|image localization is not available/i);
    expect(net.generateCalls).toBe(0);
    expect(net.quotes).toHaveLength(0);
    expect(screen.queryByTestId('shiso-image-localization-approval')).toBeNull();
  });
});
