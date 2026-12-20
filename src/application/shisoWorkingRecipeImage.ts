/**
 * UI-04 — pre-save image generation for the working recipe (staged image).
 *
 * Reuses the existing server-owned image QUOTE / confirmation / transient
 * PREVIEW boundaries without a canonical recipe file:
 *   - the request is explicitly the no-Vault draft scope (no vaultSessionId and
 *     no recipePath are sent);
 *   - recipeId + a SHA-256 of the exact working draft revision bind the server
 *     authorization to this working recipe and revision;
 *   - provider selection is fingerprinted at quote time and rechecked before the
 *     sole chargeable call;
 *   - the active Vault session and lifecycle are rechecked before and after
 *     every async step, so a Vault switch fails closed with zero provider calls;
 *   - nothing is written to the Vault here; only a transient preview token and
 *     metadata are held in memory.
 */

import type { NetworkAdapter } from './adapters/NetworkAdapter';
import type { GeneratedRecipeDraft } from '../schema/generatedRecipe';
import {
  currentImageSelectionFingerprint,
  isImageRecoverySupported,
  mapRecipeImageRecoveryError,
  recipeImagePreviewPath,
  requestGeneratedRecipeImage,
  requestImageGenerationQuote,
  RecipeImageProviderClientError,
  type RecipeImageRecoveryConflict,
  type RecipeImageRecoverySupport,
  type RecipeImagePreviewTokenMetadata,
} from './recipeImageRecovery';
import { createCreateForMeSession } from './createForMeSession';
import {
  hashWorkingRecipeDraft,
  workingDraftFingerprint,
  type ShisoWorkingRecipeImageState,
} from './shisoWorkingRecipe';

export interface WorkingRecipeImageTarget {
  readonly recipeId: string;
  readonly revision: number;
  readonly draft: GeneratedRecipeDraft;
  readonly vaultSessionId: string;
  readonly vaultLifecycle: string;
}

export interface WorkingRecipeImageControllerDeps {
  readonly network?: NetworkAdapter;
  readonly getNetwork?: () => NetworkAdapter;
  readonly support?: RecipeImageRecoverySupport;
  readonly getSupport?: () => RecipeImageRecoverySupport | undefined;
  readonly imageUnavailableReason?: string;
  readonly getImageUnavailableReason?: () => string | undefined;
  /** Live authoritative target; returns null when the working recipe is gone. */
  readonly getTarget: () => WorkingRecipeImageTarget | null;
  /** State sink; null clears the staged image state. */
  readonly onState: (state: ShisoWorkingRecipeImageState | null) => void;
}

const MAX_TITLE = 200;
const MAX_INGREDIENT = 80;
const MAX_FIELD = 500;
const MAX_ID = 240;

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Bounded draft-scope request fields (intentionally NO vaultSessionId/path). */
export function buildWorkingDraftImageRequest(
  draft: GeneratedRecipeDraft,
  grounding: { readonly recipeId: string; readonly revisionHash: string; readonly visualDirection?: string },
): Record<string, unknown> {
  const ingredients = draft.ingredients
    .map((ingredient) => clean(ingredient.name, MAX_INGREDIENT))
    .filter(Boolean)
    .slice(0, 60);
  const title = clean(draft.title, MAX_TITLE);
  const cuisine = clean(draft.cuisine, 60);
  const course = clean(draft.course, 60);
  const description = clean(draft.description, MAX_FIELD);
  const visualDirection = clean(grounding.visualDirection, MAX_FIELD);
  const recipeId = clean(grounding.recipeId, MAX_ID);
  return {
    title,
    ...(ingredients.length ? { ingredients } : {}),
    ...(cuisine ? { cuisine } : {}),
    ...(course ? { course } : {}),
    ...(description ? { description } : {}),
    ...(visualDirection ? { visualDirection } : {}),
    ...(recipeId ? { recipeId } : {}),
    recipeContentHash: grounding.revisionHash,
  };
}

class WorkingImageTargetError extends Error {
  readonly conflict?: RecipeImageRecoveryConflict;
  constructor(message: string, conflict?: RecipeImageRecoveryConflict) {
    super(message);
    this.name = 'WorkingImageTargetError';
    this.conflict = conflict;
  }
}

function targetFingerprint(target: WorkingRecipeImageTarget): string {
  return workingDraftFingerprint(target.draft);
}

