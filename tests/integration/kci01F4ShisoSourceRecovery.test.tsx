// @vitest-environment jsdom
/**
 * KCI-01-F4 — mounted regression coverage for intelligent source recovery.
 *
 * Exercises the real mounted ShisoModal, real turn/discovery server handlers,
 * real Recipe Grabber extraction and canonical Vault persistence through the
 * local scripted ChatGPT-plan loopback bridge. No live provider/account/page
 * fetch is used; fixtures reproduce the observed live failure structures
 * (HTTP 403 WAF block, incomplete JSON-LD extraction without instructions,
 * unsupported page extraction and canonical readback failure).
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
import { saveGeneratedRecipeToVault } from '../../src/application/createForMe';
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

const TOKEN = 'd'.repeat(64);
const ACCOUNT = 'acct_abcdef0123456789abcdef0123456789';
const MODEL = 'gpt-6-luna';
const BLOCKED_URL = 'https://blocked-kitchen.test/recipes/bobby-flay-burger';
const BLOCKED_SAME_SOURCE_URL = 'https://blocked-kitchen.test/recipes/bobby-flay-burger-alt';
const UNAVAILABLE_URL = 'https://unavailable-kitchen.test/recipes/bobby-flay-burger';
const UNSUPPORTED_URL = 'https://unsupported-kitchen.test/recipes/bobby-flay-burger';
const PARTIAL_URL = 'https://partial-kitchen.test/recipes/bobby-flay-burger';
const PARTIAL_ALT_URL = 'https://partial-kitchen.test/recipes/bobby-flay-burger-alt';
const COMPLETE_URL = 'https://complete-kitchen.test/recipes/bobby-flay-burger';
const RECOVERED_URL = 'https://recovered-kitchen.test/recipes/bobby-flay-burger';
const MANUAL_INCOMPLETE_URL = 'https://manual-kitchen.test/recipes/unfinished-lasagna';
const VERIFY_URL = 'https://verify-kitchen.test/recipes/bobby-flay-burger';
const WORKFLOW_WAIT = { timeout: 8_000 } as const;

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
      readonly candidates: ReadonlyArray<{ readonly url: string; readonly title: string }>;
    }
  | { readonly kind: 'failure'; readonly code: string; readonly message: string };

let bridgeServer: http.Server;
let bridgeUrl = '';
let inferScript: Array<string | ((body: BridgeInferRequest) => string)> = [];
let researchScript: ResearchReply[] = [];
let researchRequests: BridgeResearchRequest[] = [];

function completePage(input: {
  readonly title: string;
  readonly author: string;
  readonly ingredients: readonly string[];
  readonly steps: readonly string[];
  readonly cuisine: string;
}): string {
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: input.title,
    description: `A published ${input.title} recipe.`,
    recipeYield: '4 servings',
    recipeCategory: 'Main Course',
    recipeCuisine: input.cuisine,
    prepTime: 'PT10M',
    cookTime: 'PT20M',
    author: { '@type': 'Person', name: input.author },
    recipeIngredient: input.ingredients,
    recipeInstructions: input.steps.map((text) => ({ '@type': 'HowToStep', text })),
  };
  return `<!doctype html><html><head><title>${input.title}</title><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head><body><h1>${input.title}</h1></body></html>`;
}

/** Mirrors the Gordon Ramsay Jerk Chicken failure: JSON-LD ingredients, no instructions, no semantic method. */
function incompletePage(input: {
  readonly title: string;
  readonly author: string | null;
  readonly ingredients: readonly string[];
}): string {
  const jsonLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: input.title,
    description: `A published ${input.title} page.`,
    recipeYield: '4 servings',
    recipeIngredient: input.ingredients,
  };
  if (input.author) jsonLd['author'] = { '@type': 'Person', name: input.author };
  return `<!doctype html><html><head><title>${input.title}</title><script type="application/ld+json">${JSON.stringify(jsonLd)}</script></head><body><h1>${input.title}</h1><p>${input.title}</p></body></html>`;
}

