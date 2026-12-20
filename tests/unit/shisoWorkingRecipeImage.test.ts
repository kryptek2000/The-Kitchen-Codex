import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import {
  WorkingRecipeImageController,
  type WorkingRecipeImageTarget,
} from '../../src/application/shisoWorkingRecipeImage';
import { hashWorkingRecipeDraft, workingDraftFingerprint } from '../../src/application/shisoWorkingRecipe';
import type { ShisoWorkingRecipeImageState } from '../../src/application/shisoWorkingRecipe';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';

const DRAFT: GeneratedRecipeDraft = {
  title: 'Miso Mushroom Ramen',
  description: 'Savory weeknight ramen.',
  servings: 2,
  cuisine: 'Japanese',
  ingredients: [
    { amount: 2, unit: 'cup', name: 'mushroom stock' },
    { amount: 2, unit: 'tbsp', name: 'white miso' },
    { amount: 180, unit: 'g', name: 'ramen noodles' },
  ],
  steps: [
    { text: 'Simmer the stock with the mushrooms.' },
    { text: 'Whisk in miso off the heat and add noodles.' },
  ],
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  vi.restoreAllMocks();
});

interface Harness {
  controller: WorkingRecipeImageController;
  state: () => ShisoWorkingRecipeImageState | null;
  quoteBodies: Array<Record<string, unknown>>;
  generateBodies: Array<Record<string, unknown>>;
  deletes: string[];
  setQuote: (handler: (body: Record<string, unknown>, call: number) => Promise<unknown> | unknown) => void;
  setGenerate: (handler: (body: Record<string, unknown>, call: number) => Promise<unknown> | unknown) => void;
}