export class WorkingRecipeImageController {
  private readonly session = createCreateForMeSession();
  private state: ShisoWorkingRecipeImageState | null = null;
  private generationAbort: AbortController | null = null;
  private authorized: {
    readonly target: WorkingRecipeImageTarget;
    readonly fingerprint: string;
    readonly revisionHash: string;
    readonly selectionFingerprint: string;
    readonly providerId: string;
    readonly modelId: string;
  } | null = null;

  constructor(private readonly deps: WorkingRecipeImageControllerDeps) {}

  getState(): ShisoWorkingRecipeImageState | null {
    return this.state;
  }

  isBusy(): boolean {
    return this.session.isBusy();
  }

  private emit(state: ShisoWorkingRecipeImageState | null): void {
    this.state = state;
    this.deps.onState(state);
  }

  private baseState(
    target: WorkingRecipeImageTarget,
    revisionHash: string | undefined,
    patch: Partial<ShisoWorkingRecipeImageState> & Pick<ShisoWorkingRecipeImageState, 'phase'>,
  ): ShisoWorkingRecipeImageState {
    return {
      recipeId: target.recipeId,
      recipeRevision: target.revision,
      recipeFingerprint: targetFingerprint(target),
      ...(revisionHash !== undefined ? { revisionHash } : {}),
      ...patch,
    };
  }

  private selectionStillCurrent(previous: string, next: string): boolean {
    return previous === next;
  }

  private sameTarget(a: WorkingRecipeImageTarget, b: WorkingRecipeImageTarget | null): boolean {
    return b !== null
      && a.recipeId === b.recipeId
      && a.revision === b.revision
      && targetFingerprint(a) === targetFingerprint(b)
      && a.vaultSessionId === b.vaultSessionId
      && a.vaultLifecycle === b.vaultLifecycle;
  }

  private throwIfTargetStale(expected: WorkingRecipeImageTarget): void {
    const live = this.deps.getTarget();
    if (!this.sameTarget(expected, live)) {
      throw new WorkingImageTargetError(
        'The working recipe or active Vault changed. No image provider call was made; try the image again.',
        'RECIPE_CHANGED',
      );
    }
  }

  private get network(): NetworkAdapter {
    const live = this.deps.getNetwork ? this.deps.getNetwork() : this.deps.network;
    if (!live) throw new Error('The application network transport is unavailable.');
    return live;
  }

  private validateSupport(): string | null {
    const support = this.deps.getSupport ? this.deps.getSupport() : this.deps.support;
    if (!isImageRecoverySupported(support)) {
      return (this.deps.getImageUnavailableReason ? this.deps.getImageUnavailableReason() : this.deps.imageUnavailableReason)
        ?? 'Image generation is available with a writable connected Vault.';
    }
    return null;
  }

  /** Requests a fresh zero-inference quote and, if already confirmed/zero, generates. */
  async generate(): Promise<void> {
    if (this.session.isBusy()) return;
    const unavailable = this.validateSupport();
    const target = this.deps.getTarget();
    if (target === null) return;
    if (unavailable !== null) {
      const existing = this.state && this.state.recipeId === target.recipeId
        && this.state.recipeRevision === target.revision
        && this.state.recipeFingerprint === targetFingerprint(target)
        ? this.state
        : null;
      this.emit(this.baseState(target, existing?.revisionHash, {
        phase: existing?.preview ? 'preview' : 'idle',
        ...(existing?.preview ? { preview: existing.preview } : {}),
        message: `${unavailable} Nothing was generated.`,
        messageKind: 'error',
      }));
      return;
    }
    const epoch = this.session.current();
    this.session.setBusy(true);
    this.authorized = null;
    const fingerprint = targetFingerprint(target);
    this.emit(this.baseState(target, undefined, {
      phase: 'quoting',
      message: undefined,
      messageKind: undefined,
      conflict: undefined,
    }));
    try {
      const revisionHash = await hashWorkingRecipeDraft(target.draft);
      const selectionFingerprint = await currentImageSelectionFingerprint();
      if (!this.session.isCurrent(epoch)) return;
      this.throwIfTargetStale(target);
      const fields = buildWorkingDraftImageRequest(target.draft, {
        recipeId: target.recipeId,
        revisionHash,
      });
      const quote = await requestImageGenerationQuote(this.network, fields);
      if (!this.session.isCurrent(epoch)) return;
      if (!this.sameTarget(target, this.deps.getTarget())) {
        throw new WorkingImageTargetError(
          'The working recipe or active Vault changed while the image quote was being prepared. No provider call was made.',
          'RECIPE_CHANGED',
        );
      }
      const selectionNow = await currentImageSelectionFingerprint();
      if (!this.session.isCurrent(epoch)) return;
      if (!this.selectionStillCurrent(selectionFingerprint, selectionNow)) {
        throw new WorkingImageTargetError(
          'The image provider or model selection changed while the quote was being prepared. No provider call was made; quote again.',
        );
      }
      this.authorized = {
        target,
        fingerprint,
        revisionHash,
        selectionFingerprint,
        providerId: quote.provider.id,
        modelId: quote.model,
      };
      if (quote.requiresConfirmation) {
        this.session.setBusy(false);
        if (!this.session.isCurrent(epoch)) return;
        if (!this.sameTarget(target, this.deps.getTarget())) {
          this.authorized = null;
          this.emit(null);
          return;
        }
        if (
          !quote.confirmationToken
          || (quote.confirmationExpiresAt !== undefined && quote.confirmationExpiresAt <= Date.now())
        ) {
          this.authorized = null;
          this.emit(this.baseState(target, revisionHash, {
            phase: 'idle',
            quote: undefined,
            message: 'The image confirmation expired before it could be used. Nothing was generated. Try the image again for a fresh quote.',
            messageKind: 'error',
            conflict: 'PREVIEW_EXPIRED',
          }));
          return;
        }
        this.emit(this.baseState(target, revisionHash, {
          phase: 'confirming',
          quote,
          message: `${quote.costLabel}. Confirm to generate one image for this working recipe.`,
          messageKind: 'info',
          conflict: undefined,
        }));
        return;
      }
      await this.confirmInternal(epoch);
    } catch (error) {
      if (!this.session.isCurrent(epoch)) return;
      this.failWith(error, target);
    }
  }

