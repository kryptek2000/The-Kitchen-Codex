// @vitest-environment jsdom
/**
 * KCI-01-F3 — authoritative application-owned discovery/import workflow through
 * the real mounted ShisoModal, real request adapters, real server turn/discovery
 * functions, real Recipe Grabber extraction and canonical Vault save authority.
 *
 * Only the native ChatGPT-plan loopback bridge is a local scripted HTTP server;
 * no live account, paid provider, external page fetch or production data is used.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShisoEntryProvider, useShiso } from '../../src/application-ui/shisoEntryPoints';
import { ShisoModal } from '../../src/components/ShisoModal';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { VaultAdapter } from '../../src/application/adapters/VaultAdapter';
import type { ObsidianRecipe } from '../../src/types';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { saveRecipeWithVaultAdapter } from '../../src/application/vaultRecipe';
import { parseObsidianRecipeMarkdown } from '../../src/utils/markdownParser';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { discoverRecipesOnServer, recipeCandidateId } from '../../server/recipeDiscovery';
import { grabRecipeFromWeb } from '../../server/recipeGrabber';
import { parseTextSelectionHeader } from '../../server/ai/parseSelectionMetadata';
import { getRegisteredProviders } from '../../server/ai/providerRegistry';
import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  refreshChatGptPlanCatalog,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import type {
  ShisoWorkingRecipeSaveRequest,
  ShisoWorkingRecipeSaveResult,
} from '../../src/application/shisoWorkingRecipe';

const TOKEN = 'c'.repeat(64);
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-6-luna';
const BOBBY_URL = 'https://www.example-kitchen.test/recipes/bobby-flay-burger';
const GORDON_URL = 'https://www.example-kitchen.test/recipes/gordon-ramsay-roast-chicken';
const BOBBY_ALT_URL = 'https://www.example-kitchen.test/recipes/bobby-flay-grilled-burger';
const WRONG_URL = 'https://www.example-kitchen.test/recipes/chef-example-burger';
const UNVERIFIED_URL = 'https://www.example-kitchen.test/recipes/unattributed-burger';
// The mounted workflow crosses React state plus several real loopback HTTP
// hops (turn, discovery, bridge research, grab, save). Under a loaded parallel
// suite the default 1s polling window can expire after the operation succeeded.
const WORKFLOW_WAIT = { timeout: 5_000 } as const;

interface BridgeInferRequest {
  readonly model?: string;
  readonly instructions?: string;
  readonly input?: ReadonlyArray<{ readonly role?: string; readonly content?: string }>;
}
interface BridgeResearchRequest {
  readonly model?: string;
  readonly input?: ReadonlyArray<{ readonly role?: string; readonly content?: string }>;
}

type ResearchReply =
  | {
      readonly kind: 'success';
      readonly candidates: ReadonlyArray<{ readonly url: string; readonly title?: string }>;
    }
  | {
      readonly kind: 'failure';
      readonly code: string;
      readonly message: string;
    }
  | { readonly kind: 'deferred' };

let bridgeServer: http.Server;
let bridgeUrl = '';
let inferScript: Array<string | ((body: BridgeInferRequest) => string)> = [];
let researchScript: ResearchReply[] = [];
let grabScript: Array<'success' | 'fail'> = [];
let bridgeModelsConnected = true;
let bridgePlanEnabled = true;
let bridgeModels = [MODEL];
let inferRequests: BridgeInferRequest[] = [];
let researchRequests: BridgeResearchRequest[] = [];
let modelCatalogRequests = 0;
let deferredResearchGate: { promise: Promise<void>; resolve: () => void; started: () => void } | null = null;

const HTML_BY_URL: Record<string, string> = {
  [BOBBY_URL]: recipeHtml({
    title: 'Bobby Flay Burger',
    author: 'Bobby Flay',
    ingredients: ['1 lb ground beef', '4 burger buns'],
    steps: ['Form the beef into patties.', 'Grill and assemble in buns.'],
    cuisine: 'American',
  }),
  [BOBBY_ALT_URL]: recipeHtml({
    title: 'Bobby Flay Grilled Burger',
    author: 'Bobby Flay',
    ingredients: ['2 lb ground beef', '4 brioche buns'],
    steps: ['Form the beef into patties.', 'Grill and assemble in brioche buns.'],
    cuisine: 'American',
  }),
  [GORDON_URL]: recipeHtml({
    title: 'Gordon Ramsay Roast Chicken',
    author: 'Gordon Ramsay',
    ingredients: ['1 whole chicken', '2 tbsp olive oil'],
    steps: ['Season the chicken.', 'Roast until crisp and rest before carving.'],
    cuisine: 'British',
  }),
  [WRONG_URL]: recipeHtml({
    title: 'Chef Example Burger',
    author: 'Chef Example',
    ingredients: ['1 lb ground beef', '4 burger buns'],
    steps: ['Form patties.', 'Grill and assemble.'],
    cuisine: 'American',
  }),
  [UNVERIFIED_URL]: recipeHtml({
    title: 'Unattributed Burger',
    author: null,
    ingredients: ['1 lb ground beef', '4 burger buns'],
    steps: ['Form patties.', 'Grill and assemble.'],
    cuisine: 'American',
  }),
};

function recipeHtml(input: {
  readonly title: string;
  readonly author: string | null;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
  readonly cuisine: string;
}): string {
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: input.title,
    description: `A published ${input.title} recipe.`,
    recipeYield: '4 servings',
    recipeCategory: 'Main Course',
    recipeCuisine: input.cuisine,
    prepTime: 'PT10M',
    cookTime: 'PT20M',
    recipeIngredient: input.ingredients,
    recipeInstructions: input.steps.map((text) => ({ '@type': 'HowToStep', text })),
  };
  if (input.author) jsonLd.author = { '@type': 'Person', name: input.author };
  return `<!doctype html><html><head><title>${input.title}</title><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head><body><h1>${input.title}</h1></body></html>`;
}

function json(res: http.ServerResponse, value: unknown) {
  if (res.writableEnded) return;
  const body = JSON.stringify(value);
  res.statusCode = 200;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeAll(async () => {
  bridgeServer = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      modelCatalogRequests += 1;
      json(res, {
        ok: true,
        connected: bridgeModelsConnected,
        planEnabled: bridgePlanEnabled,
        activeAccountKey: bridgeModelsConnected ? ACCOUNT : null,
        models: bridgeModelsConnected && bridgePlanEnabled
          ? bridgeModels.map((id) => ({ id, name: id }))
          : [],
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as BridgeInferRequest;
        inferRequests.push(body);
        const next = inferScript.shift();
        const text = typeof next === 'function'
          ? next(body)
          : next ?? JSON.stringify({ kind: 'reply', text: 'I will search the web for that recipe and import it.' });
        if (!text) {
          res.statusCode = 500;
          res.end();
          return;
        }
        json(res, {
          ok: true,
          value: { requestId: `infer-${inferRequests.length}`, model: MODEL, text, completed: true },
        });
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/research') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        void (async () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as BridgeResearchRequest;
          researchRequests.push(body);
          const reply = researchScript.shift() ?? { kind: 'failure' as const, code: 'USAGE_UNAVAILABLE', message: 'No search configured.' };
          if (reply.kind === 'deferred') {
            if (deferredResearchGate) {
              deferredResearchGate.started();
              await deferredResearchGate.promise;
            }
            json(res, {
              ok: true,
              value: { requestId: `research-${researchRequests.length}`, model: MODEL, text: '{}', citations: [], queries: [], searchRequests: 0, completed: true },
            });
            return;
          }
          if (reply.kind === 'failure') {
            json(res, { ok: false, error: { code: reply.code, message: reply.message, retryable: false } });
            return;
          }
          json(res, {
            ok: true,
            value: {
              requestId: `research-${researchRequests.length}`,
              model: MODEL,
              text: JSON.stringify({
                candidates: reply.candidates.map((candidate) => ({
                  url: candidate.url,
                  reason: 'Cited published recipe page.',
                })),
                limitations: [],
              }),
              citations: reply.candidates,
              queries: ['scripted recipe search'],
              searchRequests: 1,
              completed: true,
            },
          });
        })().catch(() => {
          try { res.destroy(); } catch { /* ignore */ }
        });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => bridgeServer.listen(0, '127.0.0.1', resolve));
  const address = bridgeServer.address();
  if (!address || typeof address === 'string') throw new Error('No bridge port.');
  bridgeUrl = `http://127.0.0.1:${address.port}`;
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, bridgeUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  await hydrateAiSelections({ get: async () => undefined });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
  await new Promise<void>((resolve) => bridgeServer.close(() => resolve()));
});

