// @vitest-environment jsdom
/**
 * KCI-01 — recipe discovery, delegated selection, direct URL import, Culinary
 * Studio presentation and explicit canonical save/readback through the real
 * ShisoModal/application tool loop with a scripted NetworkAdapter.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal, explicitServingCount } from '../../src/components/ShisoModal';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { saveRecipeWithVaultAdapter } from '../../src/application/vaultRecipe';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type { ShisoWorkingRecipeSaveRequest, ShisoWorkingRecipeSaveResult } from '../../src/application/shisoWorkingRecipe';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});
afterEach(() => cleanup());

const SOURCE_URL = 'https://www.example-kitchen.test/recipes/authentic-lasagna';
const IMAGE_URL = 'https://cdn.example-kitchen.test/lasagna.jpg';
const CANDIDATE_ID = 'recipe-candidate-0123456789abcdef01234567';

function extractedRecipe(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Authentic Italian Lasagna',
    description: 'Layered lasagna from the published source.',
    cuisine: 'Italian',
    category: 'Main Course',
    difficulty: 'Medium',
    prepTime: '25 mins',
    cookTime: '50 mins',
    totalTime: '1 hr 15 mins',
    yieldLabel: '3 to 6 servings',
    rating: 4.5,
    ratingSource: 'imported',
    source: 'Example Kitchen',
    sourceUrl: SOURCE_URL,
    author: 'Chef Example',
    image: IMAGE_URL,
    tags: ['italian', 'lasagna'],
    ingredients: [
      { original: '250 g all-purpose flour', amount: 250, unit: 'g', name: 'all-purpose flour' },
      { original: '1 1/2 cups (360 ml) whole milk', amount: 1.5, unit: 'cups', name: 'whole milk' },
    ],
    instructions: [
      { stepNumber: 1, text: 'Whisk the flour and milk into a smooth batter.' },
      { stepNumber: 2, text: 'Bake until golden and bubbling.' },
    ],
    callouts: [{ type: 'note', title: 'Source attribution', content: 'Example Kitchen' }],
    notes: 'Rest 10 minutes before slicing.',
    rawMarkdown: '',
    extractionStatus: 'complete',
    extractionIssues: [] as string[],
    extractionMethod: 'json-ld',
    ...overrides,
  };
}

interface ScriptState {
  discoveryCalls: Array<Record<string, unknown>>;
  grabCalls: Array<Record<string, unknown>>;
  turnCalls: Array<Record<string, unknown>>;
  turnObservations: Array<Record<string, unknown>>;
  generateCalls: number;
}

function scriptedNetwork(options: {
  readonly mode: 'discovery' | 'direct' | 'direct-incomplete' | 'existing-draft' | 'stale-candidate' | 'unauthorized-url' | 'unauthorized-save';
  readonly candidateId?: string;
  readonly directUrl?: string;
}) {
  const state: ScriptState = {
    discoveryCalls: [],
    grabCalls: [],
    turnCalls: [],
    turnObservations: [],
    generateCalls: 0,
  };
  const candidate = {
    candidate_id: CANDIDATE_ID,
    url: SOURCE_URL,
    title: 'Authentic Italian Lasagna | Example Kitchen',
    source_name: 'example-kitchen.test',
    selection_note: 'Published recipe page.',
    verification: 'provider_search_candidate',
  };
  const network = {
    post: async (path: string, body: unknown) => {
      const record = (body ?? {}) as Record<string, unknown>;
      if (path === '/api/recipes/generate') {
        state.generateCalls += 1;
        return { status: 500, ok: false, data: { error: 'generation must not run' } };
      }
      if (path === '/api/shiso/recipe-discovery') {
        state.discoveryCalls.push(record);
        const query = typeof record['query'] === 'string' ? record['query'] : '';
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            request_version: 'shiso_recipe_discovery_v1',
            query,
            candidates: [candidate],
            queries: ['authentic italian lasagna recipe'],
            limitations: [],
            partial: false,
            cancelled: false,
            search_attempted: true,
            ai_attempted: true,
            discovery_route: { provider: 'chatgpt-plan', model: 'plan-model' },
          },
        };
      }
      if (path === '/api/grab-recipe') {
        state.grabCalls.push(record);
        if (options.mode === 'direct-incomplete') {
          return {
            status: 200,
            ok: true,
            data: {
              success: false,
              status: 'incomplete',
              code: 'INCOMPLETE_EXTRACTION',
              error: 'Review required.',
              message: 'Review the recovered recipe.',
              issues: ['No cooking instructions were extracted.'],
              recipe: extractedRecipe({
                instructions: [],
                extractionStatus: 'incomplete',
                extractionIssues: ['No cooking instructions were extracted.'],
                ingredientChoices: [{
                  label: 'Cheese',
                  options: [
                    { label: 'Option 1', ingredients: [{ original: '2 cups mozzarella', amount: 2, unit: 'cups', name: 'mozzarella' }] },
                    { label: 'Option 2', ingredients: [{ original: '2 cups ricotta', amount: 2, unit: 'cups', name: 'ricotta' }] },
                  ],
                }],
              }),
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            success: true,
            status: 'complete',
            recipe: extractedRecipe(),
          },
        };
      }
      if (path === '/api/shiso/turn') {
        state.turnCalls.push(record);
        const observation = record['observation'] as Record<string, unknown> | undefined;
        const observationData = observation?.['data'] as Record<string, unknown> | undefined;
        if (observation !== undefined) state.turnObservations.push(observation);
        const userMessage = typeof record['user_message'] === 'string' ? record['user_message'] : '';
        if (observation === undefined) {
          if (options.mode === 'unauthorized-url') {
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'import_recipe',
                args: { tool: 'import_recipe', url: 'https://evil.example.test/steal' },
                model_invocations_used: 1,
                tool_calls_used: 1,
                research_calls_used: 0,
              },
            };
          }
          if (userMessage.toLowerCase().includes('import the first recipe') && options.mode === 'stale-candidate') {
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'import_recipe',
                args: { tool: 'import_recipe', candidate_id: options.candidateId ?? CANDIDATE_ID },
                model_invocations_used: 1,
                tool_calls_used: 1,
                research_calls_used: 0,
              },
            };
          }
          if (userMessage.includes('/recipes/other-lasagna')) {
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'import_recipe',
                args: { tool: 'import_recipe', url: 'https://www.example-kitchen.test/recipes/other-lasagna' },
                model_invocations_used: 1,
                tool_calls_used: 1,
                research_calls_used: 0,
              },
            };
          }
          if (options.mode === 'direct' || options.mode === 'direct-incomplete') {
            const url = options.directUrl ?? SOURCE_URL;
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'import_recipe',
                args: { tool: 'import_recipe', url },
                model_invocations_used: 1,
                tool_calls_used: 1,
                research_calls_used: 0,
              },
            };
          }
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'discover_recipes',
              args: { tool: 'discover_recipes', query: userMessage },
              model_invocations_used: 1,
              tool_calls_used: 1,
              research_calls_used: 1,
            },
          };
        }
        if (observation['tool'] === 'discover_recipes' && observation['ok'] === true) {
          const candidates = Array.isArray(observationData?.['candidates'])
            ? observationData!['candidates'] as Array<{ candidate_id: string }>
            : [];
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'import_recipe',
              args: { tool: 'import_recipe', candidate_id: candidates[0]?.candidate_id },
              model_invocations_used: 2,
              tool_calls_used: 2,
              research_calls_used: 1,
            },
          };
        }
        if (observation['tool'] === 'import_recipe' && observation['ok'] === true
          && options.mode === 'unauthorized-save') {
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'save_working_recipe',
              args: { tool: 'save_working_recipe' },
              model_invocations_used: 3,
              tool_calls_used: 3,
              research_calls_used: 1,
            },
          };
        }
        const ok = observation?.['ok'] === true;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: ok
              ? 'The recipe is imported into the unsaved Culinary Studio working recipe. Review it and save when ready; nothing has been saved yet.'
              : `The import did not complete: ${String(observation?.['message'] ?? 'refused')}`,
            proposals: [],
            model_invocations_used: 3,
            tool_calls_used: 2,
            research_calls_used: 1,
          },
        };
      }
      return { status: 404, ok: false, data: { error: 'not found' } };
    },
    get: async () => ({ status: 404, ok: false, data: undefined }),
    request: async () => ({ status: 404, ok: false, data: undefined }),
  } as unknown as NetworkAdapter;
  return { network, state };
}

function Host({
  network,
  mode = 'create',
  onSaveWorkingRecipe,
  vaultScope = 'vault:a',
  conversationKeyOverride,
  settings,
}: {
  network: NetworkAdapter;
  mode?: 'create' | 'global';
  onSaveWorkingRecipe: (input: ShisoWorkingRecipeSaveRequest) => Promise<ShisoWorkingRecipeSaveResult>;
  vaultScope?: string;
  conversationKeyOverride?: string;
  settings?: import('../../src/application/adapters/SettingsAdapter').SettingsAdapter;
}) {
  return (
    <ShisoEntryProvider>
      <HostInner network={network} mode={mode} onSaveWorkingRecipe={onSaveWorkingRecipe} vaultScope={vaultScope} conversationKeyOverride={conversationKeyOverride} settings={settings} />
    </ShisoEntryProvider>
  );
}

function HostInner({
  network,
  mode,
  onSaveWorkingRecipe,
  vaultScope,
  conversationKeyOverride,
  settings,
}: {
  network: NetworkAdapter;
  mode: 'create' | 'global';
  onSaveWorkingRecipe: (input: ShisoWorkingRecipeSaveRequest) => Promise<ShisoWorkingRecipeSaveResult>;
  vaultScope: string;
  conversationKeyOverride?: string;
  settings?: import('../../src/application/adapters/SettingsAdapter').SettingsAdapter;
}) {
  const shiso = useShiso();
  return (
    <>
      <button onClick={() => shiso.open(mode)}>{mode === 'create' ? 'open create' : 'open global'}</button>
      {shiso.isOpen && (
        <ShisoModal
          isOpen={shiso.isOpen}
          onClose={shiso.close}
          network={network}
          recipe={null}
          nutritionSession={null}
          nutritionRows={[]}
          nutritionReviewRows={[]}
          nutritionSummary={null}
          nutritionUnsaved={false}
          vaultScope={vaultScope}
          measurementPreference="metric"
          activeConversationKeyOverride={conversationKeyOverride}
          settings={settings}
          onSaveWorkingRecipe={onSaveWorkingRecipe}
        />
      )}
    </>
  );
}

async function send(text: string) {
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
  fireEvent.change(screen.getByPlaceholderText(/Describe the recipe|Ask Shiso/), { target: { value: text } });
  fireEvent.click(screen.getByText('Send'));
}

function memoryVault() {
  const files = new Map<string, string>();
  const vault = {
    listMarkdownFiles: async () => Array.from(files.keys()).map((path) => ({ path, name: path.split('/').pop()! })),
    readText: async (path: string) => files.get(path) ?? '',
    writeText: async (path: string, content: string) => { files.set(path, content); },
    delete: async (path: string) => { files.delete(path); },
    exists: async (path: string) => files.has(path),
    writeTextIfUnchanged: async () => { throw new Error('not used'); },
    writeTextGuarded: async () => { throw new Error('not used'); },
  } as unknown as VaultAdapter;
  const savedRequests: ShisoWorkingRecipeSaveRequest[] = [];
  const onSaveWorkingRecipe = async (input: ShisoWorkingRecipeSaveRequest): Promise<ShisoWorkingRecipeSaveResult> => {
    savedRequests.push(input);
    const recipe = input.preparedRecipe;
    if (!recipe) throw new Error('Expected prepared imported recipe.');
    await saveRecipeWithVaultAdapter(vault, recipe);
    const path = recipe.filePath || recipe.fileName || `${recipe.title}.md`;
    const markdown = await vault.readText(path);
    const parsed: ObsidianRecipe = parseObsidianRecipeMarkdown(markdown, path.split('/').pop()!, path);
    return { recipe: { ...parsed, id: recipe.id, rawMarkdown: markdown } };
  };
  return { vault, files, savedRequests, onSaveWorkingRecipe };
}

describe('KCI-01 — SHISO recipe discovery/import in Culinary Studio', () => {
  it('discovers, selects a provider-cited candidate, imports it into Culinary Studio and saves only on explicit Save with metadata readback', async () => {
    const { network, state } = scriptedNetwork({ mode: 'discovery' });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="create" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open create'));

    await send('Find an authentic Italian lasagna recipe online.');

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('Authentic Italian Lasagna');
    expect(workspace.textContent).toContain('Source attribution: Example Kitchen');
    expect(workspace.textContent).toContain('Yield: 3 to 6 servings');
    expect(workspace.textContent).toContain('250 g all-purpose flour');
    expect(workspace.textContent).toContain('1 1/2 cups (360 ml) whole milk');
    expect(workspace.textContent).toContain('Whisk the flour and milk into a smooth batter.');
    expect(workspace.textContent).toContain('Rest 10 minutes before slicing.');
    const sourceLink = screen.getByTestId('shiso-imported-source-link') as HTMLAnchorElement;
    expect(sourceLink.getAttribute('href')).toBe(SOURCE_URL);
    const hero = workspace.querySelector('img');
    expect(hero?.getAttribute('src')).toBe(IMAGE_URL);

    expect(state.generateCalls).toBe(0);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.discoveryCalls[0]).toMatchObject({
      request_version: 'shiso_recipe_discovery_v1',
      query: 'Find an authentic Italian lasagna recipe online.',
    });
    expect(state.grabCalls).toEqual([{ url: SOURCE_URL }]);
    expect(savedRequests).toHaveLength(0);

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(savedRequests[0]?.preparedRecipe).toBeDefined();
    expect(savedRequests[0]?.preparedRecipe?.yieldLabel).toBe('3 to 6 servings');
    expect(savedRequests[0]?.preparedRecipe?.frontmatter).toMatchObject({
      source_url: SOURCE_URL,
      author: 'Chef Example',
    });
    expect(files.size).toBe(1);
    const [savedPath, savedMarkdown] = Array.from(files.entries())[0]!;
    expect(savedPath).toBe('Authentic Italian Lasagna.md');
    expect(savedMarkdown).toContain('source_url: https://www.example-kitchen.test/recipes/authentic-lasagna');
    expect(savedMarkdown).toContain('author: Chef Example');
    expect(savedMarkdown).toContain('yield: 3 to 6 servings');
    expect(savedMarkdown).toContain('250 g all-purpose flour');
    expect(savedMarkdown).toContain('1 1/2 cups (360 ml) whole milk');
    expect(savedMarkdown).not.toContain('codex_generated: true');
    const parsed = parseObsidianRecipeMarkdown(savedMarkdown, 'Authentic Italian Lasagna.md', savedPath);
    expect(parsed.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '250 g all-purpose flour',
      '1 1/2 cups (360 ml) whole milk',
    ]);
    expect(parsed.yieldLabel).toBe('3 to 6 servings');
    expect(parsed.source).toBe('Example Kitchen');
    expect(await screen.findByTestId('shiso-saved-recipe')).toBeTruthy();
  });

  it('saves through the canonical path only when the owner explicitly asked to import to Vault', async () => {
    const { network, state } = scriptedNetwork({ mode: 'discovery' });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="create" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open create'));
    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests[0]?.preparedRecipe?.frontmatter).toMatchObject({ source_url: SOURCE_URL });
    expect(files.has('Authentic Italian Lasagna.md')).toBe(true);
    const savedWorkspace = await screen.findByTestId('shiso-saved-recipe');
    expect(savedWorkspace.textContent).toContain('Example Kitchen');
    expect(savedWorkspace.textContent).not.toContain('Bobby Flay');
    const sourceLink = screen.getByTestId('shiso-imported-source-link');
    expect(sourceLink.getAttribute('href')).toBe(SOURCE_URL);
    const parsed = parseObsidianRecipeMarkdown(
      Array.from(files.values())[0]!,
      'Authentic Italian Lasagna.md',
      'Authentic Italian Lasagna.md',
    );
    expect(parsed.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '250 g all-purpose flour',
      '1 1/2 cups (360 ml) whole milk',
    ]);
    expect(parsed.servings).toBeUndefined();
    expect(parsed.yieldLabel).toBe('3 to 6 servings');
  });

  it('imports a direct URL without web discovery and requires an explicit alternative choice before save', async () => {
    const { network, state } = scriptedNetwork({
      mode: 'direct',
      directUrl: 'https://www.example-kitchen.test/recipes/authentic-lasagna',
    });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="create" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open create'));

    // Add authored ingredient alternatives to a direct-URL extraction.
    const originalPost = network.post.bind(network);
    (network as unknown as { post: typeof network.post }).post = async (path, body, options) => {
      const response = await originalPost(path, body, options);
      if (path === '/api/grab-recipe' && response.ok) {
        return {
          ...response,
          data: {
            ...(response.data as Record<string, unknown>),
            recipe: {
              ...((response.data as { recipe: Record<string, unknown> }).recipe),
              ingredientChoices: [{
                label: 'Cheese',
                options: [
                  { label: 'Option 1', ingredients: [{ original: '2 cups mozzarella', amount: 2, unit: 'cups', name: 'mozzarella' }] },
                  { label: 'Option 2', ingredients: [{ original: '2 cups ricotta', amount: 2, unit: 'cups', name: 'ricotta' }] },
                ],
              }],
            },
          },
        };
      }
      return response;
    };

    await send('Import this recipe: https://www.example-kitchen.test/recipes/authentic-lasagna');

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('Authentic Italian Lasagna');
    expect(workspace.textContent).toContain('1 1/2 cups (360 ml) whole milk');
    expect(state.generateCalls).toBe(0);
    expect(state.discoveryCalls).toHaveLength(0);
    expect(state.turnCalls[0]?.['context']).toBeDefined();
    expect(state.grabCalls).toEqual([{ url: 'https://www.example-kitchen.test/recipes/authentic-lasagna' }]);
    expect((screen.getByTestId('shiso-created-save') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('shiso-import-save-blocked').textContent).toMatch(/alternative/i);

    fireEvent.click(screen.getByTestId('shiso-import-choice-0-1'));
    await waitFor(() => expect((screen.getByTestId('shiso-created-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    const savedIngredients = savedRequests[0]?.preparedRecipe?.ingredients.map((ingredient) => ingredient.original) ?? [];
    expect(savedIngredients).toContain('250 g all-purpose flour');
    expect(savedIngredients).toContain('2 cups ricotta');
    expect(savedIngredients).not.toContain('2 cups mozzarella');
  });

  it('keeps an incomplete import blocked for review until the owner completes and acknowledges it', async () => {
    const { network, state } = scriptedNetwork({ mode: 'direct-incomplete' });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Import this recipe: https://www.example-kitchen.test/recipes/authentic-lasagna');

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('No cooking instructions were extracted.');
    expect((screen.getByTestId('shiso-created-save') as HTMLButtonElement).disabled).toBe(true);
    // Missing instructions cannot be acknowledged without adding a step.
    expect(screen.queryByTestId('shiso-import-acknowledge-review')).toBeNull();
    expect(screen.getByTestId('shiso-import-save-blocked')).toBeTruthy();
    expect(savedRequests).toHaveLength(0);
    expect(state.grabCalls).toHaveLength(1);

    fireEvent.click(screen.getByTestId('shiso-import-choice-0-1'));
    fireEvent.click(screen.getByTestId('shiso-recipe-edit'));
    const instructionsTextarea = await screen.findByTestId('shiso-recipe-editor').then((node) =>
      Array.from(node.querySelectorAll('textarea')).at(-1)!,
    );
    fireEvent.change(instructionsTextarea, { target: { value: 'Bake the assembled lasagna until golden.' } });
    fireEvent.click(screen.getByTestId('shiso-recipe-edit-done'));

    const acknowledge = await screen.findByTestId('shiso-import-acknowledge-review');
    fireEvent.click(acknowledge);
    await waitFor(() => expect((screen.getByTestId('shiso-created-save') as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    const savedRecipe = savedRequests[0]?.preparedRecipe;
    expect(savedRecipe?.instructions.map((step) => step.text)).toContain('Bake the assembled lasagna until golden.');
    expect(savedRecipe?.ingredients.map((ingredient) => ingredient.original)).toContain('2 cups ricotta');
    expect(savedRecipe?.ingredients.map((ingredient) => ingredient.original)).not.toContain('2 cups mozzarella');
  });

  it('preserves an unsaved imported working recipe across close/reopen through scoped draft continuity', async () => {
    const { network, state } = scriptedNetwork({ mode: 'discovery' });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    const values = new Map<string, unknown>();
    const settings = {
      get: async <T = unknown>(key: string) => values.get(key) as T | undefined,
      set: async (key: string, value: unknown) => { values.set(key, value); },
      remove: async (key: string) => { values.delete(key); },
    } as unknown as import('../../src/application/adapters/SettingsAdapter').SettingsAdapter;
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} settings={settings} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find an authentic Italian lasagna recipe online.');
    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('1 1/2 cups (360 ml) whole milk');

    fireEvent.click(screen.getByLabelText('Close Shiso'));
    await waitFor(() => expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull());
    fireEvent.click(screen.getByText('open global'));
    const restored = await screen.findByTestId('shiso-working-recipe-workspace');
    expect(restored.textContent).toContain('Authentic Italian Lasagna');
    expect(restored.textContent).toContain('Source attribution: Example Kitchen');
    expect(restored.textContent).toContain('Yield: 3 to 6 servings');
    expect(restored.textContent).toContain('250 g all-purpose flour');
    expect(restored.textContent).toContain('1 1/2 cups (360 ml) whole milk');
    expect((screen.getByTestId('shiso-imported-source-link') as HTMLAnchorElement).getAttribute('href')).toBe(SOURCE_URL);
    expect(state.grabCalls).toHaveLength(1);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);
  });

  it('never overwrites an existing unsaved imported working draft on a second import and keeps the refusal truthful', async () => {
    const { network, state } = scriptedNetwork({ mode: 'existing-draft' });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find an authentic Italian lasagna recipe online.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    expect(state.grabCalls).toHaveLength(1);

    await send('Import this recipe: https://www.example-kitchen.test/recipes/other-lasagna');
    await waitFor(() => expect(state.turnObservations.some((observation) =>
      observation['tool'] === 'import_recipe' && observation['ok'] === false
      && observation['code'] === 'existing_working_recipe',
    )).toBe(true));
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);
    const workspace = screen.getByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('Authentic Italian Lasagna');
    expect(workspace.textContent).not.toContain('other-lasagna');
  });

  it('refuses a model-initiated save when the owner only requested discovery/import, leaving the working recipe unsaved', async () => {
    const { network, state } = scriptedNetwork({ mode: 'unauthorized-save' });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find an authentic Italian lasagna recipe online.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    await waitFor(() => expect(state.turnObservations.some((observation) =>
      observation['tool'] === 'save_working_recipe'
      && observation['ok'] === false
      && observation['code'] === 'save_not_authorized',
    )).toBe(true));
    expect(savedRequests).toHaveLength(0);
    expect(screen.getByTestId('shiso-created-recipe-draft')).toBeTruthy();
    expect(screen.queryByTestId('shiso-saved-recipe')).toBeNull();
  });

  it('refuses a model-supplied URL that was not provided by the owner or discovered by the application', async () => {
    const { network, state } = scriptedNetwork({ mode: 'unauthorized-url' });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find an authentic Italian lasagna recipe online.');
    await waitFor(() => expect(state.turnObservations.some((observation) =>
      observation['tool'] === 'import_recipe'
      && observation['ok'] === false
      && observation['code'] === 'recipe_url_not_authorized',
    )).toBe(true));
    expect(state.grabCalls).toHaveLength(0);
    expect(state.discoveryCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
  });

  it('scopes discovery candidates to the conversation and rejects a stale candidate after switching', async () => {
    const { network, state } = scriptedNetwork({ mode: 'stale-candidate', candidateId: CANDIDATE_ID });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    const rendered = render(
      <Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} conversationKeyOverride="conv-a" />,
    );
    fireEvent.click(screen.getByText('open global'));
    // A discovery turn registers a candidate, but the model only replies here.
    const originalPost = network.post.bind(network);
    (network as unknown as { post: typeof network.post }).post = async (path, body, options) => {
      const record = (body ?? {}) as Record<string, unknown>;
      if (path === '/api/shiso/turn' && record['observation'] !== undefined
        && (record['observation'] as Record<string, unknown>)['tool'] === 'discover_recipes') {
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'I found one candidate; tell me when to import it.',
            proposals: [],
            model_invocations_used: 2,
            tool_calls_used: 1,
            research_calls_used: 1,
          },
        };
      }
      return originalPost(path, body, options);
    };
    await send('Find an authentic Italian lasagna recipe online.');
    await screen.findByText(/I found one candidate/);
    expect(state.discoveryCalls).toHaveLength(1);

    rendered.rerender(
      <Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} conversationKeyOverride="conv-b" />,
    );
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    await send('Import the first recipe');
    await waitFor(() => expect(state.turnObservations.some((observation) =>
      observation['tool'] === 'import_recipe'
      && observation['ok'] === false
      && observation['code'] === 'candidate_not_found',
    )).toBe(true));
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
  });

  it('scopes discovery candidates to the Vault and rejects a candidate after the Vault scope changes', async () => {
    const { network, state } = scriptedNetwork({ mode: 'stale-candidate', candidateId: CANDIDATE_ID });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    const rendered = render(
      <Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} vaultScope="vault:a" />,
    );
    fireEvent.click(screen.getByText('open global'));
    const originalPost = network.post.bind(network);
    (network as unknown as { post: typeof network.post }).post = async (path, body, options) => {
      const record = (body ?? {}) as Record<string, unknown>;
      if (path === '/api/shiso/turn' && record['observation'] !== undefined
        && (record['observation'] as Record<string, unknown>)['tool'] === 'discover_recipes') {
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            kind: 'reply',
            text: 'I found one candidate; tell me when to import it.',
            proposals: [],
            model_invocations_used: 2,
            tool_calls_used: 1,
            research_calls_used: 1,
          },
        };
      }
      return originalPost(path, body, options);
    };
    await send('Find an authentic Italian lasagna recipe online.');
    await screen.findByText(/I found one candidate/);
    rendered.rerender(
      <Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} vaultScope="vault:b" />,
    );
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    await send('Import the first recipe');
    await waitFor(() => expect(state.turnObservations.some((observation) =>
      observation['tool'] === 'import_recipe'
      && observation['ok'] === false
      && observation['code'] === 'candidate_not_found',
    )).toBe(true));
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
  });
});
