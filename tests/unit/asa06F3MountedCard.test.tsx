// @vitest-environment jsdom
/**
 * ASA-06-F3 mounted card-owner evidence check: the real AdvancedNutritionCard
 * registers its SHISO cooking-adjustment port through ShisoEntryProvider. An
 * expected binding captured before a source change is refused at the card
 * owner boundary; a current binding applies normally through the calculator.
 */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdvancedNutritionCard } from '../../src/components/AdvancedNutritionCard';
import {
  ShisoEntryProvider,
  useShiso,
  type ShisoEntryPoints,
} from '../../src/application-ui/shisoEntryPoints';
import { hydrateAiSelections } from '../../src/application/aiSelection';
import { captureCookingEvidenceFromToolContext } from '../../src/application/shisoCookingEvidence';
import { ASA06_SESSION, catfishRecipe } from '../fixtures/asa06CookingFixtures';

const AVAILABLE = {
  available: true,
  reason: null,
  advancedEditingAccess: 'entitled' as const,
};

beforeAll(async () => {
  await hydrateAiSelections({ get: async () => null } as never);
});

afterEach(() => cleanup());

function expectedBindingFor(
  recipe: ReturnType<typeof catfishRecipe>,
  snapshot: NonNullable<ShisoEntryPoints['snapshot']>,
  lineRef: string,
) {
  return captureCookingEvidenceFromToolContext({
    recipe,
    nutrition: snapshot as unknown as {
      readonly rows: ReadonlyArray<unknown>;
      readonly preview?: unknown;
      readonly recipeDigest?: string | null;
      readonly recipeKey?: string | null;
      readonly sessionIdentity?: string | null;
      readonly reviewIdentity?: string;
      readonly reviewRevision?: string | null;
    },
  }, [lineRef]);
}

