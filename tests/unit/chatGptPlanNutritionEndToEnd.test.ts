/**
 * NUT-INTEL-01-LA1 — native ChatGPT plan through the REAL AI-first endpoints.
 *
 * OFFLINE. The native bridge is a local loopback fixture. The Express routes,
 * request selection, adapter, whole-recipe sanitizer, local USDA discovery,
 * candidate evaluation, local verification and calculator are REAL. No live
 * provider call, no owner Vault, and no paid request.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import type { NutritionProductAccessAuthority } from '../../server/nutritionProductAccessAuthority.js';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { hydrateAiSelections, AI_SELECTION_SETTINGS_KEY } from '../../src/application/aiSelection';
import { resolveWithAiFirst } from '../../src/application/nutritionAiFirst';
import { readNutritionOperationalReadiness } from '../../src/application/nutritionAiClientState';
import { composeAdvancedNutritionSessionFromBundle } from '../../src/core/nutritionV2/runtime';
import { USDA_BUNDLE_RELEASE_LOCK } from '../../src/core/nutritionV2/usda/releaseLock';
import { parseIngredient } from '../../src/core/nutritionV2/matching/parse';
import {
  adaptRecipe,
  analyzeRecipe,
  buildReviewRows,
  liveExceptionKind,
  projectLiveRows,
  type AdvancedNutritionSession,
  type Phase4State,
} from '../../src/core/nutritionV2/phase4';
import { resolveNutritionCapabilities } from '../../src/core/nutritionV2/nutritionCapabilities';

const TOKEN = 'e'.repeat(64);
const AI_ENDPOINT_TOKEN = 'la1-end-to-end-token';
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-plan-test';
const NATIVE_TEXT_SELECTION = {
  mode: 'user_selected',
  providerId: 'chatgpt-plan',
  modelId: MODEL,
  credentialSource: 'native_plan',
  accountKey: ACCOUNT,
} as const;
const BUNDLE_DIR = join(
  __dirname,
  '../../data/advanced-nutrition/usda/usda_fdc_1f3e3068a7ae0702f360d1caae40a628'
);

const AI_ADVANCED_CAPABILITIES = resolveNutritionCapabilities({ aiConfigured: true, aiReachable: true });

let bridge: http.Server;
let bridgeUrl = '';
let appServer: http.Server;
let appUrl = '';
let network: NetworkAdapter;
let session: AdvancedNutritionSession;
let bridgeCalls = 0;
let bridgeModelCalls = 0;
let lastBridgePrompt = '';

function json(res: http.ServerResponse, value: unknown, status = 200) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

async function hydrateTextSelection(textAi: unknown): Promise<void> {
  await hydrateAiSelections({
    get: async <T,>(key: string): Promise<T | undefined> =>
      key === AI_SELECTION_SETTINGS_KEY
        ? ({ textAi, imageAi: { mode: 'server_default' } } as unknown as T)
        : undefined,
  });
}

async function restoreNativeSelection(): Promise<void> {
  await hydrateTextSelection(NATIVE_TEXT_SELECTION);
}

function structuredLine(original: string): Record<string, unknown> {
  const parsed = parseIngredient(original);
  if (!parsed.ok) return { original };
  const p = parsed.parsed;
  return {
    original,
    ...(p.amount !== null ? { amount: p.amount } : {}),
    ...(p.raw_unit !== undefined ? { unit: p.raw_unit } : {}),
    name: p.query,
  };
}

function payloadAfter(prompt: string, marker: string): unknown {
  // The native adapter appends the strict schema AFTER the operation payload.
  // Bridge fixtures must parse only the payload section, not the schema suffix.
  const strictAt = prompt.indexOf('\nSTRICT RESPONSE FORMAT:');
  const source = strictAt >= 0 ? prompt.slice(0, strictAt) : prompt;
  const at = source.lastIndexOf(marker);
  if (at < 0) throw new Error(`missing prompt marker: ${marker}`);
  const data = source.slice(at);
  return JSON.parse(data.slice(data.indexOf('\n') + 1));
}

function interpretation(lineRef: string, sourceText: string) {
  const parsed = parseIngredient(sourceText);
  const lower = sourceText.toLowerCase();
  const identity = lower.includes('honey') ? 'honey' : lower.includes('spinach') ? 'spinach' : 'food';
  const unit = parsed.ok ? parsed.parsed.raw_unit : undefined;
  return {
    contract_version: 'nutrition_ai_advanced_interpretation_v1',
    line_ref: lineRef,
    semantic_food: {
      normalized_name: identity,
      modifiers: [],
      preparation: [],
      state: [],
      qualifiers: [],
    },
    search_phrases: [identity],
    amount_semantics: { kind: 'unknown' },
    unit_semantics: {
      family: unit === 'cup' || unit === 'tbsp' || unit === 'tsp' ? 'volume' : 'unknown',
      ...(unit !== undefined ? { raw: unit } : {}),
    },
    count_semantics: {},
    alternatives: [],
    ambiguity: { ambiguous: false, reasons: [] },
  };
}

function semanticReply(prompt: string) {
  const payload = payloadAfter(prompt, 'RECIPE DATA') as {
    requested_targets: Array<{ line_ref: string }>;
    recipe: { ingredients: Array<{ line_ref: string; source_text: string }> };
  };
  const sourceByRef = new Map(payload.recipe.ingredients.map((entry) => [entry.line_ref, entry.source_text]));
  return {
    contract_version: 'nutrition_ai_advanced_interpretation_v1',
    interpretations: payload.requested_targets.map((target) =>
      interpretation(target.line_ref, sourceByRef.get(target.line_ref) ?? '')
    ),
  };
}

function evaluationReply(prompt: string) {
  const payload = payloadAfter(prompt, 'RECIPE AND USDA CANDIDATE DATA') as {
    requested_targets: Array<{
      line_ref: string;
      candidates: Array<{ candidate_ref: string; description: string }>;
    }>;
    recipe: { ingredients: Array<{ line_ref: string; source_text: string }> };
  };
  const sourceByRef = new Map(payload.recipe.ingredients.map((entry) => [entry.line_ref, entry.source_text]));
  return {
    contract_version: 'nutrition_ai_first_candidate_evaluation_v1',
    decisions: payload.requested_targets.map((target) => {
      const source = (sourceByRef.get(target.line_ref) ?? '').toLowerCase();
      const match = target.candidates.find((candidate) => {
        const description = candidate.description.toLowerCase();
        return source.includes('honey')
          ? description.includes('honey')
          : source.includes('spinach')
            ? description.includes('spinach')
            : false;
      });
      return {
        line_ref: target.line_ref,
        decision: match ? 'select' : 'needs_review',
        candidate_ref: match?.candidate_ref ?? '',
        justification: match
          ? 'The real USDA record matches the interpreted food identity.'
          : 'No supplied real USDA record is a defensible identity.',
        uncertainty: match ? '' : 'The available records differ from the authored food.',
      };
    }),
  };
}

beforeAll(async () => {
  bridge = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      bridgeModelCalls += 1;
      json(res, {
        ok: true,
        connected: true,
        planEnabled: true,
        activeAccountKey: ACCOUNT,
        models: [{ id: MODEL, name: 'ChatGPT Plan Test' }],
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          input?: Array<{ content?: string }>;
        };
        bridgeCalls += 1;
        lastBridgePrompt = body.input?.[0]?.content || '';
        const isPassTwo = lastBridgePrompt.includes('RECIPE AND USDA CANDIDATE DATA');
        const value = isPassTwo ? evaluationReply(lastBridgePrompt) : semanticReply(lastBridgePrompt);
        json(res, {
          ok: true,
          value: { requestId: `la1-${bridgeCalls}`, model: MODEL, text: JSON.stringify(value), completed: true },
        });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  const address = bridge.address() as AddressInfo;
  bridgeUrl = `http://127.0.0.1:${address.port}`;

  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, bridgeUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('AI_ENDPOINT_TOKEN', AI_ENDPOINT_TOKEN);
  vi.stubEnv('NUTRITION_INTERPRET_RATE_LIMIT', '1000');
  for (const key of ['GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'KITCHEN_CODEX_TEXT_PROVIDER', 'KITCHEN_CODEX_TEXT_MODEL']) {
    vi.stubEnv(key, '');
  }
  resetChatGptPlanCatalogForTests();

  const { createApp } = await import('../../server/app.js');
  const { resetRateLimitersForTests } = await import('../../server/rateLimiter.js');
  const authorityModule = await import('../../server/nutritionProductAccessAuthority.js');
  resetRateLimitersForTests();
  const authority: NutritionProductAccessAuthority =
    authorityModule.createDeploymentNutritionProductAccessAuthority('ai_advanced');
  const app = createApp({ isProduction: false, nutritionProductAccessAuthority: authority });
  appServer = http.createServer(app);
  await new Promise<void>((resolve) => appServer.listen(0, '127.0.0.1', resolve));
  const appAddress = appServer.address() as AddressInfo;
  appUrl = `http://127.0.0.1:${appAddress.port}`;

  const doFetch = async <T>(method: string, path: string, bodyValue?: unknown, options?: { signal?: AbortSignal; headers?: Record<string, string> }) => {
    const response = await fetch(`${appUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${AI_ENDPOINT_TOKEN}`,
        ...(options?.headers ?? {}),
      },
      ...(bodyValue !== undefined ? { body: JSON.stringify(bodyValue) } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    const raw = await response.text();
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      data = undefined;
    }
    return { status: response.status, ok: response.ok, data };
  };
  network = {
    request: (request: { method: string; path: string; body?: unknown; signal?: AbortSignal; headers?: Record<string, string> }) =>
      doFetch(request.method, request.path, request.body, { signal: request.signal, headers: request.headers }),
    get: (path: string, options?: { signal?: AbortSignal; headers?: Record<string, string> }) =>
      doFetch('GET', path, undefined, options),
    post: (path: string, body?: unknown, options?: { signal?: AbortSignal; headers?: Record<string, string> }) =>
      doFetch('POST', path, body, options),
  } as unknown as NetworkAdapter;

  const inputs = {
    files: USDA_BUNDLE_RELEASE_LOCK.artifact_filenames.map((name: string) => ({
      name,
      bytes: new Uint8Array(readFileSync(join(BUNDLE_DIR, name))),
    })),
  };
  const result = await composeAdvancedNutritionSessionFromBundle(inputs);
  if (!result.ok) throw new Error(`bundle failed: ${(result as { failure: { code: string } }).failure.code}`);
  session = result.session;

  const stored = {
    textAi: NATIVE_TEXT_SELECTION,
    imageAi: { mode: 'server_default' },
  };
  await hydrateAiSelections({
    get: async <T,>(key: string): Promise<T | undefined> =>
      key === AI_SELECTION_SETTINGS_KEY ? (stored as unknown as T) : undefined,
  });
}, 240000);

afterAll(async () => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
  if (appServer) await new Promise<void>((resolve) => appServer.close(() => resolve()));
  if (bridge) await new Promise<void>((resolve) => bridge.close(() => resolve()));
});

describe('NUT-INTEL-01-LA1 — native AI-first automatic analysis', () => {
  it('becomes ready from a cold native catalog through /api/providers without inference', async () => {
    resetChatGptPlanCatalogForTests();
    bridgeCalls = 0;
    bridgeModelCalls = 0;
    const readiness = await readNutritionOperationalReadiness(network);
    expect(readiness.aiInterpretation).toBe(true);
    expect(bridgeCalls).toBe(0);
    expect(bridgeModelCalls).toBe(1);
  });

  it('reports native readiness only for the exact account and model', async () => {
    const header = (selection: Record<string, unknown>) => ({
      headers: { 'x-kitchen-ai-text-selection': JSON.stringify(selection) },
    });
    const base = {
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: MODEL,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    };
    const correct = await network.get<{ selection?: { ready?: boolean } }>('/api/providers', header(base));
    expect(correct.data?.selection?.ready).toBe(true);
    const wrongAccount = await network.get<{ selection?: { ready?: boolean } }>(
      '/api/providers',
      header({ ...base, accountKey: 'acct_ffffffffffffffffffffffffffffffff' }),
    );
    expect(wrongAccount.data?.selection?.ready).toBe(false);
    const wrongModel = await network.get<{ selection?: { ready?: boolean } }>(
      '/api/providers',
      header({ ...base, modelId: 'not-in-catalog' }),
    );
    expect(wrongModel.data?.selection?.ready).toBe(false);
    expect(bridgeCalls).toBe(0);
  });

  it('reports the effective operator pin for an inert native selection', async () => {
    const inferenceBefore = bridgeCalls;
    const catalogBefore = bridgeModelCalls;
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'gemini-3.7-flash');
    try {
      const response = await network.get<{
        selection?: { providerId?: string; ready?: boolean };
      }>('/api/providers', {
        headers: {
          'x-kitchen-ai-text-selection': JSON.stringify({
            mode: 'user_selected',
            providerId: 'chatgpt-plan',
            modelId: MODEL,
            credentialSource: 'native_plan',
            accountKey: ACCOUNT,
          }),
        },
      });
      expect(response.data?.selection).toEqual({ providerId: 'gemini', ready: true });
      expect(bridgeCalls).toBe(inferenceBefore);
      expect(bridgeModelCalls).toBe(catalogBefore);
    } finally {
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
    }
  });

  it('reports the effective Gemini pin over an explicit environment BYOK preference', async () => {
    const preference = {
      mode: 'user_selected' as const,
      providerId: 'openrouter',
      credentialSource: 'server_environment' as const,
    };
    await hydrateTextSelection(preference);
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'gemini-3.7-flash');
    const inferenceBefore = bridgeCalls;
    const catalogBefore = bridgeModelCalls;
    try {
      const { resolveExecutableTextCandidates } = await import('../../server/ai/effectiveSelection');
      const execution = resolveExecutableTextCandidates('nutrition', undefined, preference);
      expect(execution.map((candidate) => candidate.provider.id)).toEqual(['gemini']);
      const readiness = await readNutritionOperationalReadiness(network);
      expect(readiness.aiInterpretation).toBe(true);
      expect(bridgeCalls).toBe(inferenceBefore);
      expect(bridgeModelCalls).toBe(catalogBefore);
    } finally {
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
      await restoreNativeSelection();
    }
  });

  it('reports the effective Gemini pin over a session-only preference', async () => {
    const preference = {
      mode: 'user_selected' as const,
      providerId: 'openrouter',
      credentialSource: 'session_only' as const,
    };
    await hydrateTextSelection(preference);
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'gemini-3.7-flash');
    try {
      const readiness = await readNutritionOperationalReadiness(network);
      expect(readiness.aiInterpretation).toBe(true);
    } finally {
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
      await restoreNativeSelection();
    }
  });

  it('reports an executable operator pin while session storage is disabled', async () => {
    const preference = {
      mode: 'user_selected' as const,
      providerId: 'openrouter',
      credentialSource: 'session_only' as const,
    };
    await hydrateTextSelection(preference);
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'gemini-3.7-flash');
    vi.stubEnv('KITCHEN_CODEX_DISABLE_SESSION_BYOK', '1');
    try {
      const status = await network.get<{
        providers?: unknown;
        selection?: { providerId?: string; ready?: boolean };
      }>('/api/providers/session-key/status');
      expect(status.status).toBe(503);
      expect(status.data?.selection).toEqual({ providerId: 'gemini', ready: true });
      expect(status.data?.providers).toBeUndefined();
      const readiness = await readNutritionOperationalReadiness(network);
      expect(readiness.aiInterpretation).toBe(true);
      console.log('DISABLED_SESSION_PIN', JSON.stringify({
        status: status.status,
        selection: status.data?.selection,
        readiness: readiness.aiInterpretation,
      }));
    } finally {
      vi.stubEnv('KITCHEN_CODEX_DISABLE_SESSION_BYOK', '');
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
      await restoreNativeSelection();
    }
  });

  it('fails closed when the valid operator pin provider is unavailable', async () => {
    const preference = {
      mode: 'user_selected' as const,
      providerId: 'openrouter',
      credentialSource: 'server_environment' as const,
    };
    await hydrateTextSelection(preference);
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'gemini-3.7-flash');
    try {
      const { resolveExecutableTextCandidates } = await import('../../server/ai/effectiveSelection');
      expect(resolveExecutableTextCandidates('nutrition', undefined, preference)).toEqual([]);
      const readiness = await readNutritionOperationalReadiness(network);
      expect(readiness.aiInterpretation).toBe(false);
    } finally {
      vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
      await restoreNativeSelection();
    }
  });

  it('fails closed when the operator pin config is invalid', async () => {
    const preference = {
      mode: 'user_selected' as const,
      providerId: 'openrouter',
      credentialSource: 'server_environment' as const,
    };
    await hydrateTextSelection(preference);
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'not-a-curated-model');
    try {
      const readiness = await readNutritionOperationalReadiness(network);
      expect(readiness.aiInterpretation).toBe(false);
    } finally {
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
      vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
      await restoreNativeSelection();
    }
  });

  it('reaches both real endpoints and resolves an actionable ingredient from real USDA records', async () => {
    // Start from the exact cold state the App sees on first use. Readiness must
    // warm the bridge catalog without inference, then the one-click analysis
    // must proceed through both real endpoints.
    resetChatGptPlanCatalogForTests();
    bridgeCalls = 0;
    bridgeModelCalls = 0;
    const coldReadiness = await readNutritionOperationalReadiness(network);
    expect(coldReadiness.aiInterpretation).toBe(true);
    expect(bridgeCalls).toBe(0);
    expect(bridgeModelCalls).toBe(1);

    const lines = ['2 tbsp wildflower honey', '4 cups baby spinach'];
    const instructions = ['Toss the spinach with the honey.'];
    const recipe = { title: 'Honey Spinach', servings: 2, ingredients: lines.map(structuredLine) };
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('adapt failed');
    const adapted = adaptation.recipe.adapted;
    const analysis = analyzeRecipe(session, adapted, 2);
    const rows = buildReviewRows(session, adapted);
    const state = {
      version: '',
      status: 'ready',
      recipeKey: adaptation.recipe.recipe_key,
      sessionIdentity: null,
      baseServings: 2,
      rows,
      matches: analysis.matches,
      portions: analysis.portions,
      countPortions: analysis.countPortions,
      householdPortions: analysis.householdPortions,
      userMasses: {},
      basis: 'entire_recipe',
      selectedServings: 2,
      preview: analysis.preview ?? null,
      previewKey: null,
      failure: null,
      operationSeq: 0,
    } as Phase4State;
    const analyzedByRef = new Map(analysis.rows.map((row) => [row.line_ref, row]));
    const liveRows = projectLiveRows(state, analyzedByRef, adapted, session, null, analysis.portions, analysis.countPortions);
    const actionable = liveRows.filter((row) => liveExceptionKind(row.status) !== undefined);
    expect(actionable.length).toBeGreaterThan(0);
    const targetRows = rows.filter((row) => actionable.some((live) => live.line_ref === row.line_ref));

    const result = await resolveWithAiFirst({
      network,
      session,
      rows: targetRows,
      adapted,
      capabilities: AI_ADVANCED_CAPABILITIES,
      wholeRecipe: {
        recipe: { ingredients: lines.map((name) => ({ name })) },
        instructions: instructions.map((text) => ({ text })),
        targets: targetRows.map((row) => ({ line_ref: row.line_ref as string })),
      },
    });

    expect(result.ok).toBe(true);
    expect(result.aiAttempted).toBe(true);
    expect(bridgeCalls).toBe(2);
    expect(result.outcome.candidates).toHaveLength(2);
    const honeyRef = adapted.find((entry) => entry.ingredient.original.includes('honey'))?.line_ref;
    const honey = result.outcome.candidates.find((candidate) => candidate.line_ref === honeyRef);
    expect(honey).toBeDefined();
    expect(honey?.description.toLowerCase()).toContain('honey');
    expect(honey?.choice.aiFirst).toBe(true);
    expect(honey?.choice.record_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(honey?.portion).toBeDefined();
    expect(lastBridgePrompt).toContain('RECIPE AND USDA CANDIDATE DATA');
    // The automatic pass resolved honey from an AUTHENTICATED USDA record; it did
    // not need a synthetic AI nutrient estimate for that line.
    expect(honey?.fdc_id).toBeGreaterThan(0);
  }, 120000);
});
