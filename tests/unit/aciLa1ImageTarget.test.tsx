// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal } from '../../src/components/ShisoModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import type { GeneratedRecipeDraft, GeneratedRecipeProvenance } from '../../src/schema/generatedRecipe';
import type { ObsidianRecipe } from '../../src/types';

const PNG_BYTES = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

const SALAD = {
  id: 'salad.md',
  fileName: '15-Minute Strawberry Spinach Salad.md',
  filePath: '15-Minute Strawberry Spinach Salad.md',
  rawMarkdown: '# Salad',
  title: '15-Minute Strawberry Spinach Salad',
  servings: 4,
  ingredients: [{ original: '1 cup spinach', name: 'spinach' }],
  instructions: [{ stepNumber: 1, text: 'Toss.' }],
  callouts: [],
  wikilinks: [],
  dataviewFields: {},
} as unknown as ObsidianRecipe;

const WINGS = {
  id: 'wings.md',
  fileName: 'Crispy Mango Habanero Wings.md',
  filePath: 'Crispy Mango Habanero Wings.md',
  rawMarkdown: '# Wings',
  title: 'Crispy Mango Habanero Wings',
  servings: 4,
  ingredients: [{ original: '2 lb chicken wings', name: 'chicken wings' }],
  instructions: [{ stepNumber: 1, text: 'Roast until crisp.' }],
  callouts: [],
  wikilinks: [],
  dataviewFields: {},
} as unknown as ObsidianRecipe;

const WINGS_DRAFT: GeneratedRecipeDraft = {
  title: 'Crispy Mango Habanero Wings',
  description: 'Crisp wings with a mango habanero glaze.',
  servings: 4,
  ingredients: [{ amount: 2, unit: 'lb', name: 'chicken wings' }],
  steps: [{ text: 'Roast until crisp.' }],
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function imageSupport(): RecipeImageRecoverySupport {
  return {
    vaultSessionId: 'vault-session-la1',
    asset: {
      exists: async () => false,
      read: async () => PNG_BYTES,
      write: async () => {},
      delete: async () => {},
    },
    computeContentHash: async () => 'a'.repeat(64),
    saveImage: async () => ({
      imagePath: 'Assets/Crispy Mango Habanero Wings.png',
      provider: 'openrouter-image',
      model: 'google/gemini-2.5-flash-image',
      generatedAt: '2026-12-11T12:00:00.000Z',
      registration: 'registered' as const,
    }),
  } as unknown as RecipeImageRecoverySupport;
}

function network() {
  const generateBodies: Record<string, unknown>[] = [];
  let imageGenerations = 0;
  let shisoTurns = 0;
  const adapter = {
    get generateBodies() { return generateBodies; },
    post: async (path: string, body?: unknown) => {
      if (path === '/api/recipes/generate') {
        return {
          status: 200,
          ok: true,
          data: { draft: WINGS_DRAFT, provenance: { generated: true, providerId: 'openrouter', model: 'selected-model' } },
        };
      }
      if (path === '/api/recipes/image/quote') {
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
            model: 'google/gemini-2.5-flash-image',
            credentialSource: 'session_only',
            costClass: 'zero',
            costLabel: 'Verified zero price',
            requiresConfirmation: false,
          },
        };
      }
      if (path === '/api/recipes/image/generate') {
        imageGenerations += 1;
        generateBodies.push((body ?? {}) as Record<string, unknown>);
        if (imageGenerations === 1) {
          return {
            status: 503,
            ok: false,
            data: {
              code: 'IMAGE_PROVIDER_QUOTA',
              error: 'The image provider account has insufficient credits or quota.',
            },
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
            vaultSessionId: 'vault-session-la1',
            expiresAt: Date.now() + 60_000,
          },
        };
      }
      if (path === '/api/shiso/turn') {
        shisoTurns += 1;
        if (shisoTurns === 1) {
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
            text: 'The image preview is ready for Crispy Mango Habanero Wings.',
            proposals: [],
            model_invocations_used: 2,
            tool_calls_used: 1,
          },
        };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: undefined }),
    getBytes: async () => ({ status: 200, ok: true, bytes: PNG_BYTES, contentType: 'image/png' }),
    request: async () => ({ status: 404, ok: false, data: undefined }),
  } as unknown as NetworkAdapter & { generateBodies: Record<string, unknown>[] };
  return adapter;
}

