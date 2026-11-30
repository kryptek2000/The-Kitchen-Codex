// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShisoModal } from '../../src/components/ShisoModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import type { ObsidianRecipe } from '../../src/types';
import { RecipeImageSaveConflictError } from '../../src/application/recipeImageSave';

const PNG_BYTES = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

const RECIPE = {
  id: 'smoked-chicken.md',
  fileName: 'Smoked Chicken.md',
  filePath: 'Smoked Chicken.md',
  rawMarkdown: '---\ntitle: Smoked Chicken\n---\n# Smoked Chicken',
  title: 'Smoked Chicken',
  description: 'Smoked chicken with a glossy glaze.',
  servings: 4,
  cuisine: 'American BBQ',
  course: 'Main',
  image: undefined,
  tags: ['food/recipes'],
  category: 'Main Course',
  ingredients: [{ original: '1 whole chicken', name: 'whole chicken' }],
  instructions: [{ stepNumber: 1, text: 'Smoke until done.' }],
  callouts: [],
  wikilinks: [],
  dataviewFields: {},
} as unknown as ObsidianRecipe;

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function network(options: { readonly paid?: boolean; readonly unavailable?: boolean; readonly generateFails?: boolean; readonly generateFailsOnCall?: number } = {}): NetworkAdapter & { saveCalls: number; generateCalls: number; generateBodies: Record<string, unknown>[] } {
  let turn = 0;
  let generateCalls = 0;
  const generateBodies: Record<string, unknown>[] = [];
  const adapter = {
    saveCalls: 0,
    get generateCalls() { return generateCalls; },
    generateBodies,
    post: async (path: string, body?: unknown) => {
      if (path === '/api/shiso/turn') {
        turn += 1;
        if (turn === 1) {
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'generate_recipe_image',
              args: { tool: 'generate_recipe_image' },
              model_invocations_used: 1,
              tool_calls_used: 1,
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'Review the image panel to confirm, save, or cancel the generated image.',
            proposals: [],
            model_invocations_used: 2,
            tool_calls_used: 1,
          },
        };
      }
      if (path === '/api/recipes/image/quote') {
        if (options.unavailable === true) {
          return {
            status: 503,
            ok: false,
            data: { code: 'IMAGE_PROVIDER_NOT_CONFIGURED', error: 'No image generation provider is configured on the server.' },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
            model: 'google/gemini-2.5-flash-image',
            credentialSource: 'session_only',
            costClass: options.paid === true ? 'paid' : 'zero',
            costLabel: options.paid === true ? 'Estimated provider charge' : 'Verified zero price',
            requiresConfirmation: options.paid === true,
            ...(options.paid === true ? { confirmationToken: 'confirmation-token' } : {}),
          },
        };
      }
      if (path === '/api/recipes/image/generate') {
        generateCalls += 1;
        generateBodies.push((body ?? {}) as Record<string, unknown>);
        if (options.generateFails === true || options.generateFailsOnCall === generateCalls) {
          return {
            status: 503,
            ok: false,
            data: { code: 'IMAGE_GENERATION_FAILED', error: 'The image provider could not generate a preview.' },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            token: 'preview-token',
            contentType: 'image/png',
            provider: 'openrouter-image',
            model: 'google/gemini-2.5-flash-image',
            recipeContentHash: 'a'.repeat(64),
            vaultSessionId: 'vault-session-test',
            expiresAt: Date.now() + 60_000,
          },
        };
      }
      return { status: 200, ok: true, data: { ok: true } };
    },
    get: async () => ({ status: 200, ok: true, data: { ok: true } }),
    getBytes: async () => ({ status: 200, ok: true, bytes: PNG_BYTES, contentType: 'image/png' }),
    request: async () => ({ status: 200, ok: true, data: { ok: true } }),
  } as unknown as NetworkAdapter & { saveCalls: number; generateCalls: number; generateBodies: Record<string, unknown>[] };
  return adapter;
}

function support(): RecipeImageRecoverySupport & { saveImageCalls: number } {
  let calls = 0;
  const value = {
    vaultSessionId: 'vault-session-test',
    asset: {
      exists: async () => false,
      read: async () => PNG_BYTES,
      write: async () => {},
      delete: async () => {},
    },
    computeContentHash: async () => 'a'.repeat(64),
    saveImage: async () => {
      calls += 1;
      return {
        imagePath: 'Assets/Smoked Chicken.png',
        provider: 'openrouter-image',
        model: 'google/gemini-2.5-flash-image',
        generatedAt: '2026-11-29T12:00:00.000Z',
        registration: 'registered' as const,
      };
    },
  } as unknown as RecipeImageRecoverySupport & { saveImageCalls: number };
  Object.defineProperty(value, 'saveImageCalls', { get: () => calls });
  return value;
}

