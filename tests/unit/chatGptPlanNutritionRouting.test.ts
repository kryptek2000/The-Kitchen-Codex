/**
 * NUT-INTEL-01-LA1 — native ChatGPT plan nutrition adapter.
 *
 * OFFLINE loopback bridge fixture only. These tests reproduce the installed
 * provider-eligibility failure first: the exact native selection is connected,
 * but every nutrition stage currently resolves zero executable candidates and
 * the bridge is never called.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';

import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  refreshChatGptPlanCatalog,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import { interpretWholeRecipeSemantics } from '../../server/wholeRecipeSemanticInterpret';
import { evaluateAiFirstCandidates } from '../../server/aiFirstCandidateEvaluation';
import { estimateRecipeNutrientsWithAi } from '../../server/shiso/aiNutrition';
import { interpretIngredientsOnServer } from '../../server/nutritionInterpret';
import { resolveIngredientFoodsOnServer } from '../../server/nutritionResolve';
import { isNativePlanNutritionSelection } from '../../server/ai/nativePlanNutrition';
import { resolveRoleCandidates } from '../../server/ai/roleCandidates';
import { getRegisteredProviders } from '../../server/ai/providerRegistry';
import { resolveNutritionAiCapabilities } from '../../src/application/nutritionAiResolve';
import { AI_SELECTION_SETTINGS_KEY, hydrateAiSelections } from '../../src/application/aiSelection';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import {
  AI_ADVANCED_CONTRACT_VERSION,
} from '../../src/core/nutritionV2/aiAdvanced';
import {
  AI_FIRST_CANDIDATE_EVALUATION_REQUEST_VERSION,
  AI_FIRST_CANDIDATE_EVALUATION_VERSION,
} from '../../src/core/nutritionV2/aiFirstCandidateEvaluation';
import { WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION } from '../../src/core/nutritionV2/aiWholeRecipeInterpretation';

const TOKEN = 'n'.repeat(64);
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-plan-test';

const RECIPE = {
  ingredients: [
    { name: '2 tbsp honey' },
    { name: '1 cup baby spinach' },
  ],
};
const INSTRUCTIONS = [{ text: 'Toss the spinach with the honey.' }];

function refsFor(recipe: unknown): string[] {
  const adapted = adaptRecipe(recipe as never);
  if (!adapted.ok) throw new Error('fixture did not adapt');
  return adapted.recipe.adapted.map((entry) => entry.line_ref);
}

const REFS = refsFor(RECIPE);

let server: http.Server;
let baseUrl = '';
let connected = true;
let planEnabled = true;
let inferCount = 0;
let inferTexts: string[] = [];
let lastPrompt = '';

function json(res: http.ServerResponse, value: unknown, status = 200) {
  const body = JSON.stringify(value);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('content-length', Buffer.byteLength(body));
  res.end(body);
}

function nativeSelection() {
  return {
    kind: 'EXPLICIT_SELECTED' as const,
    providerId: 'chatgpt-plan',
    modelId: MODEL,
    credentialSource: 'native_plan' as const,
    accountKey: ACCOUNT,
  };
}

function semanticResponse() {
  return {
    contract_version: AI_ADVANCED_CONTRACT_VERSION,
    interpretations: REFS.map((line_ref, index) => ({
      contract_version: AI_ADVANCED_CONTRACT_VERSION,
      line_ref,
      semantic_food: {
        normalized_name: index === 0 ? 'honey' : 'spinach',
        modifiers: [],
        preparation: [],
        state: [],
        qualifiers: [],
      },
      search_phrases: [index === 0 ? 'honey' : 'spinach'],
      amount_semantics: { kind: 'unknown' },
      unit_semantics: { family: 'unknown' },
      count_semantics: {},
      alternatives: [],
      ambiguity: { ambiguous: false, reasons: [] },
    })),
  };
}

function evaluationResponse() {
  return {
    contract_version: AI_FIRST_CANDIDATE_EVALUATION_VERSION,
    decisions: [
      {
        line_ref: REFS[0],
        decision: 'select',
        candidate_ref: 'c1',
        justification: 'Honey matches.',
        uncertainty: '',
      },
    ],
  };
}

function estimateResponse() {
  return {
    contributions: REFS.map((line_ref, index) => ({
      line_ref,
      ingredient: index === 0 ? '2 tbsp honey' : '1 cup baby spinach',
      quantity_basis: 'Synthetic loopback fixture.',
      weight_grams: index === 0 ? 42 : 30,
      classification: 'ai_estimate',
      confidence: 'low',
      disposition: 'edible',
      exclusion_role: 'none',
      exclusion_assumption: '',
      nutrients: [{ id: 'calories', amount: index === 0 ? 127 : 7, unit: 'kcal' }],
      unknown_nutrients: ['protein', 'sodium'],
      assumptions: ['Synthetic native-plan acceptance fixture; no live provider call.'],
      sources: [],
    })),
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      json(res, {
        ok: true,
        connected,
        planEnabled,
        activeAccountKey: connected ? ACCOUNT : null,
        models: connected && planEnabled ? [{ id: MODEL, name: 'ChatGPT Plan Test' }] : [],
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          input?: Array<{ content?: string }>;
          accountKey?: string;
          model?: string;
        };
        inferCount += 1;
        lastPrompt = body.input?.[0]?.content || '';
        const text = inferTexts[Math.min(inferCount - 1, inferTexts.length - 1)] ?? '';
        json(res, {
          ok: true,
          value: { requestId: 'nutrition-test', model: MODEL, text, completed: true },
        });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test bridge port.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  connected = true;
  planEnabled = true;
  inferCount = 0;
  inferTexts = [];
  lastPrompt = '';
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, baseUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  resetChatGptPlanCatalogForTests();
  await refreshChatGptPlanCatalog();
});

describe('NUT-INTEL-01-LA1 — native plan nutrition reachability', () => {
  it('reproduces the provider-eligibility failure: native selection is connected but no nutrition candidate executes', async () => {
    inferTexts = [JSON.stringify(semanticResponse())];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    // Baseline defect: code === 'unavailable', inferCount === 0.
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
  });

  it('reaches the native provider for AI-first candidate evaluation', async () => {
    inferTexts = [JSON.stringify(evaluationResponse())];
    const result = await evaluateAiFirstCandidates(
      {
        request_version: AI_FIRST_CANDIDATE_EVALUATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: [{ line_ref: REFS[0] }],
        candidate_sets: [
          {
            line_ref: REFS[0],
            candidates: [
              { candidate_ref: 'c1', description: 'Honey', data_type: 'foundation' },
            ],
          },
        ],
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
    expect(lastPrompt).toContain('STRICT RESPONSE FORMAT');
  });

  it('reaches the native provider for the Tier-C nutrient estimate', async () => {
    inferTexts = [JSON.stringify(estimateResponse())];
    const result = await estimateRecipeNutrientsWithAi(
      {
        recipe: {
          title: 'Honey Spinach',
          servings: 2,
          ingredients: REFS.map((line_ref, index) => ({
            line_ref,
            text: index === 0 ? '2 tbsp honey' : '1 cup baby spinach',
          })),
          instructions: INSTRUCTIONS.map((step) => step.text),
        },
      },
      nativeSelection(),
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
  });

  it('reaches the native provider for individual ingredient Ask AI interpretation', async () => {
    const ref = REFS[0];
    inferTexts = [JSON.stringify({
      contract_version: AI_ADVANCED_CONTRACT_VERSION,
      interpretations: [{
        contract_version: AI_ADVANCED_CONTRACT_VERSION,
        line_ref: ref,
        semantic_food: {
          normalized_name: 'honey',
          modifiers: [],
          preparation: [],
          state: [],
          qualifiers: [],
        },
        search_phrases: ['honey'],
        amount_semantics: { kind: 'unknown' },
        unit_semantics: { family: 'unknown' },
        count_semantics: {},
        alternatives: [],
        ambiguity: { ambiguous: false, reasons: [] },
      }],
    })];
    const result = await interpretIngredientsOnServer(
      [{ line_ref: ref, ingredient_text: '2 tbsp honey' }],
      nativeSelection(),
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
  });

  it('reaches the native provider for individual ingredient Ask AI resolution', async () => {
    const ref = REFS[0];
    inferTexts = [JSON.stringify({
      version: 1,
      suggestions: [{
        line_ref: ref,
        interpreted_food_name: 'honey',
        suggested_usda_queries: ['honey'],
      }],
    })];
    const result = await resolveIngredientFoodsOnServer(
      [{ line_ref: ref, ingredient_text: '2 tbsp honey' }],
      nativeSelection(),
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
  });

  it('bounds a native nutrient estimate to the exact unresolved target lines', async () => {
    inferTexts = [JSON.stringify({
      contributions: [{
        line_ref: REFS[0],
        ingredient: '2 tbsp honey',
        quantity_basis: 'Synthetic loopback fixture.',
        weight_grams: 42,
        classification: 'ai_estimate',
        confidence: 'low',
        disposition: 'edible',
        exclusion_role: 'none',
        exclusion_assumption: '',
        nutrients: [{ id: 'calories', amount: 127, unit: 'kcal' }],
        unknown_nutrients: ['protein', 'sodium'],
        assumptions: ['Synthetic target-line fixture.'],
        sources: [],
      }],
    })];
    const result = await estimateRecipeNutrientsWithAi(
      {
        recipe: {
          title: 'Honey Spinach',
          servings: 2,
          ingredients: REFS.map((line_ref, index) => ({
            line_ref,
            text: index === 0 ? '2 tbsp honey' : '1 cup baby spinach',
          })),
          instructions: INSTRUCTIONS.map((step) => step.text),
        },
        target_line_refs: [REFS[0]],
      },
      nativeSelection(),
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
    expect(lastPrompt).toContain('TARGET LINES');
    expect(lastPrompt).toContain(REFS[0]);
    if (result.ok === true) expect(result.contributions).toHaveLength(1);
  });

  it('rejects a target-line focus outside the authored recipe with zero bridge calls', async () => {
    inferTexts = [JSON.stringify(estimateResponse())];
    const result = await estimateRecipeNutrientsWithAi(
      {
        recipe: {
          title: 'Honey Spinach',
          servings: 2,
          ingredients: REFS.map((line_ref, index) => ({
            line_ref,
            text: index === 0 ? '2 tbsp honey' : '1 cup baby spinach',
          })),
          instructions: INSTRUCTIONS.map((step) => step.text),
        },
        target_line_refs: ['not-an-authored-line'],
      },
      nativeSelection(),
    );
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe('invalid_request');
    expect(inferCount).toBe(0);
  });

  it('fails closed when the native account is disconnected, with zero bridge calls', async () => {
    connected = false;
    planEnabled = false;
    await refreshChatGptPlanCatalog();
    inferTexts = [JSON.stringify(semanticResponse())];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe('unavailable');
    expect(inferCount).toBe(0);
  });

  it('normalizes an empty optional native unit string without weakening the canonical sanitizer', async () => {
    const response = semanticResponse();
    (response.interpretations[0] as unknown as { unit_semantics: Record<string, unknown> }).unit_semantics = {
      family: 'unknown',
      raw: '',
      interpreted_unit: '',
    };
    inferTexts = [JSON.stringify(response)];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
  });

  it('normalizes empty semantic token entries before the canonical sanitizer', async () => {
    const response = semanticResponse();
    (response.interpretations[0] as unknown as { semantic_food: Record<string, unknown> }).semantic_food = {
      normalized_name: 'honey',
      modifiers: [''],
      preparation: ['', '  '],
      state: [],
      qualifiers: [''],
    };
    (response.interpretations[0] as unknown as { search_phrases: string[] }).search_phrases = ['honey', ''];
    (response.interpretations[0] as unknown as { ambiguity: Record<string, unknown> }).ambiguity = {
      ambiguous: false,
      reasons: [''],
    };
    (response.interpretations[0] as unknown as { alternatives: Array<Record<string, unknown>> }).alternatives = [
      { normalized_name: 'honey', notes: '' },
    ];
    inferTexts = [JSON.stringify(response)];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(true);
    expect(inferCount).toBe(1);
  });

  it('drops an overlong optional semantic token but rejects a non-string entry', async () => {
    const overlong = semanticResponse();
    (overlong.interpretations[0] as unknown as { semantic_food: Record<string, unknown> }).semantic_food = {
      normalized_name: 'honey',
      modifiers: ['x'.repeat(61)],
      preparation: [],
      state: [],
      qualifiers: [],
    };
    inferTexts = [JSON.stringify(overlong)];
    const accepted = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(accepted.ok).toBe(true);

    const numeric = semanticResponse();
    (numeric.interpretations[0] as unknown as { semantic_food: Record<string, unknown> }).semantic_food = {
      normalized_name: 'honey',
      modifiers: [123],
      preparation: [],
      state: [],
      qualifiers: [],
    };
    inferTexts = [JSON.stringify(numeric)];
    inferCount = 0;
    const rejected = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(rejected.ok).toBe(false);
    if (rejected.ok === false) expect(rejected.code).toBe('invalid_response');
  });

  it('rejects a non-object alternative entry', async () => {
    const response = semanticResponse();
    (response.interpretations[0] as unknown as { alternatives: unknown[] }).alternatives = [42];
    inferTexts = [JSON.stringify(response)];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe('invalid_response');
  });

  it('still rejects a non-empty malformed native unit string', async () => {
    const response = semanticResponse();
    (response.interpretations[0] as unknown as { unit_semantics: Record<string, unknown> }).unit_semantics = {
      family: 'unknown',
      raw: 'x'.repeat(61),
    };
    inferTexts = [JSON.stringify(response)];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe('invalid_response');
    expect(inferCount).toBe(1);
  });

  it('rejects malformed native JSON without accepting a partial result', async () => {
    inferTexts = ['```json\n{"contributions":[]}\n```'];
    const result = await interpretWholeRecipeSemantics(
      {
        request_version: WHOLE_RECIPE_AI_INTERPRETATION_REQUEST_VERSION,
        recipe: RECIPE,
        instructions: INSTRUCTIONS,
        targets: REFS.map((line_ref) => ({ line_ref })),
      },
      { userSelection: nativeSelection() },
    );
    expect(result.ok).toBe(false);
    if (result.ok === false) expect(result.code).toBe('invalid_response');
    expect(inferCount).toBe(1);
  });

  it('keeps unrelated structured-only operations protected', async () => {
    expect(
      resolveRoleCandidates('metadataRecovery', getRegisteredProviders(), nativeSelection())
    ).toEqual([]);
    expect(isNativePlanNutritionSelection(nativeSelection())).toBe(true);
  });

  it('lets a server-managed operator pin win over the native nutrition selection', () => {
    vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', 'gemini');
    vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', 'gemini-3.7-flash');
    expect(isNativePlanNutritionSelection(nativeSelection())).toBe(false);
  });

  it('reports AI Advanced readiness for an available native validation adapter', async () => {
    await hydrateAiSelections({
      get: async <T,>(key: string): Promise<T | undefined> =>
        key === AI_SELECTION_SETTINGS_KEY
          ? ({
              textAi: {
                mode: 'user_selected',
                providerId: 'chatgpt-plan',
                modelId: MODEL,
                credentialSource: 'native_plan',
                accountKey: ACCOUNT,
              },
              imageAi: { mode: 'server_default' },
            } as unknown as T)
          : undefined,
    });
    const network = {
      get: async () => ({
        ok: true,
        status: 200,
        data: {
          providers: [
            {
              providerId: 'chatgpt-plan',
              configured: true,
              enabled: true,
              available: true,
              capabilities: {
                reasoning: true,
                structuredOutput: false,
                recipeGeneration: false,
                webSearch: false,
                nutritionTextAdapter: true,
              },
            },
          ],
        },
      }),
    };
    const capabilities = await resolveNutritionAiCapabilities(network as never, {
      mode: 'user_selected',
      providerId: 'chatgpt-plan',
      modelId: MODEL,
      credentialSource: 'native_plan',
      accountKey: ACCOUNT,
    });
    expect(capabilities.tier).toBe('ai_advanced');
  });
});
