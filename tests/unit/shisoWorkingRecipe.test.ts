import { describe, expect, it } from 'vitest';
import {
  createWorkingRecipeRecord,
  draftEditorFields,
  hashWorkingRecipeDraft,
  reviseWorkingRecipeRecord,
  stagedImageIsCurrent,
  undoWorkingRecipeRefinement,
  withStagedImage,
  withWorkingRecipeSaveFailed,
  withWorkingRecipeSaved,
  workingDraftFingerprint,
  type ShisoWorkingRecipeImageState,
} from '../../src/application/shisoWorkingRecipe';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';
import type { ObsidianRecipe } from '../../src/types';

const DRAFT: GeneratedRecipeDraft = {
  title: 'Lemon Herb Roast Chicken',
  description: 'Crisp skin with lemon and thyme.',
  servings: 4,
  ingredients: [
    { amount: 1, name: 'whole chicken', preparation: 'pat dry' },
    { amount: 1, name: 'lemon', preparation: 'halved' },
    { amount: 2, unit: 'tbsp', name: 'olive oil' },
    { amount: 1, unit: 'tbsp', name: 'thyme leaves', optional: true },
  ],
  steps: [
    { text: 'Rub the chicken with oil, lemon and thyme.' },
    { text: 'Roast until the skin is crisp and the juices run clear.' },
  ],
};

function record() {
  return createWorkingRecipeRecord({
    id: 'wr-1',
    conversationKey: 'global:main',
    vaultScope: 'vault:a',
    draft: DRAFT,
    provenance: { generated: true, providerId: 'fixture', model: 'fixture' },
    task: null,
    taskRequestedDish: 'Roast Chicken',
    imageRequested: true,
  });
}

function previewState(revision: number): ShisoWorkingRecipeImageState {
  return {
    recipeId: 'wr-1',
    recipeRevision: revision,
    recipeFingerprint: workingDraftFingerprint(DRAFT),
    revisionHash: 'a'.repeat(64),
    phase: 'preview',
    preview: {
      token: 'preview-token',
      contentType: 'image/png',
      provider: 'fixture',
      model: 'fixture',
      recipeContentHash: 'a'.repeat(64),
      vaultSessionId: '',
      expiresAt: Date.now() + 60_000,
    },
  };
}

