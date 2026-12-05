/**
 * NUT-INTEL-01 — production nutritional ingredient-correction authority.
 *
 * The accepted NUT-AUTH-02 boundary authorizes a mixed save only when every
 * changed ingredient line is explicitly listed. This test proves the new
 * operation-scope validator:
 *   - exact before/after text and exact line refs are required;
 *   - every actual ingredient change must be covered;
 *   - unrelated changes are refused;
 *   - the resulting authority authorizes the exact mixed save;
 *   - an absent/invalid correction list grants no mixed authority.
 */

import { describe, it, expect, vi } from 'vitest';

import {
  createNutritionIngredientCorrectionOperation,
  validateNutritionIngredientCorrections,
  validateNutritionIngredientCorrectionOperation,
  authorizedNutritionIngredientLineRefs,
} from '../../src/core/shiso/nutritionIngredientCorrection';
import {
  createNutritionWriteAuthority,
  recipeWithoutNutrition,
  validateNutritionWriteAuthority,
} from '../../src/core/shiso/nutritionWriteAuthority';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { executeShisoTool } from '../../src/application/shisoTools';
import type { ObsidianRecipe } from '../../src/types';

function baseRecipe(): ObsidianRecipe {
  return {
    id: 'correction',
    fileName: 'Correction.md',
    filePath: 'Recipes/Correction.md',
    rawMarkdown: '',
    title: 'Correction Recipe',
    tags: ['dinner'],
    category: 'Dinner',
    cuisine: 'Test',
    difficulty: 'Easy',
    rating: 4,
    servings: 4,
    ingredients: [
      { original: '1 cup granulated sugar' },
      { original: '2 cups all-purpose flour' },
    ] as never,
    instructions: [{ text: 'Mix and bake.' }] as never,
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: {},
  } as unknown as ObsidianRecipe;
}

function correctedRecipe(): ObsidianRecipe {
  const recipe = baseRecipe();
  return {
    ...recipe,
    ingredients: [
      { original: '1 cup light brown sugar' },
      { original: '2 cups all-purpose flour' },
    ] as never,
    codexNutrition: { schema: 1 } as never,
    frontmatter: { codex_nutrition: { schema: 1 } },
  } as unknown as ObsidianRecipe;
}

function lines(recipe: ObsidianRecipe): ReadonlyArray<{ line_ref: string; original: string }> {
  const result = adaptRecipe(recipe);
  if (!result.ok) throw new Error('adapt failed');
  return result.recipe.adapted.map((entry) => ({
    line_ref: entry.line_ref,
    original: entry.ingredient.original,
  }));
}

function correction() {
  const base = lines(baseRecipe());
  const working = lines(correctedRecipe());
  return {
    line_ref: working[0].line_ref,
    before_text: base[0].original,
    after_text: working[0].original,
  };
}

