// @vitest-environment jsdom
/**
 * ASA-06-F1 mounted workflow proof: the real Advanced Nutrition card runs the
 * explicit Analyze with SHISO cooking pass through the injected port, applies
 * only calculator-verified synthetic model proposals, records truthful
 * disconnected unresolved retention, fails closed on invalid model output, and
 * the saved report renders the same v8 cooking evidence on reopen.
 *
 * Synthetic model-output fixtures only; no live or paid inference is used and
 * these tests do not claim real culinary evaluation quality.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AdvancedNutritionCard,
  type AdvancedNutritionCookingAdjustmentHandler,
} from '../../src/components/AdvancedNutritionCard';
import { AdvancedNutritionSavedReport } from '../../src/components/AdvancedNutritionSavedReport';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import {
  buildResolvedCookingLineTargets,
  buildUnresolvedCookingRetentionFallbackProposals,
  requestCookingAdjustmentProposals,
} from '../../src/application/nutritionAiCooking';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { authorizeNutritionPersistence } from '../../src/core/nutritionV2/phase5';
import { applyCookingAdjustmentProposals } from '../../src/core/nutritionV2/phase4';
import { BASIC_NUTRITION_CAPABILITIES } from '../../src/core/nutritionV2/nutritionCapabilities';
import type { NetworkAdapter } from '../../src/application/adapters/NetworkAdapter';
import {
  ASA06_SESSION,
  catfishRecipe,
  dredgedFriedCatfishRecipe,
  prepareReview,
} from '../fixtures/asa06CookingFixtures';

const AVAILABLE = {
  available: true,
  reason: null,
  advancedEditingAccess: 'entitled' as const,
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

afterEach(() => cleanup());

async function openAndAnalyzeWithShiso(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: /Generate Nutrition|Open Advanced Nutrition/i }));
  const analyze = await screen.findByTestId('advanced-nutrition-analyze-with-shiso');
  fireEvent.click(analyze);
}

/**
 * Mirrors the production App handler for the disconnected case: the real
 * request builder short-circuits on unavailable capabilities, then the
 * truthfulness helper records unresolved retention for candidate lines only.
 */
function disconnectedCookingHandler(): {
  readonly handler: AdvancedNutritionCookingAdjustmentHandler;
  readonly networkPosts: () => number;
} {
  let networkPosts = 0;
  const network = {
    post: async () => {
      networkPosts += 1;
      throw new Error('disconnected capabilities must not reach the network');
    },
    get: async () => ({ status: 200, ok: true, data: {} }),
    request: async () => ({ status: 200, ok: true, data: {} }),
  } as unknown as NetworkAdapter;
  const handler: AdvancedNutritionCookingAdjustmentHandler = async ({ session, adapted, state, recipe }) => {
    const result = await requestCookingAdjustmentProposals({
      network,
      recipe,
      session,
      adapted,
      state,
      capabilities: BASIC_NUTRITION_CAPABILITIES,
    });
    if (result.ok) {
      return {
        ok: true,
        proposals: result.proposals,
        message: result.message,
        aiAttempted: result.aiAttempted,
      };
    }
    const targets = buildResolvedCookingLineTargets({ session, adapted, state });
    const unresolved = buildUnresolvedCookingRetentionFallbackProposals({ recipe, targets });
    if (unresolved.length === 0) {
      return {
        ok: true,
        proposals: Object.freeze([]),
        message: `${result.message} No cooking-retention candidate line was identified; the authored quantities remain unchanged.`,
        aiAttempted: result.aiAttempted,
      };
    }
    return {
      ok: true,
      proposals: unresolved,
      message: `${result.message} Cooking retention is recorded as unresolved for ${unresolved.length} line${unresolved.length === 1 ? '' : 's'}; no percentage was estimated.`,
      aiAttempted: result.aiAttempted,
    };
  };
  return { handler, networkPosts: () => networkPosts };
}

