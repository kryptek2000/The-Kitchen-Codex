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
    authorEvidence: [{ name: 'Chef Example', source: 'meta_author' }],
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

interface ScriptedSecondCandidate {
  readonly candidate_id: string;
  readonly url: string;
  readonly title: string;
  readonly source_name: string;
  readonly selection_note: string;
  readonly verification: 'provider_search_candidate';
}

function scriptedNetwork(options: {
  readonly mode:
    | 'discovery'
    | 'direct'
    | 'direct-incomplete'
    | 'existing-draft'
    | 'stale-candidate'
    | 'unauthorized-url'
    | 'unauthorized-save'
    | 'recovery'
    | 'acceptance';
  readonly candidateId?: string;
  readonly directUrl?: string;
  readonly recipeOverrides?: Record<string, unknown>;
  readonly recipesByUrl?: Record<string, Record<string, unknown>>;
  readonly secondCandidate?: ScriptedSecondCandidate;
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
        const requestedAuthor = typeof record['requested_author'] === 'string'
          ? record['requested_author']
          : undefined;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            request_version: 'shiso_recipe_discovery_v1',
            query,
            candidates: [candidate, ...(options.secondCandidate ? [options.secondCandidate] : [])],
            queries: ['authentic italian lasagna recipe'],
            limitations: [],
            partial: false,
            cancelled: false,
            search_attempted: true,
            ai_attempted: true,
            ...(requestedAuthor !== undefined ? { requested_author: requestedAuthor } : {}),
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
        const requestedUrl = typeof record['url'] === 'string' ? record['url'] : '';
        const recipe = options.recipesByUrl?.[requestedUrl]
          ?? extractedRecipe(options.recipeOverrides);
        return {
          status: 200,
          ok: true,
          data: {
            success: true,
            status: 'complete',
            recipe,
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
          if (
            options.mode === 'acceptance'
            && /\b(?:example\s+kitchen|chef\s+example|different\s+(?:author|recipe)|import\s+the\s+first\s+recipe)\b/i.test(userMessage)
          ) {
            return {
              status: 200,
              ok: true,
              data: {
                ok: true,
                kind: 'tool_request',
                tool: 'import_recipe',
                args: { tool: 'import_recipe', candidate_id: options.candidateId ?? CANDIDATE_ID },
                model_invocations_used: 2,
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
        if (
          options.mode === 'recovery'
          && observation['tool'] === 'import_recipe'
          && observation['ok'] === false
          && observation['code'] === 'recipe_author_mismatch'
          && options.secondCandidate !== undefined
          && state.grabCalls.length < 2
        ) {
          return {
            status: 200,
            ok: true,
            data: {
              ok: true,
              kind: 'tool_request',
              tool: 'import_recipe',
              args: { tool: 'import_recipe', candidate_id: options.secondCandidate.candidate_id },
              model_invocations_used: 3,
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
    await screen.findByRole('link', { name: /Lasagna/i });
    expect(state.grabCalls).toHaveLength(0);
    await send('Import #1');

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
    expect(savedMarkdown).toMatch(/^category:\s*"?Main Course"?\s*$/m);
    expect(savedMarkdown).toMatch(/^cuisine:\s*"?Italian"?\s*$/m);
    expect(savedMarkdown).toMatch(/^difficulty:\s*"?Medium"?\s*$/m);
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
    expect(parsed.category).toBe('Main Course');
    expect(parsed.cuisine).toBe('Italian');
    expect(parsed.difficulty).toBe('Medium');
    expect(await screen.findByTestId('shiso-saved-recipe')).toBeTruthy();
  });

  it('saves a named-author import to Vault only when reliable source authorship matches the request', async () => {
    const { network, state } = scriptedNetwork({
      mode: 'discovery',
      recipeOverrides: {
        source: 'Bobby Flay',
        author: 'Bobby Flay',
        authorEvidence: [{ name: 'Bobby Flay', source: 'json_ld_author' }],
        callouts: [{ type: 'note', title: 'Source attribution', content: 'Bobby Flay' }],
      },
    });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="create" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open create'));
    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(state.discoveryCalls[0]).toMatchObject({ requested_author: 'Bobby Flay' });
    expect(state.grabCalls).toHaveLength(1);
    const importObservation = state.turnObservations.find((entry) =>
      entry['tool'] === 'import_recipe' && entry['ok'] === true);
    expect(importObservation?.['data']).toMatchObject({
      requested_author: 'Bobby Flay',
      extracted_author: 'Bobby Flay',
      author_verification: 'verified_match',
    });
    expect(savedRequests[0]?.preparedRecipe?.frontmatter).toMatchObject({ source_url: SOURCE_URL });
    expect(files.has('Authentic Italian Lasagna.md')).toBe(true);
    const savedWorkspace = await screen.findByTestId('shiso-saved-recipe');
    expect(savedWorkspace.textContent).toContain('Bobby Flay');
    expect(savedWorkspace.textContent).not.toContain('Example Kitchen');
    expect(savedWorkspace.textContent).toMatch(/Author verified: source authorship \(Bobby Flay\) matches the requested author Bobby Flay/);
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

  it('refuses a named-author request when extraction attributes the page to a different author and never auto-saves', async () => {
    const { network, state } = scriptedNetwork({ mode: 'discovery' });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="create" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open create'));
    const message = 'Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.';
    await send(message);

    await waitFor(() => expect(state.turnObservations.some((entry) =>
      entry['tool'] === 'import_recipe'
      && entry['ok'] === false
      && entry['code'] === 'recipe_author_mismatch')).toBe(true));
    expect(state.discoveryCalls[0]).toMatchObject({ requested_author: 'Bobby Flay' });
    expect(state.grabCalls).toHaveLength(1);
    const failed = state.turnObservations.find((entry) =>
      entry['tool'] === 'import_recipe' && entry['ok'] === false);
    expect(failed?.['message']).toMatch(/Chef Example/);
    expect(failed?.['message']).toMatch(/not the requested author Bobby Flay/);
    expect(failed?.['message']).toMatch(/Nothing was imported or saved/);
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
    expect(screen.queryByTestId('shiso-created-recipe-draft')).toBeNull();
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(document.body.textContent).toMatch(/Failed or outstanding observations/);
    expect(document.body.textContent).toMatch(/Chef Example/);
    expect(document.body.textContent).toMatch(/Bobby Flay/);
    expect(document.body.textContent).toMatch(/Nothing was imported or saved/);
    expect(document.body.textContent).not.toMatch(/Imported "Authentic Italian Lasagna"/);
    expect(document.body.textContent).not.toMatch(/saved successfully/i);
  });

  it('recovers with another valid discovery candidate after the first candidate fails requested-author verification', async () => {
    const SECOND_URL = 'https://www.example-kitchen.test/recipes/bobby-flay-burger';
    const SECOND_ID = 'recipe-candidate-abcdef0123456789abcdef01';
    const { network, state } = scriptedNetwork({
      mode: 'recovery',
      secondCandidate: {
        candidate_id: SECOND_ID,
        url: SECOND_URL,
        title: 'Bobby Flay Burger | Example Kitchen',
        source_name: 'example-kitchen.test',
        selection_note: 'Second cited recipe page.',
        verification: 'provider_search_candidate',
      },
      recipesByUrl: {
        [SOURCE_URL]: extractedRecipe(),
        [SECOND_URL]: extractedRecipe({
          title: 'Bobby Flay Burger',
          source: 'Bobby Flay',
          sourceUrl: SECOND_URL,
          author: 'Bobby Flay',
          authorEvidence: [{ name: 'Bobby Flay', source: 'json_ld_author' }],
          callouts: [{ type: 'note', title: 'Source attribution', content: 'Bobby Flay' }],
        }),
      },
    });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(state.grabCalls.map((entry) => entry['url'])).toEqual([SOURCE_URL, SECOND_URL]);
    expect(state.turnObservations.some((entry) =>
      entry['tool'] === 'import_recipe'
      && entry['ok'] === false
      && entry['code'] === 'recipe_author_mismatch')).toBe(true);
    const verified = state.turnObservations.find((entry) =>
      entry['tool'] === 'import_recipe'
      && entry['ok'] === true
      && (entry['data'] as Record<string, unknown> | undefined)?.['author_verification'] === 'verified_match');
    expect(verified).toBeDefined();
    expect(savedRequests[0]?.preparedRecipe?.title).toBe('Bobby Flay Burger');
    const savedWorkspace = await screen.findByTestId('shiso-saved-recipe');
    expect(savedWorkspace.textContent).toContain('Bobby Flay Burger');
    expect(savedWorkspace.textContent).toContain('Bobby Flay');
  });

  it('requires a separate explicit owner acceptance after a mismatch before importing/saving a different author', async () => {
    const { network, state } = scriptedNetwork({ mode: 'acceptance' });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');
    await waitFor(() => expect(state.turnObservations.some((entry) =>
      entry['tool'] === 'import_recipe'
      && entry['ok'] === false
      && entry['code'] === 'recipe_author_mismatch')).toBe(true));
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();

    // A vague follow-up cannot bypass the mismatch.
    await send('Import the first recipe.');
    await waitFor(() => expect(state.turnObservations.filter((entry) =>
      entry['tool'] === 'import_recipe' && entry['ok'] === false).length).toBeGreaterThanOrEqual(2));
    expect(savedRequests).toHaveLength(0);

    await send('Use the Example Kitchen recipe instead and save it to Vault.');
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    const accepted = state.turnObservations.find((entry) =>
      entry['tool'] === 'import_recipe' && entry['ok'] === true);
    expect((accepted?.['data'] as Record<string, unknown> | undefined)?.['author_verification'])
      .toBe('accepted_different');
    const savedWorkspace = await screen.findByTestId('shiso-saved-recipe');
    expect(savedWorkspace.textContent).toContain('Authentic Italian Lasagna');
    expect(savedWorkspace.textContent).toContain('Example Kitchen');
    expect(savedWorkspace.textContent).toMatch(/Different author explicitly accepted by owner/);
  });

  it('rejects missing, ambiguous or unrelated authorship on a named-author direct URL import', async () => {
    const scenarios: Array<{ label: string; overrides: Record<string, unknown>; code: string }> = [
      {
        label: 'missing source authorship',
        overrides: { authorEvidence: [] },
        code: 'recipe_author_unverified',
      },
      {
        label: 'ambiguous source authorship',
        overrides: {
          author: 'Bobby Flay',
          authorEvidence: [
            { name: 'Bobby Flay', source: 'json_ld_author' },
            { name: 'Example Kitchen', source: 'meta_author' },
          ],
        },
        code: 'recipe_author_unverified',
      },
      {
        label: 'unrelated mention of the chef',
        overrides: {
          author: 'Chef Example',
          authorEvidence: [{ name: 'Chef Example', source: 'meta_author' }],
          description: 'Inspired by Bobby Flay and his favorite comfort food.',
          notes: 'Bobby Flay would love this lasagna.',
          callouts: [{ type: 'note', title: 'Source attribution', content: 'Bobby Flay' }],
        },
        code: 'recipe_author_mismatch',
      },
      {
        label: 'mentions only with no reliable author evidence',
        overrides: {
          authorEvidence: [],
          description: 'A Bobby Flay style lasagna.',
          notes: 'Bobby Flay mentions this dish.',
        },
        code: 'recipe_author_unverified',
      },
    ];
    for (const scenario of scenarios) {
      cleanup();
      const { network, state } = scriptedNetwork({
        mode: 'direct',
        directUrl: SOURCE_URL,
        recipeOverrides: scenario.overrides,
      });
      const { savedRequests, onSaveWorkingRecipe } = memoryVault();
      render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
      fireEvent.click(screen.getByText('open global'));
      await send('Import this recipe by Bobby Flay: https://www.example-kitchen.test/recipes/authentic-lasagna');
      await waitFor(() => {
        const observed = state.turnObservations.some((entry) =>
          entry['tool'] === 'import_recipe'
          && entry['ok'] === false
          && entry['code'] === scenario.code);
        expect(observed, scenario.label).toBe(true);
      });
      expect(state.grabCalls, scenario.label).toEqual([{ url: SOURCE_URL }]);
      expect(savedRequests, scenario.label).toHaveLength(0);
      expect(screen.queryByTestId('shiso-working-recipe-workspace'), scenario.label).toBeNull();
    }
  });

  it('keeps defaulted category/cuisine/difficulty absent through canonical save/reopen while preserving authored metadata', async () => {
    const { network, state } = scriptedNetwork({
      mode: 'direct',
      directUrl: SOURCE_URL,
      recipeOverrides: {
        yieldLabel: '3 to 6 servings',
        category: 'Main Course',
        cuisine: 'General',
        difficulty: 'Medium',
        defaultedMetadata: ['category', 'cuisine', 'difficulty'],
      },
    });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} mode="global" onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Import this recipe: https://www.example-kitchen.test/recipes/authentic-lasagna');
    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('Authentic Italian Lasagna');
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);

    fireEvent.click(screen.getByTestId('shiso-created-save'));
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    const prepared = savedRequests[0]?.preparedRecipe;
    expect(prepared?.category).toBeUndefined();
    expect(prepared?.cuisine).toBeUndefined();
    expect(prepared?.difficulty).toBeUndefined();
    expect(prepared?.frontmatter).not.toHaveProperty('category');
    expect(prepared?.frontmatter).not.toHaveProperty('cuisine');
    expect(prepared?.frontmatter).not.toHaveProperty('difficulty');
    expect(prepared?.yieldLabel).toBe('3 to 6 servings');
    const markdown = Array.from(files.values())[0]!;
    expect(markdown).not.toMatch(/^category:/m);
    expect(markdown).not.toMatch(/^cuisine:/m);
    expect(markdown).not.toMatch(/^difficulty:/m);
    expect(markdown).toContain(`source_url: ${SOURCE_URL}`);
    expect(markdown).toContain('author: Chef Example');
    expect(markdown).toContain('yield: 3 to 6 servings');
    expect(markdown).toContain('250 g all-purpose flour');
    const parsed = parseObsidianRecipeMarkdown(markdown, 'Authentic Italian Lasagna.md', 'Authentic Italian Lasagna.md');
    expect(parsed.category).toBeUndefined();
    expect(parsed.cuisine).toBeUndefined();
    expect(parsed.difficulty).toBeUndefined();
    expect(parsed.yieldLabel).toBe('3 to 6 servings');
    expect(parsed.source).toBe('Example Kitchen');
    expect(parsed.ingredients.map((ingredient) => ingredient.original)).toEqual([
      '250 g all-purpose flour',
      '1 1/2 cups (360 ml) whole milk',
    ]);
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
    await send('Find an authentic Italian lasagna recipe online and import it for review.');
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
    await send('Find an authentic Italian lasagna recipe online and import it for review.');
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
    await send('Find an authentic Italian lasagna recipe online and import it for review.');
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

  it('refuses a model-supplied URL that was not provided by the owner or discovered by the application, then completes only application discovery', async () => {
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
    // KCI-01-F3: the unauthorized model URL is refused and never fetched; the
    // application completes only the owner's discovery-only objective.
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.grabCalls).toHaveLength(0);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls.some((call) => String(call['url']).includes('evil.example.test'))).toBe(false);
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
    expect(document.body.textContent).toMatch(/provider-cited recipe page candidate/i);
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
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.discoveryCalls).toHaveLength(1);
    expect(document.body.textContent).toMatch(/provider-cited recipe page candidate/i);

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
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.discoveryCalls).toHaveLength(1);
    expect(document.body.textContent).toMatch(/provider-cited recipe page candidate/i);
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
