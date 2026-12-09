// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/application/advancedNutritionApply', () => ({
  applyAdvancedNutrition: vi.fn(),
}));

import { applyAdvancedNutrition } from '../../src/application/advancedNutritionApply';
import { draftFromRecipe, useShisoDraftCapabilities } from '../../src/application-ui/useShisoDraftCapabilities';
import { createAdvancedNutritionSession } from '../../src/core/nutritionV2/phase4/session';
import { buildMatchingBundle } from '../fixtures/usdaMatchingFixtures';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';
import type { ObsidianRecipe } from '../../src/types';

const provenance = { generated: true as const, providerId: 'fixture', model: 'fixture' };
const draftA: GeneratedRecipeDraft = {
  title: 'Draft Butter Toast',
  servings: 2,
  ingredients: [
    { amount: 57, unit: 'g', name: 'unsalted butter' },
    { amount: 5, unit: 'g', name: 'salt' },
  ],
  steps: [{ text: 'Mix and cook.' }],
};
const draftB: GeneratedRecipeDraft = {
  ...draftA,
  ingredients: [
    { amount: 60, unit: 'g', name: 'unsalted butter' },
    { amount: 5, unit: 'g', name: 'salt' },
  ],
};

describe('ACI-03 draft capability revision race', () => {
  it('preserves optionality and preparation when reconstructing an edited draft', () => {
    const original: GeneratedRecipeDraft = {
      title: 'Draft Rice',
      servings: 2,
      ingredients: [
        { amount: 1, unit: 'cup', name: 'rice', preparation: 'cooked' },
        { amount: 1, unit: 'tbsp', name: 'sesame oil', optional: true },
      ],
      steps: [{ text: 'Mix.' }],
    };
    const recipe = {
      title: 'Draft Rice',
      servings: 2,
      ingredients: [
        { original: '1 cup rice, cooked', amount: 1, unit: 'cup', name: 'rice', note: 'cooked' },
        { original: '1 tbsp sesame oil', amount: 1, unit: 'tbsp', name: 'sesame oil' },
      ],
      instructions: [{ stepNumber: 1, text: 'Mix.' }],
    } as unknown as ObsidianRecipe;
    const next = draftFromRecipe(original, recipe);
    expect(next.ingredients[0]).toMatchObject({ amount: 1, unit: 'cup', name: 'rice', preparation: 'cooked' });
    expect(next.ingredients[1]).toMatchObject({ amount: 1, unit: 'tbsp', name: 'sesame oil', optional: true });
  });
  it('does not attach an in-flight Apply to a newer draft revision', async () => {
    const { manifest, records } = buildMatchingBundle([
      { fdcId: 9901, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 9902, dataType: 'sr_legacy', description: 'Salt, table' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture session failed');

    const { result, rerender } = renderHook(
      (props: { draft: GeneratedRecipeDraft; provenance: typeof provenance }) => useShisoDraftCapabilities({
        draft: props.draft,
        provenance: props.provenance,
        session: created.session,
      }),
      { initialProps: { draft: draftA, provenance } },
    );

    await act(async () => {
      const analysis = await result.current.analyze();
      expect(analysis.ok).toBe(true);
    });

    let resolveApply!: (value: unknown) => void;
    let capturedRequest: { write?: (recipe: ObsidianRecipe) => Promise<void> } | null = null;
    vi.mocked(applyAdvancedNutrition).mockImplementationOnce(((request: { write?: (recipe: ObsidianRecipe) => Promise<void> }) => {
      capturedRequest = request;
      return new Promise((resolve) => {
        resolveApply = resolve;
      });
    }) as never);

    let applyPromise!: Promise<unknown>;
    act(() => {
      applyPromise = result.current.applyReview();
    });

    // The draft changes while Apply is still pending. Its old review must not
    // become the prepared recipe for the newer draft.
    rerender({ draft: draftB, provenance });

    // The coordinator's write boundary must also reject once the producing
    // revision has been revoked, not only the post-await attachment check.
    await expect(capturedRequest!.write!({} as ObsidianRecipe)).rejects.toThrow(/draft revision changed/);

    await act(async () => {
      resolveApply({ ok: true, result: { mode: 'create' } });
      await applyPromise;
    });

    expect(result.current.getPreparedRecipe()).toBeNull();
    expect(result.current.hasAppliedNutrition()).toBe(false);
    expect(result.current.getNutritionContext()).toBeNull();
  });

  it('invalidates a draft owner when provenance changes without a content change', async () => {
    const { manifest, records } = buildMatchingBundle([
      { fdcId: 9911, dataType: 'foundation', description: 'Butter, unsalted' },
      { fdcId: 9912, dataType: 'sr_legacy', description: 'Salt, table' },
    ]);
    const created = createAdvancedNutritionSession(manifest, records);
    if (!created.ok) throw new Error('fixture session failed');
    const { result, rerender } = renderHook(
      (props: { draft: GeneratedRecipeDraft; provenance: typeof provenance }) => useShisoDraftCapabilities({
        draft: props.draft,
        provenance: props.provenance,
        session: created.session,
      }),
      { initialProps: { draft: draftA, provenance } },
    );
    await act(async () => {
      const analysis = await result.current.analyze();
      expect(analysis.ok).toBe(true);
    });
    expect(result.current.getNutritionContext()).not.toBeNull();
    rerender({ draft: draftA, provenance: { ...provenance, model: 'different-model' } });
    expect(result.current.getNutritionContext()).toBeNull();
    expect(result.current.getPreparedRecipe()).toBeNull();
  });
});