describe('ASA-06-F1 mounted cooking workflow', () => {
  it('connected catfish: one explicit Analyze with SHISO call applies the synthetic model decision', async () => {
    const recipe = catfishRecipe();
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('adapt failed');
    const oilRef = adaptation.recipe.adapted[0]!.line_ref;
    const calls: Array<{ lineRefs: string[] }> = [];
    const handler: AdvancedNutritionCookingAdjustmentHandler = vi.fn(async ({ state }) => {
      calls.push({ lineRefs: state.rows.map((row) => row.line_ref) });
      return {
        ok: true,
        message: 'SHISO evaluated cooking retention for 3 resolved ingredient lines.',
        aiAttempted: true,
        proposals: [
          {
            line_ref: oilRef,
            decision: 'retained_percent' as const,
            retention_percent: 13,
            rationale: 'Synthetic model fixture: skillet oil clings lightly to the fried fish.',
            limitations: 'Synthetic model-output verification; actual uptake varies with draining.',
          },
          ...state.rows
            .filter((row) => row.line_ref !== oilRef)
            .map((row) => ({
              line_ref: row.line_ref,
              decision: 'no_adjustment' as const,
              retention_percent: null,
              rationale: '',
            })),
        ],
      };
    });
    render(
      <AdvancedNutritionCard
        recipe={recipe}
        session={ASA06_SESSION}
        onEvaluateCookingAdjustments={handler}
        advancedNutritionAiAvailability={AVAILABLE}
      />,
    );
    await openAndAnalyzeWithShiso();
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 5000 });
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('58.2 g of 448 g retained (13%)');
      expect(text).toContain('AI culinary estimate');
      expect(text).toContain('Synthetic model fixture: skillet oil clings lightly to the fried fish.');
      expect(text).toContain('Synthetic model-output verification; actual uptake varies with draining.');
      expect(text).not.toContain('44.8 g of 448 g retained (10%)');
    }, { timeout: 5000 });
    expect(calls[0]?.lineRefs).toHaveLength(3);
    expect(calls[0]?.lineRefs).toContain(oilRef);
  });

  it('second connected fixture (flour-dredged catfish): same shallow-frying method gets different model decisions in one call', async () => {
    const recipe = dredgedFriedCatfishRecipe();
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('adapt failed');
    const oilRef = adaptation.recipe.adapted[0]!.line_ref;
    const flourRef = adaptation.recipe.adapted[2]!.line_ref;
    const calls: Array<{ lineRefs: string[] }> = [];
    const handler: AdvancedNutritionCookingAdjustmentHandler = vi.fn(async ({ state }) => {
      calls.push({ lineRefs: state.rows.map((row) => row.line_ref) });
      return {
        ok: true,
        message: 'SHISO evaluated cooking retention for 4 resolved ingredient lines.',
        aiAttempted: true,
        proposals: state.rows.map((row) => {
          if (row.line_ref === oilRef) {
            return {
              line_ref: row.line_ref,
              decision: 'retained_percent' as const,
              retention_percent: 17,
              rationale: 'Synthetic model fixture: flour coating changes oil cling on shallow-fried fish.',
              limitations: 'Synthetic model-output verification.',
            };
          }
          if (row.line_ref === flourRef) {
            return {
              line_ref: row.line_ref,
              decision: 'retained_percent' as const,
              retention_percent: 38,
              rationale: 'Synthetic model fixture: only part of the dredging flour adheres to the fish.',
              limitations: 'Synthetic model-output verification.',
            };
          }
          return {
            line_ref: row.line_ref,
            decision: 'no_adjustment' as const,
            retention_percent: null,
            rationale: '',
          };
        }),
      };
    });
    render(
      <AdvancedNutritionCard
        recipe={recipe}
        session={ASA06_SESSION}
        onEvaluateCookingAdjustments={handler}
        advancedNutritionAiAvailability={AVAILABLE}
      />,
    );
    await openAndAnalyzeWithShiso();
    await waitFor(() => expect(calls.length).toBe(1), { timeout: 5000 });
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('76.2 g of 448 g retained (17%)');
      expect(text).toContain('47.5 g of 125 g retained (38%)');
      expect(text).toContain('AI culinary estimate');
      expect(text).toContain('flour coating changes oil cling on shallow-fried fish');
      expect(text).not.toContain('58.2 g of 448 g retained (13%)');
    }, { timeout: 5000 });
    expect(calls[0]?.lineRefs).toHaveLength(4);
    expect(calls[0]?.lineRefs).toContain(oilRef);
    expect(calls[0]?.lineRefs).toContain(flourRef);
  });

  it('disconnected provider: records unresolved retention only, with no percentage or AI culinary estimate', async () => {
    const recipe = catfishRecipe();
    const { handler, networkPosts } = disconnectedCookingHandler();
    render(
      <AdvancedNutritionCard
        recipe={recipe}
        session={ASA06_SESSION}
        onEvaluateCookingAdjustments={handler}
        advancedNutritionAiAvailability={AVAILABLE}
      />,
    );
    await openAndAnalyzeWithShiso();
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('unresolved-retention limitation');
      expect(text).toContain('cooking retention unresolved');
      expect(text).toContain('A culinary model was unavailable');
      expect(text).not.toContain('AI culinary estimate');
      expect(text).not.toContain('of 448 g retained');
      expect(text).not.toContain('10%');
    }, { timeout: 5000 });
    expect(networkPosts()).toBe(0);
  });

  it('invalid model output fails closed visibly and applies no adjustment or fallback', async () => {
    const recipe = catfishRecipe();
    let calls = 0;
    const handler: AdvancedNutritionCookingAdjustmentHandler = vi.fn(async () => {
      calls += 1;
      return {
        ok: false,
        message: 'SHISO returned an unusable cooking analysis. The deterministic review is unchanged.',
        aiAttempted: true,
      };
    });
    render(
      <AdvancedNutritionCard
        recipe={recipe}
        session={ASA06_SESSION}
        onEvaluateCookingAdjustments={handler}
        advancedNutritionAiAvailability={AVAILABLE}
      />,
    );
    await openAndAnalyzeWithShiso();
    await waitFor(() => expect(calls).toBe(1), { timeout: 5000 });
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('SHISO returned an unusable cooking analysis');
      expect(text).not.toContain('AI culinary estimate');
      expect(text).not.toContain('of 448 g retained');
      expect(text).not.toContain('unresolved-retention limitation');
      expect(text).not.toContain('cooking retention unresolved');
    }, { timeout: 5000 });
  });

  it('saved v8 report renders the retained cooking evidence and totals without a session or recalculation', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = prepared.state.rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 13,
      rationale: 'Synthetic model fixture: skillet oil clings lightly to the fried fish.',
      limitations: 'Synthetic model-output verification.',
    }]);
    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: applied.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!authorized.ok) throw new Error('authorization failed');
    expect(authorized.candidate.block.schema).toBe(8);
    expect(authorized.candidate.block.nutrients.calories?.amount).toBeCloseTo(
      applied.state.preview?.totals.calories?.amount as number,
      6,
    );
    render(
      <AdvancedNutritionSavedReport
        isOpen
        title="Southern Fried Catfish"
        block={authorized.candidate.block}
        onClose={() => {}}
      />,
    );
    const text = document.body.textContent ?? '';
    expect(text).toContain('Saved advanced report');
    expect(text).toContain('58.2 g of 448 g retained (13%)');
    expect(text).toContain('AI culinary estimate');
    expect(text).toContain('Rationale: Synthetic model fixture: skillet oil clings lightly to the fried fish.');
    expect(text).toContain('Limitations: Synthetic model-output verification.');
    expect(text).not.toContain('44.8 g of 448 g retained (10%)');
    expect(text).not.toMatch(/paywall|subscribe|upgrade/i);
  });
});
