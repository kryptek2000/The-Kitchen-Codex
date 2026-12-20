// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useMemo, useState } from 'react';

import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal } from '../../src/components/ShisoModal';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { RecipeImageRecoverySupport } from '../../src/application/recipeImageRecovery';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import type { GeneratedRecipeDraft, GeneratedRecipeProvenance } from '../../src/schema/generatedRecipe';
import { generatedDraftToObsidianRecipe } from '../../src/application/createForMe';
import type { ObsidianRecipe } from '../../src/types';
import type { ShisoVaultCapability } from '../../src/application/shisoVaultCapabilities';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const MANGO: GeneratedRecipeDraft = {
  title: 'Mango Habanero Wings',
  description: 'Sweet-heat wings.',
  servings: 4,
  ingredients: [
    { amount: 2, unit: 'lb', name: 'chicken wings' },
    { amount: 1, name: 'mango', preparation: 'diced' },
    { amount: 1, name: 'habanero', preparation: 'minced' },
  ],
  steps: [{ text: 'Toss the wings with the mango-habanero glaze.' }, { text: 'Roast until cooked through.' }],
  cuisine: 'American',
};

const MISSING_RECIPE = {
  id: 'Crispy Lemon-Paprika Chickpea Toasts.md',
  fileName: 'Crispy Lemon-Paprika Chickpea Toasts.md',
  filePath: 'Crispy Lemon-Paprika Chickpea Toasts.md',
  title: 'Crispy Lemon-Paprika Chickpea Toasts',
  rawMarkdown: '---\ntitle: Crispy Lemon-Paprika Chickpea Toasts\n---\n# Crispy Lemon-Paprika Chickpea Toasts',
  ingredients: [{ name: 'chickpeas', original: '1 can chickpeas' }],
  instructions: [{ stepNumber: 1, text: 'Roast the chickpeas.' }],
  tags: [],
  callouts: [],
  wikilinks: [],
  dataviewFields: {},
} as unknown as ObsidianRecipe;

const SECOND_MISSING_RECIPE = {
  ...MISSING_RECIPE,
  id: 'Second Missing.md',
  fileName: 'Second Missing.md',
  filePath: 'Second Missing.md',
  title: 'Second Missing',
  rawMarkdown: '---\ntitle: Second Missing\n---\n# Second Missing',
} as unknown as ObsidianRecipe;

function memorySettings(): SettingsAdapter {
  const values = new Map<string, unknown>();
  return {
    get: async (key) => values.get(key) as never,
    set: async (key, value) => { values.set(key, value); },
    remove: async (key) => { values.delete(key); },
  };
}

function support(): RecipeImageRecoverySupport {
  return {
    vaultSessionId: 'vault-session-stabilization',
    asset: { exists: async () => false, read: async () => new Uint8Array(), write: async () => {}, delete: async () => {} },
    computeContentHash: async () => 'a'.repeat(64),
    saveImage: async () => ({
      imagePath: 'Assets/Mango Habanero Wings.png',
      provider: 'openrouter-image',
      model: 'google/gemini-2.5-flash-image',
      generatedAt: '2026-11-29T12:00:00.000Z',
      registration: 'registered' as const,
    }),
  };
}

interface Counters { recipeCalls: number; imageQuotes: number; imageGenerates: number; turns: number }

const CREATION_PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));

function creationNetwork(counters: Counters): NetworkAdapter {
  return {
    post: async (path: string, body?: unknown) => {
      if (path === '/api/recipes/generate') {
        counters.recipeCalls += 1;
        return { status: 200, ok: true, data: { draft: MANGO, provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' } } };
      }
      if (path === '/api/shiso/turn') {
        counters.turns += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'The requested image for Mango Habanero Wings is awaiting your explicit provider confirmation in the working recipe panel.',
            proposals: [],
            model_invocations_used: 1,
            tool_calls_used: 0,
          },
        };
      }
      if (path === '/api/recipes/image/quote') {
        counters.imageQuotes += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
            model: 'google/gemini-2.5-flash-image',
            credentialSource: 'session_only',
            costClass: 'paid',
            costLabel: 'Estimated provider charge',
            requiresConfirmation: true,
            confirmationToken: 'confirmation-token',
            confirmationExpiresAt: Date.now() + 60_000,
          },
        };
      }
      if (path === '/api/recipes/image/generate') {
        counters.imageGenerates += 1;
        const record = (body ?? {}) as Record<string, unknown>;
        return {
          status: 200,
          ok: true,
          data: {
            token: 'preview-token',
            contentType: 'image/png',
            provider: 'openrouter-image',
            model: 'google/gemini-2.5-flash-image',
            recipeContentHash: String(record['recipeContentHash'] ?? ''),
            vaultSessionId: 'vault-session-stabilization',
            expiresAt: Date.now() + 60_000,
          },
        };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    getBytes: async () => ({ status: 200, ok: true, bytes: CREATION_PNG, contentType: 'image/png' }),
    request: async () => ({ status: 404, ok: false, data: {} }),
  } as unknown as NetworkAdapter;
}

