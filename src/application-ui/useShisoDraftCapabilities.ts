/**
 * ACI-03 — draft-aware SHISO capabilities.
 *
 * A generated recipe draft is an application-owned, UNSAVED recipe object. This
 * hook gives SHISO the same bounded read/edit/nutrition capabilities it has for
 * a saved working recipe, without requiring premature Vault persistence:
 *
 *   - the draft is adapted through the SAME canonical recipe boundaries;
 *   - ingredient edits use the ONE existing deterministic edit engine;
 *   - nutrition analysis uses the EXISTING Phase 4 controller and calculator;
 *   - Apply writes only to the in-memory draft recipe;
 *   - the applied block travels with an explicit draft save only while the
 *     draft revision that produced it is still current.
 *
 * It owns no Vault write, no provider call and no entitlement decision.
 */
import { useCallback, useRef } from 'react';

import { generatedDraftToObsidianRecipe } from '../application/createForMe';
import { applyAdvancedNutrition } from '../application/advancedNutritionApply';
import { createShisoNutritionReviewController, type ShisoNutritionReviewController } from '../application/shisoNutritionReview';
import { applyShisoIngredientEdits } from '../core/shiso/recipeEditing';
import { adaptRecipe, type AdvancedNutritionSession } from '../core/nutritionV2/phase4';
import { normalizeGeneratedRecipeDraft, type GeneratedRecipeDraft, type GeneratedRecipeProvenance } from '../schema/generatedRecipe';
import { parseIngredientLine, serializeRecipeToObsidianMarkdown } from '../utils/markdownParser';
import type { ObsidianRecipe } from '../types';
import type {
  ShisoAnalysisOutcome,
  ShisoIngredientEditArgs,
  ShisoRecipeEditOutcome,
} from '../core/shiso/protocol';
import type { ShisoNutritionReviewApplyResult, ShisoNutritionSnapshot } from './shisoEntryPoints';
import type { AiNutrientContribution, AiNutrientSupplement } from '../core/nutritionV2/aiContribution';

export interface ShisoDraftRecipeView {
  readonly identity: string;
  readonly title: string;
  readonly servings: number | null;
  readonly ingredients: ReadonlyArray<{
    readonly text: string;
    readonly name: string;
    readonly amount?: number | null;
    readonly unit?: string;
    readonly preparation?: string;
    readonly line_ref: string;
  }>;
  readonly instructions: ReadonlyArray<{ readonly text: string; readonly step_ref: string }>;
}

export interface ShisoDraftCapabilities {
  /** A draft-bound recipe view, or null when no draft exists. */
  readonly getRecipeContext: () => ShisoDraftRecipeView | null;
  /** The current draft review snapshot, or null before analysis. */
  readonly getNutritionContext: () => ShisoNutritionSnapshot | null;
  readonly canAnalyze: () => boolean;
  readonly canAccept: () => boolean;
  readonly canApply: () => boolean;
  readonly canEdit: () => boolean;
  readonly analyze: (signal?: AbortSignal) => Promise<ShisoAnalysisOutcome>;
  readonly accept: (
    contributions: readonly AiNutrientContribution[],
    supplements?: readonly AiNutrientSupplement[],
  ) => boolean;
  readonly applyReview: () => Promise<ShisoNutritionReviewApplyResult>;
  readonly applyEdits: (edits: readonly ShisoIngredientEditArgs[]) => Promise<ShisoRecipeEditOutcome>;
  /** The exact applied in-memory recipe, only while its draft revision is current. */
  readonly getPreparedRecipe: () => ObsidianRecipe | null;
  readonly hasAppliedNutrition: () => boolean;
}

interface DraftOwner {
  draftKey: string;
  recipe: ObsidianRecipe;
  controller: ShisoNutritionReviewController;
  session: AdvancedNutritionSession;
  analyzed: boolean;
  applied: boolean;
  revoked: boolean;
}

function splitPreparation(name: string): { name: string; preparation?: string } {
  const comma = name.indexOf(',');
  if (comma < 0) return { name: name.trim() };
  const base = name.slice(0, comma).trim();
  const preparation = name.slice(comma + 1).trim();
  return preparation.length > 0 ? { name: base, preparation } : { name: base };
}

