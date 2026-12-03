import { describe, expect, it } from 'vitest';

import {
  classifyNutritionWorkingCopy,
  createNutritionWriteAuthority,
  currentSavedRecipeForStandingWrite,
  nutritionFingerprint,
  semanticRecipeDigest,
  validateNutritionWriteAuthority,
} from '../../src/core/shiso/nutritionWriteAuthority';
import { adaptRecipe } from '../../src/core/nutritionV2/phase4/adapt';
import { nutritionAuthorityVaultScope } from '../../src/core/shiso/nutritionAuthority';
import type { ObsidianRecipe } from '../../src/types';

const SCOPE = nutritionAuthorityVaultScope({ kind: 'filesystem', locator: '/tmp/nut-auth-02' });

function recipe(overrides: Partial<ObsidianRecipe> = {}): ObsidianRecipe {
  return {
    id: 'butter-toast',
    fileName: 'Butter Toast.md',
    filePath: 'Recipes/Butter Toast.md',
    rawMarkdown: '',
    title: 'Butter Toast',
    tags: ['food/recipes'],
    category: 'Dinner',
    cuisine: 'American',
    difficulty: 'Easy',
    rating: 0,
    servings: 2,
    ingredients: [
      { original: '57 g unsalted butter', amount: 57, unit: 'g', name: 'unsalted butter' },
      { original: '5 g salt', amount: 5, unit: 'g', name: 'salt' },
    ] as never,
    instructions: [{ stepNumber: 1, text: 'Mix and serve.' }],
    callouts: [],
    dataviewFields: {},
    wikilinks: [],
    frontmatter: { custom: 'keep-me' },
    ...overrides,
  } as ObsidianRecipe;
}

const NUTRITION = { schema: 4, status: 'complete' } as never;
const ENCODED = 'schema: 4\nstatus: complete\n';

function applied(base: ObsidianRecipe, reviewed: ObsidianRecipe = base): ObsidianRecipe {
  return {
    ...reviewed,
    codexNutrition: NUTRITION,
    frontmatter: { ...(reviewed.frontmatter ?? {}), codex_nutrition: ENCODED },
  };
}