function CreationHost(props: {
  readonly network: NetworkAdapter;
  readonly settings: SettingsAdapter;
  readonly imageSupport: RecipeImageRecoverySupport;
  readonly onSave: (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) => Promise<ObsidianRecipe>;
  readonly mode?: 'create' | 'global';
}) {
  return <ShisoEntryProvider><CreationHostInner {...props} /></ShisoEntryProvider>;
}

function CreationHostInner({ network, settings, imageSupport, onSave, mode = 'create' }: {
  readonly network: NetworkAdapter;
  readonly settings: SettingsAdapter;
  readonly imageSupport: RecipeImageRecoverySupport;
  readonly onSave: (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) => Promise<ObsidianRecipe>;
  readonly mode?: 'create' | 'global';
}) {
  const shiso = useShiso();
  const [override, setOverride] = useState<string | null>(null);
  return (
    <>
      <button onClick={() => shiso.open(mode)}>{mode === 'create' ? 'open create' : 'open global'}</button>
      <button onClick={() => setOverride('global:other')}>switch away</button>
      <button onClick={() => setOverride(null)}>switch back</button>
      <ShisoModal
        isOpen={shiso.isOpen}
        onClose={shiso.close}
        network={network}
        recipe={null}
        activeConversationKeyOverride={override}
        settings={settings}
        imageRecovery={imageSupport}
        onSaveCreatedDraft={onSave}
        onSaveWorkingRecipe={async (input) => {
          const saved = await onSave(input.draft, input.provenance);
          const recipe = saved ?? generatedDraftToObsidianRecipe({ draft: input.draft, provenance: input.provenance });
          return {
            recipe,
            ...(input.stagedImage
              ? {
                  image: {
                    imagePath: `Assets/${input.draft.title}.png`,
                    provider: input.stagedImage.provider,
                    model: input.stagedImage.model,
                    generatedAt: '2026-11-29T12:00:00.000Z',
                    registration: 'registered' as const,
                  },
                }
              : {}),
          };
        }}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />
    </>
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendCreation(text: string) {
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
  fireEvent.change(screen.getByPlaceholderText('Ask Shiso…'), { target: { value: text } });
  fireEvent.click(screen.getByText('Send'));
}

describe('SHISO R2 stabilization — creation with a requested image', () => {
  it('opens the pre-save image quote, answers an image question without regenerating, and survives transcript re-entry without a stale quote', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const imageSupport = support();
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance, now: () => new Date('2026-11-29T12:00:00Z') }),
    );
    render(<CreationHost network={creationNetwork(counters)} settings={settings} imageSupport={imageSupport} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Generate a recipe for Mango Habanero Wings, with recipe image.');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(counters.recipeCalls).toBe(1);
    expect(counters.imageQuotes).toBe(1);
    expect(counters.imageGenerates).toBe(0);
    expect(screen.getByTestId('shiso-created-image-requested')).toBeTruthy();
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Mango Habanero Wings');
    await screen.findByTestId('shiso-image-confirm');
    expect(onSave).not.toHaveBeenCalled();

    await sendCreation('why didnt you create the image too like I requested?');
    await screen.findByText(/requested image for Mango Habanero Wings is awaiting your explicit provider confirmation/i);
    expect(counters.recipeCalls).toBe(1);
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Mango Habanero Wings');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('chicken wings');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).not.toContain('Crispy Lemon-Paprika Chickpea Toasts');

    // Switching transcripts drops the transient quote; returning restores the
    // same unsaved working draft with its image intent intact (no stale token).
    fireEvent.click(screen.getByText('switch away'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    fireEvent.click(screen.getByText('switch back'));
    await waitFor(() => expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Mango Habanero Wings'));
    expect(screen.queryByTestId('shiso-image-confirm')).toBeNull();
    expect(screen.getByTestId('shiso-created-image-requested')).toBeTruthy();

    // A fresh explicit image action quotes again for the restored working recipe.
    fireEvent.click(screen.getByTestId('shiso-recipe-generate-image'));
    await waitFor(() => expect(counters.imageQuotes).toBe(2));
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(counters.imageGenerates).toBe(1));
    await screen.findByTestId('shiso-image-preview');

    // Cancel is not approval: no save and no further provider call.
    fireEvent.click(screen.getByTestId('shiso-image-cancel'));
    await waitFor(() => expect(screen.queryByTestId('shiso-image-panel')).toBeNull());
    expect(counters.imageGenerates).toBe(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps an image request with the correct draft in unified global Chat and commits the staged recipe + image together on explicit Save', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance, now: () => new Date('2026-11-29T12:00:00Z') }),
    );
    render(<CreationHost mode="global" network={creationNetwork(counters)} settings={settings} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open global'));
    expect(screen.getByText('Chat with Shiso')).toBeTruthy();
    expect(screen.queryByText('Create with Shiso')).toBeNull();

    await sendCreation('Create Mango Habanero Wings with an image.');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(counters.recipeCalls).toBe(1);
    expect(counters.imageQuotes).toBe(1);
    expect(counters.imageGenerates).toBe(0);
    expect(screen.getByTestId('shiso-created-image-requested')).toBeTruthy();
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Mango Habanero Wings');
    await screen.findByTestId('shiso-image-confirm');

    await sendCreation('why didnt you create the image too like I requested?');
    await screen.findByText(/requested image for Mango Habanero Wings is awaiting your explicit provider confirmation/i);
    expect(counters.recipeCalls).toBe(1);
    expect(counters.turns).toBe(1);
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('chicken wings');
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await waitFor(() => expect(counters.imageGenerates).toBe(1));
    await screen.findByTestId('shiso-image-preview');
    expect(counters.imageGenerates).toBe(1);
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const status = await screen.findByTestId('shiso-created-save-status');
    expect(status.textContent).toMatch(/Recipe saved successfully to the Vault/);
    expect(status.textContent).toMatch(/Image saved to Assets\/Mango Habanero Wings\.png/);
  });

  it('declining the image confirmation before save performs no provider call and lets explicit Save save the recipe without an image', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={creationNetwork(counters)} settings={settings} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create Mango Habanero Wings with an image.');
    await screen.findByTestId('shiso-created-recipe-draft');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    await screen.findByTestId('shiso-image-confirm');
    expect(counters.imageQuotes).toBe(1);
    expect(counters.imageGenerates).toBe(0);

    fireEvent.click(screen.getByTestId('shiso-image-cancel'));
    await waitFor(() => expect(screen.queryByTestId('shiso-image-panel')).toBeNull());
    expect(counters.imageGenerates).toBe(0);
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const status = await screen.findByTestId('shiso-created-save-status');
    expect(status.textContent).toMatch(/Recipe saved successfully to the Vault/);
    expect(status.textContent).not.toMatch(/Image saved to/);
    expect(counters.imageGenerates).toBe(0);
  });
});

function followUpNetwork(counters: Counters, inventoryCount: number, recipes: ObsidianRecipe[]): NetworkAdapter {
  let turn = 0;
  return {
    post: async (path: string) => {
      if (path === '/api/shiso/turn') {
        counters.turns += 1;
        turn += 1;
        if (turn === 1) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'inventory_vault_images', args: { tool: 'inventory_vault_images', status: 'missing', limit: 20, offset: 0 }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        if (turn === 2) {
          return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: `${recipes[0]?.title ?? 'No recipe'} is the only confirmed missing-image recipe.`, proposals: [], model_invocations_used: 1, tool_calls_used: 0 } };
        }
        if (turn === 3) {
          return { status: 200, ok: true, data: { ok: true, kind: 'tool_request', tool: 'generate_recipe_image', args: { tool: 'generate_recipe_image' }, model_invocations_used: 1, tool_calls_used: 1 } };
        }
        return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: 'Review the image panel to confirm or cancel.', proposals: [], model_invocations_used: 1, tool_calls_used: 0 } };
      }
      if (path === '/api/shiso/turn') {
        counters.turns += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'The requested image for Mango Habanero Wings is awaiting your explicit provider confirmation in the working recipe panel.',
            proposals: [],
            model_invocations_used: 1,
            tool_calls_used: 0,
          },
        };
      }
      if (path === '/api/recipes/image/quote') {
        counters.imageQuotes += 1;
        return { status: 200, ok: true, data: { ok: true, provider: { id: 'openrouter-image', name: 'OpenRouter Image' }, model: 'google/gemini-2.5-flash-image', credentialSource: 'session_only', costClass: 'paid', costLabel: 'Estimated provider charge', requiresConfirmation: true, confirmationToken: 'confirmation-token', confirmationExpiresAt: Date.now() + 60_000 } };
      }
      return { status: 404, ok: false, data: {} };
    },
    get: async () => ({ status: 404, ok: false, data: {} }),
    request: async () => ({ status: 404, ok: false, data: {} }),
  } as unknown as NetworkAdapter;
}

