// @vitest-environment jsdom
/**
 * KCI-01-F2 — SHISO discovery objective continuation through the real
 * ShisoModal / conversation turn loop with scripted provider wire responses.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal } from '../../src/components/ShisoModal';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { saveRecipeWithVaultAdapter } from '../../src/application/vaultRecipe';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import type {
  ShisoWorkingRecipeSaveRequest,
  ShisoWorkingRecipeSaveResult,
} from '../../src/application/shisoWorkingRecipe';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => undefined });
});
afterEach(() => cleanup());

const SOURCE_URL = 'https://www.example-kitchen.test/recipes/gordon-ramsay-chicken';
const CANDIDATE_ID = 'recipe-candidate-0123456789abcdef01234567';

function extractedRecipe(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Gordon Ramsay Roast Chicken',
    description: 'A crisp roast chicken from the published source.',
    cuisine: 'British',
    category: 'Main Course',
    difficulty: 'Medium',
    prepTime: '20 mins',
    cookTime: '1 hr 10 mins',
    totalTime: '1 hr 30 mins',
    yieldLabel: '4 servings',
    rating: 4.5,
    ratingSource: 'imported',
    source: 'Example Kitchen',
    sourceUrl: SOURCE_URL,
    author: 'Gordon Ramsay',
    authorEvidence: [{ name: 'Gordon Ramsay', source: 'meta_author' }],
    image: '',
    tags: ['food/recipes', 'chicken'],
    ingredients: [
      { original: '1 whole chicken', amount: 1, unit: 'whole', name: 'chicken' },
      { original: '2 tbsp olive oil', amount: 2, unit: 'tbsp', name: 'olive oil' },
    ],
    instructions: [
      { stepNumber: 1, text: 'Season the chicken and roast until crisp.' },
      { stepNumber: 2, text: 'Rest before carving.' },
    ],
    callouts: [{ type: 'note', title: 'Source attribution', content: 'Example Kitchen' }],
    notes: 'Rest 10 minutes before carving.',
    rawMarkdown: '',
    extractionStatus: 'complete',
    extractionIssues: [] as string[],
    extractionMethod: 'json-ld',
    ...overrides,
  };
}

interface ScriptOptions {
  readonly alternate?: boolean;
  readonly blocked?: boolean;
  readonly saturated?: boolean;
  readonly invalid?: boolean;
  readonly offerCount: number;
  readonly failDiscoveryCount?: number;
  readonly attemptSaveAfterImport?: boolean;
  readonly recipeOverrides?: Record<string, unknown>;
  readonly discoveryQuery?: string;
  readonly malformedContinuation?: boolean;
  readonly exhaustedPublisherRecovery?: boolean;
}

function scriptedNetwork(options: ScriptOptions) {
  const state = {
    images: [] as string[],
    discoveryCalls: [] as Array<Record<string, unknown>>,
    grabCalls: [] as Array<Record<string, unknown>>,
    turnCalls: [] as Array<Record<string, unknown>>,
    turnObservations: [] as Array<Record<string, unknown>>,
  };
  let originalMessageCalls = 0;
  const candidate = {
    candidate_id: CANDIDATE_ID,
    url: SOURCE_URL,
    title: 'Gordon Ramsay Roast Chicken | Example Kitchen',
    source_name: 'example-kitchen.test',
    selection_note: 'Published recipe page.',
    verification: 'provider_search_candidate',
  };
  const alternative = { ...candidate, candidate_id: 'recipe-candidate-abcdef012345678901234567',
    url: 'https://other.test/chicken', source_name: 'other.test', title: 'Lemon Chicken' };
  const reply = (record: Record<string, unknown>, text: string) => ({
    status: 200,
    ok: true,
    data: {
      ok: true,
      kind: 'reply',
      text,
      proposals: [],
      model_invocations_used: Number(record['model_invocations_used'] ?? 0) + 1,
      tool_calls_used: Number(record['tool_calls_used'] ?? 0),
      research_calls_used: Number(record['research_calls_used'] ?? 0),
    },
  });
  const toolRequest = (
    record: Record<string, unknown>,
    tool: 'discover_recipes' | 'import_recipe' | 'save_working_recipe',
    args: Record<string, unknown>,
  ) => {
    const isDiscovery = tool === 'discover_recipes';
    return {
      status: 200,
      ok: true,
      data: {
        ok: true,
        kind: 'tool_request',
        tool,
        args: { tool, ...args },
        model_invocations_used: Number(record['model_invocations_used'] ?? 0) + 1,
        tool_calls_used: isDiscovery ? Number(record['tool_calls_used'] ?? 0) + 1 : Number(record['tool_calls_used'] ?? 0),
        research_calls_used: isDiscovery ? Number(record['research_calls_used'] ?? 0) + 1 : Number(record['research_calls_used'] ?? 0),
      },
    };
  };
  const network = {
    post: async (path: string, body: unknown) => {
      const record = (body ?? {}) as Record<string, unknown>;
      if (path === '/api/shiso/recipe-discovery') {
        state.discoveryCalls.push(record);
        const requestedAuthor = typeof record['requested_author'] === 'string'
          ? record['requested_author']
          : undefined;
        if (state.discoveryCalls.length === 1 && options.invalid) {
          return { status: 200, ok: true, data: { ok: true, candidates: [{ url: 'invalid' }] } };
        }
        if (state.discoveryCalls.length === 1 && options.saturated) {
          return { status: 200, ok: true, data: { ok: false, code: 'NO_RECIPE_CANDIDATES' } };
        }
        if (state.discoveryCalls.length <= (options.failDiscoveryCount ?? 0)) {
          return {
            status: 200,
            ok: true,
            data: {
              ok: false,
              code: 'WEB_RESEARCH_UNAVAILABLE',
              message: 'Web recipe discovery is temporarily unavailable. No candidate was imported or saved.',
              ai_attempted: true,
            },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            request_version: 'shiso_recipe_discovery_v1',
            query: typeof record['query'] === 'string' ? record['query'] : '',
            candidates: options.exhaustedPublisherRecovery && state.discoveryCalls.length > 2
              ? [alternative]
              : options.saturated || options.exhaustedPublisherRecovery
                ? Array.from({ length: 5 }, (_, index) => ({
                    ...candidate, candidate_id: CANDIDATE_ID.slice(0, -1) + index, url: SOURCE_URL + index,
                  }))
                : options.alternate ? [candidate, alternative] : [candidate],
            queries: ['gordon ramsay chicken recipe'],
            limitations: [],
            partial: false,
            cancelled: false,
            search_attempted: true,
            ai_attempted: true,
            ...(requestedAuthor !== undefined ? { requested_author: requestedAuthor } : {}),
            discovery_route: { provider: 'chatgpt-plan', model: 'gpt-6-luna' },
          },
        };
      }
      if (/image/.test(path)) state.images.push(path);
      if (path === '/api/recipes/generate') {
        return { status: 200, ok: true, data: {
          draft: { ...(record['currentDraft'] as object), servings: 6 },
          provenance: { generated: true, providerId: 'test', model: 'fixture' },
        } };
      }
      if (path === '/api/grab-recipe') {
        state.grabCalls.push(record);
        if (options.exhaustedPublisherRecovery && state.discoveryCalls.length <= 2
          && String(record['url'] ?? '').startsWith(SOURCE_URL)) {
          return { status: 403, ok: false, data: { code: 'WAF_PROTECTION_BLOCKED' } };
        }
        if (options.saturated || (options.blocked && record['url'] === SOURCE_URL)) {
          return { status: 403, ok: false, data: { code: 'WAF_PROTECTION_BLOCKED' } };
        }
        return {
          status: 200,
          ok: true,
          data: {
            success: true,
            status: 'complete',
            recipe: extractedRecipe({ ...options.recipeOverrides, ...(record['url'] === alternative.url
              ? { title: alternative.title, sourceUrl: alternative.url, source: 'Other Kitchen', image: 'https://cdn.other.test/lemon.jpg' } : {}) }),
          },
        };
      }
      if (path === '/api/shiso/turn') {
        state.turnCalls.push(record);
        const observation = record['observation'] as Record<string, unknown> | undefined;
        if (observation !== undefined) state.turnObservations.push(observation);
        const userMessage = typeof record['user_message'] === 'string' ? record['user_message'] : '';
        if (observation === undefined) {
          if (options.malformedContinuation && /^Import one of those recipes for review/i.test(userMessage)) {
            // Unusable conversational model response: missing candidate/url args.
            return toolRequest(record, 'import_recipe', {});
          }
          if (/^Save it/i.test(userMessage)) return toolRequest(record, 'save_working_recipe', {});
          if (userMessage.startsWith('Search the web for a recipe by Bobby Flay') || userMessage.startsWith('Find a Gordon Ramsay')) {
            originalMessageCalls += 1;
            if (originalMessageCalls <= options.offerCount) {
              return reply(
                record,
                'Would you like me to search the web for that recipe and import it? I can do that for you.',
              );
            }
          }
          return toolRequest(record, 'discover_recipes', {
            query: options.discoveryQuery ?? 'Bobby Flay recipe online',
          });
        }
        if (observation['tool'] === 'discover_recipes' && observation['ok'] === true) {
          return toolRequest(record, 'import_recipe', { candidate_id: CANDIDATE_ID });
        }
        if (observation['tool'] === 'import_recipe' && observation['ok'] === true) {
          if (options.attemptSaveAfterImport === true) {
            return toolRequest(record, 'save_working_recipe', {});
          }
          return reply(record, 'The recipe is in the unsaved working recipe for review.');
        }
        if (observation['tool'] === 'save_working_recipe' && observation['ok'] === false) {
          return reply(record, 'The recipe remains in the unsaved working recipe.');
        }
        const ok = observation['ok'] === true;
        return reply(
          record,
          ok
            ? 'The recipe is in the unsaved working recipe.'
            : `The import did not complete: ${String(observation['message'] ?? 'refused')}`,
        );
      }
      return { status: 404, ok: false, data: undefined };
    },
    get: async () => ({ status: 404, ok: false, data: undefined }),
    request: async () => ({ status: 404, ok: false, data: undefined }),
  } as unknown as NetworkAdapter;
  return { network, state };
}

function Host({
  network,
  onSaveWorkingRecipe,
}: {
  network: NetworkAdapter;
  onSaveWorkingRecipe: (input: ShisoWorkingRecipeSaveRequest) => Promise<ShisoWorkingRecipeSaveResult>;
}) {
  return (
    <ShisoEntryProvider>
      <HostInner network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />
    </ShisoEntryProvider>
  );
}

function HostInner({
  network,
  onSaveWorkingRecipe,
}: {
  network: NetworkAdapter;
  onSaveWorkingRecipe: (input: ShisoWorkingRecipeSaveRequest) => Promise<ShisoWorkingRecipeSaveResult>;
}) {
  const shiso = useShiso();
  return (
    <>
      <button onClick={() => shiso.open('global')}>open global</button>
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
          vaultScope="vault:kci01-f2"
          measurementPreference="metric"
          activeConversationKeyOverride="conv-kci01-f2"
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

describe('KCI-01-F2 — SHISO pending discovery objective and continuation', () => {
  it('keeps the current draft until a different verified import is authorized', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, alternate: true });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a Gordon Ramsay chicken recipe online and import it for review.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    await send('Find a different recipe that meets the criteria.');
    await screen.findByRole('link', { name: /Lemon Chicken/ });
    expect(state.grabCalls).toHaveLength(1);
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Roast Chicken');
    await send('Replace my draft with #1');
    await waitFor(() => expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Lemon Chicken'));
    expect(state.grabCalls).toHaveLength(2);
    expect(savedRequests).toHaveLength(0);
  });

  it('keeps author/dish/save constraints through a malformed model response and recognized continuation', async () => {
    const { network, state } = scriptedNetwork({
      offerCount: 10,
      malformedContinuation: true,
      recipeOverrides: {
        author: 'Lidia Bastianich',
        authorEvidence: [{ name: 'Lidia Bastianich', source: 'visible_byline' }],
        source: 'Lidia Bastianich',
        title: 'Lasagna',
      },
    });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Lidia Bastianich for lasagna.');
    await waitFor(() => expect(state.discoveryCalls).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    await send('Import one of those recipes for review.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    expect(state.grabCalls).toHaveLength(1);
    expect(state.grabCalls[0]?.['url']).toBe(SOURCE_URL);
    expect(state.discoveryCalls[0]).toMatchObject({ requested_author: 'Lidia Bastianich' });
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/lasagna/i);
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/Lidia Bastianich/i);
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Lidia Bastianich');
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Lasagna');
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
  });

  it('authorizes one bounded fresh discovery round for an explicit different-recipe request after budget exhaustion', async () => {
    const { network, state } = scriptedNetwork({
      offerCount: 10,
      exhaustedPublisherRecovery: true,
      recipeOverrides: {
        author: 'Martha Stewart',
        authorEvidence: [{ name: 'Martha Stewart', source: 'visible_byline' }],
        title: 'Roast Chicken',
      },
    });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a popular Martha Stewart recipe online.');
    await waitFor(() => expect(state.discoveryCalls).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    await send('Import one of those recipes for review.');
    await waitFor(() => expect(state.grabCalls.length).toBeGreaterThanOrEqual(5));
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.grabCalls.every((call) => String(call['url'] ?? '').startsWith(SOURCE_URL))).toBe(true);
    await send('Find a different recipe that meets the original criteria.');
    await waitFor(() => expect(state.discoveryCalls).toHaveLength(3));
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    const freshQuery = String(state.discoveryCalls[2]?.['query'] ?? '');
    expect(freshQuery).toMatch(/Martha Stewart/i);
    expect(freshQuery).toMatch(/-site:example-kitchen\.test/i);
    expect(state.discoveryCalls[2]).toMatchObject({ requested_author: 'Martha Stewart' });
    expect(savedRequests).toHaveLength(0);
  });

  it('completes authorized replacement, preserves source/image metadata and saves canonical Vault content', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, alternate: true });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a Gordon Ramsay chicken recipe online and import it for review.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Roast Chicken');
    await send('Find a different recipe that meets the original criteria.');
    await screen.findByRole('link', { name: /Lemon Chicken/ });
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Roast Chicken');
    expect(savedRequests).toHaveLength(0);
    await send('Replace my draft with #1');
    await waitFor(() => expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Lemon Chicken'));
    expect(state.grabCalls).toHaveLength(2);
    expect(state.grabCalls[1]?.['url']).toBe('https://other.test/chicken');
    expect(screen.getByTestId('shiso-imported-source-link')?.getAttribute('href')).toBe('https://other.test/chicken');
    expect(screen.getByTestId('shiso-working-recipe-workspace').querySelector('img')?.getAttribute('src')).toBe('https://cdn.other.test/lemon.jpg');
    expect(savedRequests).toHaveLength(0);
    await send('Save it.');
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    const markdown = Array.from(files.values())[0]!;
    expect(markdown).toContain('source_url: https://other.test/chicken');
    expect(markdown).toContain('Lemon Chicken');
    expect(savedRequests[0]?.preparedRecipe?.title).toBe('Lemon Chicken');
  });

  it('recognizes the exact original-criteria follow-up and keeps the current draft until replacement', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, alternate: true });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a Gordon Ramsay chicken recipe online and import it for review.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    await send('Find a different recipe that meets the original criteria.');
    await screen.findByRole('link', { name: /Lemon Chicken/ });
    expect(state.grabCalls).toHaveLength(1);
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Roast Chicken');
    expect(savedRequests).toHaveLength(0);
  });

  it('preserves the requested author for natural dish-and-author phrasing', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, recipeOverrides: {
      author: 'Lidia Bastianich', authorEvidence: [{ name: 'Lidia Bastianich', source: 'visible_byline' }],
      title: 'Lasagna', source: 'Lidia Bastianich',
    } });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a recipe for lasagna by Lidia Bastianich online and import it for review.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    expect(state.discoveryCalls[0]).toMatchObject({ requested_author: 'Lidia Bastianich' });
    expect(screen.getByTestId('shiso-working-recipe-workspace').textContent).toContain('Lidia Bastianich');
    expect(savedRequests).toHaveLength(0);
  });

  it('reports only verified success after a blocked publisher', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, alternate: true, blocked: true,
      recipeOverrides: { author: 'Bobby Flay', authorEvidence: [{ name: 'Bobby Flay', source: 'visible_byline' }] } });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Bobby Flay and import it.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    expect(state.grabCalls).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/Nothing was imported|refused access|candidate_id/i);
    expect(savedRequests).toHaveLength(0);
  });

  it('stops after an uncited search and a saturated blocked publisher with clickable manual recovery', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, saturated: true });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Bobby Flay and import to Vault.');
    await screen.findByText(/Recipe Grabber for manual import/);
    expect(screen.getAllByRole('link', { name: /Roast Chicken/ })).toHaveLength(5);
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.grabCalls.length).toBeGreaterThan(0);
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
  });

  it('resumes after malformed discovery without importing unvalidated data', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, invalid: true });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a Gordon Ramsay chicken recipe online and import it for review.');
    await screen.findByText(/bounded candidate contract/);
    expect(state.grabCalls).toHaveLength(0);
    await send('Retry.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);
  });

  it.each(['Import to Vault.', 'Import one of those recipes.', 'Import one of those recipes for review.'])('continues a Martha Stewart search with %s', async (command) => {
    const { network, state } = scriptedNetwork({ offerCount: 10, recipeOverrides: {
      author: 'Martha Stewart', authorEvidence: [{ name: 'Martha Stewart', source: 'visible_byline' }],
      title: 'Roast Chicken',
    } });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Martha Stewart.');
    await screen.findByRole('link', { name: /Roast Chicken/ });
    expect(state.grabCalls).toHaveLength(0);
    await send(command);
    await waitFor(() => expect(state.grabCalls).toHaveLength(1));
    if (!command.includes('Vault')) {
      await screen.findByTestId('shiso-working-recipe-workspace');
      expect(savedRequests).toHaveLength(0);
      await send('Save it.');
    }
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(state.discoveryCalls).toHaveLength(1);
    expect(savedRequests[0]?.preparedRecipe?.title).toBe('Roast Chicken');
  });

  it('refines an imported chicken without generating an image', async () => {
    const { network, state } = scriptedNetwork({ offerCount: 10, recipeOverrides: { image: SOURCE_URL + '.jpg' } });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Find a Gordon Ramsay chicken recipe online and import it for review.');
    await screen.findByTestId('shiso-working-recipe-workspace');
    await send('Change it to 6 servings.');
    await screen.findByText(/Adapted by SHISO/);
    expect(screen.getByTestId('shiso-working-recipe-workspace').querySelector('img')?.getAttribute('src')).toBe(SOURCE_URL + '.jpg');
    expect(state.images).toEqual([]);
    expect(savedRequests).toHaveLength(0);
  });

  it('recovers from a provider offer in reproduction 1 and completes the authorized import/save', async () => {
    const { network, state } = scriptedNetwork({
      offerCount: 1,
      discoveryQuery: 'Bobby Flay recipe',
      recipeOverrides: {
        author: 'Bobby Flay',
        authorEvidence: [{ name: 'Bobby Flay', source: 'meta_author' }],
        source: 'Bobby Flay',
      },
    });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.discoveryCalls[0]).toMatchObject({
      query: 'recipe by Bobby Flay official website',
      requested_author: 'Bobby Flay',
    });
    expect(state.grabCalls).toHaveLength(1);
    // KCI-01-F3: the model's offer is replaced by the deterministic
    // application-owned workflow; it does not coordinate later tool turns.
    expect(state.turnCalls).toHaveLength(1);
    expect(files.size).toBe(1);
    const markdown = Array.from(files.values())[0]!;
    expect(markdown).toContain(`source_url: ${SOURCE_URL}`);
    expect(markdown).toContain('author: Bobby Flay');
    expect(markdown).toContain('1 whole chicken');
    const saved = await screen.findByTestId('shiso-saved-recipe');
    expect(saved.textContent).toContain('Gordon Ramsay Roast Chicken');
    expect(saved.textContent).not.toContain('Would you like me to search');
  });

  it('preserves the reproduction 2 review objective across a failed turn and "do it", keeps the recipe unsaved, and blocks a model save attempt', async () => {
    const { network, state } = scriptedNetwork({
      offerCount: 3,
      failDiscoveryCount: 1,
      attemptSaveAfterImport: true,
      discoveryQuery: 'Gordon Ramsay chicken recipe',
    });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));

    await send('Find a Gordon Ramsay chicken recipe online and import it for review. Don\'t save it yet.');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
    expect(document.body.textContent).toMatch(/temporarily unavailable/i);
    expect(document.body.textContent).toMatch(/No candidate was imported/i);
    expect(document.body.textContent).not.toMatch(/Would you like me to search/i);

    await send('do it');
    await waitFor(() => {
      const blocked = state.turnObservations.some((observation) =>
        observation['tool'] === 'save_working_recipe'
        && observation['ok'] === false
        && observation['code'] === 'operation_prohibited');
      expect(blocked).toBe(true);
    });
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());

    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.discoveryCalls[1]).toMatchObject({
      query: 'Gordon Ramsay chicken recipe',
      requested_author: 'Gordon Ramsay',
    });
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    const workspace = screen.getByTestId('shiso-working-recipe-workspace');
    expect(workspace.textContent).toContain('Gordon Ramsay Roast Chicken');
    expect(workspace.textContent).toContain('Working recipe');
    expect(workspace.textContent).toMatch(/Author verified: source authorship \(Gordon Ramsay\) matches the requested author Gordon Ramsay/);
  });

  it('continues an authorized import-to-Vault objective across "go ahead" and saves canonically', async () => {
    const { network, state } = scriptedNetwork({
      offerCount: 3,
      failDiscoveryCount: 1,
      discoveryQuery: 'Bobby Flay recipe',
      recipeOverrides: {
        author: 'Bobby Flay',
        authorEvidence: [{ name: 'Bobby Flay', source: 'meta_author' }],
        source: 'Bobby Flay',
      },
    });
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));

    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(savedRequests).toHaveLength(0);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(document.body.textContent).toMatch(/temporarily unavailable/i);

    await send('go ahead');
    await waitFor(() => expect(savedRequests).toHaveLength(1));
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.discoveryCalls[1]).toMatchObject({ requested_author: 'Bobby Flay' });
    expect(state.grabCalls).toHaveLength(1);
    expect(files.size).toBe(1);
    const markdown = Array.from(files.values())[0]!;
    const parsed = parseObsidianRecipeMarkdown(markdown, 'Gordon Ramsay Roast Chicken.md', 'Gordon Ramsay Roast Chicken.md');
    expect(parsed.frontmatter).toMatchObject({ source_url: SOURCE_URL, author: 'Bobby Flay' });
    expect(parsed.ingredients.map((ingredient) => ingredient.original)).toContain('1 whole chicken');
    expect(await screen.findByTestId('shiso-saved-recipe')).toBeTruthy();
  });

  it('preserves F1 author verification when the active objective continues on "do it"', async () => {
    const { network, state } = scriptedNetwork({
      offerCount: 3,
      failDiscoveryCount: 1,
      discoveryQuery: 'Bobby Flay recipe',
      recipeOverrides: {
        author: 'Chef Example',
        authorEvidence: [{ name: 'Chef Example', source: 'meta_author' }],
        source: 'Example Kitchen',
      },
    });
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull());
    expect(state.discoveryCalls).toHaveLength(1);
    expect(document.body.textContent).toMatch(/temporarily unavailable/i);

    await send('do it');
    await waitFor(() => {
      const rejected = state.turnObservations.some((observation) =>
        observation['tool'] === 'import_recipe'
        && observation['ok'] === false
        && observation['code'] === 'recipe_author_mismatch');
      expect(rejected).toBe(true);
    });
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.discoveryCalls[1]).toMatchObject({ requested_author: 'Bobby Flay' });
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
  });
});