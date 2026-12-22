/**
 * UI-04 — one authoritative working recipe per SHISO conversation + Vault.
 *
 * The application owns the editable recipe developed in conversation until the
 * owner explicitly saves it to the Vault. A working recipe carries:
 *   - a stable identity across refinement, image generation, save and retry;
 *   - a monotonic revision plus a deterministic content fingerprint;
 *   - one bounded generated draft + provenance + task identity;
 *   - one staged (not yet saved) image whose authorization is bound to that
 *     exact identity/revision;
 *   - the canonical saved recipe once explicit save + readback succeeds.
 *
 * Nothing in this module writes to the Vault. Persistence remains in the
 * existing canonical save owner; image quote/authorization remains server-owned.
 */

import type { GeneratedRecipeDraft, GeneratedRecipeProvenance } from '../schema/generatedRecipe';
import type { ObsidianRecipe } from '../types';
import type { RecipeImageRecoveryState } from './recipeImageRecovery';
import type { GeneratedImageSaveResult } from './recipeImageSave';
import type { CreationTaskIdentity } from '../core/shiso/creationTaskIdentity';
import type { ProposalDraftDifference } from './shisoConversationalProposal';
import type { ShisoImportedRecipeState } from './recipeImport';

/** Transparent review notice when a provider draft differed from the agreed proposal. */
export interface ShisoConversionReview {
  readonly summary: string;
  readonly differences: readonly ProposalDraftDifference[];
}

/** Staged preview metadata captured from the server generation response. */
export interface ShisoStagedRecipeImageSavePayload {
  readonly token: string;
  readonly contentType: string;
  readonly provider: string;
  readonly model: string;
  readonly recipeContentHash: string;
  readonly vaultSessionId?: string;
}

/**
 * Shell save request for one authoritative working recipe. The shell owns the
 * live Vault lease/session and performs the canonical recipe (+ optional staged
 * image) transaction and readback verification.
 */
export interface ShisoWorkingRecipeSaveRequest {
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  readonly revisionHash: string;
  readonly stagedImage?: ShisoStagedRecipeImageSavePayload;
  readonly preparedRecipe?: ObsidianRecipe;
}

export interface ShisoWorkingRecipeSaveResult {
  readonly recipe: ObsidianRecipe;
  readonly image?: GeneratedImageSaveResult;
}

export interface ShisoWorkingRecipePrior {
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  readonly task: CreationTaskIdentity | null;
  readonly taskRequestedDish: string | null;
  readonly imageRequested: boolean;
  /** Prior imported-recipe state when a refinement is undoable. */
  readonly imported?: ShisoImportedRecipeState | null;
}

export interface ShisoWorkingRecipeImageState extends RecipeImageRecoveryState {
  /** Exact working-recipe identity this quote/preview was requested for. */
  readonly recipeId: string;
  readonly recipeRevision: number;
  readonly recipeFingerprint: string;
  /** SHA-256 of the canonical draft JSON bound into the server authorization. */
  readonly revisionHash?: string;
}

export type ShisoWorkingRecipeSaveStatus = 'unsaved' | 'saving' | 'save_failed' | 'saved';

export interface ShisoWorkingRecipeRecord {
  readonly id: string;
  readonly conversationKey: string;
  readonly vaultScope: string;
  readonly revision: number;
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  readonly task: CreationTaskIdentity | null;
  readonly taskRequestedDish: string | null;
  readonly imageRequested: boolean;
  readonly savedRecipe: ObsidianRecipe | null;
  readonly saveStatus: ShisoWorkingRecipeSaveStatus;
  readonly saveMessage: string | null;
  readonly saveError: string | null;
  /** Truthful carried-over image failure note after saving a recipe without image. */
  readonly savedImageNote: string | null;
  /** Provider drift kept out of the working recipe, awaiting transparent review. */
  readonly conversionReview: ShisoConversionReview | null;
  readonly prior: ShisoWorkingRecipePrior | null;
  readonly stagedImage: ShisoWorkingRecipeImageState | null;
  /**
   * KCI-01 imported-recipe provenance + extraction metadata. Present only for a
   * working recipe extracted through the existing Recipe Grabber; absent for
   * generated or edited-existing recipes. Immutable application-owned evidence.
   */
  readonly imported?: ShisoImportedRecipeState;
}