function FollowUpHost(props: {
  readonly network: NetworkAdapter;
  readonly settings: SettingsAdapter;
  readonly vault: ShisoVaultCapability;
}) {
  return <ShisoEntryProvider><FollowUpInner {...props} /></ShisoEntryProvider>;
}

function FollowUpInner({ network, settings, vault }: { readonly network: NetworkAdapter; readonly settings: SettingsAdapter; readonly vault: ShisoVaultCapability }) {
  const shiso = useShiso();
  return (
    <>
      <button onClick={() => shiso.open('global')}>open global</button>
      <ShisoModal
        isOpen={shiso.isOpen}
        onClose={shiso.close}
        network={network}
        recipe={null}
        vaultCapabilities={vault}
        getImageRecipeById={(id) => {
          if (id === MISSING_RECIPE.id) return MISSING_RECIPE;
          if (id === SECOND_MISSING_RECIPE.id) return SECOND_MISSING_RECIPE;
          return null;
        }}
        settings={settings}
        imageRecovery={support()}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />
    </>
  );
}

function vaultWith(entries: Array<{ recipe_id: string; title: string; status: 'missing' | 'valid' }>): ShisoVaultCapability {
  return {
    getStatus: () => ({ vault_id: 'vault-test', source: 'personal', recipe_count: 3, note_count: 0, connected: true }),
    searchRecipes: () => ({ query: '', field: 'all', results: [], total_matches: 0, truncated: false }),
    getRecipe: () => null,
    selectRecipe: () => null,
    getSelectedRecipe: () => null,
    inventoryImages: async () => ({
      entries,
      counts: { missing: entries.filter((e) => e.status === 'missing').length, broken: 0, valid: entries.filter((e) => e.status === 'valid').length, external: 0, unknown: 0 },
      total_recipes: 3,
      total_matches: entries.length,
      offset: 0,
      limit: 20,
      has_more: false,
      truncated: false,
    }),
  } as unknown as ShisoVaultCapability;
}