describe('NUT-AUTH-02 nutrition working-copy classification', () => {
  it('classifies no changes', () => {
    expect(classifyNutritionWorkingCopy(recipe(), recipe()).kind).toBe('no_changes');
  });

  it('classifies nutrition-only changes', () => {
    const result = classifyNutritionWorkingCopy(recipe(), applied(recipe()));
    expect(result.kind).toBe('nutrition_only');
    expect(result.changedFields).toEqual([]);
    expect(result.nutritionChanged).toBe(true);
  });

  it('classifies image, rating, tags, servings and notes changes as mixed', () => {
    const base = recipe();
    const metadata = recipe({
      image: 'Assets/new.png',
      rating: 4,
      tags: ['food/recipes', 'weeknight'],
      servings: 4,
      notes: 'Changed note',
    });
    const result = classifyNutritionWorkingCopy(base, applied(base, metadata));
    expect(result.kind).toBe('mixed');
    expect(result.changedFields).toEqual(expect.arrayContaining(['image', 'rating', 'tags', 'servings', 'notes']));
  });

  it('classifies ingredient, title, instruction and arbitrary frontmatter changes as mixed', () => {
    const base = recipe();
    const ingredientChange = recipe({
      ingredients: [
        { original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' },
        { original: '5 g salt', amount: 5, unit: 'g', name: 'salt' },
      ] as never,
    });
    expect(classifyNutritionWorkingCopy(base, applied(base, ingredientChange))).toMatchObject({
      kind: 'mixed',
      changedFields: ['ingredients'],
    });

    const metadataChange = recipe({
      title: 'Pending Title',
      frontmatter: { custom: 'changed' },
      instructions: [{ stepNumber: 1, text: 'Pending instruction.' }],
    });
    const mixed = classifyNutritionWorkingCopy(base, applied(base, metadataChange));
    expect(mixed.kind).toBe('mixed');
    expect(mixed.changedFields).toEqual(expect.arrayContaining(['title', 'instructions', 'frontmatter.custom']));
  });
});

describe('NUT-AUTH-02 operation-scoped authority', () => {
  it('allows a clean nutrition-only operation', () => {
    const base = recipe();
    const reviewed = base;
    const working = applied(base, reviewed);
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-1',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(validateNutritionWriteAuthority({ authority: created.authority, base, working, vaultScope: SCOPE })).toMatchObject({
      ok: true,
      kind: 'nutrition_only',
    });
  });

  it('allows a nutrition-only replace when the base already has an old block', () => {
    const base = recipe({
      codexNutrition: { schema: 1, status: 'partial' } as never,
      frontmatter: { custom: 'keep-me', codex_nutrition: 'schema: 1\nstatus: partial\n' },
    });
    const working = applied(base);
    const created = createNutritionWriteAuthority({
      base,
      reviewed: base,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-replace',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(validateNutritionWriteAuthority({ authority: created.authority, base, working, vaultScope: SCOPE })).toMatchObject({
      ok: true,
      kind: 'nutrition_only',
    });
  });

  it('blocks an unauthorized ingredient change', () => {
    const base = recipe();
    const reviewed = recipe({
      ingredients: [
        { original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' },
        { original: '5 g salt', amount: 5, unit: 'g', name: 'salt' },
      ] as never,
    });
    const working = applied(base, reviewed);
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-2',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(validateNutritionWriteAuthority({ authority: created.authority, base, working, vaultScope: SCOPE })).toMatchObject({
      ok: false,
      reason: 'mixed_working_copy',
    });
  });

  it('allows only an explicitly authorized ingredient change set', () => {
    const base = recipe();
    const reviewed = recipe({
      ingredients: [
        { original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' },
        { original: '5 g salt', amount: 5, unit: 'g', name: 'salt' },
      ] as never,
    });
    const working = applied(base, reviewed);
    const adapted = adaptRecipe(reviewed);
    if (!adapted.ok) throw new Error('adapt failed');
    const lineRef = adapted.recipe.adapted[0]!.line_ref;
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-3',
      authorizedIngredientLineRefs: [lineRef],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(validateNutritionWriteAuthority({ authority: created.authority, base, working, vaultScope: SCOPE })).toMatchObject({
      ok: true,
      kind: 'authorized_mixed',
    });
  });

  it('rejects a second unauthorized ingredient change even when the first is authorized', () => {
    const base = recipe();
    const reviewed = recipe({
      ingredients: [
        { original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' },
        { original: '6 g salt', amount: 6, unit: 'g', name: 'salt' },
      ] as never,
    });
    const working = applied(base, reviewed);
    const adapted = adaptRecipe(reviewed);
    if (!adapted.ok) throw new Error('adapt failed');
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-4b',
      authorizedIngredientLineRefs: [adapted.recipe.adapted[0]!.line_ref],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(validateNutritionWriteAuthority({ authority: created.authority, base, working, vaultScope: SCOPE })).toMatchObject({
      ok: false,
      reason: 'mixed_working_copy',
    });
  });

  it('rejects an unauthorized additional change even when one ingredient is authorized', () => {
    const base = recipe();
    const reviewed = recipe({
      title: 'Pending Title',
      ingredients: [
        { original: '60 g unsalted butter', amount: 60, unit: 'g', name: 'unsalted butter' },
        { original: '5 g salt', amount: 5, unit: 'g', name: 'salt' },
      ] as never,
    });
    const working = applied(base, reviewed);
    const adapted = adaptRecipe(reviewed);
    if (!adapted.ok) throw new Error('adapt failed');
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-4',
      authorizedIngredientLineRefs: [adapted.recipe.adapted[0]!.line_ref],
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(validateNutritionWriteAuthority({ authority: created.authority, base, working, vaultScope: SCOPE })).toMatchObject({
      ok: false,
      reason: 'mixed_working_copy',
    });
  });

  it('rejects stale base, stale working snapshot, nutrition substitution and wrong scope', () => {
    const base = recipe();
    const working = applied(base);
    const created = createNutritionWriteAuthority({
      base,
      reviewed: base,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-5',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const authority = created.authority;

    expect(validateNutritionWriteAuthority({
      authority,
      base: recipe({ title: 'Changed Base' }),
      working,
      vaultScope: SCOPE,
    })).toMatchObject({ ok: false, reason: 'stale_recipe' });

    expect(validateNutritionWriteAuthority({
      authority,
      base,
      working: applied(base, recipe({ notes: 'Changed after review' })),
      vaultScope: SCOPE,
    })).toMatchObject({ ok: false, reason: 'stale_snapshot' });

    expect(validateNutritionWriteAuthority({
      authority,
      base,
      working: { ...working, codexNutrition: { schema: 4, status: 'partial' } as never },
      vaultScope: SCOPE,
    })).toMatchObject({ ok: false, reason: 'nutrition_mismatch' });

    expect(validateNutritionWriteAuthority({
      authority,
      base,
      working,
      vaultScope: 'vault:' + 'b'.repeat(64),
    })).toMatchObject({ ok: false, reason: 'stale_vault' });

    expect(validateNutritionWriteAuthority({
      authority: null,
      base,
      working,
      vaultScope: SCOPE,
    })).toMatchObject({ ok: false, reason: 'missing_authority' });
  });

  it('refuses an Apply that changed non-nutrition fields', () => {
    const base = recipe();
    const reviewed = base;
    const working = applied(base, recipe({ title: 'Apply changed this' }));
    const created = createNutritionWriteAuthority({
      base,
      reviewed,
      applied: working,
      vaultScope: SCOPE,
      operationId: 'op-6',
    });
    expect(created).toMatchObject({ ok: false, reason: 'reviewed_snapshot_changed' });
  });

  it('requires a current saved recipe for an existing-recipe standing write', () => {
    const base = recipe();
    expect(currentSavedRecipeForStandingWrite({ latest: undefined, base })).toBeNull();
    expect(currentSavedRecipeForStandingWrite({
      latest: recipe({ filePath: 'Recipes/Other Recipe.md', fileName: 'Other Recipe.md', title: 'Other Recipe' }),
      base,
    })).toBeNull();
    const current = recipe({ title: 'Current Saved Title' });
    expect(currentSavedRecipeForStandingWrite({ latest: current, base })).toBe(current);
  });

  it('binds a replacement Apply with identical fingerprints to a new operation identity', () => {
    const base = recipe();
    const appliedRecipe = applied(base);
    const first = createNutritionWriteAuthority({
      base,
      reviewed: base,
      applied: appliedRecipe,
      vaultScope: SCOPE,
      operationId: 'op-first',
      createdAt: '2026-12-02T00:00:00.000Z',
    });
    const second = createNutritionWriteAuthority({
      base,
      reviewed: base,
      applied: appliedRecipe,
      vaultScope: SCOPE,
      operationId: 'op-second',
      createdAt: '2026-12-02T00:00:01.000Z',
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.authority.nutrition_fingerprint).toBe(first.authority.nutrition_fingerprint);
    expect(second.authority.reviewed_recipe_digest).toBe(first.authority.reviewed_recipe_digest);
    expect(second.authority.operation_id).not.toBe(first.authority.operation_id);
  });

  it('keeps the semantic digests stable for equivalent frontmatter key order', () => {
    const a = recipe({ frontmatter: { a: 1, b: 2 } });
    const b = recipe({ frontmatter: { b: 2, a: 1 } });
    expect(semanticRecipeDigest(a, { includeNutrition: false })).toBe(semanticRecipeDigest(b, { includeNutrition: false }));
  });

  it('does not include the nutrition block in the reviewed snapshot digest', () => {
    const base = recipe();
    const working = applied(base);
    expect(semanticRecipeDigest(base, { includeNutrition: false }))
      .toBe(semanticRecipeDigest(working, { includeNutrition: false }));
    expect(nutritionFingerprint(working)).not.toBe(nutritionFingerprint(base));
  });
});