describe('SHISO image workflow', () => {
  it('shows the generated preview, waits for explicit Save, and keeps the conversation', async () => {
    const createObjectURL = vi.fn(() => 'blob:shiso-preview');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const imageSupport = support();
    const onSaved = vi.fn();
    const net = network();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await screen.findByText('Review the image panel to confirm, save, or cancel the generated image.');
    await screen.findByTestId('shiso-image-panel');
    await screen.findByTestId('shiso-image-preview');
    expect(net.generateBodies[0]?.['title']).toBe('Smoked Chicken');
    expect(net.generateBodies[0]?.['ingredients']).toContain('whole chicken');
    expect(imageSupport.saveImageCalls).toBe(0);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByTestId('shiso-image-save')).toBeTruthy();
    expect(screen.getByTestId('shiso-image-regenerate')).toBeTruthy();
    expect(screen.getByTestId('shiso-image-cancel')).toBeTruthy();

    fireEvent.click(screen.getByTestId('shiso-image-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('smoked-chicken.md', 'Assets/Smoked Chicken.png'));
    expect(imageSupport.saveImageCalls).toBe(1);
    expect(screen.getByText('Review the image panel to confirm, save, or cancel the generated image.')).toBeTruthy();
    await screen.findByText(/Image saved to Assets\/Smoked Chicken.png/);
  });

  it.each([
    'Which recipes in my Vault have no images?',
    'Can you show me which recipes are missing a photo?',
    'I want to know which recipes have no photo.',
    'Show me a list of recipes missing a photo.',
    'Please list recipes without a photo.',
  ])('rejects model-initiated generation for read-only request: %s', async (message) => {
    const imageSupport = support();
    const net = network();
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: message } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText(/An explicit user request to generate an image for this selected recipe is required/i);
    expect(net.generateCalls).toBe(0);
    expect(imageSupport.saveImageCalls).toBe(0);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  });

  it('requires explicit confirmation before a paid image provider call', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:shiso-preview'), revokeObjectURL: vi.fn() });
    const imageSupport = support();
    const net = network({ paid: true });
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await screen.findByTestId('shiso-image-confirm');
    expect(net.generateCalls).toBe(0);
    expect(imageSupport.saveImageCalls).toBe(0);
    expect(screen.getAllByText(/Estimated provider charge/).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('shiso-image-save')).toBeNull();

    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-preview');
    expect(net.generateCalls).toBe(1);
    expect(net.generateBodies[0]?.['confirmationToken']).toBe('confirmation-token');
    expect(imageSupport.saveImageCalls).toBe(0);

    fireEvent.click(screen.getByTestId('shiso-image-save'));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('smoked-chicken.md', 'Assets/Smoked Chicken.png'));
    expect(imageSupport.saveImageCalls).toBe(1);
  });

  it('cancels a preview without saving and keeps the conversation', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:shiso-preview'), revokeObjectURL: vi.fn() });
    const imageSupport = support();
    const net = network();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={() => {}}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-image-preview');
    fireEvent.click(screen.getByTestId('shiso-image-cancel'));
    await waitFor(() => expect(screen.queryByTestId('shiso-image-panel')).toBeNull());
    expect(imageSupport.saveImageCalls).toBe(0);
    expect(screen.getByText('Review the image panel to confirm, save, or cancel the generated image.')).toBeTruthy();
  });

  it('keeps the preview and reports a vault conflict instead of saving', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:shiso-preview'), revokeObjectURL: vi.fn() });
    const imageSupport = support();
    imageSupport.saveImage = async () => {
      throw new RecipeImageSaveConflictError('VAULT_CHANGED', 'The vault has changed since this image was generated. Please try again.');
    };
    const net = network();
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-image-preview');
    fireEvent.click(screen.getByTestId('shiso-image-save'));
    await screen.findByText(/The vault has changed since this image was generated/i);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByTestId('shiso-image-preview')).toBeTruthy();
  });

  it('shows a meaningful message when the selected image provider is unavailable', async () => {
    const imageSupport = support();
    const net = network({ unavailable: true });
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={() => {}}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-image-panel');
    expect(screen.getAllByText(/No image generation provider is configured on the server/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Generating')).toBeNull();
    expect(imageSupport.saveImageCalls).toBe(0);
    expect(net.generateCalls).toBe(0);
  });

  it('preserves an existing preview after a failed regeneration and allows a successful retry', async () => {
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:shiso-preview'), revokeObjectURL: vi.fn() });
    const imageSupport = support();
    const net = network({ paid: true, generateFailsOnCall: 2 });
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-preview');
    expect(screen.getByText('Preview — not saved')).toBeTruthy();

    fireEvent.click(screen.getByTestId('shiso-image-regenerate'));
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByText(/Couldn't generate an image right now/i);
    expect(screen.getByTestId('shiso-image-preview')).toBeTruthy();
    expect(screen.getByText('Preview — not saved')).toBeTruthy();
    expect(screen.getByTestId('shiso-image-save')).toBeTruthy();

    fireEvent.click(screen.getByTestId('shiso-image-regenerate'));
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-preview');
    expect(net.generateCalls).toBe(3);
    expect(imageSupport.saveImageCalls).toBe(0);
  });

  it('labels a generation failure as Failed without inventing a preview', async () => {
    const imageSupport = support();
    const net = network({ paid: true, generateFails: true });
    const onSaved = vi.fn();
    render(
      <ShisoModal
        isOpen
        onClose={() => {}}
        network={net}
        recipe={RECIPE}
        imageRecovery={imageSupport}
        getImageRecipe={() => RECIPE}
        onRecipeImageSaved={onSaved}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />,
    );
    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'SHISO, generate an image for this recipe.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByText(/Couldn't generate an image right now/i);
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
    expect(screen.queryByText('Generating')).toBeNull();
    expect(screen.queryByTestId('shiso-image-preview')).toBeNull();
    expect(screen.queryByTestId('shiso-image-save')).toBeNull();
    expect(onSaved).not.toHaveBeenCalled();
    expect(imageSupport.saveImageCalls).toBe(0);
    expect(net.generateCalls).toBe(1);
  });
});