async function sendGlobal(text: string) {
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
  fireEvent.change(screen.getByPlaceholderText('Ask Shiso…'), { target: { value: text } });
  fireEvent.click(screen.getByText('Send'));
}

describe('SHISO R2 stabilization — natural image follow-up', () => {
  it('binds "generate one for it" to the single authoritative inventory target', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const network = followUpNetwork(counters, 1, [MISSING_RECIPE]);
    const vault = vaultWith([{ recipe_id: MISSING_RECIPE.id, title: MISSING_RECIPE.title, status: 'missing' }]);
    render(<FollowUpHost network={network} settings={settings} vault={vault} />);
    fireEvent.click(screen.getByText('open global'));
    await sendGlobal('Which recipes have no images?');
    await screen.findByText(/only confirmed missing-image recipe/i);
    await sendGlobal('generate one for it');
    await screen.findByTestId('shiso-image-confirm');
    expect(counters.imageQuotes).toBe(1);
    expect(counters.imageGenerates).toBe(0);
    expect(screen.getByTestId('shiso-image-panel').textContent).toContain(MISSING_RECIPE.title);
  });

  it('asks for a specific recipe when the inventory has multiple candidates', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const network = followUpNetwork(counters, 2, [MISSING_RECIPE]);
    const vault = vaultWith([
      { recipe_id: MISSING_RECIPE.id, title: MISSING_RECIPE.title, status: 'missing' },
      { recipe_id: 'Second Missing.md', title: 'Second Missing', status: 'missing' },
    ]);
    render(<FollowUpHost network={network} settings={settings} vault={vault} />);
    fireEvent.click(screen.getByText('open global'));
    await sendGlobal('Which recipes have no images?');
    await screen.findByText(/only confirmed missing-image recipe/i);
    const turnsBefore = counters.turns;
    await sendGlobal('generate one for it');
    await screen.findByText(/more than one recipe is a possible target/i);
    expect(counters.imageQuotes).toBe(0);
    expect(counters.imageGenerates).toBe(0);
    expect(counters.turns).toBe(turnsBefore);
  });
});