const HTML_BY_URL: Record<string, string> = {
  [BLOCKED_SAME_SOURCE_URL]: incompletePage({
    title: 'Bobby Flay Unfinished Burger',
    author: 'Bobby Flay',
    ingredients: ['1 lb ground beef', '4 burger buns'],
  }),
  [PARTIAL_URL]: incompletePage({
    title: 'Bobby Flay Partial Burger',
    author: 'Bobby Flay',
    ingredients: ['1 lb ground beef', '4 burger buns'],
  }),
  [PARTIAL_ALT_URL]: incompletePage({
    title: 'Bobby Flay Partial Alt Burger',
    author: 'Bobby Flay',
    ingredients: ['1 lb ground beef', '4 burger buns'],
  }),
  [COMPLETE_URL]: completePage({
    title: 'Bobby Flay Complete Burger',
    author: 'Bobby Flay',
    ingredients: ['1 lb ground beef', '4 burger buns', '2 slices cheddar'],
    steps: ['Form the beef into patties.', 'Grill and assemble in buns.'],
    cuisine: 'American',
  }),
  [RECOVERED_URL]: completePage({
    title: 'Bobby Flay Recovered Burger',
    author: 'Bobby Flay',
    ingredients: ['1.5 lb ground beef', '4 sesame buns', '2 slices cheddar'],
    steps: ['Form the beef into patties.', 'Grill, top with cheddar and assemble in buns.'],
    cuisine: 'American',
  }),
  [MANUAL_INCOMPLETE_URL]: incompletePage({
    title: 'Unfinished Lasagna',
    author: null,
    ingredients: ['2 cups ricotta', '12 lasagna noodles'],
  }),
  [VERIFY_URL]: completePage({
    title: 'Bobby Flay Verified Burger',
    author: 'Bobby Flay',
    ingredients: ['1 lb ground beef', '4 burger buns'],
    steps: ['Form the beef into patties.', 'Grill and assemble in buns.'],
    cuisine: 'American',
  }),
};

