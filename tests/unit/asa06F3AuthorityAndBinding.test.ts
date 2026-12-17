/**
 * ASA-06-F3 — conversational current-turn restrictions and pending-evidence
 * integrity. Synthetic provider/model fixtures and recording Apply/Save
 * adapters only; no paid inference or physical Vault writes are claimed here.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { createShisoNutritionReviewController } from '../../src/application/shisoNutritionReview';
import {
  appendShisoMessage,
  initialShisoConversation,
  runShisoConversationTurn,
} from '../../src/application/shisoConversation';
import { captureCookingEvidenceFromToolContext } from '../../src/application/shisoCookingEvidence';
import { executeShisoTool, type ShisoToolContext } from '../../src/application/shisoTools';
import {
  classifyTurnRestrictions,
  prohibitedTurnOperation,
} from '../../src/core/shiso/turnRestrictions';
import {
  captureCookingEvidenceFromPhase4,
  cookingReviewSourceRevision,
  sameCookingEvidenceBinding,
} from '../../src/core/shiso/cookingEvidenceBinding';
import {
  ASA06_SESSION,
  catfishRecipe,
  dredgedFriedCatfishRecipe,
  makeRecipe,
} from '../fixtures/asa06CookingFixtures';
import type { ObsidianRecipe } from '../../src/types';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import type { LiveRowState } from '../../src/core/nutritionV2/phase4';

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

const ASSISTANT_RETENTION_QUESTION = 'How much of the canola oil actually ends up in the fish?';

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

function fdcForLine(originalText: string): number {
  const text = originalText.toLowerCase();
  if (/canola oil/.test(text)) return 7001;
  if (/olive oil/.test(text)) return 7004;
  if (/catfish/.test(text)) return 7002;
  if (/salt/.test(text)) return 7003;
  if (/buttermilk/.test(text)) return 7005;
  if (/flour/.test(text)) return 7006;
  if (/chicken thighs/.test(text)) return 7007;
  if (/fried chicken/.test(text)) return 7015;
  if (/shrimp/.test(text)) return 7008;
  if (/dry pasta/.test(text)) return 7009;
  if (/cooked pasta/.test(text)) return 7010;
  if (/tomato sauce/.test(text)) return 7011;
  if (/soy sauce/.test(text)) return 7012;
  if (/carrot/.test(text)) return 7013;
  if (/garlic/.test(text)) return 7014;
  throw new Error(`No F3 fixture mapping for ${originalText}`);
}

interface HarnessOptions {
  readonly recipe?: ObsidianRecipe;
  readonly oilRetentionPercent?: number;
  readonly proposalForRow?: (row: LiveRowState) => {
    readonly line_ref: string;
    readonly decision: 'no_adjustment' | 'retained_percent' | 'discarded' | 'unresolved';
    readonly retention_percent: number | null;
    readonly rationale: string;
    readonly limitations?: string;
  };
  readonly duringProposal?: (info: {
    readonly controller: ReturnType<typeof createShisoNutritionReviewController>;
    readonly oilRef: string;
    readonly ctx: ShisoToolContext;
  }) => void | Promise<void>;
  readonly withVault?: boolean;
  readonly initialVaultLifecycle?: string;
}

function recipeViewFor(recipe: ObsidianRecipe, rows: readonly LiveRowState[]) {
  return {
    title: recipe.title,
    servings: recipe.servings,
    ingredients: rows.map((row) => {
      const ingredient = recipe.ingredients.find((entry) =>
        ((entry as { original?: string }).original ?? entry.name) === row.original_text
      ) ?? recipe.ingredients[0]!;
      return {
        text: (ingredient as { original?: string }).original ?? ingredient.name,
        name: ingredient.name,
        ...((ingredient as { amount?: number }).amount !== undefined ? { amount: (ingredient as { amount?: number }).amount } : {}),
        ...((ingredient as { unit?: string }).unit !== undefined ? { unit: (ingredient as { unit?: string }).unit } : {}),
        line_ref: row.line_ref,
      };
    }),
    instructions: recipe.instructions.map((step) => ({ text: step.text })),
  };
}

function buildHarness(options: HarnessOptions = {}) {
  const recipe = options.recipe ?? catfishRecipe();
  const controller = createShisoNutritionReviewController(recipe, ASA06_SESSION)!;
  const initialSnapshot = controller.getSnapshot();
  for (const row of initialSnapshot.rows) {
    if (typeof row.resolved_grams === 'number') continue;
    const fdcId = fdcForLine(row.original_text);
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
    if (!selected.ok) throw new Error(`F3 harness source selection failed: ${selected.summary}`);
  }
  const resolvedSnapshot = controller.getSnapshot();
  const oilRow = resolvedSnapshot.rows.find((row) => /canola oil/i.test(row.original_text));
  if (oilRow === undefined) throw new Error('F3 harness needs a canola oil target');
  const oilRef = oilRow.line_ref;
  const counts = { proposals: 0, adjustments: 0, applies: 0, saves: 0, network: 0 };
  let vaultStatus = options.withVault === true
    ? {
        vault_id: 'vault-f3-fixture',
        source: 'filesystem' as const,
        lifecycle_id: options.initialVaultLifecycle ?? 'lifecycle-1',
        recipe_count: 1,
        note_count: 0,
        connected: true,
      }
    : null;
  const vault = options.withVault === true
    ? {
        getStatus: () => vaultStatus!,
        searchRecipes: () => ({
          query: '',
          field: 'all',
          results: [],
          total_matches: 0,
          truncated: false,
        }),
        getRecipe: () => null,
        selectRecipe: () => null,
        getSelectedRecipe: () => null,
      }
    : undefined;
  let recipeViewOverride: ReturnType<typeof recipeViewFor> | null = null;
  const network = {
    post: async () => {
      counts.network += 1;
      throw new Error('F3 harness must not call the network');
    },
    get: async () => {
      counts.network += 1;
      throw new Error('F3 harness must not call the network');
    },
    request: async () => {
      counts.network += 1;
      throw new Error('F3 harness must not call the network');
    },
  } as unknown as NetworkAdapter;
  let ctx!: ShisoToolContext;
  ctx = {
    session: ASA06_SESSION,
    ...(vault !== undefined ? { vault: vault as never } : {}),
    get recipe() {
      if (recipeViewOverride !== null) return recipeViewOverride;
      const current = controller.getSnapshot();
      return recipeViewFor(recipe, current === null ? [] : current.rows);
    },
    get nutrition() {
      const snapshot = controller.getSnapshot();
      if (snapshot === null) return null;
      return snapshot as unknown as NonNullable<ShisoToolContext['nutrition']>;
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
    proposeNutritionCookingRetention: async () => {
      counts.proposals += 1;
      const snapshot = controller.getSnapshot();
      const resolvedRows = snapshot.rows.filter((row) => typeof row.resolved_grams === 'number' && row.resolved_grams > 0);
      const proposals = resolvedRows.map((row) => {
        if (options.proposalForRow !== undefined) return options.proposalForRow(row);
        if (/canola oil/i.test(row.original_text)) {
          return {
            line_ref: row.line_ref,
            decision: 'retained_percent' as const,
            retention_percent: options.oilRetentionPercent ?? 17,
            rationale: 'Model fixture: retained oil fraction judged from the whole recipe.',
            limitations: 'Synthetic model fixture; actual uptake varies.',
          };
        }
        return {
          line_ref: row.line_ref,
          decision: 'no_adjustment' as const,
          retention_percent: null,
          rationale: '',
        };
      });
      if (options.duringProposal !== undefined) {
        await options.duringProposal({ controller, oilRef, ctx });
      }
      return {
        ok: true,
        message: `SHISO evaluated cooking retention for ${resolvedRows.length} resolved ingredient lines.`,
        aiAttempted: true,
        proposals,
      };
    },
    applyNutritionCookingAdjustment: async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionCookingAdjustment']>>[0]) => {
      counts.adjustments += 1;
      return controller.applyCookingAdjustment(input);
    },
    applyNutritionCookingBatch: async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionCookingBatch']>>[0]) => {
      const outcome = controller.applyCookingAdjustmentBatch(input);
      counts.adjustments += outcome.applied.length;
      return outcome;
    },
    applyNutritionReview: async () => {
      counts.applies += 1;
      return { ok: true, applied: true, message: 'Applied to the unsaved working recipe.' };
    },
    saveWorkingRecipe: async () => {
      counts.saves += 1;
      return { ok: true, saved: true, summary: 'Saved and verified.' };
    },
  } as unknown as ShisoToolContext;
  return {
    recipe,
    controller,
    ctx,
    oilRef,
    counts,
    network,
    setVaultLifecycle: (lifecycle: string) => {
      if (vaultStatus === null) throw new Error('Vault not configured');
      vaultStatus = { ...vaultStatus, lifecycle_id: lifecycle };
    },
    mutateRecipeView: (mutate: (current: ReturnType<typeof recipeViewFor>) => ReturnType<typeof recipeViewFor>) => {
      const current = recipeViewOverride ?? recipeViewFor(recipe, controller.getSnapshot()!.rows);
      recipeViewOverride = mutate(current);
    },
  };
}

function pendingState(phraseState = initialShisoConversation()) {
  return appendShisoMessage(phraseState, {
    role: 'assistant',
    text: ASSISTANT_RETENTION_QUESTION,
    proposalCount: 0,
  });
}

async function runTurn(
  harness: ReturnType<typeof buildHarness>,
  phrase: string,
  args: {
    readonly state?: ReturnType<typeof initialShisoConversation>;
    readonly standing?: boolean;
  } = {},
) {
  return runShisoConversationTurn(
    {
      network: harness.network,
      context: CONTEXT,
      toolContext: harness.ctx,
      nutritionAuthority: { enabled: args.standing ?? true },
    },
    args.state ?? pendingState(),
    phrase,
  );
}

describe('ASA-06-F3 current-turn restrictions', () => {
  it('classifies read-only, review, recipe, Apply and Save prohibitions distinctly', () => {
    const normal = classifyTurnRestrictions('Use your best estimate');
    expect(normal).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: false,
      prohibitRecipeMutation: false,
      prohibitApply: false,
      prohibitSave: false,
      restricted: false,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Read only. Do not apply any changes.')).toMatchObject({
      readOnly: true,
      prohibitWorkingReviewMutation: true,
      prohibitRecipeMutation: true,
      prohibitApply: true,
      prohibitSave: true,
      restricted: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Read only.')).toMatchObject({
      readOnly: true,
      prohibitWorkingReviewMutation: true,
      prohibitRecipeMutation: true,
      prohibitApply: true,
      prohibitSave: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. No changes to the recipe.')).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: false,
      prohibitRecipeMutation: true,
      prohibitApply: true,
      prohibitSave: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Do not save.')).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: false,
      prohibitRecipeMutation: false,
      prohibitApply: false,
      prohibitSave: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Do not apply or save.')).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: false,
      prohibitRecipeMutation: false,
      prohibitApply: true,
      prohibitSave: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Do not apply any changes.')).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: false,
      prohibitRecipeMutation: false,
      prohibitApply: true,
      prohibitSave: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Do not save or apply.')).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: false,
      prohibitApply: true,
      prohibitSave: true,
    });
    expect(classifyTurnRestrictions('Use your best estimate. Do not change the review.')).toMatchObject({
      readOnly: false,
      prohibitWorkingReviewMutation: true,
    });
    expect(prohibitedTurnOperation('set_cooking_adjustment', normal)).toBeNull();
    expect(prohibitedTurnOperation('set_cooking_adjustment', classifyTurnRestrictions('Read only.'))).toBe('working_review');
    expect(prohibitedTurnOperation('apply_nutrition_review', classifyTurnRestrictions('Do not apply.'))).toBe('apply');
    expect(prohibitedTurnOperation('save_working_recipe', classifyTurnRestrictions('Do not save.'))).toBe('save');
  });

  it('read-only pending continuation gives an advisory estimate with zero review/recipe/Apply/Save mutation', async () => {
    for (const phrase of [
      'Use your best estimate. Read only. Do not apply any changes.',
      'Use your best estimate. Read only.',
    ]) {
      const harness = buildHarness();
      const beforeState = harness.controller.getState();
      const beforeSnapshot = JSON.stringify(harness.controller.getSnapshot());
      const outcome = await runTurn(harness, phrase);
      expect(outcome.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
      expect(harness.controller.getState()).toBe(beforeState);
      expect(JSON.stringify(harness.controller.getSnapshot())).toBe(beforeSnapshot);
      expect(harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment).toBeUndefined();
      expect(outcome.toolsUsed).not.toContain('set_cooking_adjustment');
      expect(outcome.toolsUsed).not.toContain('apply_nutrition_review');
      expect(outcome.toolsUsed).not.toContain('save_working_recipe');
      expect(outcome.message).toContain('Read-only advisory');
      expect(outcome.message).toContain('76.2 g of 448 g retained (17%)');
      expect(outcome.message).toMatch(/active nutrition review remains unchanged|not changed/i);
      expect(outcome.message).toMatch(/nothing was applied or saved/i);
    }
  });

  it('read-only initial-turn estimation behaves identically without a prior question', async () => {
    for (const phrase of [
      'Use your best estimate. Read only.',
      'Complete the nutrition for the catfish recipe. Use your best estimate. Read only.',
    ]) {
      const harness = buildHarness();
      const beforeSnapshot = JSON.stringify(harness.controller.getSnapshot());
      const outcome = await runShisoConversationTurn(
        {
          network: harness.network,
          context: CONTEXT,
          toolContext: harness.ctx,
          nutritionAuthority: { enabled: true },
        },
        initialShisoConversation(),
        phrase,
      );
      expect(outcome.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
      expect(JSON.stringify(harness.controller.getSnapshot())).toBe(beforeSnapshot);
      expect(outcome.message).toContain('76.2 g of 448 g retained (17%)');
      expect(outcome.message).toMatch(/nothing was applied or saved/i);
    }
  });

  it('no-recipe/Apply/Save restrictions preserve working-review modification but block Apply and Save', async () => {
    for (const phrase of [
      'Use your best estimate. No changes to the recipe.',
      'Use your best estimate. Do not save.',
      'Use your best estimate. Do not apply or save.',
      'Use your best estimate. Do not apply any changes.',
      'Use your best estimate. Do not save or apply.',
      'Use your best estimate. Do not apply.',
    ]) {
      const harness = buildHarness();
      const outcome = await runTurn(harness, phrase);
      expect(outcome.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 1, adjustments: 1, applies: 0, saves: 0, network: 0 });
      const oil = harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef);
      expect(oil?.cooking_adjustment?.consumed_grams).toBeCloseTo(76.16, 6);
      expect(outcome.message).toMatch(/nothing was applied to the recipe or saved/i);
      expect(outcome.message).not.toContain('Standing nutrition authority applied');
    }
  });

  it('positive controls: normal standing estimation applies and saves; no-standing only recalculates; grant survives a read-only turn', async () => {
    {
      const harness = buildHarness();
      const outcome = await runTurn(harness, 'Use your best estimate');
      expect(outcome.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 1, adjustments: 1, applies: 1, saves: 1, network: 0 });
      expect(harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment?.consumed_grams)
        .toBeCloseTo(76.16, 6);
      expect(outcome.message).toContain('Standing nutrition authority applied');
      expect(outcome.message).toContain('confirmed persistence');
    }
    {
      const harness = buildHarness();
      const outcome = await runTurn(harness, 'Estimate how much oil actually ends up in the fish', { standing: false });
      expect(outcome.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 1, adjustments: 1, applies: 0, saves: 0, network: 0 });
      expect(harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment?.consumed_grams)
        .toBeCloseTo(76.16, 6);
      expect(outcome.message).toMatch(/nothing was applied to the recipe or saved/i);
    }
    {
      const harness = buildHarness();
      const first = await runTurn(harness, 'Use your best estimate. Read only.');
      expect(first.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
      const second = await runTurn(harness, 'Use your best estimate', { state: first.state, standing: true });
      expect(second.ok).toBe(true);
      expect(harness.counts).toEqual({ proposals: 2, adjustments: 1, applies: 1, saves: 1, network: 0 });
      expect(harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment?.consumed_grams)
        .toBeCloseTo(76.16, 6);
      expect(second.message).toContain('Standing nutrition authority applied');
    }
  });

  it('enforces current-turn restrictions at the tool mutation boundary without invoking owner ports', async () => {
    const harness = buildHarness();
    const restrictedContext = new Proxy(harness.ctx, {
      get(target, property, receiver) {
        if (property === 'turnRestrictions') return classifyTurnRestrictions('Read only. Do not apply any changes.');
        return Reflect.get(target, property, receiver);
      },
    }) as ShisoToolContext;
    const before = JSON.stringify(harness.controller.getSnapshot());
    for (const args of [
      { tool: 'set_cooking_adjustment', line_ref: harness.oilRef, decision: 'retained_percent', retention_percent: 17, rationale: 'fixture' },
      { tool: 'apply_nutrition_review' },
      { tool: 'save_working_recipe' },
      { tool: 'select_usda_nutrition_source', line_ref: harness.oilRef, fdc_id: 7001, portion_index: 0 },
    ] as const) {
      const rawObservation = await executeShisoTool(args as never, restrictedContext);
      const observation = rawObservation as import('../../src/core/shiso/protocol').ShisoObservation;
      expect(observation.ok).toBe(false);
      if (!observation.ok) {
        const failure = observation as Extract<import('../../src/core/shiso/protocol').ShisoObservation, { ok: false }>;
        expect(failure.code).toBe('operation_prohibited');
        expect(failure.message).toMatch(/current instruction|read-only|nothing was/i);
      }
    }
    expect(harness.counts).toEqual({ proposals: 0, adjustments: 0, applies: 0, saves: 0, network: 0 });
    expect(JSON.stringify(harness.controller.getSnapshot())).toBe(before);
  });
});

describe('ASA-06-F3 pending culinary evidence binding', () => {
  it('rejects the original 17% judgment when the same line changes from canola FDC 7001/448 g to olive FDC 7004/432 g', async () => {
    let requestEvidence: ReturnType<typeof captureCookingEvidenceFromToolContext> = null;
    const harness = buildHarness({
      duringProposal: ({ controller, oilRef, ctx }) => {
        requestEvidence = captureCookingEvidenceFromToolContext(ctx, [oilRef]);
        expect(requestEvidence?.targets[0]).toMatchObject({ fdc_id: 7001, resolved_grams: 448 });
        const change = controller.selectUsdaNutritionSource({
          lineRef: oilRef,
          fdcId: 7004,
          portionIndex: 0,
          selectionOrigin: 'shiso_user_directed',
        });
        expect(change.ok).toBe(true);
        if (change.ok) {
          expect(change.resolved_grams).toBe(432);
        }
        const currentEvidence = captureCookingEvidenceFromToolContext(ctx, [oilRef]);
        expect(currentEvidence?.targets[0]).toMatchObject({ fdc_id: 7004, resolved_grams: 432 });
        expect(sameCookingEvidenceBinding(requestEvidence, currentEvidence)).toBe(false);
      },
    });
    const outcome = await runTurn(harness, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
    expect(outcome.message).toMatch(/evidence changed/i);
    expect(outcome.message).toMatch(/discarded/i);
    expect(outcome.message).toMatch(/nothing was applied or saved/i);
    const oil = harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef);
    expect(oil).toMatchObject({ selected_fdc_id: 7004, selected_description: 'Olive oil', resolved_grams: 432 });
    expect(oil?.cooking_adjustment).toBeUndefined();
  });

  it('unchanged positive control applies exactly 76.16 g from the synthetic 17% decision', async () => {
    const harness = buildHarness();
    const outcome = await runTurn(harness, 'Use your best estimate', { standing: false });
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 1, applies: 0, saves: 0, network: 0 });
    const oil = harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef);
    expect(oil?.cooking_adjustment).toMatchObject({
      source_grams: 448,
      retention_percent: 17,
      basis: 'shiso_estimate',
    });
    expect(oil?.cooking_adjustment?.consumed_grams).toBeCloseTo(76.16, 6);
  });

  it('rejects an obsolete judgment when the same source record changes resolved quantity (100 g to 80 g via edible yield)', async () => {
    const recipe = makeRecipe(
      'Direct Oil Fry',
      ['100 g canola oil', '600 g catfish fillets'],
      ['Heat the oil in a skillet and fry the catfish until crisp.'],
    );
    const harness = buildHarness({
      recipe,
      duringProposal: ({ controller, oilRef }) => {
        const change = controller.selectUsdaNutritionSource({
          lineRef: oilRef,
          fdcId: 7001,
          edibleYieldPercent: 80,
          edibleYieldRationale: 'Fixtures: same source record, changed resolved quantity.',
          selectionOrigin: 'shiso_user_directed',
        });
        expect(change.ok).toBe(true);
        if (change.ok) expect(change.resolved_grams).toBe(80);
      },
    });
    const outcome = await runTurn(harness, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
    expect(outcome.message).toMatch(/evidence changed/i);
    const oil = harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef);
    expect(oil?.selected_fdc_id).toBe(7001);
    expect(oil?.resolved_grams).toBe(80);
    expect(oil?.cooking_adjustment).toBeUndefined();
  });

  it('rejects stale judgment when the review revision changes on another line while awaiting', async () => {
    const harness = buildHarness({
      duringProposal: ({ controller }) => {
        const catfish = controller.getSnapshot()!.rows.find((row) => /catfish/i.test(row.original_text));
        if (catfish === undefined) throw new Error('missing catfish line');
        const change = controller.selectUsdaNutritionSource({
          lineRef: catfish.line_ref,
          fdcId: 7004,
          selectionOrigin: 'shiso_user_directed',
        });
        expect(change.ok).toBe(true);
      },
    });
    const outcome = await runTurn(harness, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
    expect(outcome.message).toMatch(/evidence changed/i);
    const snapshot = harness.controller.getSnapshot()!;
    expect(snapshot.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment).toBeUndefined();
    expect(snapshot.rows.find((row) => /catfish/i.test(row.original_text))?.selected_fdc_id).toBe(7004);
  });

  it('rejects stale judgment when the recipe view/revision changes while awaiting', async () => {
    const harness = buildHarness({
      duringProposal: ({ ctx, oilRef }) => {
        harness.mutateRecipeView((current) => ({
          ...current,
          title: `${current.title} (changed)`,
          servings: 6,
          instructions: [...current.instructions, { text: 'Changed instruction.' }],
        }));
        const binding = captureCookingEvidenceFromToolContext(ctx, [oilRef]);
        expect(binding?.recipeRevision).toBeTruthy();
      },
    });
    const outcome = await runTurn(harness, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
    expect(outcome.message).toMatch(/evidence changed/i);
    expect(harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment).toBeUndefined();
  });

  it('rejects stale judgment when the Vault lifecycle changes while awaiting', async () => {
    let requestBindingValue: ReturnType<typeof captureCookingEvidenceFromToolContext> = null;
    const harness = buildHarness({
      withVault: true,
      initialVaultLifecycle: 'lifecycle-1',
      duringProposal: ({ ctx, oilRef }) => {
        requestBindingValue = captureCookingEvidenceFromToolContext(ctx, [oilRef]);
        expect(requestBindingValue?.vaultLifecycle).toBe('lifecycle-1');
        harness.setVaultLifecycle('lifecycle-2');
        const after = captureCookingEvidenceFromToolContext(ctx, [oilRef]);
        expect(after?.vaultLifecycle).toBe('lifecycle-2');
        expect(sameCookingEvidenceBinding(requestBindingValue, after)).toBe(false);
      },
    });
    const outcome = await runTurn(harness, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 0, applies: 0, saves: 0, network: 0 });
    expect(outcome.message).toMatch(/evidence changed/i);
    expect(harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef)?.cooking_adjustment).toBeUndefined();
  });

  it('accepts an unchanged multi-target batch coherently without rejecting later decisions after the first adjustment', async () => {
    const harness = buildHarness({
      recipe: dredgedFriedCatfishRecipe(),
      proposalForRow: (row) => {
        if (/canola oil/i.test(row.original_text)) {
          return {
            line_ref: row.line_ref,
            decision: 'retained_percent',
            retention_percent: 17,
            rationale: 'Model fixture: flour-dredged shallow-frying oil retention.',
            limitations: 'Synthetic model fixture.',
          };
        }
        if (/flour/i.test(row.original_text)) {
          return {
            line_ref: row.line_ref,
            decision: 'retained_percent',
            retention_percent: 38,
            rationale: 'Model fixture: only part of the dredging flour adheres.',
            limitations: 'Synthetic model fixture.',
          };
        }
        return {
          line_ref: row.line_ref,
          decision: 'no_adjustment',
          retention_percent: null,
          rationale: '',
        };
      },
    });
    const outcome = await runTurn(harness, 'Use your best estimate');
    expect(outcome.ok).toBe(true);
    expect(harness.counts).toEqual({ proposals: 1, adjustments: 2, applies: 1, saves: 1, network: 0 });
    expect(outcome.message).toContain('76.2 g of 448 g retained (17%)');
    expect(outcome.message).toContain('47.5 g of 125 g retained (38%)');
    expect(outcome.message).toMatch(/confirmed persistence/i);
    const snapshot = harness.controller.getSnapshot()!;
    const oil = snapshot.rows.find((row) => /canola oil/i.test(row.original_text));
    const flour = snapshot.rows.find((row) => /flour/i.test(row.original_text));
    expect(oil?.cooking_adjustment?.consumed_grams).toBeCloseTo(76.16, 6);
    expect(flour?.cooking_adjustment?.consumed_grams).toBeCloseTo(47.5, 6);
    expect(snapshot.preview?.status).toBe('complete');
  });

  it('owner controller rejects an obsolete expected binding immediately before applying and preserves newer selection', () => {
    const harness = buildHarness();
    const reviewIdentity = harness.controller.getSnapshot()!.reviewIdentity ?? '';
    const before = captureCookingEvidenceFromPhase4({
      state: harness.controller.getState(),
      recipe: harness.recipe,
      reviewIdentity,
      lineRefs: [harness.oilRef],
    });
    expect(before?.targets[0]).toMatchObject({ fdc_id: 7001, resolved_grams: 448 });
    const change = harness.controller.selectUsdaNutritionSource({
      lineRef: harness.oilRef,
      fdcId: 7004,
      portionIndex: 0,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(change.ok).toBe(true);
    const stale = harness.controller.applyCookingAdjustment({
      lineRef: harness.oilRef,
      decision: 'retained_percent',
      retentionPercent: 17,
      rationale: 'Obsolete model fixture.',
      expectedEvidenceBinding: before!,
    });
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe('stale_recipe');
    expect(stale.summary).toMatch(/evidence changed/i);
    const oil = harness.controller.getSnapshot()!.rows.find((row) => row.line_ref === harness.oilRef);
    expect(oil).toMatchObject({ selected_fdc_id: 7004, resolved_grams: 432 });
    expect(oil?.cooking_adjustment).toBeUndefined();
  });

  it('review source revision ignores cooking adjustments but changes with source/portion evidence', () => {
    const harness = buildHarness();
    const state = harness.controller.getState();
    const before = cookingReviewSourceRevision(state, state.recipeKey ?? '');
    const applied = harness.controller.applyCookingAdjustment({
      lineRef: harness.oilRef,
      decision: 'retained_percent',
      retentionPercent: 17,
      rationale: 'Valid driver: revision stability check.',
      expectedEvidenceBinding: harness.controller.getCookingEvidenceBinding!([harness.oilRef])!,
    });
    expect(applied.ok).toBe(true);
    expect(cookingReviewSourceRevision(harness.controller.getState(), state.recipeKey ?? '')).toBe(before);
    harness.controller.selectUsdaNutritionSource({
      lineRef: harness.oilRef,
      fdcId: 7004,
      portionIndex: 0,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(cookingReviewSourceRevision(harness.controller.getState(), state.recipeKey ?? '')).not.toBe(before);
  });
});