describe('SHISO flagship reliability — creation task identity', () => {
  const FRIED = {
    title: 'Southern Cornmeal-Fried Catfish',
    description: 'Crisp catfish fillets.',
    servings: 4,
    ingredients: [{ amount: 4, name: 'catfish fillets' }, { amount: 1, unit: 'cup', name: 'cornmeal' }],
    steps: [{ text: 'Dredge the catfish in cornmeal.' }, { text: 'Fry until crisp.' }],
    cuisine: 'Southern',
  };

  function identityNetwork(counters: Counters): NetworkAdapter {
    return {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          counters.recipeCalls += 1;
          const draft = counters.recipeCalls === 1
            ? { ...MANGO, title: 'Lemon-Paprika Chickpeas with Spinach and Yogurt' }
            : FRIED;
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' } } };
        }
        return { status: 404, ok: false, data: {} };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
  }

  it('rejects an unrelated provider dish, retries safely, and answers resume/image questions without mutation', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={identityNetwork(counters)} settings={settings} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Fried Catfish, with image.');
    await screen.findAllByText(/instead of the requested "Fried Catfish"/i);
    expect(counters.recipeCalls).toBe(1);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();

    await sendCreation('try again');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(counters.recipeCalls).toBe(2);
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Southern Cornmeal-Fried Catfish');
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Fried Catfish');

    await sendCreation('resume');
    await screen.findByText(/resumed the existing Fried Catfish task without changing it/i);
    expect(counters.recipeCalls).toBe(2);

    await sendCreation('image???');
    await screen.findByText(/kept that request with this .*Catfish working recipe/i);
    expect(counters.recipeCalls).toBe(2);
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Southern Cornmeal-Fried Catfish');
    expect(screen.getByTestId('shiso-created-image-requested')).toBeTruthy();
  });
});

function ImageMutationHost({ network, settings }: { readonly network: NetworkAdapter; readonly settings: SettingsAdapter }) {
  const [open, setOpen] = useState(false);
  const [hasImage, setHasImage] = useState(false);
  const [revision, setRevision] = useState(0);
  const activeRecipe = useMemo<ObsidianRecipe>(() => ({
    ...MISSING_RECIPE,
    image: hasImage ? 'Assets/Crispy Lemon-Paprika Chickpea Toasts.png' : undefined,
  }), [hasImage]);
  const imageSupport = useMemo(() => ({ ...support(), vaultSessionId: 'vault-session-stabilization' }), []);
  const vault = useMemo(
    () => vaultWith([{ recipe_id: MISSING_RECIPE.id, title: MISSING_RECIPE.title, status: hasImage ? 'valid' : 'missing' }]),
    [hasImage],
  );
  return (
    <ShisoEntryProvider>
      <button onClick={() => setOpen(true)}>open global</button>
      <button onClick={() => { setHasImage(true); setRevision((value) => value + 1); }}>external image save</button>
      <ShisoModal
        isOpen={open}
        onClose={() => setOpen(false)}
        network={network}
        recipe={null}
        vaultCapabilities={vault}
        getImageRecipeById={(id) => (id === MISSING_RECIPE.id ? activeRecipe : null)}
        imageMutationRevision={revision}
        getImageMutationRevision={() => revision}
        settings={settings}
        imageRecovery={imageSupport}
        nutritionSession={null}
        nutritionRows={[]}
        nutritionReviewRows={[]}
        nutritionSummary={null}
        nutritionUnsaved={false}
      />
    </ShisoEntryProvider>
  );
}

describe('SHISO Flagship F1-A — Vault-scoped image inventory evidence', () => {
  function vaultHost(supportOverride: RecipeImageRecoverySupport): ShisoVaultCapability {
    return vaultWith([{ recipe_id: MISSING_RECIPE.id, title: MISSING_RECIPE.title, status: 'missing' }]);
  }

  function CrossVaultHost({ network, settings }: { readonly network: NetworkAdapter; readonly settings: SettingsAdapter }) {
    return <ShisoEntryProvider><CrossVaultInner network={network} settings={settings} /></ShisoEntryProvider>;
  }
  function CrossVaultInner({ network, settings }: { readonly network: NetworkAdapter; readonly settings: SettingsAdapter }) {
    const shiso = useShiso();
    const [session, setSession] = useState('vault-a-session');
    const activeSupport = useMemo(() => ({ ...support(), vaultSessionId: session }), [session]);
    const vault = useMemo(() => vaultHost(activeSupport), [activeSupport]);
    return (
      <>
        <button onClick={() => shiso.open('global')}>open global</button>
        <button onClick={() => setSession('vault-b-session')}>switch vault</button>
        <ShisoModal
          isOpen={shiso.isOpen}
          onClose={shiso.close}
          network={network}
          recipe={null}
          vaultCapabilities={vault}
          getImageRecipeById={(id) => (id === MISSING_RECIPE.id ? MISSING_RECIPE : null)}
          settings={settings}
          imageRecovery={activeSupport}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
        />
      </>
    );
  }

  it('does not consume Vault A inventory after switching to Vault B', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const network = followUpNetwork(counters, 1, [MISSING_RECIPE]);
    render(<CrossVaultHost network={network} settings={settings} />);
    fireEvent.click(screen.getByText('open global'));
    await sendGlobal('Which recipes have no images?');
    await screen.findByText(/only confirmed missing-image recipe/i);

    fireEvent.click(screen.getByText('switch vault'));
    await sleep(100);
    const quotesBefore = counters.imageQuotes;
    await sendGlobal('generate one for it');
    await screen.findByText(/active Vault changed/i);
    expect(counters.imageQuotes).toBe(quotesBefore);
    expect(counters.imageGenerates).toBe(0);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  });
});

