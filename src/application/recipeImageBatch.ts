/**
 * ASA-04A — application-owned multi-recipe image batch controller.
 *
 * A multi-recipe batch is resolved and bound by the application (exact canonical
 * recipe ids, paths, revisions, image references and operation), then quoted
 * with ZERO provider calls. One consolidated approval shows the exact target
 * set, count, provider/model and cost truth before any chargeable generation.
 * Each recipe is generated at most once per approved batch; failures and an
 * interrupted batch are reported per recipe without silent retry.
 *
 * Nothing is saved automatically: every preview requires the explicit Save
 * control, which routes through the existing canonical save boundary.
 */

import type { ObsidianRecipe } from '../types';
import type { NetworkAdapter } from './adapters/NetworkAdapter';
import type { GeneratedImageSaveResult } from './recipeImageSave';
import { createCreateForMeSession } from './createForMeSession';
import type { ShisoImageTask } from '../core/shiso/imageTask';
import {
  buildRecipeImageGenerateRequest,
  currentImageSelectionFingerprint,
  isImageRecoverySupported,
  mapRecipeImageRecoveryError,
  recipeImagePreviewPath,
  requestGeneratedRecipeImage,
  requestImageGenerationQuote,
  type RecipeImageBatchItemState,
  type RecipeImageBatchState,
  type RecipeImageGenerationQuote,
  type RecipeImageRecoveryConflict,
  type RecipeImageRecoveryState,
  type RecipeImageRecoverySupport,
} from './recipeImageRecovery';
import { checkLiveVaultAuthority, verifyLiveImageTarget } from './recipeImageLiveTarget';
import { AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE } from './recipeImagePersistence';

export interface RecipeImageBatchControllerDeps {
  network: NetworkAdapter;
  support: RecipeImageRecoverySupport;
  onState: (state: RecipeImageRecoveryState) => void;
  onSaved?: (result: GeneratedImageSaveResult, recipe: ObsidianRecipe) => void;
}

function itemOf(
  state: RecipeImageBatchState,
  recipeId: string,
): RecipeImageBatchItemState | undefined {
  return state.items.find((item) => item.recipeId === recipeId);
}

export class RecipeImageBatchController {
  private readonly session = createCreateForMeSession();
  private state: RecipeImageRecoveryState = { phase: 'idle' };
  private task: ShisoImageTask | null = null;
  private recipesById = new Map<string, ObsidianRecipe>();
  private bindingHashByRecipeId = new Map<string, string>();
  private generationAbort: AbortController | null = null;
  private closed = false;
  private vaultId = '';
  private vaultLifecycle: string | undefined;
  private selectionFingerprint = '';

  constructor(private readonly deps: RecipeImageBatchControllerDeps) {}

  getState(): RecipeImageRecoveryState {
    return this.state;
  }

  getTask(): ShisoImageTask | null {
    return this.task;
  }

  isBusy(): boolean {
    return this.session.isBusy();
  }

  private emit(next: RecipeImageRecoveryState): void {
    this.state = next;
    this.deps.onState(next);
  }

  private updateBatch(
    patch: Partial<RecipeImageBatchState>,
    statePatch: Partial<RecipeImageRecoveryState> = {},
  ): void {
    const batch = this.state.batch;
    if (!batch) return;
    this.emit({
      ...this.state,
      ...statePatch,
      batch: { ...batch, ...patch },
    });
  }

  private updateItem(recipeId: string, patch: Partial<RecipeImageBatchItemState>): void {
    const batch = this.state.batch;
    if (!batch) return;
    const items = batch.items.map((item) =>
      item.recipeId === recipeId ? { ...item, ...patch } : item);
    this.updateBatch({ items });
  }

  private setBusy(busy: boolean): void {
    this.session.setBusy(busy);
  }

  private itemRecipe(item: RecipeImageBatchItemState): ObsidianRecipe | null {
    return this.recipesById.get(item.recipeId) ?? null;
  }