  /** Explicit confirmation of the current paid/variable quote (one provider call). */
  async confirm(): Promise<void> {
    if (this.session.isBusy()) return;
    if (this.state?.phase !== 'confirming' || this.authorized === null) return;
    const epoch = this.session.current();
    this.session.setBusy(true);
    await this.confirmInternal(epoch);
  }

  /** Fresh quote after expiry/failure; never reuses a consumed/expired token. */
  async regenerate(): Promise<void> {
    await this.generate();
  }

  /** Alias for conversation "Try the image again." */
  async retry(): Promise<void> {
    await this.generate();
  }

  async cancel(): Promise<void> {
    const token = this.state?.preview?.token;
    this.generationAbort?.abort();
    this.generationAbort = null;
    this.session.advance();
    this.authorized = null;
    this.emit(null);
    if (token) await this.invalidateToken(token);
  }

  close(): void {
    const token = this.state?.preview?.token;
    this.generationAbort?.abort();
    this.generationAbort = null;
    this.session.advance();
    this.authorized = null;
    if (this.state !== null) this.emit(null);
    if (token) void this.invalidateToken(token);
  }

  private async confirmInternal(epoch: number = this.session.current()): Promise<void> {
    const authorization = this.authorized;
    this.authorized = null;
    const quote = this.state?.quote;
    const previousPreview = this.state?.preview;
    const target = authorization?.target ?? this.deps.getTarget();
    if (target === null) {
      this.session.setBusy(false);
      this.emit(null);
      return;
    }
    const revisionHash = authorization?.revisionHash ?? this.state?.revisionHash ?? '';
    const abort = new AbortController();
    this.generationAbort = abort;
    try {
      if (authorization === null) {
        throw new WorkingImageTargetError(
          'No authorized image request is ready. Nothing was generated.',
        );
      }
      if (quote?.requiresConfirmation === true) {
        if (!quote.confirmationToken) {
          throw new WorkingImageTargetError(
            'The image confirmation token is unavailable. No provider call was made; quote again.',
            'PREVIEW_EXPIRED',
          );
        }
        if (quote.confirmationExpiresAt !== undefined && quote.confirmationExpiresAt <= Date.now()) {
          throw new WorkingImageTargetError(
            'The image confirmation expired before generation. No provider call was made; request a fresh quote.',
            'PREVIEW_EXPIRED',
          );
        }
      }
      const selectionNow = await currentImageSelectionFingerprint();
      if (!this.selectionStillCurrent(authorization.selectionFingerprint, selectionNow)) {
        throw new WorkingImageTargetError(
          'The image provider or model selection changed after the quote. No provider call was made; quote again.',
        );
      }
      if (quote !== undefined && (
        quote.provider.id !== authorization.providerId
        || quote.model !== authorization.modelId
      )) {
        throw new WorkingImageTargetError(
          'The image provider or model assignment changed after the quote. No provider call was made; quote again.',
        );
      }
      this.throwIfTargetStale(authorization.target);
      const fields = buildWorkingDraftImageRequest(authorization.target.draft, {
        recipeId: authorization.target.recipeId,
        revisionHash: authorization.revisionHash,
      });
      this.emit(this.baseState(authorization.target, authorization.revisionHash, {
        phase: 'generating',
        quote,
        message: undefined,
        messageKind: undefined,
        conflict: undefined,
      }));
      const confirmationToken = quote?.requiresConfirmation === true ? quote.confirmationToken : undefined;
      const generated = await requestGeneratedRecipeImage(
        this.network,
        fields,
        confirmationToken,
        { signal: abort.signal },
      );
      if (this.generationAbort === abort) this.generationAbort = null;
      if (!this.session.isCurrent(epoch)) {
        void this.invalidateToken(generated.token);
        return;
      }
      // A response for an old revision/Vault must never attach to the new one.
      if (!this.sameTarget(authorization.target, this.deps.getTarget())) {
        this.session.setBusy(false);
        void this.invalidateToken(generated.token);
        this.emit(null);
        return;
      }
      if (
        generated.recipeContentHash
        && generated.recipeContentHash.toLowerCase() !== authorization.revisionHash.toLowerCase()
      ) {
        void this.invalidateToken(generated.token);
        throw new WorkingImageTargetError(
          'The generated image did not match the requested recipe revision. It was not attached; try the image again.',
          'RECIPE_CHANGED',
        );
      }
      if (previousPreview?.token && previousPreview.token !== generated.token) {
        void this.invalidateToken(previousPreview.token);
      }
      const preview: RecipeImagePreviewTokenMetadata = {
        ...generated,
        recipeContentHash: generated.recipeContentHash || authorization.revisionHash,
      };
      this.session.setBusy(false);
      this.emit(this.baseState(authorization.target, authorization.revisionHash, {
        phase: 'preview',
        quote: undefined,
        preview,
        message: 'AI-generated preview — nothing is saved until you save the recipe.',
        messageKind: 'info',
        conflict: undefined,
      }));
    } catch (error) {
      if (this.generationAbort === abort) this.generationAbort = null;
      if (!this.session.isCurrent(epoch)) return;
      this.failWith(error, target, previousPreview, revisionHash, authorization);
    }
  }