function makeHarness(targetRef: { current: WorkingRecipeImageTarget | null }): Harness {
  let quoteCalls = 0;
  let generateCalls = 0;
  const quoteBodies: Array<Record<string, unknown>> = [];
  const generateBodies: Array<Record<string, unknown>> = [];
  const deletes: string[] = [];
  let quoteHandler: (body: Record<string, unknown>, call: number) => Promise<unknown> | unknown = (body) => ({
    ok: true,
    provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
    model: 'google/gemini-2.5-flash-image',
    credentialSource: 'session_only',
    costClass: 'paid',
    costLabel: 'Estimated provider charge',
    requiresConfirmation: true,
    confirmationToken: `confirm-${quoteCalls}`,
    confirmationExpiresAt: Date.now() + 60_000,
  });
  let generateHandler: (body: Record<string, unknown>, call: number) => Promise<unknown> | unknown = (body, call) => ({
    token: `preview-${call}`,
    contentType: 'image/png',
    provider: 'openrouter-image',
    model: 'google/gemini-2.5-flash-image',
    recipeContentHash: String(body['recipeContentHash'] ?? ''),
    vaultSessionId: '',
    expiresAt: Date.now() + 60_000,
  });
  const network = {
    post: async (path: string, body?: unknown) => {
      const record = (body ?? {}) as Record<string, unknown>;
      if (path === '/api/recipes/image/quote') {
        quoteCalls += 1;
        quoteBodies.push(record);
        const data = await quoteHandler(record, quoteCalls);
        return { status: 200, ok: true, data };
      }
      if (path === '/api/recipes/image/generate') {
        generateCalls += 1;
        generateBodies.push(record);
        const outcome = await generateHandler(record, generateCalls);
        if (outcome && typeof outcome === 'object' && 'status' in (outcome as Record<string, unknown>)) {
          return outcome;
        }
        return { status: 200, ok: true, data: outcome };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    getBytes: async () => ({ status: 404, ok: false }),
    request: async (request: { method?: string; path: string }) => {
      if (request.method === 'DELETE') deletes.push(request.path);
      return { status: 200, ok: true, data: { ok: true } };
    },
  } as unknown as NetworkAdapter;
  const support = {
    vaultSessionId: 'vault-session-image',
    asset: { exists: async () => false, read: async () => new Uint8Array(), write: async () => {}, delete: async () => {} },
    computeContentHash: async () => 'a'.repeat(64),
    saveImage: async () => ({ imagePath: 'Assets/x.png', provider: 'x', model: 'y', generatedAt: '' }),
  } as unknown as RecipeImageRecoverySupport;
  let state: ShisoWorkingRecipeImageState | null = null;
  const controller = new WorkingRecipeImageController({
    network,
    support,
    getTarget: () => targetRef.current,
    onState: (next) => { state = next; },
  });
  return {
    controller,
    state: () => state,
    quoteBodies,
    generateBodies,
    deletes,
    setQuote: (handler) => { quoteHandler = handler; },
    setGenerate: (handler) => { generateHandler = handler; },
  };
}

function target(): { current: WorkingRecipeImageTarget | null } {
  return {
    current: {
      recipeId: 'wr-1',
      revision: 1,
      draft: DRAFT,
      vaultSessionId: 'vault-session-image',
      vaultLifecycle: 'vault-session-image:life:0',
    },
  };
}

describe('UI-04 working-recipe pre-save image controller', () => {
  it('quotes with explicit draft scope bound to recipe identity + revision hash, and generates only after explicit confirmation', async () => {
    const ref = target();
    const harness = makeHarness(ref);
    const hash = await hashWorkingRecipeDraft(DRAFT);
    await harness.controller.generate();
    expect(harness.state()?.phase).toBe('confirming');
    expect(harness.generateBodies).toHaveLength(0);
    expect(harness.quoteBodies[0]).toMatchObject({
      title: 'Miso Mushroom Ramen',
      recipeId: 'wr-1',
      recipeContentHash: hash,
    });
    expect(harness.quoteBodies[0]?.['vaultSessionId']).toBeUndefined();
    expect(harness.quoteBodies[0]?.['recipePath']).toBeUndefined();
    expect(harness.state()?.recipeId).toBe('wr-1');
    expect(harness.state()?.recipeRevision).toBe(1);
    expect(harness.state()?.recipeFingerprint).toBe(workingDraftFingerprint(DRAFT));

    await harness.controller.confirm();
    expect(harness.generateBodies).toHaveLength(1);
    expect(harness.generateBodies[0]).toMatchObject({
      title: 'Miso Mushroom Ramen',
      recipeId: 'wr-1',
      recipeContentHash: hash,
      confirmationToken: 'confirm-1',
    });
    expect(harness.generateBodies[0]?.['vaultSessionId']).toBeUndefined();
    expect(harness.state()?.phase).toBe('preview');
    expect(harness.state()?.preview?.token).toBe('preview-1');
  });

  it('never dispatches a provider call when the working recipe revision changed after the quote', async () => {
    const ref = target();
    const harness = makeHarness(ref);
    await harness.controller.generate();
    expect(harness.state()?.phase).toBe('confirming');
    ref.current = {
      ...ref.current!,
      revision: 2,
      draft: { ...DRAFT, title: 'Spicier Miso Mushroom Ramen' },
    };
    await harness.controller.confirm();
    expect(harness.generateBodies).toHaveLength(0);
    expect(harness.state()).toBeNull();
  });

  it('offers a fresh quote after a locally expired confirmation and after a server-invalid confirmation without recreating the recipe', async () => {
    const ref = target();
    const harness = makeHarness(ref);
    harness.setQuote((body, call) => ({
      ok: true,
      provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
      model: 'google/gemini-2.5-flash-image',
      credentialSource: 'session_only',
      costClass: 'paid',
      costLabel: 'Estimated provider charge',
      requiresConfirmation: true,
      confirmationToken: `confirm-${call}`,
      confirmationExpiresAt: call === 1 ? Date.now() - 1 : Date.now() + 60_000,
    }));
    await harness.controller.generate();
    expect(harness.state()?.phase).toBe('idle');
    expect(harness.state()?.conflict).toBe('PREVIEW_EXPIRED');
    expect(harness.state()?.message).toMatch(/expired/i);
    await harness.controller.confirm();
    expect(harness.generateBodies).toHaveLength(0);

    // Fresh quote after expiry succeeds and still targets the same working recipe.
    await harness.controller.regenerate();
    expect(harness.quoteBodies).toHaveLength(2);
    expect(harness.state()?.phase).toBe('confirming');

    harness.setGenerate(() => ({
      status: 409,
      ok: false,
      data: { code: 'IMAGE_CONFIRMATION_INVALID', error: 'confirmation expired' },
    }));
    await harness.controller.confirm();
    expect(harness.generateBodies).toHaveLength(1);
    expect(harness.state()?.phase).toBe('idle');
    expect(harness.state()?.conflict).toBe('PREVIEW_EXPIRED');

    harness.setGenerate((body, call) => ({
      token: `preview-${call}`,
      contentType: 'image/png',
      provider: 'openrouter-image',
      model: 'google/gemini-2.5-flash-image',
      recipeContentHash: String(body['recipeContentHash'] ?? ''),
      vaultSessionId: '',
      expiresAt: Date.now() + 60_000,
    }));
    await harness.controller.retry();
    expect(harness.quoteBodies).toHaveLength(3);
    await harness.controller.confirm();
    expect(harness.generateBodies).toHaveLength(2);
    expect(harness.state()?.phase).toBe('preview');
    expect(harness.state()?.recipeId).toBe('wr-1');
    expect(ref.current?.draft).toEqual(DRAFT);
  });

  it('keeps the working recipe intact across a provider failure and recovers on retry with a fresh quote', async () => {
    const ref = target();
    const harness = makeHarness(ref);
    harness.setGenerate((_body, call) => call === 1
      ? { status: 503, ok: false, data: { code: 'IMAGE_PROVIDER_TEMPORARILY_UNAVAILABLE', error: 'upstream unavailable' } }
      : {
          token: 'preview-2',
          contentType: 'image/png',
          provider: 'openrouter-image',
          model: 'google/gemini-2.5-flash-image',
          recipeContentHash: String(_body['recipeContentHash'] ?? ''),
          vaultSessionId: '',
          expiresAt: Date.now() + 60_000,
        });
    await harness.controller.generate();
    await harness.controller.confirm();
    expect(harness.state()?.phase).toBe('idle');
    expect(harness.state()?.messageKind).toBe('error');
    expect(harness.state()?.message).toMatch(/temporarily unavailable/i);
    expect(harness.state()?.recipeId).toBe('wr-1');
    expect(harness.state()?.recipeRevision).toBe(1);
    expect(ref.current?.draft).toEqual(DRAFT);

    await harness.controller.retry();
    expect(harness.quoteBodies).toHaveLength(2);
    await harness.controller.confirm();
    expect(harness.generateBodies).toHaveLength(2);
    expect(harness.state()?.phase).toBe('preview');
    expect(harness.state()?.preview?.token).toBe('preview-2');
  });

  it('fails closed with zero provider calls when the Vault changes during quote or before confirmation', async () => {
    const ref = target();
    const partial = makeHarness(ref);
    let releaseQuote!: () => void;
    const gate = new Promise<void>((resolve) => { releaseQuote = resolve; });
    partial.setQuote(async (body, call) => {
      await gate;
      return {
        ok: true,
        provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
        model: 'google/gemini-2.5-flash-image',
        credentialSource: 'session_only',
        costClass: 'paid',
        costLabel: 'Estimated provider charge',
        requiresConfirmation: true,
        confirmationToken: `confirm-${call}`,
        confirmationExpiresAt: Date.now() + 60_000,
      };
    });
    const pending = partial.controller.generate();
    await Promise.resolve();
    ref.current = { ...ref.current!, vaultSessionId: 'vault-session-other', vaultLifecycle: 'vault-session-other:life:0' };
    releaseQuote();
    await pending;
    expect(partial.generateBodies).toHaveLength(0);
    expect(partial.state()).toBeNull();

    const second = makeHarness(ref);
    await second.controller.generate();
    expect(second.state()?.phase).toBe('confirming');
    ref.current = { ...ref.current!, vaultLifecycle: 'vault-session-other:life:1' };
    await second.controller.confirm();
    expect(second.generateBodies).toHaveLength(0);
    expect(second.state()).toBeNull();
  });

  it('drops a late generation response after the target changed and invalidates its token', async () => {
    const ref = target();
    const harness = makeHarness(ref);
    let releaseGenerate!: () => void;
    const gate = new Promise<void>((resolve) => { releaseGenerate = resolve; });
    harness.setGenerate(async (body, call) => {
      await gate;
      return {
        token: `late-${call}`,
        contentType: 'image/png',
        provider: 'openrouter-image',
        model: 'google/gemini-2.5-flash-image',
        recipeContentHash: String(body['recipeContentHash'] ?? ''),
        vaultSessionId: '',
        expiresAt: Date.now() + 60_000,
      };
    });
    await harness.controller.generate();
    const confirming = harness.controller.confirm();
    const deadline = Date.now() + 2000;
    while (harness.generateBodies.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(harness.generateBodies).toHaveLength(1);
    ref.current = { ...ref.current!, revision: 2, draft: { ...DRAFT, servings: 4 } };
    releaseGenerate();
    await confirming;
    await Promise.resolve();
    expect(harness.state()).toBeNull();
    expect(harness.deletes.some((path) => path.includes('late-1'))).toBe(true);
  });

  it('cancels a preview without any provider call and invalidates its transient token', async () => {
    const ref = target();
    const harness = makeHarness(ref);
    await harness.controller.generate();
    await harness.controller.confirm();
    expect(harness.state()?.phase).toBe('preview');
    const before = harness.generateBodies.length;
    await harness.controller.cancel();
    expect(harness.generateBodies).toHaveLength(before);
    expect(harness.state()).toBeNull();
    expect(harness.deletes.some((path) => path.includes('preview-1'))).toBe(true);
  });
});