  private invalidateToken(token: string): void {
    void this.deps.network
      .request({ method: 'DELETE', path: recipeImagePreviewPath(token) })
      .catch(() => undefined);
  }

  private invalidateAllPreviews(): void {
    for (const item of this.state.batch?.items ?? []) {
      if (item.preview?.token) this.invalidateToken(item.preview.token);
    }
  }

  /**
   * Resolves quotes (zero provider inference calls) for the exact bound task.
   * A multi-recipe batch ALWAYS stops at one consolidated approval, even when
   * the provider reports zero price.
   */
  async start(task: ShisoImageTask, recipes: readonly ObsidianRecipe[]): Promise<void> {
    if (this.session.isBusy()) return;
    this.closed = false;
    const support = this.deps.support;
    if (!isImageRecoverySupported(support) || task.targets.length < 2) return;
    const operation: 'generate' | 'replace' = task.operation === 'replace' ? 'replace' : 'generate';
    if (support.supportsAuthoritativeImagePersistence === false) {
      this.emit({
        phase: 'idle',
        operation,
        message: `${support.imagePersistenceUnavailableReason ?? AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE} Nothing was generated.`,
        messageKind: 'error',
      });
      return;
    }
    const recipesById = new Map<string, ObsidianRecipe>();
    for (const target of task.targets) {
      const recipe = recipes.find((entry) => entry.id === target.recipeId);
      if (!recipe) return;
      recipesById.set(target.recipeId, recipe);
    }
    this.task = task;
    this.recipesById = recipesById;
    this.bindingHashByRecipeId.clear();
    this.vaultId = support.vaultSessionId;
    try {
      this.vaultLifecycle = typeof support.getVaultLifecycle === 'function'
        ? support.getVaultLifecycle()
        : undefined;
    } catch {
      this.setBusy(false);
      this.emit({
        phase: 'idle',
        operation,
        message: 'The active Vault lifecycle could not be verified. Nothing was generated.',
        messageKind: 'error',
      });
      return;
    }
    try {
      this.selectionFingerprint = await currentImageSelectionFingerprint();
    } catch {
      this.setBusy(false);
      this.emit({
        phase: 'idle',
        operation,
        message: 'The image provider selection could not be verified. Nothing was generated.',
        messageKind: 'error',
      });
      return;
    }
    const items: RecipeImageBatchItemState[] = task.targets.map((target) => ({
      recipeId: target.recipeId,
      title: target.title,
      filePath: target.filePath,
      phase: 'pending',
    }));
    this.setBusy(true);
    this.emit({
      phase: 'quoting',
      operation,
      message: `Preparing image quotes for ${task.targets.length} recipes…`,
      messageKind: 'info',
      batch: {
        operation,
        ...(task.visualDirection ? { visualDirection: task.visualDirection } : {}),
        targetCount: task.targets.length,
        items,
        requiresConsolidatedApproval: true,
      },
    });

    const quoteEntries: Array<{ targetId: string; quote: RecipeImageGenerationQuote | null; error?: unknown; message?: string }> = [];
    for (const target of task.targets) {
      const recipe = recipesById.get(target.recipeId)!;
      if (this.closed || this.generationAbort?.signal.aborted) break;
      this.updateItem(target.recipeId, { phase: 'quoting' });
      try {
        const verification = await verifyLiveImageTarget({
          support,
          referenceRecipe: recipe,
          expected: {
            recipeId: target.recipeId,
            filePath: target.filePath,
            recipeRevision: target.recipeRevision,
            imageRef: target.imageRef,
          },
          operation,
          expectedVaultId: this.vaultId,
          ...(this.vaultLifecycle !== undefined ? { expectedVaultLifecycle: this.vaultLifecycle } : {}),
        });
        if ('code' in verification) {
          quoteEntries.push({ targetId: target.recipeId, quote: null, message: verification.message });
          continue;
        }
        const liveRecipe = verification.recipe;
        const contentHash = verification.recipeRevision;
        this.recipesById.set(target.recipeId, liveRecipe);
        this.bindingHashByRecipeId.set(target.recipeId, contentHash);
        const fields = buildRecipeImageGenerateRequest(liveRecipe, {
          vaultSessionId: support.vaultSessionId,
          contentHash,
          ...(task.visualDirection ? { visualDirection: task.visualDirection } : {}),
        });
        const quote = await requestImageGenerationQuote(this.deps.network, {
          ...fields,
          recipeContentHash: contentHash,
          vaultSessionId: support.vaultSessionId,
        });
        quoteEntries.push({ targetId: target.recipeId, quote });
      } catch (error) {
        quoteEntries.push({ targetId: target.recipeId, quote: null, error });
      }
    }
    if (this.closed) {
      this.setBusy(false);
      return;
    }
    const failedQuote = quoteEntries.find((entry) => entry.quote === null);
    if (failedQuote !== undefined) {
      this.setBusy(false);
      const mapped = failedQuote.error !== undefined
        ? mapRecipeImageRecoveryError(failedQuote.error)
        : { message: failedQuote.message ?? 'Could not prepare image generation.' };
      const failedCount = quoteEntries.filter((entry) => entry.quote === null).length;
      const failedIds = new Set(quoteEntries.filter((entry) => entry.quote === null).map((entry) => entry.targetId));
      const batch = this.state.batch;
      if (!batch) return;
      this.emit({
        phase: 'idle',
        operation,
        message: failedCount === 1
          ? `Could not prepare image generation: ${mapped.message} Nothing was generated.`
          : `Could not prepare image generation for ${failedCount} of ${task.targets.length} recipes. Nothing was generated.`,
        messageKind: 'error',
        ...(mapped.conflict ? { conflict: mapped.conflict } : {}),
        batch: {
          ...batch,
          partial: true,
          summaryMessage: `0 of ${task.targets.length} generated; ${failedCount} quote failed.`,
          items: batch.items.map((item) => failedIds.has(item.recipeId)
            ? { ...item, phase: 'failed' as const, message: mapped.message, messageKind: 'error' as const, ...(mapped.conflict ? { conflict: mapped.conflict } : {}) }
            : { ...item, phase: 'skipped' as const, message: 'Not started because the batch quote failed.', messageKind: 'error' as const }),
        },
      });
      return;
    }

    const quotes = quoteEntries.map((entry) => entry.quote!) as RecipeImageGenerationQuote[];
    const representative = quotes[0];
    const requiresProviderConfirmation = quotes.some((quote) => quote.requiresConfirmation);
    const batchBefore = this.state.batch;
    if (!batchBefore) return;
    const itemsWithQuotes = batchBefore.items.map((item, index) => ({
      ...item,
      phase: 'queued' as const,
      quote: quotes[index],
    }));
    this.setBusy(false);
    const names = itemsWithQuotes.map((item) => item.title).join(', ');
    this.emit({
      phase: 'confirming',
      operation,
      message: `Review and approve ${task.targets.length} recipes: ${names}. ${representative.provider.name} · ${representative.model} · ${representative.costLabel}. One approval authorizes at most one provider call per recipe; nothing is saved until you approve each preview.`,
      messageKind: 'info',
      batch: {
        operation,
        ...(task.visualDirection ? { visualDirection: task.visualDirection } : {}),
        targetCount: task.targets.length,
        items: itemsWithQuotes,
        requiresConsolidatedApproval: true,
        approved: false,
        provider: { id: representative.provider.id, name: representative.provider.name },
        model: representative.model,
        costLabel: representative.costLabel,
        credentialSource: representative.credentialSource,
        requiresProviderConfirmation,
        summaryMessage: `${task.targets.length} recipes · ${representative.provider.name} · ${representative.model} · ${representative.costLabel}`,
      },
    });
  }