describe('SHISO F2-A — cross-surface image mutation invalidation', () => {
  it('does not authorize generation after another surface changes the image state', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const settings = memorySettings();
    const network = followUpNetwork(counters, 1, [MISSING_RECIPE]);
    render(<ImageMutationHost network={network} settings={settings} />);
    fireEvent.click(screen.getByText('open global'));
    await sendGlobal('Which recipes have no images?');
    await screen.findByText(/only confirmed missing-image recipe/i);

    fireEvent.click(screen.getByText('external image save'));
    await sleep(100);
    const quotesBefore = counters.imageQuotes;
    const turnsBefore = counters.turns;
    await sendGlobal('generate one for it');
    await screen.findByText(/image state changed/i);
    expect(counters.imageQuotes).toBe(quotesBefore);
    expect(counters.imageGenerates).toBe(0);
    expect(counters.turns).toBe(turnsBefore);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  });
});

describe('SHISO F1-B — culinary variation review', () => {
  it('accepts a structurally plausible variation with an explicit review warning', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const variation = {
      title: 'Roasted Red Pepper Soup',
      description: 'Silky roasted pepper soup.',
      servings: 4,
      ingredients: [{ amount: 3, name: 'red peppers' }, { amount: 2, unit: 'cup', name: 'stock' }],
      steps: [{ text: 'Roast the peppers, then simmer and blend.' }],
      cuisine: 'Italian',
    };
    const network = {
      post: async (path: string) => path === '/api/recipes/generate'
        ? { status: 200, ok: true, data: { draft: variation, provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' } } }
        : { status: 404, ok: false, data: {} },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
    const settings = memorySettings();
    render(<CreationHost network={network} settings={settings} imageSupport={support()} onSave={vi.fn()} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Tomato Soup.');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Roasted Red Pepper Soup');
    expect(screen.getByText(/culinary variation rather than a literal title match/i)).toBeTruthy();
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Tomato Soup');
    expect(counters.imageGenerates).toBe(0);
  });
});

describe('SHISO F2-B — explicit ingredient enforcement', () => {
  const TOMATO_MISSING = {
    title: 'Tomato Soup',
    description: 'Simple tomato soup.',
    servings: 4,
    ingredients: [{ amount: 2, unit: 'cup', name: 'tomatoes' }],
    steps: [{ text: 'Simmer the tomatoes and blend.' }],
    cuisine: 'Italian',
  };
  const TOMATO_ONIONS = {
    ...TOMATO_MISSING,
    description: 'Tomato soup with onions.',
    ingredients: [
      { amount: 2, unit: 'cup', name: 'tomatoes' },
      { amount: 1, name: 'onions', preparation: 'diced' },
    ],
  };

  function requirementNetwork(counters: Counters, drafts: readonly unknown[]): NetworkAdapter {
    let call = 0;
    return {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          counters.recipeCalls += 1;
          const draft = drafts[Math.min(call, drafts.length - 1)];
          call += 1;
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' } } };
        }
        if (path === '/api/shiso/turn') {
        counters.turns += 1;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'The requested image for Mango Habanero Wings is awaiting your explicit provider confirmation in the working recipe panel.',
            proposals: [],
            model_invocations_used: 1,
            tool_calls_used: 0,
          },
        };
      }
      if (path === '/api/recipes/image/quote') {
          counters.imageQuotes += 1;
          return { status: 200, ok: true, data: { ok: true, provider: { id: 'openrouter-image', name: 'OpenRouter Image' }, model: 'fixture-model', credentialSource: 'session_only', costClass: 'paid', costLabel: 'Estimated provider charge', requiresConfirmation: true, confirmationToken: 'confirmation-token', confirmationExpiresAt: Date.now() + 60_000 } };
        }
        if (path === '/api/recipes/image/generate') {
          counters.imageGenerates += 1;
          return { status: 500, ok: false, data: {} };
        }
        return { status: 404, ok: false, data: {} };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
  }

  it('rejects a missing explicitly requested ingredient and allows an explicit replacement', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={requirementNetwork(counters, [TOMATO_MISSING, TOMATO_ONIONS])} settings={memorySettings()} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Tomato Soup with mushrooms.');
    await screen.findAllByText(/explicitly required ingredient.*mushrooms/i);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(counters.recipeCalls).toBe(1);
    expect(onSave).not.toHaveBeenCalled();

    await sendCreation('Replace the mushrooms with onions.');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Tomato Soup');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('onions');
    expect(counters.recipeCalls).toBe(2);
    expect(screen.queryByText(/culinary variation rather than a literal title match/i)).toBeNull();
  });

  it('blocks Save when the editable draft removes a mandatory ingredient', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={requirementNetwork(counters, [TOMATO_ONIONS])} settings={memorySettings()} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Tomato Soup with onions.');
    await screen.findByTestId('shiso-created-recipe-draft');
    fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
    const ingredients = await screen.findByLabelText(/Ingredients · one per line/) as HTMLTextAreaElement;
    fireEvent.change(ingredients, { target: { value: '2 cups tomatoes' } });
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await screen.findAllByText(/explicitly required ingredient.*onions/i);
    expect(onSave).not.toHaveBeenCalled();
    expect(counters.imageGenerates).toBe(0);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  });

  it('does not generate an image for a rejected explicit-requirement draft', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    render(<CreationHost network={requirementNetwork(counters, [TOMATO_MISSING])} settings={memorySettings()} imageSupport={support()} onSave={vi.fn()} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Tomato Soup with mushrooms, with image.');
    await screen.findAllByText(/explicitly required ingredient.*mushrooms/i);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(counters.imageGenerates).toBe(0);
    expect(counters.imageQuotes).toBe(0);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
  });


  it('retains the prior valid draft when a later explicit-requirement refinement fails', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const withMushrooms = {
      ...TOMATO_MISSING,
      ingredients: [{ amount: 2, unit: 'cup', name: 'tomatoes' }, { amount: 1, unit: 'cup', name: 'mushrooms' }],
    };
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={requirementNetwork(counters, [withMushrooms, TOMATO_MISSING])} settings={memorySettings()} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Tomato Soup with mushrooms.');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('mushrooms');

    await sendCreation('Add onions.');
    await screen.findAllByText(/explicitly required ingredient.*onions/i);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('mushrooms');
    expect(onSave).not.toHaveBeenCalled();
    expect(counters.imageGenerates).toBe(0);
  });

});