beforeEach(async () => {
  inferScript = [];
  researchScript = [];
  grabScript = [];
  bridgeModelsConnected = true;
  bridgePlanEnabled = true;
  bridgeModels = [MODEL];
  inferRequests = [];
  researchRequests = [];
  modelCatalogRequests = 0;
  deferredResearchGate = null;
  resetChatGptPlanCatalogForTests();
  await refreshChatGptPlanCatalog();
});

afterEach(() => cleanup());

function nativeSelection() {
  return parseTextSelectionHeader({
    'x-kitchen-ai-text-selection': JSON.stringify({
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: MODEL,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    }),
  });
}

function toolRequest(tool: string, args: Record<string, unknown>): string {
  return JSON.stringify({ kind: 'tool_request', tool, args });
}

function candidateFor(url: string, title: string) {
  return {
    candidate_id: recipeCandidateId(url),
    url,
    title,
    source_name: 'example-kitchen.test',
    selection_note: 'Cited published recipe page.',
    verification: 'provider_search_candidate' as const,
  };
}

function mountedNetwork() {
  const state = {
    turnCalls: [] as Array<Record<string, unknown>>,
    discoveryCalls: [] as Array<Record<string, unknown>>,
    grabCalls: [] as Array<Record<string, unknown>>,
    turnObservations: [] as Array<Record<string, unknown>>,
  };
  const post = async (path: string, body?: unknown, options?: { readonly signal?: AbortSignal }) => {
    const record = (body ?? {}) as Record<string, unknown>;
    if (path === '/api/shiso/turn') {
      state.turnCalls.push(record);
      const observation = record['observation'] as Record<string, unknown> | undefined;
      if (observation !== undefined) state.turnObservations.push(observation);
      const parsed = readShisoTurnRequest(body);
      if (!parsed) {
        return { status: 400, ok: false, data: { ok: false, code: 'invalid_request', message: 'Invalid turn request.' } };
      }
      const response = await runShisoTurn(parsed, {
        registry: getRegisteredProviders(),
        userSelection: nativeSelection() as never,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return { status: response.ok ? 200 : 429, ok: true, data: response };
    }
    if (path === '/api/shiso/recipe-discovery') {
      state.discoveryCalls.push(record);
      const result = await discoverRecipesOnServer(record, nativeSelection() as never, options?.signal);
      if (result.ok === true) return { status: 200, ok: true, data: result };
      const failure = result as {
        readonly code: string;
        readonly message: string;
        readonly aiAttempted: boolean;
      };
      const mapped = failure.code === 'web_unavailable'
        ? 'WEB_RESEARCH_UNAVAILABLE'
        : failure.code === 'no_candidates'
          ? 'NO_RECIPE_CANDIDATES'
          : failure.code === 'invalid_request'
            ? 'INVALID_RECIPE_DISCOVERY_REQUEST'
            : failure.code === 'cancelled'
              ? 'RECIPE_DISCOVERY_CANCELLED'
              : 'RECIPE_DISCOVERY_UNAVAILABLE';
      return {
        status: failure.code === 'cancelled' ? 503 : 200,
        ok: true,
        data: { ok: false, code: mapped, message: failure.message, aiAttempted: failure.aiAttempted },
      };
    }
    if (path === '/api/grab-recipe') {
      state.grabCalls.push(record);
      const scripted = grabScript.shift() ?? 'success';
      if (scripted === 'fail') {
        return {
          status: 502,
          ok: false,
          data: {
            success: false,
            code: 'PROVIDER_FAILURE',
            error: 'The extraction provider failed. Nothing was imported.',
            message: 'The extraction provider failed. Nothing was imported.',
          },
        };
      }
      const url = typeof record['url'] === 'string' ? record['url'] : '';
      const html = HTML_BY_URL[url];
      if (!html) {
        return {
          status: 422,
          ok: false,
          data: { success: false, code: 'EXTRACTION_FAILED', message: 'No recipe could be extracted from that page.' },
        };
      }
      try {
        const recipe = await grabRecipeFromWeb({ url, html }, nativeSelection() as never);
        if (recipe.extractionStatus === 'incomplete') {
          return {
            status: 200,
            ok: true,
            data: {
              success: false,
              status: 'incomplete',
              code: 'INCOMPLETE_EXTRACTION',
              message: 'Part of this recipe was recovered, but it is incomplete.',
              issues: recipe.extractionIssues ?? [],
              recipe,
            },
          };
        }
        return { status: 200, ok: true, data: { success: true, status: 'complete', recipe } };
      } catch {
        return {
          status: 422,
          ok: false,
          data: { success: false, code: 'EXTRACTION_FAILED', message: 'No usable recipe could be extracted.' },
        };
      }
    }
    return { status: 404, ok: false, data: undefined };
  };
  return {
    network: { post, get: post, request: post } as unknown as NetworkAdapter,
    state,
  };
}

function Host({
  network,
  onSaveWorkingRecipe,
  vaultScope = 'vault:kci01-f3',
  conversationKey = 'conv-kci01-f3',
}: {
  network: NetworkAdapter;
  onSaveWorkingRecipe: (input: ShisoWorkingRecipeSaveRequest) => Promise<ShisoWorkingRecipeSaveResult>;
  vaultScope?: string;
  conversationKey?: string;
}) {
  return (
    <ShisoEntryProvider>
      <HostInner
        network={network}
        onSaveWorkingRecipe={onSaveWorkingRecipe}
        vaultScope={vaultScope}
        conversationKey={conversationKey}
      />
    </ShisoEntryProvider>
  );
}

function HostInner({
  network,
  onSaveWorkingRecipe,
  vaultScope,
  conversationKey,
}: {
  network: NetworkAdapter;
  onSaveWorkingRecipe: (input: ShisoWorkingRecipeSaveRequest) => Promise<ShisoWorkingRecipeSaveResult>;
  vaultScope: string;
  conversationKey: string;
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
          vaultScope={vaultScope}
          measurementPreference="metric"
          activeConversationKeyOverride={conversationKey}
          onSaveWorkingRecipe={onSaveWorkingRecipe}
        />
      )}
    </>
  );
}