export function draftFromRecipe(
  original: GeneratedRecipeDraft,
  recipe: ObsidianRecipe,
): GeneratedRecipeDraft {
  return normalizeGeneratedRecipeDraft({
    ...original,
    title: recipe.title || original.title,
    ...(recipe.description !== undefined ? { description: recipe.description } : {}),
    servings: recipe.servings ?? original.servings,
    ingredients: recipe.ingredients.map((ingredient, index) => {
      const parsed = parseIngredientLine(ingredient.original);
      const split = splitPreparation(parsed.name);
      return {
        ...((original.ingredients[index] as unknown as Record<string, unknown> | undefined) ?? {}),
        ...(parsed.amount !== null ? { amount: parsed.amount } : {}),
        ...(parsed.unit ? { unit: parsed.unit } : {}),
        name: split.name,
        ...(split.preparation !== undefined ? { preparation: split.preparation } : {}),
        ...(original.ingredients[index]?.optional === true ? { optional: true } : {}),
      };
    }),
    steps: recipe.instructions.map((step) => ({
      text: step.text,
      ...(step.timerMinutes !== undefined && step.timerMinutes !== null
        ? { timerMinutes: step.timerMinutes }
        : {}),
    })),
  });
}

function draftOwnerKey(draft: GeneratedRecipeDraft | null, provenance: GeneratedRecipeProvenance | null): string {
  return draft === null || provenance === null ? '' : JSON.stringify({ draft, provenance });
}

function recipeView(recipe: ObsidianRecipe): ShisoDraftRecipeView | null {
  const adaptation = adaptRecipe(recipe);
  if (!adaptation.ok) return null;
  return {
    identity: recipe.filePath || recipe.title,
    title: recipe.title,
    servings: typeof recipe.servings === 'number' ? recipe.servings : null,
    ingredients: adaptation.recipe.adapted.map((entry) => {
      const split = splitPreparation(entry.ingredient.name ?? '');
      return {
        text: entry.ingredient.original,
        name: split.name,
        ...(entry.ingredient.amount !== undefined ? { amount: entry.ingredient.amount } : {}),
        ...(entry.ingredient.unit !== undefined ? { unit: entry.ingredient.unit } : {}),
        ...(split.preparation !== undefined ? { preparation: split.preparation } : {}),
        line_ref: entry.line_ref,
      };
    }),
    instructions: recipe.instructions.map((step, index) => ({
      text: step.text,
      step_ref: `step:${index}`,
    })),
  };
}

