// @vitest-environment jsdom
/**
 * UI-04-F1 — Culinary Studio working-recipe image controls stay adjacent to
 * the photograph, the empty-photo hero never collapses into the title, and
 * there is exactly one set of contextual image controls.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { ShisoWorkingRecipeWorkspace } from '../../src/components/ShisoWorkingRecipeWorkspace';
import {
  createWorkingRecipeRecord,
  withStagedImage,
  withWorkingRecipeSaved,
  workingDraftFingerprint,
  type ShisoWorkingRecipeImageState,
} from '../../src/application/shisoWorkingRecipe';
import type { GeneratedRecipeDraft } from '../../src/schema/generatedRecipe';
import type { ObsidianRecipe } from '../../src/types';

const METRIC_DRAFT: GeneratedRecipeDraft = {
  title: 'Lemon Garlic Pasta',
  description: 'A bright weeknight pasta.',
  servings: 4,
  ingredients: [
    { amount: 200, unit: 'g', name: 'spaghetti' },
    { amount: 250, unit: 'ml', name: 'stock' },
    { amount: 2, name: 'garlic cloves', preparation: 'sliced' },
  ],
  steps: [{ text: 'Boil the pasta and toss with the garlic and stock.' }],
};

function baseRecord(imageRequested = true) {
  return createWorkingRecipeRecord({
    id: 'wr-layout',
    conversationKey: 'global:main',
    vaultScope: 'vault:a',
    draft: METRIC_DRAFT,
    provenance: { generated: true, providerId: 'fixture', model: 'fixture-model' },
    task: null,
    taskRequestedDish: 'Lemon Garlic Pasta',
    imageRequested,
  });
}

function confirmingImage(record: ReturnType<typeof baseRecord>): ShisoWorkingRecipeImageState {
  return {
    recipeId: record.id,
    recipeRevision: record.revision,
    recipeFingerprint: workingDraftFingerprint(record.draft),
    phase: 'confirming',
    quote: {
      ok: true,
      provider: { id: 'openrouter-image', name: 'OpenRouter Image' },
      model: 'google/gemini-2.5-flash-image',
      credentialSource: 'session_only',
      costClass: 'paid',
      costLabel: 'Estimated provider charge',
      requiresConfirmation: true,
      confirmationToken: 'confirm-token',
      confirmationExpiresAt: Date.now() + 60_000,
    },
  } as ShisoWorkingRecipeImageState;
}

const noop = () => {};

function renderWorkspace(record: ReturnType<typeof baseRecord>, staged: ShisoWorkingRecipeImageState | null, extra: Record<string, unknown> = {}) {
  return render(
    <ShisoWorkingRecipeWorkspace
      record={record}
      stagedImageState={staged}
      previewUrl={null}
      imageBusy={false}
      onConfirmImage={noop}
      onGenerateImage={noop}
      onRetryImage={noop}
      onCancelImage={noop}
      onSave={noop}
      onSaveWithoutImage={noop}
      onUndoRefinement={noop}
      onDiscard={noop}
      onDraftEdited={noop}
      {...extra}
    />,
  );
}

afterEach(() => cleanup());

describe('UI-04-F1 working recipe studio image layout', () => {
  it('places one contextual image panel immediately below the hero and exposes one confirmation control', () => {
    const record = withStagedImage(baseRecord(), null);
    const staged = confirmingImage(record);
    const { container } = renderWorkspace(record, staged);

    const hero = container.querySelector('.kc-studio-hero')!;
    expect(hero).toBeTruthy();
    expect(hero.classList.contains('is-empty')).toBe(true);
    expect(hero.querySelector('.kc-studio-hero-placeholder')?.textContent).toContain('Photography appears here once generated.');
    expect(hero.querySelector('.kc-studio-hero-overlay')?.textContent).toContain('Lemon Garlic Pasta');
    expect(hero.querySelectorAll('.kc-studio-hero-overlay').length).toBe(1);

    const dock = screen.getByTestId('shiso-image-dock');
    expect(hero.nextElementSibling).toBe(dock);
    const panel = within(dock).getByTestId('shiso-image-panel');
    expect(panel.textContent).toContain('Awaiting confirmation');
    expect(panel.textContent).toContain('OpenRouter Image');
    expect(panel.textContent).toContain('Estimated provider charge');
    expect(within(dock).getByTestId('shiso-image-confirm').textContent).toContain('Confirm generation');
    expect(within(dock).getByTestId('shiso-image-cancel').textContent).toContain('Cancel image');

    // One set of image controls only: no duplicate confirm/cancel/add/generate controls.
    expect(screen.getAllByTestId('shiso-image-panel')).toHaveLength(1);
    expect(screen.getAllByTestId('shiso-image-confirm')).toHaveLength(1);
    expect(screen.getAllByTestId('shiso-image-cancel')).toHaveLength(1);
    expect(screen.queryByTestId('shiso-recipe-generate-image')).toBeNull();
    expect(screen.queryByTestId('shiso-created-image-pending')).toBeNull();
    expect(container.textContent).not.toContain('Add a recipe image');

    // The photograph controls precede the recipe body rather than sitting after
    // the complete instructions.
    const body = container.querySelector('.kc-studio-body')!;
    expect(dock.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.textContent).not.toContain('Ingredients');
  });

  it('keeps the pending image request actionable directly below the empty photograph with one button', () => {
    const record = baseRecord(true);
    const { container } = renderWorkspace(record, null);
    const hero = container.querySelector('.kc-studio-hero')!;
    const dock = screen.getByTestId('shiso-image-dock');
    expect(hero.nextElementSibling).toBe(dock);
    expect(screen.getByTestId('shiso-created-image-pending').textContent).toContain('Image requested.');
    expect(screen.getAllByTestId('shiso-recipe-generate-image')).toHaveLength(1);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
    expect(screen.queryByTestId('shiso-image-confirm')).toBeNull();
    expect(container.textContent?.match(/Add a recipe image/g)).toBeNull();
  });

  it('keeps the saved-recipe retry control next to the hero and avoids duplicate saved controls', () => {
    const savedRecipe = {
      id: 'saved-pasta.md',
      fileName: 'Lemon Garlic Pasta.md',
      filePath: 'Lemon Garlic Pasta.md',
      title: METRIC_DRAFT.title,
      ingredients: [{ original: '200 g spaghetti' }],
      instructions: [{ stepNumber: 1, text: 'Boil.' }],
      callbacks: [],
      wikilinks: [],
    } as unknown as ObsidianRecipe;
    const record = withWorkingRecipeSaved(
      baseRecord(true),
      savedRecipe,
      'Recipe saved successfully to the Vault without an image.',
      'The requested image was not generated; the recipe itself was saved.',
    );
    const { container } = renderWorkspace(record, null, { onGenerateSavedImage: noop });
    const hero = container.querySelector('.kc-studio-hero')!;
    const dock = screen.getByTestId('shiso-image-dock');
    expect(hero.nextElementSibling).toBe(dock);
    expect(screen.getAllByTestId('shiso-saved-image-note')).toHaveLength(1);
    expect(screen.getAllByTestId('shiso-saved-generate-image')).toHaveLength(1);
    expect(screen.queryByTestId('shiso-image-panel')).toBeNull();
    expect(screen.queryByTestId('shiso-recipe-generate-image')).toBeNull();
    expect(screen.queryByTestId('shiso-image-confirm')).toBeNull();
  });
});
