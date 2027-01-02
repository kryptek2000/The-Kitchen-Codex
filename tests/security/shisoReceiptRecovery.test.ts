/**
 * ACI-01-F2 — save recovery receipts (socket-independent).
 *
 * These tests exercise `runShisoConversationTurn` end to end against the REAL
 * server turn function, but with an in-process transport and a scripted
 * provider. No HTTP listener, no socket, no credentials, no USDA bundle and no
 * Vault are involved, so the receipt contract is independently reproducible
 * even in a restricted runner.
 *
 * The contract:
 *   - a failed Save is cleared only by a later VERIFIED save (`saved: true`)
 *     of the SAME target, SAME operation and SAME intended working revision;
 *   - a Save for another target, another operation or a later revision never
 *     conceals the earlier failure;
 *   - a no-op Save (`saved: false`) is not persistence and never recovers.
 */
import { beforeAll, describe, expect, it } from 'vitest';

import type { AiCapabilities, AiJsonSchema, AiProvider, AiStructuredOptions } from '../../src/core/ai/types';
import type { RegisteredProvider } from '../../server/ai/providerRegistry';
import { runShisoTurn } from '../../server/shiso/conversationTurn';
import { readShisoTurnRequest } from '../../server/shiso/turnRequest';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { SettingsAdapter } from '../../src/application/adapters/SettingsAdapter';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import {
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import type { ShisoToolContext } from '../../src/application/shisoTools';
import {
  SHISO_ENDPOINT,
  type ShisoConversationContext,
} from '../../src/core/shiso/protocol';

type ScriptEntry =
  | { readonly kind: 'tool_request'; readonly tool: string; readonly args: Record<string, unknown> }
  | { readonly kind: 'reply'; readonly text: string };

const SAVE_REQUEST: ScriptEntry = {
  kind: 'tool_request',
  tool: 'save_working_recipe',
  args: { tool: 'save_working_recipe' },
};

const EDIT_REQUEST: ScriptEntry = {
  kind: 'tool_request',
  tool: 'apply_ingredient_edits',
  args: {
    tool: 'apply_ingredient_edits',
    edits: [{ line_ref: 'ing:0:egg', new_name: 'large eggs' }],
  },
};

beforeAll(async () => {
  const settings: Pick<SettingsAdapter, 'get'> = { get: async () => null };
  await hydrateAiSelections(settings);
});

function providerFor(
  script: readonly ScriptEntry[],
  onProviderCall?: (index: number) => void,
): { provider: AiProvider; calls: () => number } {
  let index = 0;
  const provider: AiProvider = {
    id: 'gemini',
    name: 'gemini-receipt-test',
    capabilities: {
      reasoning: true,
      structuredOutput: true,
      recipeGeneration: false,
      webSearch: false,
    } as AiCapabilities,
    isAvailable: () => true,
    testConnection: async () => true,
    generate: async () => '',
    generateStructured: async (
      _prompt: string,
      _schema: AiJsonSchema,
      _options?: AiStructuredOptions,
    ) => {
      const current = index;
      index += 1;
      onProviderCall?.(current);
      return script[Math.min(current, script.length - 1)] as never;
    },
  };
  return { provider, calls: () => index };
}

/**
 * An in-process stand-in for `POST /api/shiso/turn`. It calls the same
 * `runShisoTurn` the Express route calls; only authentication, rate limiting
 * and entitlement middleware are omitted because this test is about the
 * browser-side operation ledger, not route admission.
 */
function directNetwork(script: readonly ScriptEntry[], onProviderCall?: (index: number) => void): NetworkAdapter {
  const { provider } = providerFor(script, onProviderCall);
  const registry: RegisteredProvider[] = [{
    provider,
    defaultCapabilities: { ...provider.capabilities } as AiCapabilities,
  }];

  async function dispatch(path: string, body?: unknown) {
    if (path !== SHISO_ENDPOINT) {
      return { status: 404, ok: false, data: { ok: false, code: 'not_found' } };
    }
    const parsed = readShisoTurnRequest(body);
    if (parsed === null) {
      return { status: 400, ok: false, data: { ok: false, code: 'invalid_request' } };
    }
    const result = await runShisoTurn(parsed, { registry, userSelection: null });
    return {
      status: result.ok === true ? 200 : 503,
      ok: result.ok === true,
      data: result,
    };
  }

  return {
    request: (request) => dispatch(request.path, request.body),
    get: (path) => dispatch(path),
    post: (path, body) => dispatch(path, body),
  } as unknown as NetworkAdapter;
}

function contextFor(recipeKey: string): ShisoConversationContext {
  return {
    recipe: { title: 'Receipt fixture', servings: 1, ingredientCount: 1, stepCount: 0 },
    nutrition: {
      available: false,
      summary: null,
      unresolvedCount: 0,
      needsAmountCount: 0,
      needsMatchCount: 0,
      unsavedWorkingReview: false,
    },
    recipeKey,
    sessionIdentity: 'receipt-session',
  } as ShisoConversationContext;
}

function toolContext(overrides: Partial<ShisoToolContext> = {}): ShisoToolContext {
  return {
    session: null,
    recipe: {
      title: 'Receipt fixture',
      servings: 1,
      ingredients: [{ text: '4 eggs', name: 'eggs', line_ref: 'ing:0:egg' }],
      instructions: [],
    },
    nutrition: null,
    ...overrides,
  } as unknown as ShisoToolContext;
}

function appliedEdit() {
  return {
    ok: true,
    applied: [{
      line_ref: 'ing:0:egg',
      before: '4 eggs',
      after: '4 large eggs',
      changes: ['name: "eggs" → "large eggs"'],
    }],
    refused: [],
    summary: 'Applied 1 ingredient change to the UNSAVED working copy.',
    working_unsaved: true,
    note: 'Nothing is written to the Vault until an explicit Save.',
  };
}

describe('ACI-01-F2 — Save recovery is bound to the intended persistence outcome', () => {
  it('clears a failed Save only through a verified save of the same target and revision', async () => {
    let saveCalls = 0;
    const ctx = toolContext({
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'The first Vault write failed.',
            }
          : { ok: true, saved: true, message: 'Saved successfully on retry.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          SAVE_REQUEST,
          { kind: 'reply', text: 'The retry saved the recipe.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    expect(outcome.message).toBe('The retry saved the recipe.');
    expect(outcome.message).not.toContain('The first Vault write failed.');
    expect(outcome.toolsUsed.filter((tool) => tool === 'save_working_recipe')).toHaveLength(2);
  }, 60000);

  it('does not let a later-revision save erase an earlier failed revision', async () => {
    let saveCalls = 0;
    const ctx = toolContext({
      applyIngredientEdits: async () => appliedEdit(),
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'The original revision was not saved.',
            }
          : { ok: true, saved: true, message: 'Saved the later revision.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          EDIT_REQUEST,
          SAVE_REQUEST,
          { kind: 'reply', text: 'Everything is saved.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    // The later Save is real and must be reported, but it persisted a DIFFERENT
    // working revision, so the first failure is still outstanding.
    expect(outcome.message).toContain('The original revision was not saved.');
    expect(outcome.message).toContain('Saved the later revision.');
    expect(outcome.message).toContain('partially complete');
    expect(outcome.message).not.toBe('Everything is saved.');
  }, 60000);

  it('does not let a save for another target conceal the failed target', async () => {
    let saveCalls = 0;
    let activeKey = 'recipe-a';
    const ctx = toolContext({
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'Recipe A was not saved.',
            }
          : { ok: true, saved: true, message: 'Recipe B was saved.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork(
          [SAVE_REQUEST, SAVE_REQUEST, { kind: 'reply', text: 'Saved.' }],
          (index) => {
            // The application rebinds the active recipe between tool attempts.
            if (index === 1) activeKey = 'recipe-b';
          },
        ),
        context: {
          ...contextFor('recipe-a'),
          get recipeKey() {
            return activeKey;
          },
        } as ShisoConversationContext,
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    expect(outcome.message).toContain('Recipe A was not saved.');
    expect(outcome.message).toContain('Recipe B was saved.');
    expect(outcome.message).not.toBe('Saved.');
  }, 60000);

  it('answers ordinary culinary advice without application tools', async () => {
    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          { kind: 'reply', text: 'Rest the chicken, then carve against the grain.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: toolContext(),
      },
      initialShisoConversation(),
      'How do I keep roast chicken moist?',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual([]);
    expect(outcome.message).toBe('Rest the chicken, then carve against the grain.');
  }, 60000);

  it('continues toward Apply/Save when a prior correction changed the working copy but batch coverage is unchanged', async () => {
    const ctx = toolContext({
      session: {} as never,
      nutrition: { rows: [], summary: 'working review', unsaved: true } as never,
      applyIngredientEdits: async () => appliedEdit(),
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'No additional supported batch correction was available.',
        before_resolved_count: 8,
        resolved_count: 8,
        total_count: 10,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          EDIT_REQUEST,
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          { kind: 'reply', text: 'The requested correction is complete and ready to apply.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'Update the nutrition review: continue the nutrition correction task',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toBe('The requested correction is complete and ready to apply.');
    expect(outcome.message).not.toContain('batch correction changed nothing');
    expect(outcome.toolsUsed).toEqual(['apply_ingredient_edits', 'apply_nutrition_corrections']);
  }, 60000);

  it('does not treat a no-op Save as progress toward the correction objective', async () => {
    const ctx = toolContext({
      session: {} as never,
      nutrition: { rows: [], summary: 'working review', unsaved: true } as never,
      saveWorkingRecipe: async () => ({ ok: true, saved: false, message: 'There is nothing to save.' }),
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'No additional supported batch correction was available.',
        before_resolved_count: 8,
        resolved_count: 8,
        total_count: 10,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          { kind: 'reply', text: 'Everything is fixed.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'Update the nutrition review: fix it and save it',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('batch correction changed nothing');
    expect(outcome.message).not.toBe('Everything is fixed.');
    expect(outcome.message).not.toContain('A successful Vault-save observation was recorded');
  }, 60000);

  it('still stops a batch correction that changed nothing in a turn with no prior progress', async () => {
    const ctx = toolContext({
      session: {} as never,
      nutrition: { rows: [], summary: 'working review', unsaved: true } as never,
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'No additional supported batch correction was available.',
        before_resolved_count: 8,
        resolved_count: 8,
        total_count: 10,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          { kind: 'reply', text: 'Everything is fixed.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'Update the nutrition review: apply the supported corrections',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('batch correction changed nothing');
    expect(outcome.message).not.toBe('Everything is fixed.');
  }, 60000);

  const limeSession = {
    searchFoods: () => ({
      ok: true,
      results: [{ fdc_id: 168156, exact_fdc_id: true, description: 'Lime juice, raw', record_digest: 'lime-record-digest' }],
    }),
    reviewPortions: () => ({
      ok: true,
      review: {
        candidates: [{ index: 1, kind: 'volume', effective_amount: 1, gram_weight: 30.8, display_label: '1 fl oz = 30.8 g' }],
      },
    }),
    reviewCountPortions: () => ({ ok: false }),
    calculate: () => ({ ok: false }),
  } as never;
  const limeRecipe = {
    title: 'T',
    servings: 1,
    ingredients: [
      { text: '4 eggs', name: 'eggs', line_ref: 'ing:0:egg' },
      { text: '2 tsp lime juice', name: 'lime juice', line_ref: 'ing:1:lime' },
    ],
    instructions: [],
  };
  const limeNutrition = {
    rows: [],
    summary: 'working review',
    unsaved: true,
    reviewRows: [{ line_ref: 'ing:1:lime', review_digest: 'lime-review', original_text: '2 tsp lime juice' }],
  } as never;

  it('does not treat an unchanged source selection as progress', async () => {
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionSourceSelection: async () => ({
        ok: true,
        line_ref: 'ing:1:lime',
        fdc_id: 168156,
        resolved_grams: 10.27,
        changed: false,
        summary: 'Verified the same lime portion.',
        recalculation: 'partial',
        working_unsaved: true,
      }),
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'No additional supported batch correction was available.',
        before_resolved_count: 8,
        resolved_count: 8,
        total_count: 10,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'select_usda_nutrition_source',
            args: { tool: 'select_usda_nutrition_source', line_ref: 'ing:1:lime', fdc_id: 168156, portion_index: 1 },
          },
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          { kind: 'reply', text: 'Everything is fixed.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('batch correction changed nothing');
    expect(outcome.message).not.toBe('Everything is fixed.');
  }, 60000);

  it('does not treat an unrelated ingredient edit as progress for the lime objective', async () => {
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyIngredientEdits: async () => appliedEdit(),
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'No additional supported batch correction was available.',
        before_resolved_count: 8,
        resolved_count: 8,
        total_count: 10,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          EDIT_REQUEST,
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          { kind: 'reply', text: 'Everything is fixed.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('batch correction changed nothing');
    expect(outcome.message).not.toBe('Everything is fixed.');
  }, 60000);

  const zeroLimeBatch = async () => ({
    ok: true,
    applied: [],
    failed: [],
    regressed: [],
    changes: [],
    unresolved: [],
    summary: 'No additional supported batch correction was available.',
    before_resolved_count: 1,
    resolved_count: 1,
    total_count: 2,
    recalculation: 'partial',
    working_unsaved: true,
  } as never);

  it('continues a flat-coverage correction through Apply and Save', async () => {
    const ctx = toolContext({
      session: {} as never,
      nutrition: {
        rows: [
          { line_ref: 'ing:0:egg', resolved_grams: 50 },
          { line_ref: 'ing:1:lime', resolved_grams: 10.27 },
        ],
        summary: 'working review',
        unsaved: true,
        workingCopyApplied: false,
      } as never,
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [{ line_ref: 'ing:1:lime', label: 'lime juice', description: 'Lime juice, raw' }],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'Verified a replacement lime portion; coverage is unchanged.',
        before_resolved_count: 2,
        resolved_count: 2,
        total_count: 2,
        recalculation: 'complete',
        working_unsaved: true,
      } as never),
      applyNutritionReview: async () => ({ ok: true, applied: true, message: 'The reviewed nutrition was applied.' }),
      saveWorkingRecipe: async () => ({ ok: true, saved: true, message: 'Saved the recipe.' }),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          { kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' } },
          SAVE_REQUEST,
          { kind: 'reply', text: 'The lime binding is updated and saved.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition and save it',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual([
      'apply_nutrition_corrections',
      'apply_nutrition_review',
      'save_working_recipe',
    ]);
    expect(outcome.message).toBe('The lime binding is updated and saved.');
    expect(outcome.message).not.toContain('changed nothing in the working review');
  }, 60000);

  const eggOnlyBatch = (before: number, after: number, total: number) => async () => ({
    ok: true,
    applied: [{ line_ref: 'ing:0:egg', label: 'eggs', description: 'Egg, whole' }],
    failed: [],
    regressed: [],
    changes: [],
    unresolved: [],
    summary: 'Applied the egg correction.',
    before_resolved_count: before,
    resolved_count: after,
    total_count: total,
    recalculation: 'partial',
    working_unsaved: true,
  } as never);

  it('does not treat a current targeted batch with an unrelated applied effect as targeted progress', async () => {
    let providerCalls = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      // The receipt changes egg and moves coverage, but never touches lime.
      applyNutritionCorrections: eggOnlyBatch(1, 2, 3),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          { kind: 'reply', text: 'The lime nutrition is fixed.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['apply_nutrition_corrections']);
    // The unrelated effect is real and may justify continued investigation,
    // but it is not progress toward lime and cannot support the success claim.
    expect(providerCalls).toBe(2);
    expect(outcome.message).toContain('No verified effect established the requested change for ing:1:lime.');
    expect(outcome.message).toContain('Other editing receipts were verified');
    expect(outcome.message).toContain('2 of 3');
    expect(outcome.message).not.toContain('The lime nutrition is fixed.');
    expect(outcome.message).not.toContain('Apply was observed');
  }, 60000);

  it('does not treat a coverage change without a relevant verified effect as targeted progress', async () => {
    let providerCalls = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'Coverage moved, but no line effect was verified.',
        before_resolved_count: 1,
        resolved_count: 2,
        total_count: 3,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          { kind: 'reply', text: 'The lime nutrition is fixed.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    // No concrete verified effect => no permission to continue and no targeted
    // progress. The reply is not consumed.
    expect(providerCalls).toBe(1);
    expect(outcome.toolsUsed).toEqual(['apply_nutrition_corrections']);
    expect(outcome.message).toContain('the batch added no verified effect for the requested target: 2 of 3');
    expect(outcome.message).not.toContain('changed nothing in the working review');
    expect(outcome.message).not.toContain('The lime nutrition is fixed.');
  }, 60000);

  it('uses the same relevance rule for a prior unrelated effect and a current unrelated effect', async () => {
    let batch = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: async () => {
        batch += 1;
        return eggOnlyBatch(1, 1, 2)();
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          // A prior recipe-wide batch verified egg only.
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          // The current targeted lime batch also verifies egg only.
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'The lime nutrition is fixed.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(batch).toBe(2);
    expect(outcome.message).toContain('No verified effect established the requested change for ing:1:lime.');
    expect(outcome.message).not.toContain('The lime nutrition is fixed.');
  }, 60000);

  it('does not let a stale earlier full-coverage receipt fulfill a later targeted revision', async () => {
    let batch = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: async () => {
        batch += 1;
        if (batch === 1) {
          // Earlier revision reports full coverage without a concrete line
          // effect. It must not survive as fulfillment after the later revision.
          return {
            ok: true,
            applied: [],
            failed: [],
            regressed: [],
            changes: [],
            unresolved: [],
            summary: 'The earlier review had complete coverage.',
            before_resolved_count: 1,
            resolved_count: 2,
            total_count: 2,
            recalculation: 'complete',
            working_unsaved: true,
          } as never;
        }
        return eggOnlyBatch(1, 1, 2)();
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'The lime nutrition is fixed.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(batch).toBe(2);
    expect(outcome.message).toContain('No verified effect established the requested change for ing:1:lime.');
    expect(outcome.message).not.toBe('The lime nutrition is fixed.');
  }, 60000);

  it('lets a prior verified effect for the same target establish the objective', async () => {
    let batch = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: async () => {
        batch += 1;
        if (batch === 1) {
          // A prior recipe-wide batch genuinely verified lime at flat coverage.
          return {
            ok: true,
            applied: [{ line_ref: 'ing:1:lime', label: 'lime juice', description: 'Lime juice, raw' }],
            failed: [],
            regressed: [],
            changes: [],
            unresolved: [],
            summary: 'Verified the lime correction.',
            before_resolved_count: 1,
            resolved_count: 1,
            total_count: 2,
            recalculation: 'partial',
            working_unsaved: true,
          } as never;
        }
        // The current targeted batch verifies an unrelated line.
        return eggOnlyBatch(1, 1, 2)();
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'The lime correction is verified.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(batch).toBe(2);
    expect(outcome.toolsUsed).toEqual(['apply_nutrition_corrections', 'apply_nutrition_corrections']);
    expect(outcome.message).toBe('The lime correction is verified.');
    expect(outcome.message).not.toContain('No verified effect established');
  }, 60000);

  it('keeps bounded alternative investigation after an unrelated current effect', async () => {
    let providerCalls = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: eggOnlyBatch(1, 1, 2),
      applyNutritionSourceSelection: async () => ({
        ok: true,
        line_ref: 'ing:1:lime',
        fdc_id: 168156,
        resolved_grams: 10.27,
        changed: true,
        summary: 'Verified the lime source and portion.',
        recalculation: 'partial',
        working_unsaved: true,
      }),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          {
            kind: 'tool_request',
            tool: 'select_usda_nutrition_source',
            args: { tool: 'select_usda_nutrition_source', line_ref: 'ing:1:lime', fdc_id: 168156, portion_index: 1 },
          },
          { kind: 'reply', text: 'The lime source is now verified.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(providerCalls).toBe(3);
    expect(outcome.toolsUsed).toEqual(['apply_nutrition_corrections', 'select_usda_nutrition_source']);
    expect(outcome.message).toBe('The lime source is now verified.');
    expect(outcome.message).not.toContain('No verified effect established');
  }, 60000);

  it('does not let a recipe-wide Apply of other lines credit a targeted lime batch', async () => {
    let providerCalls = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: {
        ...(limeNutrition as unknown as Record<string, unknown>),
        rows: [
          { line_ref: 'ing:0:egg', resolved_grams: 50 },
          { line_ref: 'ing:1:lime', resolved_grams: undefined },
        ],
      } as never,
      applyNutritionReview: async () => ({ ok: true, applied: true, message: 'The reviewed egg nutrition was applied.' }),
      applyNutritionCorrections: zeroLimeBatch,
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          { kind: 'tool_request', tool: 'apply_nutrition_review', args: { tool: 'apply_nutrition_review' } },
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'Everything is fixed.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('changed nothing in the working review: 1 of 2');
    expect(outcome.message).not.toBe('Everything is fixed.');
    // The no-progress control stops without a third provider invocation.
    expect(providerCalls).toBe(2);
  }, 60000);

  it('does not let a recipe-wide Save of other resolved lines credit a targeted lime batch', async () => {
    let providerCalls = 0;
    const ctx = toolContext({
      session: {} as never,
      nutrition: {
        rows: [
          { line_ref: 'ing:0:egg', resolved_grams: 50 },
          { line_ref: 'ing:1:lime', resolved_grams: undefined },
        ],
        summary: 'working review',
        unsaved: true,
      } as never,
      saveWorkingRecipe: async () => ({ ok: true, saved: true, message: 'Saved the review.' }),
      applyNutritionCorrections: zeroLimeBatch,
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'Everything is fixed and saved.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition and save it',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('changed nothing in the working review: 1 of 2');
    expect(outcome.message).not.toBe('Everything is fixed and saved.');
    // The earlier verified Save is a real, separate outcome. It persisted the
    // then-current recipe; it did not satisfy the still-unresolved lime line.
    expect(outcome.message).toContain('A verified Vault save was recorded earlier');
    expect(outcome.message).not.toContain('Nothing was saved.');
    expect(providerCalls).toBe(2);
  }, 60000);

  it('does not let a recipe-wide batch on other lines credit a targeted lime batch', async () => {
    let batch = 0;
    let providerCalls = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: async () => {
        batch += 1;
        if (batch === 1) {
          return {
            ok: true,
            applied: [{ line_ref: 'ing:0:egg', label: 'eggs', description: 'Egg, whole' }],
            failed: [],
            regressed: [],
            changes: [{ line_ref: 'ing:0:egg', label: 'eggs', change: 'identity', before_status: 'needs_match', after_status: 'matched' }],
            unresolved: [],
            summary: 'Applied the egg correction.',
            before_resolved_count: 1,
            resolved_count: 2,
            total_count: 10,
            recalculation: 'partial',
            working_unsaved: true,
          } as never;
        }
        return zeroLimeBatch();
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections' } },
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'Everything is fixed.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('changed nothing in the working review: 1 of 2');
    expect(outcome.message).not.toBe('Everything is fixed.');
    expect(providerCalls).toBe(2);
  }, 60000);

  it('gives a refused item no mutation credit and does not claim Apply', async () => {
    let providerCalls = 0;
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyIngredientEdits: async () => ({
        ok: true,
        applied: [{
          line_ref: 'ing:0:egg',
          before: '4 eggs',
          after: '4 large eggs',
          changes: ['name: eggs → large eggs'],
        }],
        refused: [{
          line_ref: 'ing:1:lime',
          reason: 'semantic_information_loss',
          message: 'The lime edit was refused.',
        }],
        summary: 'Applied 1 ingredient change; 1 refused.',
        working_unsaved: true,
        note: 'Nothing is written to the Vault until an explicit Save.',
      }),
      applyNutritionCorrections: zeroLimeBatch,
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_ingredient_edits',
            args: {
              tool: 'apply_ingredient_edits',
              edits: [
                { line_ref: 'ing:0:egg', new_name: 'large eggs' },
                { line_ref: 'ing:1:lime', new_name: 'lime' },
              ],
            },
          },
          { kind: 'tool_request', tool: 'apply_nutrition_corrections', args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] } },
          { kind: 'reply', text: 'Everything is fixed.' },
        ], (index) => { providerCalls = index + 1; }),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain('changed nothing in the working review: 1 of 2');
    expect(outcome.message).toContain('remaining lines still need evidence');
    // The earlier refusal remains visible; only the false Apply claim is gone.
    expect(outcome.message).toContain('The lime edit was refused.');
    expect(outcome.message).toContain('could not apply every requested ingredient change');
    expect(outcome.message).not.toContain('Apply was observed');
    expect(outcome.message).not.toBe('Everything is fixed.');
    expect(providerCalls).toBe(2);
  }, 60000);

  it('lets a failed correction attempt yield to a verified alternative within the same budget', async () => {
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyNutritionCorrections: async () => {
        throw new Error('correction owner unavailable');
      },
      applyNutritionSourceSelection: async () => ({
        ok: true,
        line_ref: 'ing:1:lime',
        fdc_id: 168156,
        resolved_grams: 10.27,
        changed: true,
        summary: 'Verified the lime source and portion.',
        recalculation: 'partial',
        working_unsaved: true,
      }),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          {
            kind: 'tool_request',
            tool: 'select_usda_nutrition_source',
            args: { tool: 'select_usda_nutrition_source', line_ref: 'ing:1:lime', fdc_id: 168156, portion_index: 1 },
          },
          { kind: 'reply', text: 'The lime source is verified.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.toolsUsed).toEqual(['apply_nutrition_corrections', 'select_usda_nutrition_source']);
    expect(outcome.message).not.toBe('The lime source is verified.');
    expect(outcome.message).toContain('could not confirm the full requested operation');
    expect(outcome.message).toContain('nutrition source selection');
    expect(outcome.message).toContain('Verified the lime source');
  }, 60000);

  it('continues when the prior mutation targeted the same correction objective', async () => {
    const ctx = toolContext({
      session: limeSession,
      recipe: limeRecipe as never,
      nutrition: limeNutrition,
      applyIngredientEdits: async () => ({
        ...appliedEdit(),
        applied: [{
          line_ref: 'ing:1:lime',
          before: '2 tsp lime juice',
          after: '2 teaspoons lime juice',
          changes: ['formatting'],
        }],
      }),
      applyNutritionCorrections: async () => ({
        ok: true,
        applied: [],
        failed: [],
        regressed: [],
        changes: [],
        unresolved: [],
        summary: 'No additional supported batch correction was available.',
        before_resolved_count: 8,
        resolved_count: 8,
        total_count: 10,
        recalculation: 'partial',
        working_unsaved: true,
      } as never),
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          {
            kind: 'tool_request',
            tool: 'apply_ingredient_edits',
            args: { tool: 'apply_ingredient_edits', edits: [{ line_ref: 'ing:1:lime', new_name: 'lime juice' }] },
          },
          {
            kind: 'tool_request',
            tool: 'apply_nutrition_corrections',
            args: { tool: 'apply_nutrition_corrections', line_refs: ['ing:1:lime'] },
          },
          { kind: 'reply', text: 'The lime correction is complete.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'fix the lime nutrition',
    );

    expect(outcome.ok).toBe(true);
    expect(outcome.message).not.toContain('batch correction changed nothing');
  }, 60000);

  it('never treats a no-op Save as persistence or recovery', async () => {
    let saveCalls = 0;
    const ctx = toolContext({
      saveWorkingRecipe: async () => {
        saveCalls += 1;
        return saveCalls === 1
          ? {
              ok: false,
              saved: false,
              reason_code: 'write_failed',
              message: 'The Vault write failed.',
            }
          : { ok: true, saved: false, message: 'There is nothing to save.' };
      },
    });

    const outcome = await runShisoConversationTurn(
      {
        network: directNetwork([
          SAVE_REQUEST,
          SAVE_REQUEST,
          { kind: 'reply', text: 'Saved everything to the Vault.' },
        ]),
        context: contextFor('recipe-a'),
        toolContext: ctx,
      },
      initialShisoConversation(),
      'save my changes',
    );

    expect(outcome.ok).toBe(true);
    expect(saveCalls).toBe(2);
    expect(outcome.message).toContain('The Vault write failed.');
    expect(outcome.message).toContain('There is nothing to save.');
    expect(outcome.message).toContain('(no-op)');
    expect(outcome.message).not.toContain('A successful Vault-save observation was recorded');
    expect(outcome.message).not.toContain('Saved everything to the Vault.');
  }, 60000);
});
