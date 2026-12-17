/**
 * ASA-06-L2 — native ChatGPT-style plain-text response compatibility through
 * the real loopback bridge adapter, SHISO server turn, native nutrition
 * adapter and integrated SHISO cooking application path.
 *
 * Loopback synthetic fixtures only; no external network or paid inference.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import {
  CHATGPT_PLAN_BRIDGE_TOKEN_ENV,
  CHATGPT_PLAN_BRIDGE_URL_ENV,
  refreshChatGptPlanCatalog,
  resetChatGptPlanCatalogForTests,
} from '../../server/ai/chatGptPlanBridge';
import { getRegisteredProviders } from '../../server/ai/providerRegistry';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import { evaluateCookingAdjustments } from '../../server/cookingAdjustmentEvaluation';
import { extractPlainTextJsonObject } from '../../src/core/ai/plainTextJson';
import {
  AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
} from '../../src/core/nutritionV2/aiCookingAdjustment';
import {
  buildCookingAdjustmentRequest,
  requestCookingAdjustmentProposals,
} from '../../src/application/nutritionAiCooking';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import {
  appendShisoMessage,
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import { toShisoRecipeView } from '../../src/application-ui/useShisoRecipeContext';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4';
import {
  ASA06_SESSION,
  prepareReview,
  southernCornmealFriedCatfishRecipe,
} from '../fixtures/asa06CookingFixtures';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { ShisoToolContext } from '../../src/application/shisoTools';

const TOKEN = 'l'.repeat(64);
const ACCOUNT = 'acct_0123456789abcdef0123456789abcdef';
const MODEL = 'gpt-6.1-terra';

let server: http.Server;
let baseUrl = '';
let inferText = '';
let inferCalls = 0;
let lastInfer: Record<string, unknown> | null = null;

function nativeSelection() {
  return {
    mode: 'user_selected' as const,
    providerId: 'chatgpt-plan',
    modelId: MODEL,
    credentialSource: 'native_plan' as const,
    accountKey: ACCOUNT,
  };
}

function turnBody() {
  const body = readShisoTurnRequest({
    turn_version: 'shiso_turn_request_v1',
    user_message: 'what should I cook tonight?',
    history: [],
    context: { recipe: null, nutrition: { available: false } },
    model_invocations_used: 0,
    tool_calls_used: 0,
  });
  if (!body) throw new Error('valid Shiso turn body missing');
  return body;
}

function ownerDecisionForSourceText(sourceText: string, lineRef: string) {
  const text = sourceText.toLowerCase();
  const make = (
    decision: 'no_adjustment' | 'retained_percent' | 'discarded',
    retention_percent: number | null,
    rationale: string,
  ) => ({
    line_ref: lineRef,
    decision,
    retention_percent,
    rationale,
    limitations: decision === 'no_adjustment' ? '' : 'Synthetic native-plan fixture; actual uptake varies.',
  });
  if (/canola oil/.test(text)) return make('retained_percent', 12, 'Shallow-frying oil retained on the fish.');
  if (/buttermilk/.test(text)) return make('discarded', 0, 'Buttermilk soak is drained and discarded.');
  if (/hot sauce/.test(text)) return make('discarded', 0, 'Hot sauce is discarded with the soak liquid.');
  if (/cornmeal/.test(text)) return make('retained_percent', 35, 'Some cornmeal coating clings to the fish.');
  if (/all-purpose flour/.test(text)) return make('retained_percent', 40, 'Part of the flour dredge clings to the fish.');
  if (/ground black pepper/.test(text)) return make('retained_percent', 60, 'Some black pepper in the dredge clings.');
  if (/ground cayenne/.test(text)) return make('retained_percent', 60, 'Some cayenne in the dredge clings.');
  if (/lemon/.test(text)) return make('discarded', 0, 'Lemon garnish is not consumed.');
  return make('no_adjustment', null, '');
}

function fdcForOwnerLine(originalText: string): number {
  const text = originalText.toLowerCase();
  if (/canola oil/.test(text)) return 7001;
  if (/catfish/.test(text)) return 7002;
  if (/buttermilk/.test(text)) return 7005;
  if (/hot sauce/.test(text)) return 7016;
  if (/cornmeal/.test(text)) return 7017;
  if (/flour/.test(text)) return 7006;
  if (/salt/.test(text)) return 7003;
  if (/paprika/.test(text)) return 7018;
  if (/garlic powder/.test(text)) return 7019;
  if (/black pepper/.test(text)) return 7020;
  if (/cayenne/.test(text)) return 7021;
  if (/lemon/.test(text)) return 7022;
  throw new Error(`No synthetic food mapping for ${originalText}`);
}

function wrapJson(serialized: string, style: 'bare' | 'fenced' | 'prose' | 'analysis' | 'trailing'): string {
  switch (style) {
    case 'bare': return serialized;
    case 'fenced': return `\`\`\`json\n${serialized}\n\`\`\``;
    case 'prose': return `Here is the single JSON response you requested:\n${serialized}\nPlease continue.`;
    case 'analysis': return `Thinking briefly about the recipe...\n${serialized}`;
    case 'trailing': return `${serialized}\nI hope that helps!`;
  }
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const json = (value: unknown) => {
      const body = JSON.stringify(value);
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.setHeader('content-length', Buffer.byteLength(body));
      res.end(body);
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.statusCode = 401;
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      json({
        ok: true,
        connected: true,
        planEnabled: true,
        activeAccountKey: ACCOUNT,
        models: [{ id: MODEL, name: 'GPT-6.1 Terra' }],
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/infer') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      req.on('end', () => {
        inferCalls += 1;
        lastInfer = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        json({
          ok: true,
          value: { requestId: 'native-l2-fixture', model: MODEL, text: inferText, completed: true },
        });
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback bridge port.');
  baseUrl = `http://127.0.0.1:${address.port}`;
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, baseUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  resetChatGptPlanCatalogForTests();
  await refreshChatGptPlanCatalog();
  await hydrateAiSelections({ get: async () => null } as never);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetChatGptPlanCatalogForTests();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  vi.stubEnv('TKC_DESKTOP_RUNTIME', '1');
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_URL_ENV, baseUrl);
  vi.stubEnv(CHATGPT_PLAN_BRIDGE_TOKEN_ENV, TOKEN);
  vi.stubEnv('KITCHEN_CODEX_TEXT_PROVIDER', '');
  vi.stubEnv('KITCHEN_CODEX_TEXT_MODEL', '');
  resetChatGptPlanCatalogForTests();
  await refreshChatGptPlanCatalog();
  inferText = '';
  inferCalls = 0;
  lastInfer = null;
});

describe('ASA-06-L2 bounded plain-text JSON extraction', () => {
  it('accepts one valid object standalone bare or fenced, allows explicit benign surrounding text, and rejects ambiguous/malformed/truncated/prose-wrapped content', () => {
    const object = { kind: 'reply', text: 'Grounded reply' };
    for (const text of [
      JSON.stringify(object),
      wrapJson(JSON.stringify(object), 'fenced'),
    ]) {
      const extracted = extractPlainTextJsonObject(text);
      expect(extracted).toEqual({ ok: true, value: object });
    }
    for (const text of [
      wrapJson(JSON.stringify(object), 'prose'),
      wrapJson(JSON.stringify(object), 'analysis'),
      wrapJson(JSON.stringify(object), 'trailing'),
    ]) {
      expect(extractPlainTextJsonObject(text)).toMatchObject({ ok: false, reason: 'surrounding_text' });
      expect(extractPlainTextJsonObject(text, { allowSurroundingText: true })).toEqual({ ok: true, value: object });
    }
    expect(extractPlainTextJsonObject('{"kind":"reply","text":"one"}\n{"kind":"reply","text":"two"}')).toMatchObject({ ok: false, reason: 'ambiguous' });
    expect(extractPlainTextJsonObject('```json\n{"kind":"reply"}\n```\n```json\n{"kind":"reply","text":"two"}\n```')).toMatchObject({ ok: false, reason: 'ambiguous' });
    expect(extractPlainTextJsonObject('{"kind":"reply","text":"cut off"')).toMatchObject({ ok: false, reason: 'truncated' });
    expect(extractPlainTextJsonObject('not json at all')).toMatchObject({ ok: false, reason: 'malformed_json' });
    expect(extractPlainTextJsonObject('[{"kind":"reply"}]')).toMatchObject({ ok: false, reason: 'not_object' });
    expect(extractPlainTextJsonObject('{"kind":"reply","text":"ok"}\n{"broken":')).toMatchObject({ ok: false, reason: 'truncated' });
  });
});

describe('ASA-06-L2 native ChatGPT Shiso conversation compatibility', () => {
  it.each([
    ['bare', 'bare'],
    ['markdown-fenced', 'fenced'],
    ['prose-wrapped', 'prose'],
    ['analysis-prefixed', 'analysis'],
    ['trailing-prose', 'trailing'],
  ] as const)('accepts %s JSON without advertising structured output or adding inference calls', async (_label, style) => {
    inferText = wrapJson(JSON.stringify({ kind: 'reply', text: 'Native Shiso reply' }), style);
    const response = await runShisoTurn(turnBody(), {
      registry: getRegisteredProviders(),
      userSelection: nativeSelection(),
    });
    expect(response).toMatchObject({ ok: true, kind: 'reply', text: 'Native Shiso reply' });
    expect(inferCalls).toBe(1);
    expect(String(lastInfer?.instructions ?? '')).toContain('You are SHISO');
  });

  it('accepts natural conversational prose as a non-executable reply and rejects decision-envelope malformation', async () => {
    inferText = 'I recommend the lemon chicken skillet for a weeknight: it is bright, quick and forgiving.';
    const prose = await runShisoTurn(turnBody(), {
      registry: getRegisteredProviders(),
      userSelection: nativeSelection(),
    });
    expect(prose).toMatchObject({
      ok: true,
      kind: 'reply',
      text: 'I recommend the lemon chicken skillet for a weeknight: it is bright, quick and forgiving.',
    });
    expect(inferCalls).toBe(1);

    const invalidOutputs = [
      '```json\n{"kind":"reply","text":"one"}\n```\n```json\n{"kind":"reply","text":"two"}\n```',
      '{"kind":"reply","text":"truncated"',
      '{"kind":"tool_request","tool":"get_current_recipe","args":{}} trailing prose',
    ];
    for (const text of invalidOutputs) {
      inferCalls = 0;
      inferText = text;
      const response = await runShisoTurn(turnBody(), {
        registry: getRegisteredProviders(),
        userSelection: nativeSelection(),
      });
      expect(response.ok).toBe(false);
      if (response.ok === false) {
        expect(response.code).toBe('provider_invalid_response');
        expect(response.message).toContain('response Shiso could not validate');
      }
      expect(inferCalls).toBe(1);
    }
    inferCalls = 0;
    inferText = '{"kind":"tool_request","tool":"not_a_tool","args":{}}';
    const unknownTool = await runShisoTurn(turnBody(), {
      registry: getRegisteredProviders(),
      userSelection: nativeSelection(),
    });
    expect(unknownTool.ok).toBe(false);
    if (unknownTool.ok === false) {
      expect(unknownTool.code).toBe('provider_invalid_response');
      expect(unknownTool.message).toMatch(/could not read the model response|could not validate/i);
    }
    expect(inferCalls).toBe(1);
  });
});

describe('ASA-06-L2 native cooking endpoint and integrated SHISO application path', () => {
  it.each(['bare', 'fenced'] as const)('evaluates native %s cooking JSON through the operation-specific adapter and strict sanitizer', async (style) => {
    const prepared = prepareReview(southernCornmealFriedCatfishRecipe());
    const built = buildCookingAdjustmentRequest({
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const sourceByRef = new Map(
      prepared.state.preview!.ingredients.map((entry) => [entry.line_ref, entry.original_text] as const),
    );
    const payload = {
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: built.allowedLineRefs.map((lineRef) =>
        ownerDecisionForSourceText(sourceByRef.get(lineRef) ?? '', lineRef)),
    };
    inferCalls = 0;
    inferText = wrapJson(JSON.stringify(payload), style);
    const result = await evaluateCookingAdjustments(built.body, {
      userSelection: nativeSelection(),
      registry: getRegisteredProviders(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(inferCalls).toBe(1);
    expect(String(lastInfer?.input?.[0]?.content ?? '')).toContain('STRICT RESPONSE FORMAT');
    expect(result.adjustments).toHaveLength(built.allowedLineRefs.length);
    expect(result.adjustments.filter((entry) => entry.decision !== 'no_adjustment')).toHaveLength(8);
    const oil = result.adjustments.find((entry) => /canola oil/i.test(sourceByRef.get(entry.line_ref) ?? ''));
    expect(oil).toMatchObject({ decision: 'retained_percent', retention_percent: 12 });
  });

  it.each(['prose', 'analysis', 'trailing'] as const)('rejects native %s cooking JSON outside the standalone envelope with one provider call', async (style) => {
    const prepared = prepareReview(southernCornmealFriedCatfishRecipe());
    const built = buildCookingAdjustmentRequest({
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    if (!built.ok) throw new Error('request fixture failed');
    const sourceByRef = new Map(
      prepared.state.preview!.ingredients.map((entry) => [entry.line_ref, entry.original_text] as const),
    );
    const payload = {
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: built.allowedLineRefs.map((lineRef) =>
        ownerDecisionForSourceText(sourceByRef.get(lineRef) ?? '', lineRef)),
    };
    inferCalls = 0;
    inferText = wrapJson(JSON.stringify(payload), style);
    const result = await evaluateCookingAdjustments(built.body, {
      userSelection: nativeSelection(),
      registry: getRegisteredProviders(),
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) expect((result as { readonly code?: string }).code).toBe('invalid_response');
    expect(inferCalls).toBe(1);
  });

  it('rejects an explanatory cooking example outside the standalone envelope with one provider call', async () => {
    const prepared = prepareReview(southernCornmealFriedCatfishRecipe());
    const built = buildCookingAdjustmentRequest({
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    if (!built.ok) throw new Error('request fixture failed');
    const payload = JSON.stringify({
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: built.allowedLineRefs.map((lineRef) => ({
        line_ref: lineRef,
        decision: 'discarded',
        retention_percent: 0,
        rationale: 'Example only.',
        limitations: 'Example only.',
      })),
    });
    inferCalls = 0;
    inferText = `For example, a cooking response would look like ${payload}`;
    const result = await evaluateCookingAdjustments(built.body, {
      userSelection: nativeSelection(),
      registry: getRegisteredProviders(),
    });
    expect(result.ok).toBe(false);
    if (result.ok === false) expect((result as { readonly code?: string }).code).toBe('invalid_response');
    expect(inferCalls).toBe(1);
  });

  it('rejects ambiguous/malformed native cooking JSON fail-closed with one provider call', async () => {
    const prepared = prepareReview(southernCornmealFriedCatfishRecipe());
    const built = buildCookingAdjustmentRequest({
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    if (!built.ok) throw new Error('request fixture failed');
    const validPayload = JSON.stringify({
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: built.allowedLineRefs.map((lineRef) => ({
        line_ref: lineRef,
        decision: 'no_adjustment',
        retention_percent: null,
        rationale: '',
        limitations: '',
      })),
    });
    for (const text of [
      `${validPayload}\n${validPayload}`,
      '```json\n{"contract_version":"nutrition_ai_cooking_adjustment_v1","adjustments":[]}\n```',
      '{"contract_version":',
    ]) {
      inferCalls = 0;
      inferText = text;
      const result = await evaluateCookingAdjustments(built.body, {
        userSelection: nativeSelection(),
        registry: getRegisteredProviders(),
      });
      expect(result.ok).toBe(false);
      if (result.ok === false) expect((result as { readonly code?: string }).code).toBe('invalid_response');
      expect(inferCalls).toBe(1);
    }
  });

  it('runs integrated SHISO cooking batch with fenced native ChatGPT JSON and no silent fallback', async () => {
    const recipe = southernCornmealFriedCatfishRecipe();
    const controller = createShisoNutritionReviewController(recipe, ASA06_SESSION)!;
    for (const row of controller.getSnapshot()!.rows) {
      if (typeof row.resolved_grams === 'number') continue;
      const fdcId = fdcForOwnerLine(row.original_text);
      const portions = ASA06_SESSION.reviewPortions(fdcId);
      const portionIndex = portions.ok && portions.review.candidates.length > 0
        ? portions.review.candidates[0]!.index
        : undefined;
      const selected = controller.selectUsdaNutritionSource({
        lineRef: row.line_ref,
        fdcId,
        ...(portionIndex !== undefined ? { portionIndex } : {}),
        selectionOrigin: 'shiso_user_directed',
      });
      if (!selected.ok) throw new Error(selected.summary);
    }
    const recipeView = toShisoRecipeView(recipe)!;
    const adapted = adaptRecipe(recipe);
    if (!adapted.ok) throw new Error('adapt failed');
    const network = {
      post: async (path: string, body: Record<string, unknown>) => {
        if (path !== '/api/nutrition/evaluate-cooking-adjustments') {
          return { status: 200, ok: true, data: {} };
        }
        const targets = (body['targets'] as Array<{ line_ref: string }> | undefined) ?? [];
        const sourceByRef = new Map<string, string>();
        for (const row of controller.getSnapshot()!.rows) sourceByRef.set(row.line_ref, row.original_text);
        const payload = {
          contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
          adjustments: targets.map((target) =>
            ownerDecisionForSourceText(sourceByRef.get(target.line_ref) ?? '', target.line_ref)),
        };
        inferText = wrapJson(JSON.stringify(payload), 'fenced');
        const evaluated = await evaluateCookingAdjustments(body, {
          userSelection: nativeSelection(),
          registry: getRegisteredProviders(),
        });
        if (!evaluated.ok) {
          const evaluatedCode = (evaluated as { readonly code?: string }).code;
          if (evaluatedCode === 'invalid_response') {
            return {
              status: 422,
              ok: false,
              data: {
                ok: false,
                code: 'INVALID_COOKING_ADJUSTMENT_RESPONSE',
                error: 'SHISO returned an unusable cooking analysis.',
                aiAttempted: evaluated.aiAttempted,
              },
            };
          }
          return {
            status: 503,
            ok: false,
            data: { ok: false, code: (evaluated as { readonly code?: string }).code, aiAttempted: evaluated.aiAttempted },
          };
        }
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            contract_version: evaluated.contract_version,
            adjustments: evaluated.adjustments,
          },
        };
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async () => ({ status: 200, ok: true, data: {} }),
    } as unknown as NetworkAdapter;

    const ctx = {
      session: controller.session,
      get recipe() { return recipeView; },
      get nutrition() {
        return controller.getSnapshot() as unknown as NonNullable<ShisoToolContext['nutrition']>;
      },
      runAnalysis: async (signal?: AbortSignal) => controller.analyze(signal),
      applyNutritionSourceSelection: async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionSourceSelection']>>[0]) => {
        const outcome = controller.selectUsdaNutritionSource(input);
        return outcome.ok ? { ok: true, line_ref: input.lineRef, fdc_id: input.fdcId, description: outcome.description, resolved_grams: outcome.resolved_grams, changed: outcome.changed, summary: outcome.summary, recalculation: outcome.recalculation, working_unsaved: true } : { ...outcome };
      },
      proposeNutritionCookingRetention: async (input: Parameters<NonNullable<ShisoToolContext['proposeNutritionCookingRetention']>>[0]) => {
        const result = await requestCookingAdjustmentProposals({
          network,
          recipe: controller.recipe,
          session: controller.session,
          adapted: adapted.recipe.adapted,
          state: controller.getState(),
          ...(input.targetLineRefs !== undefined ? { targetLineRefs: input.targetLineRefs } : {}),
        });
        return result.ok
          ? { ok: true, proposals: result.proposals, message: result.message, aiAttempted: result.aiAttempted }
          : { ok: false, message: result.message, aiAttempted: result.aiAttempted, ...((result as { readonly code?: string }).code !== undefined ? { code: (result as { readonly code?: string }).code } : {}) };
      },
      applyNutritionCookingBatch: async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionCookingBatch']>>[0]) =>
        controller.applyCookingAdjustmentBatch(input),
      applyNutritionReview: async () => ({ ok: true, applied: true, message: 'Applied synthetic fixture.' }),
      saveWorkingRecipe: async () => ({ ok: true, saved: true, summary: 'Saved synthetic fixture.' }),
    } as unknown as ShisoToolContext;

    const state = appendShisoMessage(initialShisoConversation(), {
      role: 'user',
      text: 'Complete the nutrition for this recipe.',
      proposalCount: 0,
    });
    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe: null,
          nutrition: {
            available: true,
            summary: null,
            unresolvedCount: 0,
            needsAmountCount: 0,
            needsMatchCount: 0,
            unsavedWorkingReview: true,
          },
          recipeKey: null,
          sessionIdentity: null,
        } as never,
        toolContext: ctx,
      },
      state,
      'Analyze the nutrition for this recipe. Take into consideration how much cooking oil and breading actually ends up being consumed.',
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed.filter((tool) => tool === 'set_cooking_adjustment')).toHaveLength(1);
    expect(outcome.message).toContain('disclosed SHISO culinary estimate, not USDA evidence');
    expect(outcome.message).not.toMatch(/ing:\d+:[0-9a-f]+/);
    expect(outcome.message).not.toContain('untrusted source data');
    expect(inferCalls).toBe(1);
    const oil = controller.getSnapshot()!.rows.find((row) => /canola oil/i.test(row.original_text))!;
    expect(oil.cooking_adjustment?.source_grams).toBe(448);
    expect(oil.cooking_adjustment?.retention_percent).toBe(12);
    expect(oil.cooking_adjustment?.consumed_grams).toBeCloseTo(53.76, 6);
    expect(controller.getSnapshot()!.rows.filter((row) => row.cooking_adjustment !== undefined)).toHaveLength(8);
  });
});