describe('ASA-06-F3 mounted card owner binding', () => {
  it('rejects a stale expected binding after source change, preserves the newer selection, then accepts the current binding', async () => {
    const recipe = catfishRecipe();
    let latestShiso: ShisoEntryPoints | null = null;
    function Probe() {
      latestShiso = useShiso();
      return null;
    }
    render(
      <ShisoEntryProvider>
        <AdvancedNutritionCard
          recipe={recipe}
          session={ASA06_SESSION}
          onEvaluateCookingAdjustments={async () => ({
            ok: false,
            message: 'Not called by this mounted owner test.',
            aiAttempted: false,
          })}
          advancedNutritionAiAvailability={AVAILABLE}
        />
        <Probe />
      </ShisoEntryProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Generate Nutrition|Open Advanced Nutrition/i }));
    await screen.findByTestId('advanced-nutrition-analyze-with-shiso');
    await waitFor(() => {
      expect(latestShiso?.canApplyNutritionCookingAdjustment).toBe(true);
      expect(latestShiso?.snapshot?.preview).not.toBeNull();
      expect(latestShiso?.snapshot?.reviewRevision).toBeTruthy();
    }, { timeout: 5000 });
    const snapshot = latestShiso!.snapshot!;
    const oilRef = snapshot.rows.find((row) => /canola oil/i.test(row.original_text))!.line_ref;
    const requestBinding = expectedBindingFor(recipe, snapshot, oilRef);
    expect(requestBinding?.targets[0]).toMatchObject({ fdc_id: 7001, resolved_grams: 448 });

    const change = await latestShiso!.applyNutritionSourceSelection({
      lineRef: oilRef,
      fdcId: 7004,
      portionIndex: 0,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(change.ok).toBe(true);
    await waitFor(() => {
      const row = latestShiso?.snapshot?.rows.find((entry) => entry.line_ref === oilRef);
      expect(row?.selected_fdc_id).toBe(7004);
      expect(row?.resolved_grams).toBe(432);
    }, { timeout: 5000 });

    const stale = await latestShiso!.applyNutritionCookingAdjustment({
      lineRef: oilRef,
      decision: 'retained_percent',
      retentionPercent: 17,
      rationale: 'Obsolete model fixture against canola evidence.',
      expectedEvidenceBinding: requestBinding!,
    });
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe('stale_recipe');
    expect(stale.summary).toMatch(/evidence changed/i);
    const afterStale = latestShiso!.snapshot!;
    const oilAfterStale = afterStale.rows.find((entry) => entry.line_ref === oilRef);
    expect(oilAfterStale).toMatchObject({ selected_fdc_id: 7004, resolved_grams: 432 });
    expect(oilAfterStale?.cooking_adjustment).toBeUndefined();

    const currentBinding = expectedBindingFor(recipe, afterStale, oilRef);
    expect(currentBinding?.targets[0]).toMatchObject({ fdc_id: 7004, resolved_grams: 432 });
    const applied = await latestShiso!.applyNutritionCookingAdjustment({
      lineRef: oilRef,
      decision: 'retained_percent',
      retentionPercent: 17,
      rationale: 'Current model fixture against olive evidence.',
      expectedEvidenceBinding: currentBinding!,
    });
    expect(applied.ok).toBe(true);
    await waitFor(() => {
      const row = latestShiso?.snapshot?.rows.find((entry) => entry.line_ref === oilRef);
      expect(row?.cooking_adjustment?.source_grams).toBe(432);
      expect(row?.cooking_adjustment?.consumed_grams).toBeCloseTo(73.44, 6);
    }, { timeout: 5000 });
  });

  it('card proposal requester rejects a stale pending response after source change before returning proposals', async () => {
    const recipe = catfishRecipe();
    let latestShiso: ShisoEntryPoints | null = null;
    let resolveHandler: ((value: {
      readonly ok: boolean;
      readonly proposals: ReadonlyArray<{
        readonly line_ref: string;
        readonly decision: 'retained_percent';
        readonly retention_percent: number;
        readonly rationale: string;
        readonly limitations: string;
      }>;
      readonly message: string;
      readonly aiAttempted: boolean;
    }) => void) | null = null;
    function Probe() {
      latestShiso = useShiso();
      return null;
    }
    render(
      <ShisoEntryProvider>
        <AdvancedNutritionCard
          recipe={recipe}
          session={ASA06_SESSION}
          onEvaluateCookingAdjustments={async () => await new Promise((resolve) => {
            resolveHandler = resolve;
          })}
          advancedNutritionAiAvailability={AVAILABLE}
        />
        <Probe />
      </ShisoEntryProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Generate Nutrition|Open Advanced Nutrition/i }));
    await screen.findByTestId('advanced-nutrition-analyze-with-shiso');
    await waitFor(() => {
      expect(latestShiso?.canRequestNutritionCookingProposals).toBe(true);
      expect(latestShiso?.snapshot?.preview).not.toBeNull();
    }, { timeout: 5000 });
    const oilRef = latestShiso!.snapshot!.rows.find((row) => /canola oil/i.test(row.original_text))!.line_ref;
    const pending = latestShiso!.requestNutritionCookingProposals();
    await waitFor(() => expect(resolveHandler).not.toBeNull(), { timeout: 5000 });
    const change = await latestShiso!.applyNutritionSourceSelection({
      lineRef: oilRef,
      fdcId: 7004,
      portionIndex: 0,
      selectionOrigin: 'shiso_user_directed',
    });
    expect(change.ok).toBe(true);
    await waitFor(() => {
      expect(latestShiso?.snapshot?.rows.find((entry) => entry.line_ref === oilRef)?.selected_fdc_id).toBe(7004);
    }, { timeout: 5000 });
    resolveHandler!({
      ok: true,
      proposals: [{
        line_ref: oilRef,
        decision: 'retained_percent',
        retention_percent: 17,
        rationale: 'Stale pending fixture.',
        limitations: 'Synthetic.',
      }],
      message: 'SHISO evaluated cooking retention.',
      aiAttempted: true,
    });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('stale_evidence');
    expect(result.message).toMatch(/evidence changed/i);
    expect(latestShiso!.snapshot!.rows.find((entry) => entry.line_ref === oilRef)?.cooking_adjustment).toBeUndefined();
  });
});