  /**
   * Executes the ONE consolidated approval. Each item gets at most one provider
   * call, using the single-use token issued for that exact item binding.
   */
  async confirm(): Promise<void> {
    if (this.session.isBusy()) return;
    const support = this.deps.support;
    const batch = this.state.batch;
    if (!isImageRecoverySupported(support) || !batch || !this.task) return;
    if (this.state.phase !== 'confirming' || batch.approved === true) return;
    this.setBusy(true);
    this.updateBatch({ approved: true }, {
      phase: 'generating',
      message: `Generating images for ${batch.targetCount} recipes…`,
      messageKind: 'info',
      conflict: undefined,
    });
    const epoch = this.session.begin();
    const abort = new AbortController();
    this.generationAbort = abort;
    let generatedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let interrupted = false;
    let preDispatchFailure: { message: string; conflict?: RecipeImageRecoveryConflict } | null = null;
    if (support.vaultSessionId !== this.vaultId) {
      preDispatchFailure = {
        message: 'The active Vault changed after the image quote. No provider call was made.',
        conflict: 'VAULT_CHANGED',
      };
    } else if (this.vaultLifecycle !== undefined && typeof support.getVaultLifecycle === 'function') {
      let liveLifecycle: string | undefined;
      try { liveLifecycle = support.getVaultLifecycle(); } catch { liveLifecycle = undefined; }
      if (liveLifecycle !== this.vaultLifecycle) {
        preDispatchFailure = {
          message: 'The active Vault changed after the image quote. No provider call was made.',
          conflict: 'VAULT_CHANGED',
        };
      }
    }
    if (preDispatchFailure === null) {
      try {
        const selectionNow = await currentImageSelectionFingerprint();
        if (selectionNow !== this.selectionFingerprint) {
          preDispatchFailure = {
            message: 'The image provider or model selection changed after the quote. No provider call was made; quote again.',
            conflict: 'RECIPE_CHANGED',
          };
        }
      } catch {
        preDispatchFailure = {
          message: 'The image provider selection could not be verified before generation. No provider call was made.',
          conflict: 'RECIPE_CHANGED',
        };
      }
    }
    for (const target of this.task.targets) {
      if (!this.session.isCurrent(epoch) || this.closed || abort.signal.aborted) {
        interrupted = true;
        break;
      }
      const currentItem = this.state.batch ? itemOf(this.state.batch, target.recipeId) : undefined;
      if (!currentItem || currentItem.phase !== 'queued' || currentItem.quote === undefined) continue;
      if (preDispatchFailure !== null) {
        failedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: preDispatchFailure.message,
          messageKind: 'error',
          ...(preDispatchFailure.conflict ? { conflict: preDispatchFailure.conflict } : {}),
        });
        continue;
      }
      const recipe = this.itemRecipe(currentItem);
      if (!recipe) {
        failedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: 'The recipe is no longer available. No provider call was made.',
          messageKind: 'error',
          conflict: 'RECIPE_CHANGED',
        });
        continue;
      }
      const quote = currentItem.quote;
      if (
        quote.provider.id !== batch.provider?.id ||
        quote.model !== batch.model ||
        (batch.credentialSource !== undefined && quote.credentialSource !== batch.credentialSource)
      ) {
        failedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: 'The image provider or model assignment changed after the quote. No provider call was made; quote again.',
          messageKind: 'error',
          conflict: 'RECIPE_CHANGED',
        });
        continue;
      }
      if (quote.requiresConfirmation === true) {
        if (!quote.confirmationToken) {
          failedCount += 1;
          this.updateItem(target.recipeId, {
            phase: 'failed',
            quote: undefined,
            message: 'The image confirmation token is unavailable. No provider call was made; quote again.',
            messageKind: 'error',
            conflict: 'PREVIEW_EXPIRED',
          });
          continue;
        }
        if (quote.confirmationExpiresAt !== undefined && quote.confirmationExpiresAt <= Date.now()) {
          failedCount += 1;
          this.updateItem(target.recipeId, {
            phase: 'failed',
            quote: undefined,
            message: 'The image confirmation expired before generation. No provider call was made; quote again.',
            messageKind: 'error',
            conflict: 'PREVIEW_EXPIRED',
          });
          continue;
        }
      }
      const expectedRevision = this.bindingHashByRecipeId.get(target.recipeId) ?? target.recipeRevision;
      const verification = await verifyLiveImageTarget({
        support,
        referenceRecipe: recipe,
        expected: {
          recipeId: target.recipeId,
          filePath: target.filePath,
          recipeRevision: expectedRevision,
          imageRef: target.imageRef,
        },
        operation: batch.operation,
        expectedVaultId: this.vaultId,
        ...(this.vaultLifecycle !== undefined ? { expectedVaultLifecycle: this.vaultLifecycle } : {}),
        signal: abort.signal,
      });
      if ('code' in verification) {
        if (verification.code === 'cancelled') {
          interrupted = true;
          break;
        }
        failedCount += 1;
        const conflict: RecipeImageRecoveryConflict | undefined =
          verification.code === 'vault_changed'
            ? 'VAULT_CHANGED'
            : verification.code === 'operation_ineligible' && batch.operation === 'generate'
              ? 'IMAGE_ALREADY_PRESENT'
              : 'RECIPE_CHANGED';
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: verification.message,
          messageKind: 'error',
          ...(conflict ? { conflict } : {}),
        });
        continue;
      }
      if (!this.session.isCurrent(epoch) || this.closed || abort.signal.aborted) {
        interrupted = true;
        break;
      }
      let selectionAfter: string;
      try {
        selectionAfter = await currentImageSelectionFingerprint();
      } catch {
        failedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: 'The image provider selection could not be verified before generation. No provider call was made.',
          messageKind: 'error',
          conflict: 'RECIPE_CHANGED',
        });
        continue;
      }
      if (selectionAfter !== this.selectionFingerprint) {
        failedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: 'The image provider or model assignment changed after the quote. No provider call was made; quote again.',
          messageKind: 'error',
          conflict: 'RECIPE_CHANGED',
        });
        continue;
      }
      const authorityAfter = checkLiveVaultAuthority({
        support,
        expectedVaultId: this.vaultId,
        ...(this.vaultLifecycle !== undefined ? { expectedVaultLifecycle: this.vaultLifecycle } : {}),
        signal: abort.signal,
      });
      if (authorityAfter) {
        if (authorityAfter.code === 'cancelled') {
          interrupted = true;
          break;
        }
        failedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: authorityAfter.message,
          messageKind: 'error',
          conflict: 'VAULT_CHANGED',
        });
        continue;
      }
      if (quote.requiresConfirmation === true) {
        if (!quote.confirmationToken) {
          failedCount += 1;
          this.updateItem(target.recipeId, {
            phase: 'failed',
            quote: undefined,
            message: 'The image confirmation token is unavailable. No provider call was made; quote again.',
            messageKind: 'error',
            conflict: 'PREVIEW_EXPIRED',
          });
          continue;
        }
        if (quote.confirmationExpiresAt !== undefined && quote.confirmationExpiresAt <= Date.now()) {
          failedCount += 1;
          this.updateItem(target.recipeId, {
            phase: 'failed',
            quote: undefined,
            message: 'The image confirmation expired before generation. No provider call was made; quote again.',
            messageKind: 'error',
            conflict: 'PREVIEW_EXPIRED',
          });
          continue;
        }
      }
      const liveRecipe = verification.recipe;
      const contentHash = verification.recipeRevision;
      this.updateItem(target.recipeId, { phase: 'generating', message: undefined, conflict: undefined });
      const confirmationToken = quote.requiresConfirmation
        ? quote.confirmationToken
        : undefined;
      try {
        const fields = buildRecipeImageGenerateRequest(liveRecipe, {
          vaultSessionId: support.vaultSessionId,
          contentHash,
          ...(batch.visualDirection ? { visualDirection: batch.visualDirection } : {}),
        });
        const generated = await requestGeneratedRecipeImage(
          this.deps.network,
          fields,
          confirmationToken,
          { signal: abort.signal },
        );
        if (!this.session.isCurrent(epoch) || this.closed) {
          interrupted = true;
          break;
        }
        generatedCount += 1;
        this.updateItem(target.recipeId, {
          phase: 'preview',
          preview: generated,
          message: 'AI-generated preview — nothing is saved yet.',
          messageKind: 'info',
          conflict: undefined,
        });
      } catch (error) {
        if (!this.session.isCurrent(epoch) || this.closed) {
          interrupted = true;
          break;
        }
        failedCount += 1;
        const mapped = mapRecipeImageRecoveryError(error);
        this.updateItem(target.recipeId, {
          phase: 'failed',
          quote: undefined,
          message: mapped.message,
          messageKind: 'error',
          ...(mapped.conflict ? { conflict: mapped.conflict } : {}),
        });
      }
    }
    if (this.generationAbort === abort) this.generationAbort = null;
    if (!this.session.isCurrent(epoch) || this.closed) {
      this.setBusy(false);
      return;
    }
    if (interrupted) {
      const latest = this.state.batch;
      if (latest) {
        const remaining = latest.items.filter((item) => item.phase === 'queued' || item.phase === 'generating');
        skippedCount += remaining.length;
        this.updateBatch({
          partial: generatedCount !== latest.targetCount,
          interrupted: true,
          items: latest.items.map((item) =>
            item.phase === 'queued' || item.phase === 'generating'
              ? { ...item, phase: 'skipped' as const, message: 'Interrupted before generation. Nothing was saved.', messageKind: 'info' as const }
              : item),
        });
      }
    }
    this.setBusy(false);
    const total = this.task.targets.length;
    const remainingCount = Math.max(0, total - generatedCount - failedCount);
    const effectiveSkipped = Math.max(skippedCount, remainingCount);
    const partial = generatedCount !== total;
    const summary = interrupted
      ? `Image batch interrupted: ${generatedCount} of ${total} previews generated${failedCount > 0 ? `, ${failedCount} failed` : ''}${effectiveSkipped > 0 ? `, ${effectiveSkipped} not attempted` : ''}. Nothing was saved automatically.`
      : failedCount === 0
        ? `Generated previews for ${generatedCount} of ${total} recipes. Nothing is saved until you approve each image.`
        : `Generated previews for ${generatedCount} of ${total} recipes; ${failedCount} failed. Nothing was saved automatically.`;
    const latestBatch = this.state.batch;
    this.emit({
      ...this.state,
      phase: generatedCount > 0 ? 'preview' : 'idle',
      message: summary,
      messageKind: failedCount > 0 || interrupted ? 'error' : 'info',
      batch: latestBatch
        ? {
          ...latestBatch,
          partial,
          interrupted: interrupted || latestBatch.interrupted === true,
          approved: true,
          summaryMessage: summary,
        }
        : undefined,
    });
  }

  /** Explicit Save for one preview item (collision-safe, readback verified). */
  async saveItem(recipeId: string): Promise<void> {
    if (this.session.isBusy()) return;
    const batch = this.state.batch;
    const item = batch ? itemOf(batch, recipeId) : undefined;
    if (!batch || !item || item.phase !== 'preview' || !item.preview) return;
    const support = this.deps.support;
    if (!isImageRecoverySupported(support)) return;
    if (support.supportsAuthoritativeImagePersistence === false) {
      this.updateItem(recipeId, {
        phase: 'preview',
        message: `${support.imagePersistenceUnavailableReason ?? AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE} Nothing was saved.`,
        messageKind: 'error',
      });
      return;
    }
    this.setBusy(true);
    const epoch = this.session.begin();
    const recipe = this.itemRecipe(item);
    if (!recipe) {
      this.setBusy(false);
      this.updateItem(recipeId, {
        phase: 'failed',
        message: 'The recipe is no longer available. Nothing was saved.',
        messageKind: 'error',
      });
      return;
    }
    this.updateItem(recipeId, { phase: 'saving', message: undefined, conflict: undefined });
    try {
      const preview = item.preview;
      const result = await support.saveImage({
        recipePath: recipe.filePath || recipe.fileName || '',
        recipeTitle: recipe.title,
        token: preview.token,
        activeVaultSessionId: support.vaultSessionId,
        preview: {
          contentType: preview.contentType,
          provider: preview.provider,
          model: preview.model,
          recipeContentHash: preview.recipeContentHash,
          vaultSessionId: preview.vaultSessionId,
        },
        ...(batch.operation === 'replace' ? { replaceExisting: true } : {}),
      });
      if (!this.session.isCurrent(epoch) || this.closed) {
        this.setBusy(false);
        return;
      }
      const registrationWarning = result.registration === 'failed' || result.registration === 'skipped-inactive';
      this.updateItem(recipeId, {
        phase: 'saved',
        preview: undefined,
        savedImagePath: result.imagePath,
        message: registrationWarning
          ? `Image saved to ${result.imagePath}, but the active Vault view could not be refreshed automatically. Refresh the Vault to view it.`
          : `Image saved to ${result.imagePath}.`,
        messageKind: registrationWarning ? 'info' : 'success',
        conflict: undefined,
      });
      this.deps.onSaved?.(result, recipe);
    } catch (error) {
      if (!this.session.isCurrent(epoch) || this.closed) {
        this.setBusy(false);
        return;
      }
      const mapped = mapRecipeImageRecoveryError(error);
      if (mapped.conflict === 'PREVIEW_EXPIRED') {
        this.updateItem(recipeId, {
          phase: 'failed',
          preview: undefined,
          message: mapped.message,
          messageKind: 'error',
          conflict: mapped.conflict,
        });
      } else {
        this.updateItem(recipeId, {
          phase: 'preview',
          message: mapped.message,
          messageKind: 'error',
          ...(mapped.conflict ? { conflict: mapped.conflict } : {}),
        });
      }
    }
    this.setBusy(false);
    this.refreshSavedSummary();
  }

  /** Explicit Save for every still-unsaved preview in the batch. */
  async saveAll(): Promise<void> {
    if (this.session.isBusy()) return;
    const batch = this.state.batch;
    if (!batch || !batch.items.some((item) => item.phase === 'preview' && item.preview)) return;
    const support = this.deps.support;
    if (!isImageRecoverySupported(support)) return;
    if (support.supportsAuthoritativeImagePersistence === false) {
      this.emit({
        ...this.state,
        message: `${support.imagePersistenceUnavailableReason ?? AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE} Nothing was saved.`,
        messageKind: 'error',
      });
      return;
    }
    this.setBusy(true);
    const epoch = this.session.begin();
    for (const target of this.task?.targets ?? []) {
      if (!this.session.isCurrent(epoch) || this.closed) break;
      const current = this.state.batch ? itemOf(this.state.batch, target.recipeId) : undefined;
      if (!current || current.phase !== 'preview' || !current.preview) continue;
      const recipe = this.itemRecipe(current);
      if (!recipe) continue;
      this.updateItem(target.recipeId, { phase: 'saving', message: undefined, conflict: undefined });
      try {
        const preview = current.preview;
        const result = await support.saveImage({
          recipePath: recipe.filePath || recipe.fileName || '',
          recipeTitle: recipe.title,
          token: preview.token,
          activeVaultSessionId: support.vaultSessionId,
          preview: {
            contentType: preview.contentType,
            provider: preview.provider,
            model: preview.model,
            recipeContentHash: preview.recipeContentHash,
            vaultSessionId: preview.vaultSessionId,
          },
          ...(batch.operation === 'replace' ? { replaceExisting: true } : {}),
        });
        if (!this.session.isCurrent(epoch) || this.closed) break;
        const registrationWarning = result.registration === 'failed' || result.registration === 'skipped-inactive';
        this.updateItem(target.recipeId, {
          phase: 'saved',
          preview: undefined,
          savedImagePath: result.imagePath,
          message: registrationWarning
            ? `Image saved to ${result.imagePath}, but the active Vault view could not be refreshed automatically. Refresh the Vault to view it.`
            : `Image saved to ${result.imagePath}.`,
          messageKind: registrationWarning ? 'info' : 'success',
          conflict: undefined,
        });
        this.deps.onSaved?.(result, recipe);
      } catch (error) {
        if (!this.session.isCurrent(epoch) || this.closed) break;
        const mapped = mapRecipeImageRecoveryError(error);
        if (mapped.conflict === 'PREVIEW_EXPIRED') {
          this.updateItem(target.recipeId, {
            phase: 'failed',
            preview: undefined,
            message: mapped.message,
            messageKind: 'error',
            conflict: mapped.conflict,
          });
        } else {
          this.updateItem(target.recipeId, {
            phase: 'preview',
            message: mapped.message,
            messageKind: 'error',
            ...(mapped.conflict ? { conflict: mapped.conflict } : {}),
          });
        }
      }
    }
    if (!this.session.isCurrent(epoch) || this.closed) {
      this.setBusy(false);
      return;
    }
    this.setBusy(false);
    this.refreshSavedSummary();
  }

  private refreshSavedSummary(): void {
    const batch = this.state.batch;
    if (!batch) return;
    const savedCount = batch.items.filter((item) => item.phase === 'saved').length;
    const previewCount = batch.items.filter((item) => item.phase === 'preview').length;
    const failedCount = batch.items.filter((item) => item.phase === 'failed').length;
    if (previewCount === 0 && savedCount > 0) {
      const summary = failedCount > 0
        ? `${savedCount} of ${batch.targetCount} images saved; ${failedCount} failed.`
        : `${savedCount} of ${batch.targetCount} images saved to the Vault.`;
      this.emit({
        ...this.state,
        phase: 'saved',
        message: summary,
        messageKind: failedCount > 0 ? 'error' : 'success',
        batch: { ...batch, partial: failedCount > 0, summaryMessage: summary },
      });
      return;
    }
    const summary = `${savedCount} saved, ${previewCount} preview${previewCount === 1 ? '' : 's'} awaiting approval${failedCount > 0 ? `, ${failedCount} failed` : ''}.`;
    this.updateBatch({ partial: failedCount > 0, summaryMessage: summary });
  }

  async regenerate(): Promise<void> {
    if (this.session.isBusy() || !this.task) return;
    const task = this.task;
    const recipes = task.targets.map((target) => this.recipesById.get(target.recipeId)).filter((entry): entry is ObsidianRecipe => entry !== undefined);
    if (recipes.length !== task.targets.length) return;
    this.setBusy(true);
    const tokens = (this.state.batch?.items ?? []).map((item) => item.preview?.token).filter((token): token is string => Boolean(token));
    this.setBusy(false);
    for (const token of tokens) this.invalidateToken(token);
    await this.start(task, recipes);
  }

  async cancel(): Promise<void> {
    this.generationAbort?.abort();
    this.generationAbort = null;
    this.closed = true;
    this.session.advance();
    this.invalidateAllPreviews();
    this.task = null;
    this.recipesById.clear();
    this.emit({ phase: 'idle' });
  }

  close(): void {
    this.generationAbort?.abort();
    this.generationAbort = null;
    this.closed = true;
    this.session.advance();
    this.invalidateAllPreviews();
    this.task = null;
    this.recipesById.clear();
    this.emit({ phase: 'idle' });
  }
}