function json(res: http.ServerResponse, value: unknown) {
  if (res.writableEnded) return;
  const body = JSON.stringify(value);
  res.statusCode = 200;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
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
      json(res, {
        ok: true,
        connected: true,
        planEnabled: true,
        activeAccountKey: ACCOUNT,
        models: [{ id: MODEL, name: MODEL }],
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as BridgeInferRequest;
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
          value: { requestId: `infer-${Date.now()}`, model: MODEL, text, completed: true },
        });
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/research') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as BridgeResearchRequest;
        researchRequests.push(body);
        const reply = researchScript.shift();
        if (!reply) {
          json(res, {
            ok: false,
            error: { code: 'USAGE_UNAVAILABLE', message: 'No search configured.', retryable: false },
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
            requestId: `research-${Date.now()}`,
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
  researchRequests = [];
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

function mountedNetwork() {
  const state = {
    turnCalls: [] as Array<Record<string, unknown>>,
    discoveryCalls: [] as Array<Record<string, unknown>>,
    grabCalls: [] as Array<Record<string, unknown>>,
  };
  const post = async (path: string, body?: unknown, options?: { readonly signal?: AbortSignal }) => {
    const record = (body ?? {}) as Record<string, unknown>;
    if (path === '/api/shiso/turn') {
      state.turnCalls.push(record);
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
      const failure = result as { readonly code: string; readonly message: string; readonly aiAttempted: boolean };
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
      const url = typeof record['url'] === 'string' ? record['url'] : '';
      if (url === BLOCKED_URL) {
        return {
          status: 403,
          ok: false,
          data: {
            success: false,
            code: 'WAF_PROTECTION_BLOCKED',
            error: 'This recipe website refused access.',
            message: 'This recipe website refused access. Nothing was imported.',
          },
        };
      }
      if (url === UNAVAILABLE_URL) {
        return {
          status: 504,
          ok: false,
          data: {
            success: false,
            code: 'FETCH_TIMEOUT',
            error: 'The recipe website did not respond in time.',
            message: 'The recipe website did not respond in time. Nothing was imported.',
          },
        };
      }
      if (url === UNSUPPORTED_URL) {
        return {
          status: 422,
          ok: false,
          data: {
            success: false,
            code: 'EXTRACTION_FAILED',
            message: 'We could not extract a usable recipe from this page.',
          },
        };
      }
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
  return { network: { post, get: post, request: post } as unknown as NetworkAdapter, state };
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
          vaultScope="vault:kci01-f4"
          measurementPreference="metric"
          activeConversationKeyOverride="conv-kci01-f4"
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
    await saveGeneratedRecipeToVault(vault, recipe);
    const path = recipe.filePath || recipe.fileName || `${recipe.title}.md`;
    const markdown = await vault.readText(path);
    const parsed: ObsidianRecipe = parseObsidianRecipeMarkdown(markdown, path.split('/').pop()!, path);
    return { recipe: { ...parsed, id: recipe.id, rawMarkdown: markdown } };
  };
  return { vault, files, savedRequests, onSaveWorkingRecipe };
}

describe('KCI-01-F4 — mounted intelligent source recovery regression coverage', () => {
  it('automatically falls back across 403 WAF, timeout, incomplete extraction and same-source candidates, preferring a diverse source and saving only the complete verified recipe', async () => {
    researchScript = [{
      kind: 'success',
      candidates: [
        { url: BLOCKED_URL, title: 'Bobby Flay Burger | Blocked Kitchen' },
        { url: BLOCKED_SAME_SOURCE_URL, title: 'Bobby Flay Unfinished Burger | Blocked Kitchen' },
        { url: UNAVAILABLE_URL, title: 'Bobby Flay Burger | Unavailable Kitchen' },
        { url: PARTIAL_URL, title: 'Bobby Flay Partial Burger | Partial Kitchen' },
        { url: COMPLETE_URL, title: 'Bobby Flay Complete Burger | Complete Kitchen' },
      ],
    }];
    inferScript = ['I will search the web for a Bobby Flay recipe and import it now.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay and import to Vault.');

    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    // The second blocked-kitchen.test candidate is deferred while a diverse
    // source from the first failure remains available; the complete candidate
    // succeeds before the same-source fallback is ever needed.
    expect(state.grabCalls.map((call) => call['url'])).toEqual([
      BLOCKED_URL,
      UNAVAILABLE_URL,
      PARTIAL_URL,
      COMPLETE_URL,
    ]);
    expect(savedRequests).toHaveLength(1);
    expect(savedRequests[0]?.preparedRecipe?.title).toBe('Bobby Flay Complete Burger');
    expect(files.size).toBe(1);
    expect(files.has('Bobby Flay Complete Burger.md')).toBe(true);
    const markdown = files.get('Bobby Flay Complete Burger.md')!;
    expect(markdown).toContain(`source_url: ${COMPLETE_URL}`);
    expect(markdown).toContain('author: Bobby Flay');
    expect(markdown).toContain('2 slices cheddar');
    expect(markdown).toContain('Grill and assemble in buns.');
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
    expect(screen.getByTestId('shiso-saved-recipe').textContent).toContain('Bobby Flay Complete Burger');
    expect(screen.getByTestId('shiso-saved-recipe').textContent).not.toMatch(/Bobby Flay Partial Burger|Bobby Flay Unfinished Burger/);
  });

  it('persists blocked, unsupported and incomplete attempts across turns; explicit retry performs one refined discovery preserving author/dish constraints and excluding rejected sources', async () => {
    researchScript = [
      {
        kind: 'success',
        candidates: [
          { url: BLOCKED_URL, title: 'Bobby Flay Burger | Blocked Kitchen' },
          { url: UNSUPPORTED_URL, title: 'Bobby Flay Burger | Unsupported Kitchen' },
          { url: PARTIAL_URL, title: 'Bobby Flay Partial Burger | Partial Kitchen' },
        ],
      },
      {
        kind: 'success',
        candidates: [
          // Refined results may repeat rejected URLs/sources; the application
          // must filter them and import only the fresh eligible candidate.
          { url: BLOCKED_URL, title: 'Bobby Flay Burger | Blocked Kitchen' },
          { url: UNSUPPORTED_URL, title: 'Bobby Flay Burger | Unsupported Kitchen' },
          { url: PARTIAL_URL, title: 'Bobby Flay Partial Burger | Partial Kitchen' },
          { url: RECOVERED_URL, title: 'Bobby Flay Recovered Burger | Recovered Kitchen' },
        ],
      },
    ];
    inferScript = [
      'I will search the web for a Bobby Flay recipe and import it now.',
      'I will retry the search and import.',
    ];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay and import to Vault.');

    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls.map((call) => call['url'])).toEqual([
      BLOCKED_URL,
      UNSUPPORTED_URL,
      PARTIAL_URL,
    ]);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(screen.queryByTestId('shiso-working-recipe-workspace')).toBeNull();
    expect(document.body.textContent).toMatch(/none produced a complete verified recipe/i);
    expect(document.body.textContent).toMatch(/Nothing was saved/i);
    expect(document.body.textContent).toMatch(/retry/i);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);

    await send('retry');
    await waitFor(() => expect(savedRequests).toHaveLength(1), WORKFLOW_WAIT);
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(2);
    const refinedQuery = String(state.discoveryCalls[1]?.['query']);
    expect(refinedQuery).toContain('Bobby Flay');
    expect(refinedQuery).toMatch(/recipe/i);
    expect(refinedQuery).toContain('-site:blocked-kitchen.test');
    expect(refinedQuery).toContain('-site:unsupported-kitchen.test');
    expect(refinedQuery).toContain('-site:partial-kitchen.test');
    expect(refinedQuery.length).toBeLessThanOrEqual(500);
    expect(state.discoveryCalls[1]).toMatchObject({ requested_author: 'Bobby Flay' });
    expect(state.grabCalls).toHaveLength(4);
    expect(state.grabCalls[3]?.['url']).toBe(RECOVERED_URL);
    expect(files.has('Bobby Flay Recovered Burger.md')).toBe(true);
    expect(savedRequests).toHaveLength(1);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
  });

  it('bounds refined discovery to one round and never repeats rejected candidates or sources on further explicit retries', async () => {
    researchScript = [
      {
        kind: 'success',
        candidates: [{ url: PARTIAL_URL, title: 'Bobby Flay Partial Burger | Partial Kitchen' }],
      },
      {
        kind: 'success',
        candidates: [
          { url: PARTIAL_URL, title: 'Bobby Flay Partial Burger | Partial Kitchen' },
          { url: PARTIAL_ALT_URL, title: 'Bobby Flay Partial Alt Burger | Partial Kitchen' },
        ],
      },
      {
        kind: 'success',
        candidates: [{ url: RECOVERED_URL, title: 'Bobby Flay Recovered Burger | Recovered Kitchen' }],
      },
    ];
    inferScript = [
      'I will search the web for a Bobby Flay recipe and import it now.',
      'I will retry.',
      'I will retry.',
    ];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay and import to Vault.');

    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls.map((call) => call['url'])).toEqual([PARTIAL_URL]);

    await send('retry');
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.grabCalls.map((call) => call['url'])).toEqual([PARTIAL_URL]);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(document.body.textContent).toMatch(/The search provider returned only recipe pages from excluded publishers\. No candidate was imported\./i);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);

    await send('retry');
    await waitIdle();
    expect(state.discoveryCalls).toHaveLength(2);
    expect(state.grabCalls.map((call) => call['url'])).toEqual([PARTIAL_URL]);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(document.body.textContent).toMatch(/No further automatic retry or refined discovery is available/i);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);
  });

  it('preserves an incomplete direct owner URL import as an incomplete unsaved working recipe for review and refuses automatic Save', async () => {
    inferScript = ['I will import that recipe.'];
    const { network, state } = mountedNetwork();
    const { files, savedRequests, onSaveWorkingRecipe } = memoryVault();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend(`Import this recipe and save it to Vault: ${MANUAL_INCOMPLETE_URL}`);

    const workspace = await screen.findByTestId('shiso-working-recipe-workspace');
    await waitIdle();
    expect(workspace.textContent).toContain('Unfinished Lasagna');
    expect(state.discoveryCalls).toHaveLength(0);
    expect(state.grabCalls.map((call) => call['url'])).toEqual([MANUAL_INCOMPLETE_URL]);
    expect(savedRequests).toHaveLength(0);
    expect(files.size).toBe(0);
    expect(screen.queryByTestId('shiso-saved-recipe')).toBeNull();
    expect(workspace.textContent).toMatch(/incomplete|No cooking instructions/i);
    expect(document.body.textContent).toMatch(/INCOMPLETE/i);
    expect(document.body.textContent).toMatch(/Nothing was saved/i);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);
  });

  it('requires canonical Vault readback before reporting save success, then resumes the explicit retry after a failed save without reimporting', async () => {
    researchScript = [{
      kind: 'success',
      candidates: [{ url: VERIFY_URL, title: 'Bobby Flay Verified Burger | Verify Kitchen' }],
    }];
    inferScript = [
      'I will search the web for a Bobby Flay recipe and import it to Vault.',
      'I will retry the save.',
    ];
    const files = new Map<string, string>();
    let corruptNextReadback = true;
    const vault = {
      listMarkdownFiles: async () => Array.from(files.keys()).map((path) => ({ path, name: path.split('/').pop()! })),
      readText: async (path: string) => {
        const content = files.get(path) ?? '';
        if (corruptNextReadback && files.has(path)) {
          corruptNextReadback = false;
          // Simulate a Vault whose readback does not match what was written.
          files.delete(path);
          return `${content}\nCORRUPTED`;
        }
        return content;
      },
      writeText: async (path: string, content: string) => { files.set(path, content); },
      delete: async (path: string) => { files.delete(path); },
      exists: async (path: string) => files.has(path),
      writeTextIfUnchanged: async () => { throw new Error('not used'); },
      writeTextGuarded: async () => { throw new Error('not used'); },
    } as unknown as VaultAdapter;
    const saveAttempts: ShisoWorkingRecipeSaveRequest[] = [];
    const onSaveWorkingRecipe = async (input: ShisoWorkingRecipeSaveRequest): Promise<ShisoWorkingRecipeSaveResult> => {
      saveAttempts.push(input);
      const recipe = input.preparedRecipe;
      if (!recipe) throw new Error('Expected prepared imported recipe.');
      await saveGeneratedRecipeToVault(vault, recipe);
      const path = recipe.filePath || recipe.fileName || `${recipe.title}.md`;
      const markdown = await vault.readText(path);
      const parsed: ObsidianRecipe = parseObsidianRecipeMarkdown(markdown, path.split('/').pop()!, path);
      return { recipe: { ...parsed, id: recipe.id, rawMarkdown: markdown } };
    };
    const { network, state } = mountedNetwork();
    render(<Host network={network} onSaveWorkingRecipe={onSaveWorkingRecipe} />);
    await openAndSend('Search the web for a recipe by Bobby Flay and import to Vault.');

    await waitIdle();
    expect(saveAttempts).toHaveLength(1);
    expect(files.size).toBe(0);
    expect(screen.getByTestId('shiso-working-recipe-workspace')).toBeTruthy();
    expect(document.body.textContent).toMatch(/did not match|persistence was not confirmed|could not be saved/i);
    expect(document.body.textContent).not.toMatch(/Recipe saved successfully/i);
    expect(screen.queryByTestId('shiso-saved-recipe')).toBeNull();

    await send('retry');
    await waitFor(() => expect(files.has('Bobby Flay Verified Burger.md')).toBe(true), WORKFLOW_WAIT);
    await waitIdle();
    expect(saveAttempts).toHaveLength(2);
    // The explicit retry saved the existing imported working recipe without
    // repeating provider discovery or Recipe Grabber extraction.
    expect(state.discoveryCalls).toHaveLength(1);
    expect(state.grabCalls).toHaveLength(1);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
    expect(await screen.findByTestId('shiso-saved-recipe')).toBeTruthy();
  });

  it('prevents duplicate import and duplicate canonical Save execution for the same completed objective', async () => {
    researchScript = [{
      kind: 'success',
      candidates: [{ url: VERIFY_URL, title: 'Bobby Flay Verified Burger | Verify Kitchen' }],
    }];
    const duplicateSave = toolRequest('save_working_recipe', {});
    inferScript = [
      toolRequest('discover_recipes', { query: 'Bobby Flay recipe' }),
      toolRequest('import_recipe', { candidate_id: recipeCandidateId(VERIFY_URL) }),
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
    expect(files.has('Bobby Flay Verified Burger.md')).toBe(true);
    expect(document.body.textContent).toMatch(/Recipe saved successfully/i);
  });
});
