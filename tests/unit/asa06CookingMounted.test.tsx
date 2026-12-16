// @vitest-environment jsdom
/**
 * ASA-06 mounted workflow proof: the real Advanced Nutrition card runs the
 * explicit Analyze with SHISO cooking pass through the injected port, applies
 * only calculator-verified proposals, and the saved report renders the same v8
 * cooking evidence on reopen.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AdvancedNutritionCard,
  type AdvancedNutritionCookingAdjustmentHandler,
} from '../../src/components/AdvancedNutritionCard';
import { AdvancedNutritionSavedReport } from '../../src/components/AdvancedNutritionSavedReport';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { authorizeNutritionPersistence } from '../../src/core/nutritionV2/phase5';
import { applyCookingAdjustmentProposals } from '../../src/core/nutritionV2/phase4';
import { ASA06_SESSION, catfishRecipe, prepareReview } from '../fixtures/asa06CookingFixtures';

const AVAILABLE = {
  available: true,
  reason: null,
  advancedEditingAccess: 'entitled' as const,
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

afterEach(() => cleanup());

describe('ASA-06 mounted cooking workflow', () => {
  it('explicit Analyze with SHISO applies a disclosed oil-retention adjustment in the working review', async () => {
    const recipe = catfishRecipe();
    const adaptation = adaptRecipe(recipe);
    if (!adaptation.ok) throw new Error('adapt failed');
    const oilRef = adaptation.recipe.adapted[0]!.line_ref;
    const calls: Array<{ lineRefs: string[] }> = [];
    const handler: AdvancedNutritionCookingAdjustmentHandler = vi.fn(async ({ state }) => {
      calls.push({ lineRefs: state.rows.map((row) => row.line_ref) });
      return {
        ok: true,
        message: 'SHISO evaluated cooking retention.',
        aiAttempted: true,
        proposals: [
          {
            line_ref: oilRef,
            decision: 'retained_percent' as const,
            retention_percent: 10,
            rationale: 'Most shallow-frying oil remains in the skillet; a small fraction is retained.',
            limitations: 'Generic culinary estimate; nutrient-specific frying losses are not modeled.',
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
    fireEvent.click(screen.getByRole('button', { name: /Generate Nutrition|Open Advanced Nutrition/i }));
    const analyze = await screen.findByTestId('advanced-nutrition-analyze-with-shiso');
    fireEvent.click(analyze);
    await waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(1), { timeout: 5000 });
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('44.8 g of 448 g retained');
      expect(text).toContain('10%');
      expect(text).toContain('AI culinary estimate');
    }, { timeout: 5000 });
    expect(calls[0]?.lineRefs).toHaveLength(3);
    expect(calls[0]?.lineRefs).toContain(oilRef);
  });

  it('saved v8 report renders the retained cooking evidence without a session or recalculation', () => {
    const prepared = prepareReview(catfishRecipe());
    const oilRef = prepared.state.rows.find((row) => /canola oil/.test(row.original_text))!.line_ref;
    const applied = applyCookingAdjustmentProposals(prepared.session, prepared.adapted, prepared.state, [{
      line_ref: oilRef,
      decision: 'retained_percent',
      retention_percent: 10,
      rationale: 'Most shallow-frying oil remains in the skillet.',
      limitations: 'Nutrient-specific frying losses are not modeled.',
    }]);
    const authorized = authorizeNutritionPersistence({
      session: prepared.session,
      recipe: prepared.recipe,
      state: applied.state,
      computedAt: '2026-12-16T00:00:00.000Z',
    });
    if (!authorized.ok) throw new Error('authorization failed');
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
    expect(text).toContain('44.8 g of 448 g retained (10%)');
    expect(text).toContain('AI culinary estimate');
    expect(text).not.toMatch(/paywall|subscribe|upgrade/i);
  });
});