describe('SHISO live owner acceptance correction — image status', () => {
  it('keeps the current save status from contradicting a completed image save', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={creationNetwork(counters)} settings={memorySettings()} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Mango Habanero Wings, with image.');
    await screen.findByTestId('shiso-created-recipe-draft');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    await screen.findByTestId('shiso-image-confirm');
    fireEvent.click(screen.getByTestId('shiso-image-confirm'));
    await screen.findByTestId('shiso-image-preview');
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    const currentStatus = await screen.findByTestId('shiso-created-save-status');
    expect(currentStatus.textContent).toMatch(/Recipe saved successfully to the Vault/);
    expect(currentStatus.textContent).toMatch(/Image saved to Assets\/Mango Habanero Wings\.png/);
    expect(currentStatus.textContent).not.toMatch(/awaiting/i);
    expect(screen.getByText(/^Saved$/i)).toBeTruthy();
  });
});

describe('SHISO live owner acceptance correction', () => {
  const CHICKEN = {
    title: 'Homestyle Chicken and Drop Dumplings',
    description: 'Comforting chicken and dumplings.',
    servings: 4,
    ingredients: [
      { amount: 2, unit: 'lb', name: 'chicken thighs' },
      { amount: 1, unit: 'cup', name: 'flour' },
    ],
    steps: [{ text: 'Simmer the chicken.' }, { text: 'Drop the dumplings and cook.' }],
    cuisine: 'American',
  };
  const CHICKPEAS = {
    title: 'Lemon-Garlic Chickpeas with Spinach and Feta',
    description: 'Bright chickpea skillet.',
    servings: 4,
    ingredients: [
      { amount: 2, unit: 'can', name: 'chickpeas' },
      { amount: 4, unit: 'cup', name: 'spinach' },
      { amount: 1, unit: 'cup', name: 'feta' },
    ],
    steps: [{ text: 'Saute the chickpeas and spinach.' }],
    cuisine: 'Mediterranean',
  };

  function ownerSequenceNetwork(counters: Counters): NetworkAdapter {
    let call = 0;
    return {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          counters.recipeCalls += 1;
          const draft = call === 0 ? CHICKEN : CHICKPEAS;
          call += 1;
          return { status: 200, ok: true, data: { draft, provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' } } };
        }
        return { status: 404, ok: false, data: {} };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
  }

  it('keeps the owner task identity when image metadata is present in the request', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    render(<CreationHost network={ownerSequenceNetwork(counters)} settings={memorySettings()} imageSupport={support()} onSave={vi.fn()} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe with image: Chicken and dumplings');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Homestyle Chicken and Drop Dumplings');
    expect(screen.getByTestId('shiso-created-task').textContent).toContain('Chicken and dumplings');
    expect(counters.recipeCalls).toBe(1);
  });

  it('answers thanks naturally after save, does not generate, and still allows an explicit new recipe', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<CreationHost network={ownerSequenceNetwork(counters)} settings={memorySettings()} imageSupport={support()} onSave={onSave} />);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Chicken and dumplings.');
    await screen.findByTestId('shiso-created-recipe-draft');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull());
    expect(screen.getByTestId('shiso-created-save-status').textContent).toMatch(/saved successfully/i);
    expect(onSave).toHaveBeenCalledTimes(1);

    const callsAfterSave = counters.recipeCalls;
    await sendCreation('thank you');
    await screen.findByText(/You're welcome\. Homestyle Chicken and Drop Dumplings is saved/i);
    expect(counters.recipeCalls).toBe(callsAfterSave);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();

    await sendCreation('How many servings does it serve?');
    await screen.findByText(/saved Homestyle Chicken and Drop Dumplings recipe serves 4/i);
    expect(counters.recipeCalls).toBe(callsAfterSave);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();

    await sendCreation('Can I use chicken thighs?');
    await screen.findByText(/advice.*not changed the saved Homestyle Chicken and Drop Dumplings recipe/i);
    expect(counters.recipeCalls).toBe(callsAfterSave);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();

    await sendCreation('Create a recipe for Lemon-Garlic Chickpeas.');
    await screen.findByTestId('shiso-created-recipe-draft');
    expect(screen.getByTestId('shiso-created-recipe-draft').textContent).toContain('Lemon-Garlic Chickpeas with Spinach and Feta');
    expect(counters.recipeCalls).toBe(callsAfterSave + 1);
  });
});