async function openAndSend(text: string) {
  fireEvent.click(screen.getByText('open global'));
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), WORKFLOW_WAIT);
  fireEvent.change(screen.getByPlaceholderText(/Describe the recipe|Ask Shiso/), { target: { value: text } });
  fireEvent.click(screen.getByText('Send'));
}

async function send(text: string) {
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), WORKFLOW_WAIT);
  fireEvent.change(screen.getByPlaceholderText(/Describe the recipe|Ask Shiso/), { target: { value: text } });
  fireEvent.click(screen.getByText('Send'));
}

async function waitIdle() {
  await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), WORKFLOW_WAIT);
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

describe('KCI-01-F3 — authoritative mounted SHISO discovery/import workflow', () => {
  it('1. executes Bobby Flay discovery, import, author verification and explicit canonical Save despite a conversational promise', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    inferScript = ['I will search the web for a Bobby Flay recipe and import it now.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/Bobby Flay/);
    expect(state.discoveryCalls[0]).toMatchObject({ requested_author: 'Bobby Flay' });
    expect(state.grabCalls).toHaveLength(1);
    expect(state.grabCalls[0]?.['url']).toBe(BOBBY_URL);
    expect(savedRequests[0]?.preparedRecipe?.frontmatter).toMatchObject({
      source_url: BOBBY_URL,
      author: 'Bobby Flay',
    });
    expect(files.has('Bobby Flay Burger.md')).toBe(true);
    const markdown = files.get('Bobby Flay Burger.md')!;
    expect(markdown).toContain(`source_url: ${BOBBY_URL}`);
    expect(markdown).toContain('author: Bobby Flay');
    expect(markdown).toContain('1 lb ground beef');
    expect(markdown).not.toContain('codex_generated: true');
    expect(savedRequests).toHaveLength(1);
    expect(inferRequests).toHaveLength(1);
    expect(await screen.findByTestId('shiso-saved-recipe')).toBeTruthy();
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
    expect(document.body.textContent).not.toMatch(/I will search the web/i);
  });

  it('2. executes Gordon Ramsay discovery/import without canonical Save under Don\'t save it yet', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: GORDON_URL, title: 'Gordon Ramsay Roast Chicken | Example Kitchen' }] }];
    inferScript = ['I will search the web for a Gordon Ramsay chicken recipe and import it for review.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend("Find a Gordon Ramsay chicken recipe online and import it for review. Don't save it yet.");

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    await waitIdle();
    expect(workspace.textContent).toContain('Gordon Ramsay Roast Chicken');
    expect(workspace.textContent).toContain('Working recipe');
    expect(workspace.textContent).toMatch(/Author verified: source authorship \(Gordon Ramsay\) matches the requested author Gordon Ramsay/);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/Gordon Ramsay.*chicken recipe/i);
    expect(state.discoveryCalls[0]).toMatchObject({ requested_author: 'Gordon Ramsay' });
    expect(state.grabCalls).toHaveLength(1);
    expect(state.grabCalls[0]?.['url']).toBe(GORDON_URL);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(screen.queryByTestId('shiso-saved-recipe')).toBeNull();
    expect(document.body.textContent).not.toMatch(/saved successfully/i);
  });

  it('3. recovers from an empty discovery argument object using the trusted objective query', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    inferScript = [JSON.stringify({ kind: 'tool_request', tool: 'discover_recipes', args: {} })];
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/Bobby Flay/);
    expect(state.grabCalls).toHaveLength(1);
    expect(state.grabCalls[0]?.['url']).toBe(BOBBY_URL);
    expect(document.body.textContent).not.toMatch(/A recipe discovery query is required/i);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
  });

  it('4. recovers from a malformed discovery query object using the trusted objective query', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: GORDON_URL, title: 'Gordon Ramsay Roast Chicken | Example Kitchen' }] }];
    inferScript = [JSON.stringify({ kind: 'tool_request', tool: 'discover_recipes', args: { query: { text: 'nonsense' } } })];
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend("Find a Gordon Ramsay chicken recipe online and import it for review. Don't save it yet.");

    await screen.findByTestId('shiso-working-recipe-workspace');
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/Gordon Ramsay.*chicken recipe/i);
    expect(state.grabCalls).toEqual([{ url: GORDON_URL }]);
    expect(savedRequests).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/A recipe discovery query is required/i);
  });

  it('5. reports genuine provider unavailability accurately and preserves the pending objective', async () => {
    bridgeModelsConnected = false;
    bridgePlanEnabled = false;
    resetChatGptPlanCatalogForTests();
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitIdle();
    expect(researchRequests).toHaveLength(0);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    expect(document.body.textContent).toMatch(/no eligible account|not connected|cannot be verified/i);
    expect(document.body.textContent).toMatch(/No search or recipe import was performed|No candidate was imported/i);
    expect(document.body.textContent).not.toMatch(/imported "|saved successfully|candidate found/i);
  });

  it('6. retries a failed discovery on explicit "retry" and completes discovery/import/save', async () => {
    researchScript = [
      { kind: 'failure', code: 'USAGE_UNAVAILABLE', message: 'Plan usage temporarily unavailable.' },
      { kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] },
    ];
    inferScript = [
      'I will search the web for a Bobby Flay recipe and import it.',
      'I will retry the search and import.',
    ];
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitIdle();
    expect(researchRequests).toHaveLength(1);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    expect(document.body.textContent).toMatch(/temporarily unavailable|could not complete/i);
    expect(document.body.textContent).toMatch(/No candidate was imported/i);

    await send('retry');
    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(researchRequests).toHaveLength(2);
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.grabCalls).toHaveLength(1);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
  });

  it('16b. renders distinct URL-derived recipe labels with visible ordered numbers when citation titles are missing', async () => {
    researchScript = [
      { kind: 'success', candidates: [{ url: BOBBY_URL }, { url: BOBBY_ALT_URL }] },
      { kind: 'success', candidates: [{ url: BOBBY_URL }, { url: BOBBY_ALT_URL }] },
    ];
    grabScript = ['fail', 'fail'];
    inferScript = ['I will search and import.'];
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay and import it for review.');
    await waitIdle();
    expect(state.discoveryCalls.length).toBeGreaterThanOrEqual(1);
    const body = document.body.textContent ?? '';
    expect(body).toMatch(/1\.\s*Bobby Flay Burger\s*—\s*example-kitchen\.test/);
    expect(body).toMatch(/2\.\s*Bobby Flay Grilled Burger\s*—\s*example-kitchen\.test/);
    expect(screen.getAllByRole('link', { name: /Bobby Flay Burger/ }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByRole('link', { name: /Bobby Flay Grilled Burger/ }).length).toBeGreaterThanOrEqual(1);
    expect(savedRequests).toHaveLength(0);
  });

  it('7. retries a failed import after discovery without repeating the completed discovery', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    grabScript = ['fail'];
    inferScript = [
      'I will search the web for a Bobby Flay recipe and import it.',
      'I will retry the import.',
    ];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(document.body.textContent).toMatch(/Failed or outstanding observations|could not be imported|Nothing was imported/i);

    await send('try again');
    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(2);
    expect(files.has('Bobby Flay Burger.md')).toBe(true);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
  });

  it('8. imports a direct owner recipe URL without discovery and leaves it unsaved', async () => {
    inferScript = ['I will import that recipe.'];
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend(`Import this recipe: ${GORDON_URL}`);

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    await waitIdle();
    expect(workspace.textContent).toContain('Gordon Ramsay Roast Chicken');
    expect(state.discoveryCalls).toHaveLength(0);
    expect(state.grabCalls).toEqual([{ url: GORDON_URL }]);
    expect(savedRequests).toHaveLength(0);
    expect(screen.queryByTestId('shiso-saved-recipe')).toBeNull();
  });

  it('9. refuses wrong or unverified named-author imports without creating a working recipe or saving', async () => {
    researchScript = [
      { kind: 'success', candidates: [{ url: WRONG_URL, title: 'Chef Example Burger' }] },
      { kind: 'success', candidates: [{ url: UNVERIFIED_URL, title: 'Unattributed Burger' }] },
    ];
    inferScript = ['I will search and import the recipe.', 'I will search and import the recipe.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Find a recipe by Bobby Flay online and import it for review. Don\'t save it yet.');

    await waitIdle();
    expect(state.grabCalls).toHaveLength(1);
    expect(state.grabCalls[0]?.['url']).toBe(WRONG_URL);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
    expect(document.body.textContent).toMatch(/Chef Example/);
    expect(document.body.textContent).toMatch(/Bobby Flay/);
    expect(document.body.textContent).toMatch(/Nothing was imported or saved/i);
    expect(document.body.textContent).not.toMatch(/saved successfully/i);

    cleanup();
    const second = mountedNetwork();
    const secondVault = memoryVault();
    render(<Host network={second.network} onSaveWorkingRecipe={secondVault.onSaveWorkingRecipe} />);
    await openAndSend('Find a recipe by Bobby Flay online and import it for review. Don\'t save it yet.');
    await waitIdle();
    expect(second.state.grabCalls).toHaveLength(1);
    expect(secondVault.savedRequests).toHaveLength(0);
    expect(secondVault.files.size).toBe(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
    expect(document.body.textContent).toMatch(/could not be (?:established|verified)|unverified/i);
    expect(document.body.textContent).not.toMatch(/saved successfully/i);
  });

  it('10. cancels an in-flight discovery without importing or saving late results', async () => {
    const gate = deferred();
    deferredResearchGate = { promise: gate.promise, resolve: gate.resolve, started: () => undefined };
    researchScript = [{ kind: 'deferred' }];
    inferScript = ['I will search the web for a Bobby Flay recipe and import it.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(researchRequests).toHaveLength(1), WORKFLOW_WAIT);
    const stop = await screen.findByTestId('shiso-stop');
    fireEvent.click(stop);
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), WORKFLOW_WAIT);
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(document.body.textContent).toMatch(/stopped|cancelled/i);
  });

  it('11. isolates pending discovery objectives/candidates across conversation and Vault scopes', async () => {
    researchScript = [{ kind: 'failure', code: 'USAGE_UNAVAILABLE', message: 'Plan usage temporarily unavailable.' }];
    inferScript = ['I will search the web for a Bobby Flay recipe and import it.', 'I will retry.'];
    const { network, state } = mountedNetwork();
    const { savedRequests, onSaveWorkingRecipe } = memoryVault();
    const rendered = render(
      <Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} vaultScope="vault:a" conversationKey="conv-a" />,
    );
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');
    await waitIdle();
    const discoveriesBefore = state.discoveryCalls.length;
    expect(discoveriesBefore).toBe(1);
    expect(savedRequests).toHaveLength(0);

    rendered.rerender(
      <Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} vaultScope="vault:b" conversationKey="conv-b" />,
    );
    await waitFor(() => expect(screen.queryByTestId('shiso-progress')).toBeNull(), WORKFLOW_WAIT);
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    await send('retry');
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(discoveriesBefore);
    expect(state.grabCalls).toHaveLength(0);
    expect(savedRequests).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);
  });

  it('12. prevents duplicate import and duplicate canonical save execution', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    const duplicateSave = '{"kind":"tool_request","tool":"save_working_recipe","args":{}}';
    const candidateId = recipeCandidateId(BOBBY_URL);
    inferScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe' }),
      toolRequest('import_recipe', { candidate_id: candidateId }),
      duplicateSave,
      duplicateSave,
    ];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(1);
    expect(savedRequests).toHaveLength(1);
    expect(files.size).toBe(1);
    expect(inferRequests.length).toBeLessThanOrEqual(4);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);

    cleanup();
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    inferScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe' }),
      toolRequest('import_recipe', { candidate_id: candidateId }),
      toolRequest('import_recipe', { candidate_id: candidateId }),
    ];
    const second = mountedNetwork();
    const secondVault = memoryVault();
    render(<Host network={second.network} onSaveWorkingRecipe={secondVault.onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');
    await waitFor(() => expect(secondVault.savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(second.state.discoveryCalls).toHaveLength(1);
    expect(second.state.grabCalls).toHaveLength(1);
    expect(secondVault.files.has('Bobby Flay Burger.md')).toBe(true);
  });

  it('13. leaves ordinary recipe creation and non-discovery conversation paths unchanged', async () => {
    const { network, state } = mountedNetwork();
    const { onSaveWorkingRecipe } = memoryVault();
    // This mounted network intentionally has no /api/recipes/generate route, so
    // an ordinary creation request must enter the existing creation workflow,
    // not the discovery/import workflow.
    inferScript = ['Soup is a fine dinner idea.'];
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await send('What should I cook tonight?');
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(0);
    expect(state.grabCalls).toHaveLength(0);
    expect(document.body.textContent).toContain('Soup is a fine dinner idea.');
  });

  it('13b. leaves the existing Create-for-Me creation workflow untouched', async () => {
    const base = mountedNetwork();
    const generateBodies: Array<Record<string, unknown>> = [];
    const network = {
      post: async (path: string, body?: unknown, options?: { readonly signal?: AbortSignal }) => {
        if (path === '/api/recipes/generate') {
          generateBodies.push((body ?? {}) as Record<string, unknown>);
          return {
            status: 200,
            ok: true,
            data: {
              draft: {
                title: 'Spicy Mexican Chicken Casserole',
                description: 'A baked, spicy casserole.',
                servings: 6,
                cuisine: 'Mexican',
                ingredients: [
                  { amount: 2, unit: 'lb', name: 'chicken', preparation: 'cubed' },
                  { amount: 1, unit: 'cup', name: 'cheese' },
                ],
                steps: [
                  { text: 'Season and brown the chicken.' },
                  { text: 'Bake until cooked through.' },
                ],
              },
              provenance: { generated: true, providerId: 'openrouter', model: 'selected-model' },
            },
          };
        }
        return base.network.post(path, body, options);
      },
      get: base.network.get,
      request: base.network.request,
    } as unknown as NetworkAdapter;
    const { onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    fireEvent.click(screen.getByText('open global'));
    await waitIdle();
    fireEvent.change(screen.getByPlaceholderText(/Describe the recipe|Ask Shiso/), {
      target: { value: 'Create a spicy Mexican chicken casserole for six people.' },
    });
    fireEvent.click(screen.getByText('Send'));

    const draft = await screen.findByTestId('shiso-created-recipe-draft');
    expect(draft.textContent).toContain('Spicy Mexican Chicken Casserole');
    expect(draft.textContent).toContain('Serves 6');
    expect(generateBodies).toHaveLength(1);
    expect(generateBodies[0]).toMatchObject({ constraints: { servings: 6 } });
    expect(base.state.discoveryCalls).toHaveLength(0);
    expect(base.state.grabCalls).toHaveLength(0);
    expect(screen.queryByTestId('shiso-saved-recipe')).toBeNull();
  });

  it('14. resumes after a failed canonical Save without repeating discovery or import', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' }] }];
    inferScript = [
      'I will search the web for a Bobby Flay recipe and import it.',
      'I will retry the save.',
    ];
    const baseVault = memoryVault();
    let saveAttempts = 0;
    const onSaveWorkingRecipe = async (input: ShisoWorkingRecipeSaveRequest): Promise<ShisoWorkingRecipeSaveResult> => {
      saveAttempts += 1;
      if (saveAttempts === 1) throw new Error('Simulated Vault write failure.');
      return baseVault.onSaveWorkingRecipe(input);
    };
    const { network, state } = mountedNetwork();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');

    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(1);
    expect(saveAttempts).toBe(1);
    expect(baseVault.savedRequests).toHaveLength(0);
    expect(baseVault.files.size).toBe(0);
    expect(screen.getByTestId('shiso-working-recipe-workspace')).toBeTruthy();
    expect(document.body.textContent).toMatch(/Simulated Vault write failure|could not be saved|did not complete/i);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);

    await send('retry');
    await waitFor(() => expect(baseVault.savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(saveAttempts).toBe(2);
    // The retry bound Save to the already-imported working recipe revision and
    // did not repeat provider discovery or Recipe Grabber extraction.
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(1);
    expect(baseVault.files.has('Bobby Flay Burger.md')).toBe(true);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
  });

  it('15. repairs malformed/empty import_recipe arguments from the trusted objective instead of surfacing an import refusal', async () => {
    researchScript = [{ kind: 'success', candidates: [{ url: GORDON_URL, title: 'Gordon Ramsay Roast Chicken | Example Kitchen' }] }];
    inferScript = [toolRequest('import_recipe', {})];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend("Find a Gordon Ramsay chicken recipe online and import it for review. Don't save it yet.");

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    await waitIdle();
    expect(workspace.textContent).toContain('Gordon Ramsay Roast Chicken');
    expect(workspace.textContent).toMatch(/Author verified: source authorship \(Gordon Ramsay\) matches the requested author Gordon Ramsay/);
    expect(state.discoveryCalls).toHaveLength(1);
    expect(String(state.discoveryCalls[0]?.['query'])).toMatch(/Gordon Ramsay.*chicken recipe/i);
    expect(state.grabCalls).toEqual([{ url: GORDON_URL }]);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(document.body.textContent).not.toMatch(/A candidate or direct recipe URL is required|A recipe discovery query is required/i);
  });

  it('16. honors an explicit random-selection request among eligible cited candidates through import and canonical Save', async () => {
    researchScript = [{
      kind: 'success',
      candidates: [
        { url: BOBBY_URL, title: 'Bobby Flay Burger | Example Kitchen' },
        { url: BOBBY_ALT_URL, title: 'Bobby Flay Grilled Burger | Example Kitchen' },
      ],
    }];
    inferScript = ['I will search the web for a Bobby Flay recipe and import it.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      await openAndSend('Search the web for a recipe by Bobby Flay, pick a random one and import to Vault.');
      await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
      await waitIdle();
      expect(state.discoveryCalls).toHaveLength(2);
      expect(state.grabCalls).toEqual([{ url: BOBBY_ALT_URL }]);
      expect(savedRequests[0]?.preparedRecipe?.frontmatter).toMatchObject({
        source_url: BOBBY_ALT_URL,
        author: 'Bobby Flay',
      });
      expect(files.has('Bobby Flay Grilled Burger.md')).toBe(true);
      expect(files.size).toBe(1);
      expect(await screen.findByTestId('shiso-saved-recipe')).toBeTruthy();
    } finally {
      random.mockRestore();
    }
  });
});