describe('UI-04 authoritative working recipe state', () => {
  it('keeps stable identity across revisions and clears an incompatible staged image with its token reported', () => {
    const initial = record();
    expect(initial.id).toBe('wr-1');
    expect(initial.revision).toBe(1);
    const staged = withStagedImage(initial, previewState(1));
    expect(stagedImageIsCurrent(staged)).toBe(true);

    const refined = reviseWorkingRecipeRecord(staged, {
      draft: { ...DRAFT, description: 'Spicier roast chicken.', ingredients: [...DRAFT.ingredients, { amount: 1, unit: 'tsp', name: 'smoked paprika' }] },
      prior: { draft: DRAFT, provenance: initial.provenance, task: null, taskRequestedDish: 'Roast Chicken', imageRequested: true },
    });
    expect(refined.record.id).toBe('wr-1');
    expect(refined.record.revision).toBe(2);
    expect(refined.record.stagedImage).toBeNull();
    expect(refined.invalidatedPreviewToken).toBe('preview-token');
    expect(stagedImageIsCurrent(refined.record)).toBe(false);
    expect(refined.record.saveStatus).toBe('unsaved');
  });

  it('carries a conversion-review notice on creation and clears it on refinement, undo or save', () => {
    const review = {
      summary: 'Conversion review for "Roast Chicken": provider drift was kept out of the working recipe.',
      differences: [{ kind: 'ingredient_quantity' as const, summary: 'lemon: quantity 2 instead of agreed 1.' }],
    };
    const initial = createWorkingRecipeRecord({
      id: 'wr-review',
      conversationKey: 'global:main',
      vaultScope: 'vault:a',
      draft: DRAFT,
      provenance: { generated: true, providerId: 'fixture', model: 'fixture' },
      task: null,
      taskRequestedDish: 'Roast Chicken',
      imageRequested: false,
      conversionReview: review,
    });
    expect(initial.conversionReview).toEqual(review);
    const refined = reviseWorkingRecipeRecord(initial, {
      draft: { ...DRAFT, servings: 6 },
      prior: { draft: DRAFT, provenance: initial.provenance, task: null, taskRequestedDish: 'Roast Chicken', imageRequested: false },
    }).record;
    expect(refined.conversionReview).toBeNull();
    const restored = undoWorkingRecipeRefinement(refined);
    expect(restored?.record.conversionReview).toBeNull();

    const savedReview = createWorkingRecipeRecord({
      id: 'wr-review-saved',
      conversationKey: 'global:main',
      vaultScope: 'vault:a',
      draft: DRAFT,
      provenance: { generated: true, providerId: 'fixture', model: 'fixture' },
      task: null,
      taskRequestedDish: 'Roast Chicken',
      imageRequested: false,
      conversionReview: review,
    });
    const saved = withWorkingRecipeSaved(
      savedReview,
      { id: 'roast.md', title: DRAFT.title } as unknown as ObsidianRecipe,
      'Recipe saved successfully to the Vault.',
    );
    expect(saved.conversionReview).toBeNull();
  });

  it('does not advance revision for identical content while preserving a valid staged preview', () => {
    const staged = withStagedImage(record(), previewState(1));
    const same = reviseWorkingRecipeRecord(staged, { draft: DRAFT });
    expect(same.record.revision).toBe(1);
    expect(same.record.stagedImage?.preview?.token).toBe('preview-token');
    expect(same.invalidatedPreviewToken).toBeNull();
  });

  it('undoes a refinement to the prior content while keeping identity, clearing the preview and incrementing revision', () => {
    const initial = record();
    const refined = reviseWorkingRecipeRecord(initial, {
      draft: { ...DRAFT, servings: 6 },
      prior: { draft: DRAFT, provenance: initial.provenance, task: null, taskRequestedDish: 'Roast Chicken', imageRequested: true },
    }).record;
    const withPreview = withStagedImage(refined, { ...previewState(2), recipeFingerprint: workingDraftFingerprint(refined.draft) });
    const undone = undoWorkingRecipeRefinement(withPreview);
    expect(undone?.record.id).toBe('wr-1');
    expect(undone?.record.revision).toBe(3);
    expect(undone?.record.draft).toEqual(DRAFT);
    expect(undone?.record.stagedImage).toBeNull();
    expect(undone?.invalidatedPreviewToken).toBe('preview-token');
    expect(undoWorkingRecipeRefinement(undone!.record)).toBeNull();
  });

  it('records truthful save failure/success states and draft editor fields', async () => {
    const initial = record();
    const failed = withWorkingRecipeSaveFailed(initial, 'The recipe changed before save.');
    expect(failed.saveStatus).toBe('save_failed');
    expect(failed.saveError).toMatch(/changed/);
    expect(failed.stagedImage).toBeNull();
    const savedRecipe = { id: 'Lemon Herb Roast Chicken.md', title: DRAFT.title } as unknown as ObsidianRecipe;
    const saved = withWorkingRecipeSaved(failed, savedRecipe, 'Recipe saved successfully to the Vault.', 'image failed');
    expect(saved.saveStatus).toBe('saved');
    expect(saved.savedRecipe).toEqual(savedRecipe);
    expect(saved.savedImageNote).toBe('image failed');
    expect(saved.saveError).toBeNull();
    const fields = draftEditorFields(DRAFT);
    expect(fields.ingredients).toContain('1 whole chicken, pat dry');
    expect(fields.ingredients).toContain('1 tbsp thyme leaves (optional)');
    expect(fields.steps).toContain('Roast until the skin is crisp and the juices run clear.');
    const hashA = await hashWorkingRecipeDraft(DRAFT);
    const hashB = await hashWorkingRecipeDraft({ ...DRAFT, servings: 6 });
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);
  });
});