export function useShisoDraftCapabilities(input: {
  readonly draft: GeneratedRecipeDraft | null;
  readonly provenance: GeneratedRecipeProvenance | null;
  readonly session: AdvancedNutritionSession | null;
  readonly loadBundle?: (() => Promise<AdvancedNutritionSession | null | void>) | undefined;
  readonly onDraftChanged?: ((draft: GeneratedRecipeDraft) => void) | undefined;
}): ShisoDraftCapabilities {
  const ownerRef = useRef<DraftOwner | null>(null);
  const draftRef = useRef<GeneratedRecipeDraft | null>(input.draft);
  const provenanceRef = useRef<GeneratedRecipeProvenance | null>(input.provenance);
  const draftKeyRef = useRef(draftOwnerKey(input.draft, input.provenance));
  const sessionRef = useRef<AdvancedNutritionSession | null>(input.session);
  const loadBundleRef = useRef(input.loadBundle);
  const onDraftChangedRef = useRef(input.onDraftChanged);
  const renderedDraftKey = draftOwnerKey(input.draft, input.provenance);

  draftRef.current = input.draft;
  provenanceRef.current = input.provenance;
  sessionRef.current = input.session;
  loadBundleRef.current = input.loadBundle;
  onDraftChangedRef.current = input.onDraftChanged;

  // A draft edit/refinement changes the content-derived line identities. Any
  // calculated/applied review belongs to the previous revision and must not
  // travel into a save silently. This check is SYNCHRONOUS with the render that
  // exposes the new draft: a passive effect leaves a window in which a tool or
  // a save click could still see the previous owner. An edit applied through
  // applyEdits has already advanced draftKeyRef, so its matching rerender is not
  // a reset.
  if (renderedDraftKey !== draftKeyRef.current) {
    if (ownerRef.current !== null) ownerRef.current.revoked = true;
    draftKeyRef.current = renderedDraftKey;
    ownerRef.current = null;
  }

  const ensureSession = useCallback(async (): Promise<AdvancedNutritionSession | null> => {
    if (sessionRef.current !== null) return sessionRef.current;
    const load = loadBundleRef.current;
    if (load === undefined) return null;
    try {
      const loaded = await load();
      if (loaded !== null && loaded !== undefined) sessionRef.current = loaded as AdvancedNutritionSession;
    } catch {
      return null;
    }
    return sessionRef.current;
  }, []);

  const buildRecipe = useCallback((draft: GeneratedRecipeDraft | null): ObsidianRecipe | null => {
    const provenance = provenanceRef.current;
    if (draft === null || provenance === null) return null;
    return generatedDraftToObsidianRecipe({ draft, provenance });
  }, []);

  const ensureOwner = useCallback(async (): Promise<DraftOwner | null> => {
    const draft = draftRef.current;
    if (draft === null || provenanceRef.current === null) return null;
    const key = draftOwnerKey(draft, provenanceRef.current);
    const existing = ownerRef.current;
    if (existing !== null && existing.draftKey === key && !existing.revoked) return existing;
    const session = await ensureSession();
    if (session === null) return null;
    const currentDraft = draftRef.current;
    if (currentDraft === null || draftOwnerKey(currentDraft, provenanceRef.current) !== key) return null;
    const recipe = buildRecipe(currentDraft);
    if (recipe === null) return null;
    const controller = createShisoNutritionReviewController(recipe, session);
    if (controller === null) return null;
    const owner: DraftOwner = { draftKey: key, recipe, controller, session, analyzed: false, applied: false, revoked: false };
    ownerRef.current = owner;
    draftKeyRef.current = key;
    return owner;
  }, [buildRecipe, ensureSession]);

  const getRecipeContext = useCallback((): ShisoDraftRecipeView | null => {
    const currentKey = draftOwnerKey(draftRef.current, provenanceRef.current);
    const owner = ownerRef.current;
    const recipe = owner !== null && owner.draftKey === currentKey ? owner.recipe : buildRecipe(draftRef.current);
    return recipe === null ? null : recipeView(recipe);
  }, [buildRecipe]);

  const getNutritionContext = useCallback((): ShisoNutritionSnapshot | null => {
    const owner = ownerRef.current;
    if (owner === null || owner.revoked || owner.draftKey !== draftOwnerKey(draftRef.current, provenanceRef.current)) return null;
    const snapshot = owner.controller.getSnapshot();
    if (snapshot === null) return null;
    return { ...snapshot, workingCopyApplied: owner.applied };
  }, []);

  const analyze = useCallback(async (signal?: AbortSignal): Promise<ShisoAnalysisOutcome> => {
    const owner = await ensureOwner();
    if (owner === null) {
      return {
        ok: false,
        analyzed: false,
        summary: 'Nutrition analysis is not available for this draft yet.',
        matched: 0,
        needs_amount: 0,
        needs_match: 0,
        total_lines: 0,
        unresolved_line_refs: [],
        preview_state: 'absent',
        message: 'The authenticated nutrition catalogue is not available, so this draft cannot be analysed yet.',
      };
    }
    if (owner.revoked || owner.draftKey !== draftOwnerKey(draftRef.current, provenanceRef.current)) {
      return {
        ok: false,
        analyzed: false,
        summary: 'The draft changed before nutrition analysis could use it.',
        matched: 0,
        needs_amount: 0,
        needs_match: 0,
        total_lines: 0,
        unresolved_line_refs: [],
        preview_state: 'absent',
        message: 'The draft changed while the nutrition review was being prepared. Recalculate the current draft.',
      };
    }
    const outcome = owner.controller.analyze(signal);
    if (outcome.ok) {
      owner.analyzed = true;
      owner.applied = false;
    }
    return outcome;
  }, [ensureOwner]);

  const accept = useCallback((contributions: readonly AiNutrientContribution[], supplements?: readonly AiNutrientSupplement[]): boolean => {
    const owner = ownerRef.current;
    if (owner === null || owner.revoked || owner.draftKey !== draftOwnerKey(draftRef.current, provenanceRef.current)) return false;
    const accepted = owner.controller.acceptAiNutrition(contributions, supplements);
    if (accepted) owner.applied = false;
    return accepted;
  }, []);

  const applyReview = useCallback(async (): Promise<ShisoNutritionReviewApplyResult> => {
    const owner = ownerRef.current;
    const reviewKey = draftOwnerKey(draftRef.current, provenanceRef.current);
    if (owner === null || owner.revoked || owner.draftKey !== reviewKey) {
      return { ok: false, applied: false, message: 'No current draft nutrition review is available to apply.' };
    }
    // Capture the EXACT producing owner and revision. The owner object is
    // mutated in place by applyEdits, so checking its current draftKey after an
    // await is not sufficient. Success is committed only if this same owner is
    // still live for the same review key.
    const producingOwner = owner;
    const producingRevision = reviewKey;
    let updated: ObsidianRecipe | null = null;
    const result = await applyAdvancedNutrition({
      session: producingOwner.session,
      recipe: producingOwner.recipe,
      state: producingOwner.controller.getState(),
      expectedMode: 'create',
      write: async (next: ObsidianRecipe) => {
        const stillProducing = ownerRef.current === producingOwner
          && !producingOwner.revoked
          && producingOwner.draftKey === producingRevision
          && draftOwnerKey(draftRef.current, provenanceRef.current) === producingRevision;
        if (!stillProducing) throw new Error('draft revision changed before apply write');
        updated = next;
      },
      readBack: async () => serializeRecipeToObsidianMarkdown(updated ?? producingOwner.recipe),
    });
    if (result.ok !== true) {
      return { ok: false, applied: false, message: (result as { failure: { message: string } }).failure.message };
    }
    if (updated === null) {
      return { ok: false, applied: false, message: 'Apply completed without a draft recipe value. Nothing was attached.' };
    }
    const stillCurrent = ownerRef.current === producingOwner
      && !producingOwner.revoked
      && producingOwner.draftKey === producingRevision
      && draftOwnerKey(draftRef.current, provenanceRef.current) === producingRevision;
    if (!stillCurrent) {
      return { ok: false, applied: false, message: 'The draft changed while Apply was completing. Nothing was attached to the newer draft.' };
    }
    producingOwner.recipe = updated;
    producingOwner.applied = true;
    return {
      ok: true,
      applied: true,
      message: 'The reviewed nutrition was applied to the UNSAVED draft recipe. Saving the draft is still a separate explicit action.',
    };
  }, []);

  const applyEdits = useCallback(async (edits: readonly ShisoIngredientEditArgs[]): Promise<ShisoRecipeEditOutcome> => {
    const base = ownerRef.current?.recipe ?? buildRecipe(draftRef.current);
    if (base === null) {
      return { ok: false, applied: [], refused: [], summary: 'No draft is open to edit.', working_unsaved: false, note: '' };
    }
    const result = applyShisoIngredientEdits(base, edits);
    if (result.ok !== true) {
      return { ok: false, applied: [], refused: [], summary: result.message, working_unsaved: true, note: 'The draft was left unchanged.' };
    }
    if (result.applied.length === 0) {
      return { ok: false, applied: [], refused: result.refused, summary: result.summary, working_unsaved: true, note: 'The draft was left unchanged.' };
    }
    const nextRecipe = result.recipe as unknown as ObsidianRecipe;
    if (!Array.isArray(nextRecipe.ingredients) || nextRecipe.ingredients.length !== base.ingredients.length) {
      return { ok: false, applied: [], refused: [], summary: 'The draft ingredient list changed shape during the edit. Nothing was saved.', working_unsaved: true, note: 'The draft was left unchanged.' };
    }
    const nextDraft = draftFromRecipe(draftRef.current!, nextRecipe);
    const nextKey = draftOwnerKey(nextDraft, provenanceRef.current);
    draftKeyRef.current = nextKey;
    draftRef.current = nextDraft;
    // Do not repurpose the live owner in place: an in-flight Apply captures
    // this exact object, and mutating its revision identity would make stale
    // completion harder to reject. Revoke it and clear it so a fresh owner is
    // required and any late completion can never attach to it.
    if (ownerRef.current !== null) ownerRef.current.revoked = true;
    ownerRef.current = null;
    onDraftChangedRef.current?.(nextDraft);
    return {
      ok: true,
      applied: result.applied,
      refused: result.refused,
      summary: result.summary,
      working_unsaved: true,
      note:
        'The ingredient change exists only in the UNSAVED draft. Any earlier nutrition calculation for the old ' +
        'draft revision is no longer current; recalculate before applying it or saving.',
    };
  }, [buildRecipe]);

  const getPreparedRecipe = useCallback((): ObsidianRecipe | null => {
    const owner = ownerRef.current;
    if (owner === null || owner.revoked || owner.draftKey !== draftOwnerKey(draftRef.current, provenanceRef.current) || !owner.applied) return null;
    return owner.recipe;
  }, []);

  const hasAppliedNutrition = useCallback((): boolean => {
    const owner = ownerRef.current;
    return owner !== null && !owner.revoked && owner.draftKey === draftOwnerKey(draftRef.current, provenanceRef.current) && owner.applied;
  }, []);

  return {
    getRecipeContext,
    getNutritionContext,
    canAnalyze: () => draftRef.current !== null
      && provenanceRef.current !== null
      && (sessionRef.current !== null || loadBundleRef.current !== undefined),
    canAccept: () => {
      const owner = ownerRef.current;
      return owner !== null && !owner.revoked && owner.analyzed && owner.draftKey === draftOwnerKey(draftRef.current, provenanceRef.current);
    },
    canApply: () => {
      const owner = ownerRef.current;
      return owner !== null && !owner.revoked && owner.analyzed && owner.draftKey === draftOwnerKey(draftRef.current, provenanceRef.current);
    },
    canEdit: () => draftRef.current !== null && provenanceRef.current !== null,
    analyze,
    accept,
    applyReview,
    applyEdits,
    getPreparedRecipe,
    hasAppliedNutrition,
  };
}