  private failWith(
    error: unknown,
    target: WorkingRecipeImageTarget,
    previousPreview?: RecipeImagePreviewTokenMetadata,
    revisionHash?: string,
    authorization?: { readonly revisionHash: string } | null,
  ): void {
    if (this.state === null && error instanceof WorkingImageTargetError) {
      // No state was ever shown and the session was closed.
      return;
    }
    this.session.setBusy(false);
    const live = this.deps.getTarget();
    if (!this.sameTarget(target, live)) {
      // The working recipe/Vault/revision changed: never paint a stale error or
      // preview into the new context.
      this.emit(null);
      return;
    }
    const mapped = error instanceof WorkingImageTargetError
      ? { message: error.message, ...(error.conflict ? { conflict: error.conflict } : {}) }
      : mapRecipeImageRecoveryError(error);
    if (error instanceof RecipeImageProviderClientError && error.code === 'IMAGE_CONFIRMATION_INVALID') {
      // Expired/consumed confirmation: always require a fresh quote.
      mapped.conflict = 'PREVIEW_EXPIRED';
    }
    const base = this.state && this.state.recipeId === target.recipeId
      && this.state.recipeRevision === target.revision
      && this.state.recipeFingerprint === targetFingerprint(target)
      ? this.state
      : null;
    const keepPreview = previousPreview ?? base?.preview;
    const boundHash = authorization?.revisionHash ?? revisionHash ?? base?.revisionHash;
    this.emit(this.baseState(target, boundHash, {
      phase: keepPreview ? 'preview' : 'idle',
      quote: undefined,
      ...(keepPreview ? { preview: keepPreview } : {}),
      message: mapped.conflict === 'PREVIEW_EXPIRED' && base?.phase === 'confirming'
        ? 'The image confirmation expired before it was used. Nothing was generated. Try the image again for a fresh quote.'
        : mapped.message,
      messageKind: 'error',
      ...(mapped.conflict ? { conflict: mapped.conflict } : {}),
    }));
  }

  private async invalidateToken(token: string): Promise<void> {
    try {
      await this.network.request({ method: 'DELETE', path: recipeImagePreviewPath(token) });
    } catch {
      // Best effort; the preview token still expires by TTL.
    }
  }
}
