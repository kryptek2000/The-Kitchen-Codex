/**
 * ASA-06A/06B — cooking-aware orchestration, SHISO clarification reliability,
 * receipts, model contract and route/application boundaries.
 *
 * Provider calls are mocked or provider-neutral synthetic fixtures; no paid
 * inference is used.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import {
  AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
  AI_COOKING_ADJUSTMENT_REQUEST_VERSION,
  sanitizeAiCookingAdjustmentResponse,
} from '../../src/core/nutritionV2/aiCookingAdjustment';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { evaluateCookingAdjustments } from '../../server/cookingAdjustmentEvaluation';
import {
  buildCookingAdjustmentRequest,
  deriveLocalCookingAdjustmentProposals,
  requestCookingAdjustmentProposals,
} from '../../src/application/nutritionAiCooking';
import {
  applyCookingAdjustmentProposals,
  buildCalculationRequest,
  phase4Reducer,
} from '../../src/core/nutritionV2/phase4';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import {
  appendShisoMessage,
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  ASA06_FOODS,
  ASA06_BUNDLE,
  ASA06_SESSION,
  catfishRecipe,
  prepareReview,
  buttermilkFriedChickenRecipe,
  ordinarySoupRecipe,
  shrimpPastaRecipe,
} from '../fixtures/asa06CookingFixtures';
import { buildCalculationBundle } from '../fixtures/usdaCalculationFixtures';
import { parseIngredientLine } from '../../src/utils/markdownParser';
import type { ObsidianRecipe } from '../../src/types';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import type { AiCapabilities, AiJsonSchema, AiProvider, AiStructuredOptions } from '../../src/core/ai/types';

const CONTEXT = {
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
} as never;

function sortedRefs(recipe: unknown): string[] {
  const adapted = adaptRecipe(recipe);
  if (!adapted.ok) throw new Error('fixture did not adapt');
  return adapted.recipe.adapted.map((entry) => entry.line_ref);
}

function mockProvider(reply: (prompt: string) => unknown): {
  readonly provider: AiProvider;
  readonly rec: { calls: number; prompts: string[]; schemas: AiJsonSchema[]; options: Array<AiStructuredOptions | undefined> };
} {
  const rec = { calls: 0, prompts: [] as string[], schemas: [] as AiJsonSchema[], options: [] as Array<AiStructuredOptions | undefined> };
  const provider: AiProvider = {
    id: 'provider-cooking',
    name: 'provider-cooking',
    capabilities: {
      reasoning: true,
      structuredOutput: true,
      recipeGeneration: false,
      webSearch: false,
    } satisfies AiCapabilities,
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async () => '',
    generateStructured: async (prompt, schema, options) => {
      rec.calls += 1;
      rec.prompts.push(prompt);
      rec.schemas.push(schema);
      rec.options.push(options);
      return reply(prompt) as never;
    },
  };
  return { provider, rec };
}

function registryFor(provider: AiProvider): RegisteredProvider[] {
  return [{ provider, defaultCapabilities: { ...provider.capabilities } }];
}

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

describe('ASA-06A cooking-adjustment AI contract', () => {
  const refs = ['ing:0:a', 'ing:1:b'];
  it('accepts one bounded decision per target and rejects authority/out-of-bounds responses', () => {
    const good = sanitizeAiCookingAdjustmentResponse({
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: [
        {
          line_ref: refs[0],
          decision: 'retained_percent',
          retention_percent: 10,
          rationale: 'Most frying oil stays in the skillet.',
          limitations: 'Nutrient-specific losses are not modeled.',
        },
        {
          line_ref: refs[1],
          decision: 'no_adjustment',
          rationale: '',
          limitations: '',
        },
      ],
    }, refs);
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.adjustments[0]?.retention_percent).toBe(10);
      expect(good.adjustments[1]?.decision).toBe('no_adjustment');
      expect(good.adjustments[1]?.limitations).toBeUndefined();
    }
    const rejected = [
      { contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION, adjustments: [] },
      { contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION, adjustments: [{
        line_ref: refs[0], decision: 'retained_percent', retention_percent: 101, rationale: 'x', limitations: '',
      }] },
      { contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION, adjustments: [
        { line_ref: refs[0], decision: 'retained_percent', retention_percent: 10, rationale: 'x', limitations: '' },
        { line_ref: refs[1], decision: 'no_adjustment', rationale: '', limitations: '' },
        { line_ref: refs[1], decision: 'no_adjustment', rationale: '', limitations: '' },
      ] },
      { contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION, adjustments: [
        { line_ref: refs[0], decision: 'retained_percent', retention_percent: 10, rationale: 'x', limitations: '', fdc_id: 7001 },
        { line_ref: refs[1], decision: 'no_adjustment', rationale: '', limitations: '' },
      ] },
      { contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION, adjustments: [
        { line_ref: refs[0], decision: 'retained_percent', retention_percent: 10, rationale: 'x', limitations: '' },
        { line_ref: 'invented', decision: 'no_adjustment', rationale: '', limitations: '' },
      ] },
    ];
    for (const raw of rejected) {
      expect(sanitizeAiCookingAdjustmentResponse(raw, refs).ok).toBe(false);
    }
  });

  it('server operation uses ONE provider call, server-derived recipe context, and no client authority fields', async () => {
    const recipe = catfishRecipe();
    const refs = sortedRefs({
      ingredients: recipe.ingredients.map((ingredient) => ({ name: (ingredient as { original?: string }).original ?? ingredient.name })),
    });
    const oilRef = refs[0];
    const { provider, rec } = mockProvider(() => ({
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: refs.map((lineRef) => lineRef === oilRef
        ? {
            line_ref: lineRef,
            decision: 'retained_percent',
            retention_percent: 10,
            rationale: 'Most shallow-frying oil remains in the skillet.',
            limitations: 'Nutrient-specific frying losses are not modeled.',
          }
        : {
            line_ref: lineRef,
            decision: 'no_adjustment',
            rationale: '',
            limitations: '',
          }),
    }));
    const request = {
      request_version: AI_COOKING_ADJUSTMENT_REQUEST_VERSION,
      recipe: { ingredients: recipe.ingredients.map((ingredient) => ({ name: (ingredient as { original?: string }).original ?? ingredient.name })) },
      instructions: recipe.instructions.map((step) => ({ text: step.text })),
      targets: refs.map((line_ref) => ({ line_ref })),
    };
    const result = await evaluateCookingAdjustments(request, {
      candidates: [{ provider, model: 'model-a' }],
      registry: registryFor(provider),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(rec.calls).toBe(1);
    expect(result.adjustments).toHaveLength(refs.length);
    expect(result.adjustments[0]?.decision).toBe('retained_percent');
    expect(result.adjustments[0]?.retention_percent).toBe(10);
    const prompt = rec.prompts[0] ?? '';
    expect(prompt).toContain('2 cups canola oil');
    expect(prompt).toContain('Heat the oil 1/2-inch deep');
    expect(prompt).not.toContain('"fdc_id"');
    expect(prompt).not.toContain('"record_digest"');
    expect(prompt).not.toContain('"calories"');

    // Invalid model output is refused, not applied.
    const invalid = mockProvider(() => ({
      contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
      adjustments: [{ line_ref: oilRef, decision: 'retained_percent', retention_percent: 250, rationale: 'bad', limitations: '' }],
    }));
    const invalidResult = await evaluateCookingAdjustments(request, {
      candidates: [{ provider: invalid.provider, model: 'model-a' }],
      registry: registryFor(invalid.provider),
    });
    expect(invalidResult.ok).toBe(false);
    if (invalidResult.ok === false) expect((invalidResult as { code?: string }).code).toBe('invalid_response');

    // Unknown authority-shaped request fields fail closed.
    const refused = await evaluateCookingAdjustments({ ...request, provider_context: 'forged' }, {
      candidates: [{ provider, model: 'model-a' }],
      registry: registryFor(provider),
    });
    expect(refused.ok).toBe(false);
    if (refused.ok === false) expect((refused as { code?: string }).code).toBe('invalid_request');
  });

  it('client orchestration sanitizes the model response against exact local refs and labels it as an estimate', async () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = prepared.state.rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    let posted: Record<string, unknown> | undefined;
    const network = {
      post: async (_path: string, body: Record<string, unknown>) => {
        posted = body;
        const targets = body['targets'] as Array<{ line_ref: string }>;
        return {
          status: 200,
          ok: true,
          data: {
            ok: true,
            contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
            adjustments: targets.map((target) => target.line_ref === oilRef
              ? {
                  line_ref: oilRef,
                  decision: 'retained_percent',
                  retention_percent: 10,
                  rationale: 'Shallow-frying oil retention estimate.',
                  limitations: 'Generic estimate; nutrient-specific losses not modeled.',
                }
              : {
                  line_ref: target.line_ref,
                  decision: 'no_adjustment',
                  rationale: '',
                  limitations: '',
                }),
          },
        };
      },
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async () => ({ status: 200, ok: true, data: {} }),
    } as unknown as NetworkAdapter;
    const result = await requestCookingAdjustmentProposals({
      network,
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.aiAttempted).toBe(true);
    expect(posted?.['request_version']).toBe(AI_COOKING_ADJUSTMENT_REQUEST_VERSION);
    const targets = posted?.['targets'] as Array<Record<string, unknown>>;
    expect(targets.find((target) => target['line_ref'] === oilRef)?.['resolved_grams']).toBe(448);
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, result.proposals, { basis: 'shiso_estimate' });
    expect(applied.ok).toBe(true);
    expect(applied.applied[0]?.basis).toBe('shiso_estimate');
    expect(applied.applied[0]?.retention_percent).toBe(10);
    expect(applied.applied[0]?.consumed_grams).toBeCloseTo(44.8, 6);

    // A model response that invents grams or another authority field fails closed.
    const badNetwork = {
      post: async () => ({
        status: 200,
        ok: true,
        data: {
          ok: true,
          contract_version: AI_COOKING_ADJUSTMENT_CONTRACT_VERSION,
          adjustments: [],
        },
      }),
      get: async () => ({ status: 200, ok: true, data: {} }),
      request: async () => ({ status: 200, ok: true, data: {} }),
    } as unknown as NetworkAdapter;
    const bad = await requestCookingAdjustmentProposals({
      network: badNetwork,
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    expect(bad.ok).toBe(false);
    if (bad.ok === false) expect((bad as { code?: string }).code).toBe('invalid_response');
  });

  it('buildCookingAdjustmentRequest preserves whole-recipe source and excludes unresolved lines', () => {
    const prepared = prepareReview(ordinarySoupRecipe());
    const built = buildCookingAdjustmentRequest({
      recipe: prepared.recipe,
      session: prepared.session,
      adapted: prepared.adapted,
      state: prepared.state,
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect((built.body['recipe'] as { ingredients: unknown[] }).ingredients.length).toBe(prepared.recipe.ingredients.length);
      expect((built.body['instructions'] as unknown[]).length).toBe(prepared.recipe.instructions.length);
      expect(built.allowedLineRefs.length).toBeGreaterThan(0);
    }
  });
});

describe('ASA-06B SHISO catfish clarification continuation and receipts', () => {
  function buildControllerContext(recipe: ObsidianRecipe = catfishRecipe()) {
    const controller = createShisoNutritionReviewController(recipe, ASA06_SESSION)!;
    // Ensure every line is resolved through the same authenticated selection boundary.
    for (const row of controller.getSnapshot().rows) {
      if (row.resolved_grams !== undefined) continue;
      const text = row.original_text;
      const fdc = /oil/i.test(text) ? 7001 : /catfish/i.test(text) ? 7002 : 7003;
      const projection = row;
      const portions = ASA06_SESSION.reviewPortions(fdc);
      const portionIndex = portions.ok && portions.review.candidates.length > 0 ? portions.review.candidates[0]!.index : undefined;
      const selected = controller.selectUsdaNutritionSource({
        lineRef: row.line_ref,
        fdcId: fdc,
        ...(portionIndex !== undefined && !/catfish/i.test(text) ? { portionIndex } : {}),
        selectionOrigin: 'shiso_user_directed',
      });
      if (!selected.ok) throw new Error(`select failed: ${selected.summary} for ${projection.original_text}`);
    }
    const calls: Array<{ path: string; body: unknown }> = [];
    const network = {
      post: async (path: string, body: unknown) => {
        calls.push({ path, body });
        throw new Error('network should not be called by deterministic cooking continuation');
      },
      get: async () => { throw new Error('network should not be called'); },
      request: async () => { throw new Error('network should not be called'); },
    } as unknown as NetworkAdapter;
    const applyReview = { calls: 0 };
    const save = { calls: 0, ok: true };
    const ctx = {
      session: ASA06_SESSION,
      get recipe() {
        const rows = controller.getSnapshot().rows;
        return {
          title: recipe.title,
          servings: recipe.servings,
          ingredients: rows.map((row) => {
            const ingredient = recipe.ingredients.find((entry) => (entry as { original?: string }).original === row.original_text) ?? recipe.ingredients[0];
            return {
              text: (ingredient as { original?: string }).original ?? ingredient.name,
              name: ingredient.name,
              ...(ingredient as { amount?: number }).amount !== undefined ? { amount: (ingredient as { amount?: number }).amount } : {},
              ...(ingredient as { unit?: string }).unit !== undefined ? { unit: (ingredient as { unit?: string }).unit } : {},
              line_ref: row.line_ref,
            };
          }),
          instructions: recipe.instructions.map((step) => ({ text: step.text })),
        };
      },
      get nutrition() {
        const snapshot = controller.getSnapshot();
        return snapshot === null ? null : {
          rows: snapshot.rows,
          reviewRows: snapshot.reviewRows,
          preview: snapshot.preview,
          summary: snapshot.summary,
          unsaved: snapshot.unsaved,
          aiContributions: snapshot.aiContributions,
          nutrientCoverage: snapshot.nutrientCoverage,
          recipeDigest: snapshot.recipeDigest ?? null,
          reviewIdentity: snapshot.reviewIdentity,
        };
      },
      runAnalysis: async (signal?: AbortSignal) => controller.analyze(signal),
      applyNutritionSourceSelection: async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionSourceSelection']>>[0]) => {
        const outcome = controller.selectUsdaNutritionSource(input);
        return outcome.ok
          ? {
              ok: true,
              line_ref: input.lineRef,
              fdc_id: input.fdcId,
              description: outcome.description,
              resolved_grams: outcome.resolved_grams,
              ...(outcome.portion !== undefined ? { portion: outcome.portion } : {}),
              changed: outcome.changed,
              summary: outcome.summary,
              recalculation: outcome.recalculation,
              working_unsaved: true,
            }
          : { ...outcome };
      },
      applyNutritionCookingAdjustment: async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionCookingAdjustment']>>[0]) =>
        controller.applyCookingAdjustment(input),
      applyNutritionReview: async () => {
        applyReview.calls += 1;
        return { ok: true, applied: true, message: 'Applied to the unsaved working recipe.' };
      },
      saveWorkingRecipe: async () => {
        save.calls += 1;
        return save.ok
          ? { ok: true, saved: true, summary: 'Saved and verified.' }
          : { ok: false, saved: false, summary: 'Save failed.' };
      },
    } as unknown as ShisoToolContext;
    return { controller, ctx, network, calls, applyReview, save };
  }

  it('treats "2 cups" and "2 cups of canola oil" as quantity confirmation, not retained oil; asks one retention question without re-reading', async () => {
    const { controller, ctx, network, calls } = buildControllerContext();
    const oilRef = controller.getSnapshot().rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    let state = initialShisoConversation();
    state = appendShisoMessage(state, { role: 'user', text: 'Analyze the catfish nutrition.', proposalCount: 0 });
    state = appendShisoMessage(state, {
      role: 'assistant',
      text: 'For “2 cups canola oil, or enough for a 1/2-inch depth in the skillet”, how much of that oil actually ends up in the fish?',
      proposalCount: 0,
    });
    for (const reply of ['2 cups', '2 cups of canola oil']) {
      const outcome = await runShisoConversationTurn({ network, context: CONTEXT, toolContext: ctx }, state, reply);
      expect(outcome.ok).toBe(true);
      expect(outcome.toolsUsed).toEqual([]);
      expect(calls).toHaveLength(0);
      expect(outcome.message).toContain('not the amount retained');
      expect(outcome.message).toMatch(/how much actually ends up eaten/i);
      expect(controller.getSnapshot().rows.find((row) => row.line_ref === oilRef)?.cooking_adjustment).toBeUndefined();
      // Reuse the same clarification state to verify both identical outcomes.
      state = outcome.state;
    }
    expect(controller.getSnapshot().preview?.totals.calories?.amount).toBeGreaterThan(2000);
  });

  it('initial completion asks one retention clarification instead of counting the full oil', async () => {
    const { controller, ctx, network } = buildControllerContext();
    (ctx as unknown as { acceptNutritionContributions: () => boolean }).acceptNutritionContributions = () => true;
    let state = appendShisoMessage(initialShisoConversation(), {
      role: 'user',
      text: 'Complete the nutrition for the catfish recipe.',
      proposalCount: 0,
    });
    const outcome = await runShisoConversationTurn({ network, context: CONTEXT, toolContext: ctx }, state, 'Complete the nutrition for the catfish recipe.');
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('not the amount retained');
    expect(outcome.message).toContain('Nothing was applied or saved.');
    const oilRef = controller.getSnapshot().rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    expect(controller.getSnapshot().rows.find((row) => row.line_ref === oilRef)?.cooking_adjustment).toBeUndefined();
    expect(controller.getSnapshot().preview?.totals.calories?.amount).toBeGreaterThan(2000);
  });

  it('continues from "Use your best estimate" and "Estimate how much oil actually ends up in the fish"', async () => {
    for (const phrase of [
      'Use your best estimate',
      'Estimate how much oil actually ends up in the fish',
    ]) {
      const { controller, ctx, network, calls } = buildControllerContext();
      const oilRef = controller.getSnapshot().rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
      let state = initialShisoConversation();
      if (phrase.startsWith('Use')) {
        state = appendShisoMessage(state, {
          role: 'assistant',
          text: 'How much of the canola oil actually ends up in the fish?',
          proposalCount: 0,
        });
      }
      const outcome = await runShisoConversationTurn({ network, context: CONTEXT, toolContext: ctx }, state, phrase);
      expect(outcome.ok).toBe(true);
      expect(calls).toHaveLength(0);
      expect(outcome.toolsUsed).toContain('set_cooking_adjustment');
      expect(outcome.toolsUsed).toContain('get_nutrition_review');
      expect(outcome.message).toContain('44.8 g of 448 g retained');
      expect(outcome.message).toContain('10%');
      expect(outcome.message).toMatch(/working review was recalculated/i);
      expect(outcome.message).not.toContain('How much actually ends up eaten');
      const row = controller.getSnapshot().rows.find((entry) => entry.line_ref === oilRef);
      expect(row?.cooking_adjustment?.consumed_grams).toBeCloseTo(44.8, 6);
      expect(controller.getSnapshot().preview?.totals.calories?.amount).toBeLessThan(2000);
    }
  });

  it('records unresolved retention (partial) when the recipe lacks a defensible estimate', async () => {
    const recipe = {
      ...catfishRecipe(),
      instructions: [{ stepNumber: 1, text: 'Cook the fish until done.' }],
    } as ObsidianRecipe;
    const { controller, ctx, network } = buildControllerContext(recipe);
    const oilRef = controller.getSnapshot().rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    let state = appendShisoMessage(initialShisoConversation(), {
      role: 'assistant',
      text: 'How much of the canola oil actually ends up in the fish?',
      proposalCount: 0,
    });
    const outcome = await runShisoConversationTurn({ network, context: CONTEXT, toolContext: ctx }, state, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toContain('set_cooking_adjustment');
    const snap = controller.getSnapshot();
    expect(snap.preview?.status).toBe('partial');
    expect(snap.rows.find((row) => row.line_ref === oilRef)?.cooking_adjustment_issue).toContain('do not support');
    expect(snap.rows.find((row) => row.line_ref === oilRef)?.cooking_adjustment).toBeUndefined();
    expect(snap.preview?.unresolved.some((entry) => entry.line_ref === oilRef)).toBe(true);
  });

  it('applies and saves only when authorized, reporting verified persistence or failure truthfully', async () => {
    {
      const { controller, ctx, network, applyReview, save } = buildControllerContext();
      let state = appendShisoMessage(initialShisoConversation(), {
        role: 'assistant',
        text: 'How much of the canola oil actually ends up in the fish?',
        proposalCount: 0,
      });
      const outcome = await runShisoConversationTurn(
        { network, context: CONTEXT, toolContext: ctx, nutritionAuthority: { enabled: true } },
        state,
        'Use your best estimate',
      );
      expect(outcome.ok).toBe(true);
      expect(applyReview.calls).toBe(1);
      expect(save.calls).toBe(1);
      expect(outcome.toolsUsed).toContain('apply_nutrition_review');
      expect(outcome.toolsUsed).toContain('save_working_recipe');
      expect(outcome.message).toContain('canonical Vault save confirmed persistence');
      expect(controller.getSnapshot().preview?.totals.calories?.amount).toBeLessThan(2000);
    }
    {
      const { ctx, network, save } = buildControllerContext();
      save.ok = false;
      const state = appendShisoMessage(initialShisoConversation(), {
        role: 'assistant',
        text: 'How much of the canola oil actually ends up in the fish?',
        proposalCount: 0,
      });
      const outcome = await runShisoConversationTurn(
        { network, context: CONTEXT, toolContext: ctx, nutritionAuthority: { enabled: true } },
        state,
        'Use your best estimate',
      );
      expect(outcome.ok).toBe(true);
      expect(outcome.message).toContain('persistence was not confirmed');
      expect(outcome.message).not.toContain('confirmed persistence.');
    }
  });

  it('rejects stale recipe binding and invalid cooking tool arguments without mutation', async () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = prepared.state.rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    const outcome = await executeShisoTool({
      tool: 'set_cooking_adjustment',
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 101,
      rationale: 'bad',
    }, {
      session: prepared.session,
      recipe: null,
      nutrition: null,
    } as never);
    expect(outcome.ok).toBe(false);

    const { controller, ctx } = buildControllerContext();
    const row = controller.getSnapshot().rows.find((entry) => /canola oil/.test(entry.original_text))!;
    // Simulate stale recipe line identity: context recipe no longer matches review rows.
    const staleCtx = {
      ...ctx,
      recipe: {
        ...(ctx.recipe as object),
        ingredients: ((ctx.recipe as unknown as { ingredients: Array<{ line_ref: string }> }).ingredients).map((ingredient) =>
          ingredient.line_ref === row.line_ref ? { ...ingredient, line_ref: 'ing:0:stale' } : ingredient
        ),
      },
    } as unknown as ShisoToolContext;
    const stale = await executeShisoTool({
      tool: 'set_cooking_adjustment',
      line_ref: row.line_ref,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Disclosed estimate.',
    }, staleCtx);
    expect(stale.ok).toBe(false);
    if (stale.ok === false) expect((stale as { code?: string }).code).toBe('stale_recipe');
    expect(controller.getSnapshot().rows.find((entry) => entry.line_ref === row.line_ref)?.cooking_adjustment).toBeUndefined();
  });

  it('clears a cooking adjustment when the line mass/identity changes', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = prepared.state.rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Disclosed estimate.',
    }]);
    expect(Object.keys(applied.state.cookingAdjustments ?? {})).toContain(oilRef);
    const cleared = phase4Reducer(applied.state, { type: 'clear_portion', lineRef: oilRef });
    expect(cleared.cookingAdjustments?.[oilRef]).toBeUndefined();
    expect(cleared.cookingAdjustmentIssues?.[oilRef]).toBeUndefined();
    const recalculated = prepared.session.calculate(buildCalculationRequest(prepared.adapted, cleared));
    // Recalculation fails closed or shows the line unresolved; it never keeps a stale adjustment.
    if (recalculated.ok) {
      expect(recalculated.preview.ingredients.find((entry) => entry.line_ref === oilRef)?.cooking_adjustment).toBeUndefined();
    }
  });

  it('comparison sanity: buttermilk + soup fixtures remain distinct (no blanket retention)', () => {
    const chicken = prepareReview(buttermilkFriedChickenRecipe());
    const soup = prepareReview(ordinarySoupRecipe());
    const chickenTargets = chicken.state.preview!.ingredients
      .filter((entry) => entry.outcome === 'calculated' && entry.resolved_grams !== undefined)
      .map((entry) => ({
        line_ref: entry.line_ref,
        original_text: entry.original_text,
        resolved_grams: entry.resolved_grams as number,
      }));
    const chickenProposals = deriveLocalCookingAdjustmentProposals({ recipe: chicken.recipe, targets: chickenTargets });
    expect(chickenProposals.length).toBe(3);
    const soupTargets = soup.state.preview!.ingredients
      .filter((entry) => entry.outcome === 'calculated' && entry.resolved_grams !== undefined)
      .map((entry) => ({
        line_ref: entry.line_ref,
        original_text: entry.original_text,
        resolved_grams: entry.resolved_grams as number,
      }));
    expect(deriveLocalCookingAdjustmentProposals({ recipe: soup.recipe, targets: soupTargets })).toEqual([]);
  });
});