describe('NUT-INTEL-01 — exact ingredient correction scope', () => {
  it('captures an immutable pre-Apply snapshot and refuses a later tautological rebuild', () => {
    const vaultScope = `vault:${'a'.repeat(64)}`;
    const created = createNutritionIngredientCorrectionOperation({
      base: baseRecipe(),
      reviewed: correctedRecipe(),
      corrections: [correction()],
      vaultScope,
      operationId: 'correction-op-snapshot',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.operation.reviewed_recipe_digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(created.operation.reviewed_recipe.ingredients?.[0]).toMatchObject({ original: '1 cup light brown sugar' });
    expect(Object.isFrozen(created.operation.reviewed_recipe)).toBe(true);

    expect(validateNutritionIngredientCorrectionOperation({
      operation: created.operation,
      base: baseRecipe(),
      working: correctedRecipe(),
      vaultScope,
    }).ok).toBe(true);

    // A later, unrelated change cannot reuse the pre-Apply snapshot.
    const tampered = correctedRecipe();
    tampered.title = 'Changed after review';
    expect(validateNutritionIngredientCorrectionOperation({
      operation: created.operation,
      base: baseRecipe(),
      working: tampered,
      vaultScope,
    })).toEqual({ ok: false, reason: 'stale_snapshot' });

    // The authority created at Apply uses the CAPTURED digest and refuses an
    // applied recipe that differs from it, instead of recomputing the snapshot.
    const applied = correctedRecipe();
    applied.codexNutrition = { schema: 5 } as never;
    const authority = createNutritionWriteAuthority({
      base: baseRecipe(),
      reviewed: created.operation.reviewed_recipe,
      reviewedRecipeDigest: created.operation.reviewed_recipe_digest,
      applied,
      vaultScope,
      operationId: 'correction-apply-op',
      authorizedIngredientLineRefs: [correction().line_ref],
    });
    expect(authority.ok).toBe(true);

    const changedApplied = correctedRecipe();
    changedApplied.ingredients = [
      { original: '1 cup dark brown sugar' },
      { original: '2 cups all-purpose flour' },
    ] as never;
    changedApplied.codexNutrition = { schema: 5 } as never;
    expect(createNutritionWriteAuthority({
      base: baseRecipe(),
      reviewed: created.operation.reviewed_recipe,
      reviewedRecipeDigest: created.operation.reviewed_recipe_digest,
      applied: changedApplied,
      vaultScope,
      operationId: 'correction-apply-op-2',
      authorizedIngredientLineRefs: [correction().line_ref],
    })).toEqual({ ok: false, reason: 'reviewed_snapshot_changed' });
  });

  it('accepts an exact, fully covered ingredient correction', () => {
    const result = validateNutritionIngredientCorrections({
      base: baseRecipe(),
      working: correctedRecipe(),
      corrections: [correction()],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lineRefs).toEqual([correction().line_ref]);
    expect(result.difference.changedFields).toEqual(['ingredients']);
  });

  it('refuses an unrelated change on the same working copy', () => {
    const working = { ...correctedRecipe(), title: 'Unrelated Title' };
    const result = validateNutritionIngredientCorrections({
      base: baseRecipe(),
      working,
      corrections: [correction()],
    });
    expect(result.ok).toBe(false);
    expect((result as { reason?: string }).reason).toBe('unrelated_change');
  });

  it('refuses a missing coverage entry for another changed ingredient', () => {
    const working = correctedRecipe();
    working.ingredients = [
      { original: '1 cup light brown sugar' },
      { original: '2 cups bread flour' },
    ] as never;
    const baseLines = lines(baseRecipe());
    const workingLines = lines(working);
    const result = validateNutritionIngredientCorrections({
      base: baseRecipe(),
      working,
      corrections: [{
        line_ref: workingLines[0].line_ref,
        before_text: baseLines[0].original,
        after_text: workingLines[0].original,
      }],
    });
    expect(result.ok).toBe(false);
    expect((result as { reason?: string }).reason).toBe('unrelated_change');
  });

  it('refuses stale before text, duplicate refs and unknown lines', () => {
    const c = correction();
    expect(validateNutritionIngredientCorrections({
      base: baseRecipe(),
      working: correctedRecipe(),
      corrections: [{ ...c, before_text: '1 cup caster sugar' }],
    })).toEqual({ ok: false, reason: 'stale_before_text' });
    expect(validateNutritionIngredientCorrections({
      base: baseRecipe(),
      working: correctedRecipe(),
      corrections: [c, c],
    })).toEqual({ ok: false, reason: 'duplicate_line' });
    expect(validateNutritionIngredientCorrections({
      base: baseRecipe(),
      working: correctedRecipe(),
      corrections: [{ ...c, line_ref: 'line:does-not-exist' }],
    })).toEqual({ ok: false, reason: 'unknown_line' });
  });

  it('returns no refs for an absent or invalid correction list', () => {
    expect(authorizedNutritionIngredientLineRefs({
      base: baseRecipe(),
      working: correctedRecipe(),
      corrections: undefined,
    })).toEqual([]);
    expect(authorizedNutritionIngredientLineRefs({
      base: baseRecipe(),
      working: correctedRecipe(),
      corrections: [{ ...correction(), before_text: 'wrong' }],
    })).toEqual([]);
  });

  it('authorizes the exact mixed save and refuses it without refs', () => {
    const base = baseRecipe();
    const working = correctedRecipe();
    const reviewed = recipeWithoutNutrition(working);
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: 'vault:test',
      operationId: 'nutrition-op-test',
      authorizedIngredientLineRefs: [correction().line_ref],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const validated = validateNutritionWriteAuthority({
      authority: created.authority,
      base,
      working,
      vaultScope: 'vault:test',
    });
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.kind).toBe('authorized_mixed');
    expect(validated.changedFields).toEqual(['ingredients']);

    const noRefs = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: 'vault:test',
      operationId: 'nutrition-op-no-refs',
    });
    expect(noRefs.ok).toBe(true);
    if (!noRefs.ok) return;
    const refused = validateNutritionWriteAuthority({
      authority: noRefs.authority,
      base,
      working,
      vaultScope: 'vault:test',
    });
    expect(refused).toEqual({ ok: false, reason: 'mixed_working_copy', changedFields: ['ingredients'] });
  });

  it('is a reachable SHISO tool operation and reports the unsaved boundary honestly', async () => {
    const correct = vi.fn(async () => ({
      ok: true,
      line_ref: 'ing:0:reviewed',
      before_text: '1 cup raw rice',
      after_text: '1 cup cooked rice',
      operation_id: 'correction-op-1',
      summary: 'Corrected the authored line and recalculated the review.',
      recalculation: 'partial' as const,
      working_unsaved: true,
    }));
    const observation = await executeShisoTool(
      { tool: 'correct_nutrition_ingredient', line_ref: 'ing:0:authored', corrected_text: '1 cup cooked rice' },
      {
        recipe: { title: 'Correction Recipe', ingredients: [{ text: '1 cup raw rice' }], instructions: [] },
        correctNutritionIngredient: correct,
      } as never,
    );
    expect(correct).toHaveBeenCalledWith({ line_ref: 'ing:0:authored', corrected_text: '1 cup cooked rice' });
    expect(observation).toMatchObject({
      ok: true,
      tool: 'correct_nutrition_ingredient',
      data: {
        before_text: '1 cup raw rice',
        after_text: '1 cup cooked rice',
        operation_id: 'correction-op-1',
        working_unsaved: true,
      },
    });
    expect(observation.ok && observation.data['honesty_note']).toMatch(/UNSAVED working copy/i);
  });
});