describe('SHISO live owner acceptance correction — mode transition', () => {
  function ModeSwitchHost({ network, settings, onSave }: {
    readonly network: NetworkAdapter;
    readonly settings: SettingsAdapter;
    readonly onSave: (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) => Promise<ObsidianRecipe>;
  }) {
    const shiso = useShiso();
    return (
      <>
        <button onClick={() => shiso.open('create')}>open create</button>
        <button onClick={() => shiso.open('global')}>open chat</button>
        <ShisoModal
          isOpen={shiso.isOpen}
          onClose={shiso.close}
          network={network}
          recipe={null}
          settings={settings}
          onSaveCreatedDraft={onSave}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
        />
      </>
    );
  }

  it('preserves a saved task and lets Chat mode answer conversationally', async () => {
    const counters: Counters = { recipeCalls: 0, imageQuotes: 0, imageGenerates: 0, turns: 0 };
    const network = {
      post: async (path: string) => {
        if (path === '/api/recipes/generate') {
          counters.recipeCalls += 1;
          return { status: 200, ok: true, data: { draft: MANGO, provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' } } };
        }
        if (path === '/api/shiso/turn') {
          counters.turns += 1;
          return { status: 200, ok: true, data: { ok: true, kind: 'reply', text: "You're welcome. Your recipe is saved.", proposals: [], model_invocations_used: 1, tool_calls_used: 0 } };
        }
        return { status: 404, ok: false, data: {} };
      },
      get: async () => ({ status: 404, ok: false, data: {} }),
      request: async () => ({ status: 404, ok: false, data: {} }),
    } as unknown as NetworkAdapter;
    const onSave = vi.fn(async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance) =>
      generatedDraftToObsidianRecipe({ draft, provenance }),
    );
    render(<ShisoEntryProvider><ModeSwitchHost network={network} settings={memorySettings()} onSave={onSave} /></ShisoEntryProvider>);
    fireEvent.click(screen.getByText('open create'));
    await sendCreation('Create a recipe for Mango Habanero Wings.');
    await screen.findByTestId('shiso-created-recipe-draft');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(screen.getByTestId('shiso-created-save-status').textContent).toMatch(/saved successfully/i));
    const callsAfterSave = counters.recipeCalls;

    fireEvent.click(screen.getByText('open chat'));
    await sendGlobal('thanks');
    await screen.findByText(/You're welcome\. Your recipe is saved/i);
    expect(counters.recipeCalls).toBe(callsAfterSave);
    expect(counters.turns).toBe(1);
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
  });
});