/** Deterministic draft JSON used for binding (same field order on every call). */
export function canonicalWorkingDraftJson(draft: GeneratedRecipeDraft): string {
  return JSON.stringify({
    title: draft.title,
    description: draft.description ?? null,
    servings: draft.servings ?? null,
    prepTime: draft.prepTime ?? null,
    cookTime: draft.cookTime ?? null,
    totalTime: draft.totalTime ?? null,
    ingredients: draft.ingredients.map((ingredient) => [
      ingredient.amount ?? null,
      ingredient.unit ?? null,
      ingredient.name,
      ingredient.preparation ?? null,
      ingredient.optional === true,
    ]),
    steps: draft.steps.map((step) => [step.text, step.timerMinutes ?? null]),
    tags: draft.tags ?? [],
    cuisine: draft.cuisine ?? null,
    course: draft.course ?? null,
    difficulty: draft.difficulty ?? null,
    notes: draft.notes ?? null,
  });
}

export function workingDraftFingerprint(draft: GeneratedRecipeDraft): string {
  return canonicalWorkingDraftJson(draft);
}

/** SHA-256 hex of the canonical draft revision (server content-hash shape). */
export async function hashWorkingRecipeDraft(draft: GeneratedRecipeDraft): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Recipe image binding requires Web Crypto SHA-256.');
  const data = new TextEncoder().encode(canonicalWorkingDraftJson(draft));
  const digest = await subtle.digest('SHA-256', data as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function formatDraftIngredientLine(ingredient: GeneratedRecipeDraft['ingredients'][number]): string {
  const quantity = [ingredient.amount, ingredient.unit]
    .filter((value) => value !== undefined && value !== null && String(value).trim().length > 0)
    .join(' ');
  return `${quantity ? `${quantity} ` : ''}${ingredient.name}${ingredient.preparation ? `, ${ingredient.preparation}` : ''}${ingredient.optional ? ' (optional)' : ''}`.trim();
}

export function draftEditorFields(draft: GeneratedRecipeDraft): {
  title: string;
  description: string;
  servings: string;
  ingredients: string;
  steps: string;
} {
  return {
    title: draft.title,
    description: draft.description ?? '',
    servings: draft.servings === undefined ? '' : String(draft.servings),
    ingredients: draft.ingredients.map(formatDraftIngredientLine).join('\n'),
    steps: draft.steps.map((step) => step.text).join('\n'),
  };
}

export interface NewWorkingRecipeInput {
  readonly id: string;
  readonly conversationKey: string;
  readonly vaultScope: string;
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  readonly task?: CreationTaskIdentity | null;
  readonly taskRequestedDish: string | null;
  readonly imageRequested: boolean;
  readonly prior?: ShisoWorkingRecipePrior | null;
  readonly conversionReview?: ShisoConversionReview | null;
  readonly imported?: ShisoImportedRecipeState | null;
}

export function createWorkingRecipeRecord(input: NewWorkingRecipeInput): ShisoWorkingRecipeRecord {
  return Object.freeze({
    id: input.id,
    conversationKey: input.conversationKey,
    vaultScope: input.vaultScope,
    revision: 1,
    draft: input.draft,
    provenance: input.provenance,
    task: input.task ?? null,
    taskRequestedDish: input.taskRequestedDish,
    imageRequested: input.imageRequested,
    savedRecipe: null,
    saveStatus: 'unsaved',
    saveMessage: null,
    saveError: null,
    savedImageNote: null,
    conversionReview: input.conversionReview ?? null,
    prior: input.prior ?? null,
    stagedImage: null,
    ...(input.imported ? { imported: input.imported } : {}),
  });
}

export interface ReviseWorkingRecipeInput {
  readonly draft: GeneratedRecipeDraft;
  readonly provenance?: GeneratedRecipeProvenance;
  readonly task?: CreationTaskIdentity | null;
  readonly taskRequestedDish?: string | null;
  readonly imageRequested?: boolean;
  readonly prior?: ShisoWorkingRecipePrior | null;
  /** Omit to clear any prior conversion-review notice on a user/refined revision. */
  readonly conversionReview?: ShisoConversionReview | null;
  /** Omit to preserve the current imported metadata. */
  readonly imported?: ShisoImportedRecipeState | null;
}

/**
 * Applies a refinement or manual edit to the SAME working recipe identity.
 * The revision advances and any staged image state from the prior revision is
 * cleared by the caller (after best-effort token invalidation).
 */
export function reviseWorkingRecipeRecord(
  previous: ShisoWorkingRecipeRecord,
  input: ReviseWorkingRecipeInput,
): { readonly record: ShisoWorkingRecipeRecord; readonly invalidatedPreviewToken: string | null } {
  const changed = workingDraftFingerprint(previous.draft) !== workingDraftFingerprint(input.draft);
  const invalidatedPreviewToken = changed ? previous.stagedImage?.preview?.token ?? null : null;
  const next: ShisoWorkingRecipeRecord = {
    ...previous,
    revision: changed ? previous.revision + 1 : previous.revision,
    draft: input.draft,
    provenance: input.provenance ?? previous.provenance,
    task: input.task !== undefined ? input.task : previous.task,
    taskRequestedDish: input.taskRequestedDish !== undefined ? input.taskRequestedDish : previous.taskRequestedDish,
    imageRequested: input.imageRequested !== undefined ? input.imageRequested : previous.imageRequested,
    savedRecipe: null,
    saveStatus: 'unsaved',
    saveMessage: null,
    saveError: null,
    conversionReview: input.conversionReview !== undefined ? input.conversionReview : null,
    prior: input.prior !== undefined ? input.prior : previous.prior,
    stagedImage: changed ? null : previous.stagedImage,
    ...(input.imported !== undefined
      ? input.imported === null
        ? {}
        : { imported: input.imported }
      : previous.imported
        ? { imported: previous.imported }
        : {}),
  };
  return Object.freeze({
    record: Object.freeze(next),
    invalidatedPreviewToken,
  });
}

export function withWorkingRecipeSaved(
  record: ShisoWorkingRecipeRecord,
  savedRecipe: ObsidianRecipe,
  message: string,
  savedImageNote: string | null = null,
): ShisoWorkingRecipeRecord {
  return Object.freeze({
    ...record,
    savedRecipe,
    saveStatus: 'saved',
    saveMessage: message,
    saveError: null,
    savedImageNote,
    conversionReview: null,
    prior: null,
    stagedImage: record.stagedImage ? null : record.stagedImage,
  });
}

export function withWorkingRecipeSaveFailed(
  record: ShisoWorkingRecipeRecord,
  errorMessage: string,
): ShisoWorkingRecipeRecord {
  return Object.freeze({
    ...record,
    saveStatus: 'save_failed',
    saveError: errorMessage,
    saveMessage: null,
  });
}

export function withWorkingRecipeSaving(record: ShisoWorkingRecipeRecord): ShisoWorkingRecipeRecord {
  return Object.freeze({ ...record, saveStatus: 'saving', saveError: null, saveMessage: null });
}

export function withStagedImage(
  record: ShisoWorkingRecipeRecord,
  stagedImage: ShisoWorkingRecipeImageState | null,
): ShisoWorkingRecipeRecord {
  return Object.freeze({ ...record, stagedImage });
}

export function stagedImageIsCurrent(record: ShisoWorkingRecipeRecord): boolean {
  const image = record.stagedImage;
  if (image === null) return false;
  return image.recipeId === record.id
    && image.recipeRevision === record.revision
    && image.recipeFingerprint === workingDraftFingerprint(record.draft);
}

/** Restore the prior refinement snapshot while keeping the same working identity. */
export function undoWorkingRecipeRefinement(
  record: ShisoWorkingRecipeRecord,
): { readonly record: ShisoWorkingRecipeRecord; readonly invalidatedPreviewToken: string | null } | null {
  const prior = record.prior;
  if (prior === null) return null;
  const invalidatedPreviewToken = record.stagedImage?.preview?.token ?? null;
  const restored = Object.freeze({
    ...record,
    revision: record.revision + 1,
    draft: prior.draft,
    provenance: prior.provenance,
    task: prior.task,
    taskRequestedDish: prior.taskRequestedDish,
    imageRequested: prior.imageRequested,
    savedRecipe: null,
    saveStatus: 'unsaved' as const,
    saveMessage: null,
    saveError: null,
    conversionReview: null,
    prior: null,
    stagedImage: null,
    ...(prior.imported
      ? { imported: prior.imported }
      : record.imported
        ? { imported: record.imported }
        : {}),
  });
  return { record: restored, invalidatedPreviewToken };
}

export function workingRecipeToStoredCreationFields(record: ShisoWorkingRecipeRecord): {
  title: string;
  description: string;
  servings: string;
  ingredients: string;
  steps: string;
} {
  return draftEditorFields(record.draft);
}
