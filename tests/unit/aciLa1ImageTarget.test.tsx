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

const CONTINUATION_MESSAGES = new Set([
  'Try again.',
  'Give it another go.',
  'Could you run the image again?',
  "Let's give those wings another shot.",
]);

const WINGS_ALT = {
  ...WINGS,
  id: 'wings-alt.md',
  fileName: 'Crispy Mango Habanero Wings (alt).md',
  filePath: 'Crispy Mango Habanero Wings (alt).md',
  ingredients: [{ original: '2 lb chicken wings, split', name: 'chicken wings, split' }],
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
    computeContentHash: async (recipe) => recipe.id === WINGS.id ? 'b'.repeat(64) : 'c'.repeat(64),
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
        const record = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {};
        const userMessage = typeof record['user_message'] === 'string' ? record['user_message'] : '';
        const hasObservation = record['observation'] !== undefined;
        if (!hasObservation && CONTINUATION_MESSAGES.has(userMessage)) {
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
            text: CONTINUATION_MESSAGES.has(userMessage)
              ? 'The image preview is ready for Crispy Mango Habanero Wings.'
              : `Reply: ${userMessage}`,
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
  onImageSaved,
}: {
  readonly net: NetworkAdapter;
  readonly support: RecipeImageRecoverySupport;
  readonly onSave: (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) => Promise<ObsidianRecipe>;
  readonly onImageSaved: (recipeId: string) => void;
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
          getImageRecipeById={(id) => (id === WINGS.id ? WINGS : id === WINGS_ALT.id ? WINGS_ALT : id === SALAD.id ? SALAD : undefined)}
          imageRecovery={support}
          onRecipeImageSaved={(recipeId) => onImageSaved(recipeId)}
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
    const onImageSaved = vi.fn();
    render(<ShisoEntryProvider><Host net={net} support={support} onSave={onSave} onImageSaved={onImageSaved} /></ShisoEntryProvider>);
    fireEvent.click(screen.getByText('open salad'));
    expect(await screen.findByText(/Context: 15-Minute Strawberry Spinach Salad/)).toBeTruthy();

    const composer = await screen.findByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: 'Create me a recipe for Crispy Mango Habanero Wings, with image.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Crispy Mango Habanero Wings');

    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // The surface must now identify the saved wings, not the ambient salad.
    expect(await screen.findByText(/Context: Crispy Mango Habanero Wings/)).toBeTruthy();
    expect(screen.queryByText(/Context: 15-Minute Strawberry Spinach Salad/)).toBeNull();

    // The automatic image workflow for the saved recipe fails with the
    // provider-quota classification; retrying must use the SAME wings target.
    await screen.findAllByText(/insufficient credits or quota/i);
    expect(net.generateBodies.length).toBeGreaterThanOrEqual(1);
    expect(net.generateBodies[0]?.['title']).toBe('Crispy Mango Habanero Wings');

    for (const continuation of CONTINUATION_MESSAGES) {
      const before = net.generateBodies.length;
      const retryComposer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
      fireEvent.change(retryComposer, { target: { value: continuation } });
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(net.generateBodies.length).toBe(before + 1));
      const body = net.generateBodies.at(-1)!;
      expect(body['title']).toBe('Crispy Mango Habanero Wings');
      // The same-title alternate is never selected: the canonical saved wings
      // identity owns this content hash.
      expect(body['recipeContentHash']).toBe('b'.repeat(64));
      await screen.findByTestId('shiso-image-preview');
    }
    expect(net.generateBodies.every((body) => body['title'] === 'Crispy Mango Habanero Wings')).toBe(true);

    // An unrelated conversational turn produces no image tool request in the
    // deterministic model fixture, so the application must not generate.
    const beforeUnrelated = net.generateBodies.length;
    const unrelatedComposer = screen.getByPlaceholderText('Ask Shiso…') as HTMLTextAreaElement;
    fireEvent.change(unrelatedComposer, { target: { value: 'What should I serve with these wings?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Reply: What should I serve with these wings?');
    expect(net.generateBodies.length).toBe(beforeUnrelated);
  });
});

describe('ACI-LA1-F1 — model-led image continuation boundary', () => {
  it('does not expose a production retry phrase classifier', async () => {
    const module = await import('../../src/core/shiso/imageGenerationAuthorization');
    expect('classifyImageRetryRequest' in module).toBe(false);
  });
});