function Host({
  net,
  support,
  onSave,
}: {
  readonly net: NetworkAdapter;
  readonly support: RecipeImageRecoverySupport;
  readonly onSave: (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) => Promise<ObsidianRecipe>;
}) {
  const shiso = useShiso();
  return (
    <>
      <button onClick={() => shiso.open('recipe')}>open salad</button>
      {shiso.isOpen && (
        <ShisoModal
          isOpen={shiso.isOpen}
          onClose={shiso.close}
          network={net}
          recipe={SALAD}
          getImageRecipe={() => SALAD}
          getImageRecipeById={(id) => (id === WINGS.id ? WINGS : id === SALAD.id ? SALAD : undefined)}
          imageRecovery={support}
          onRecipeImageSaved={() => {}}
          onSaveCreatedDraft={onSave}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
        />
      )}
    </>
  );
}

describe('ACI-LA1 — exact recipe/image target continuity', () => {
  it('keeps the newly saved wings as the image target after entering from the salad, then retries the same target', async () => {
    const createObjectURL = vi.fn(() => 'blob:la1-preview');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const net = network();
    const support = imageSupport();
    const onSave = vi.fn(async () => WINGS);
    render(<ShisoEntryProvider><Host net={net} support={support} onSave={onSave} /></ShisoEntryProvider>);
    fireEvent.click(screen.getByText('open salad'));
    expect(await screen.findByText(/Context: 15-Minute Strawberry Spinach Salad/)).toBeTruthy();

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Create me a recipe for Crispy Mango Habanero Wings, with image.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByDisplayValue('Crispy Mango Habanero Wings')).toBeTruthy();

    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // The surface must now identify the saved wings, not the ambient salad.
    expect(await screen.findByText(/Context: Crispy Mango Habanero Wings/)).toBeTruthy();
    expect(screen.queryByText(/Context: 15-Minute Strawberry Spinach Salad/)).toBeNull();

    // The automatic image workflow for the saved recipe fails with the
    // provider-quota classification; retrying must use the SAME wings target.
    await screen.findByText(/insufficient credits or quota/i);
    expect(net.generateBodies.length).toBeGreaterThanOrEqual(1);
    expect(net.generateBodies[0]?.['title']).toBe('Crispy Mango Habanero Wings');

    const retryComposer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(retryComposer, { target: { value: 'try again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('The image preview is ready for Crispy Mango Habanero Wings.');
    await screen.findByTestId('shiso-image-preview');
    expect(net.generateBodies.length).toBeGreaterThanOrEqual(2);
    expect(net.generateBodies.every((body) => body['title'] === 'Crispy Mango Habanero Wings')).toBe(true);
  });
});

describe('ACI-LA1 — natural image continuation vocabulary', () => {
  it('classifies retries separately from explicit generation and never treats questions as authorization', async () => {
    const { classifyImageGenerationIntent, classifyImageRetryRequest } = await import('../../src/core/shiso/imageGenerationAuthorization');
    const { classifySaveIntent } = await import('../../src/core/shiso/saveAuthorization');
    expect(classifyImageGenerationIntent('generate image').authorized).toBe(true);
    expect(classifyImageRetryRequest('try again')).toBe(true);
    expect(classifyImageRetryRequest('finish the image')).toBe(true);
    expect(classifyImageRetryRequest('continue the image')).toBe(true);
    expect(classifyImageRetryRequest('how do I try again?')).toBe(false);
    expect(classifyImageGenerationIntent('try again').authorized).toBe(false);
    expect(classifySaveIntent('save it').authorized).toBe(true);
  });
});
