/**
 * ASA-04 — application-owned image-task target resolution.
 *
 * SHISO supplies conversational intent and optionally canonical recipe ids it
 * obtained from Vault tools. This resolver binds every image task to exact live
 * Vault recipes, canonical Markdown paths, content revisions, current image
 * references, deterministic image states and a provider-assignment snapshot.
 * Missing/unknown targets never silently fall back to another recipe.
 */

import type { ObsidianRecipe } from '../types';
import { assessRecipeImageHealth } from '../core/recipeImage';
import type { AssetAdapter } from './adapters/AssetAdapter';
import { normalizeCanonicalPath } from '../core/recipeIdentity';
import {
  createShisoImageTask,
  imageStatusEligibleForOperation,
  shisoImageStatusOfHealth,
  type ShisoImageOperation,
  type ShisoImageProviderAssignment,
  type ShisoImageStatus,
  type ShisoImageTask,
  type ShisoImageTaskTarget,
} from '../core/shiso/imageTask';
import type { ImageInventorySurveyRecord } from '../core/shiso/imageInventorySurvey';

export interface ResolveShisoImageTaskInput {
  readonly taskId: string;
  readonly conversationKey: string;
  readonly vaultId: string;
  readonly vaultLifecycle: string;
  readonly operation: ShisoImageOperation;
  readonly recipeIds?: readonly string[];
  readonly survey?: ImageInventorySurveyRecord | null;
  readonly surveyInvalidation?: string | null;
  readonly fallbackRecipe?: ObsidianRecipe | null;
  readonly getRecipeById?: (recipeId: string) => ObsidianRecipe | null;
  readonly asset?: AssetAdapter;
  readonly computeContentHash: (recipe: ObsidianRecipe) => Promise<string>;
  readonly visualDirection?: string;
  readonly providerAssignment?: ShisoImageProviderAssignment;
  readonly maxTargets?: number;
}

export type ShisoImageTaskResolution =
  | { readonly ok: true; readonly task: ShisoImageTask }
  | {
      readonly ok: false;
      readonly reason: 'no_targets' | 'invalid_request' | 'stale_recipe' | 'operation_mismatch';
      readonly message: string;
    };

function boundedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeRecipeIds(raw: readonly string[] | undefined): string[] | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 8) return null;
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return null;
    const id = entry.trim().slice(0, 240);
    if (!id) return null;
    if (!out.includes(id)) out.push(id);
  }
  return out.length > 0 ? out : null;
}

function recipePathOf(recipe: ObsidianRecipe): string {
  return normalizeCanonicalPath(recipe.filePath || recipe.fileName || recipe.id);
}

function recipeIdOf(recipe: ObsidianRecipe): string {
  return boundedText(recipe.id, 240);
}

function mismatchMessage(operation: ShisoImageOperation, title: string, status: ShisoImageStatus): string {
  if (operation === 'localize') {
    return `"${title}" does not currently have an externally linked image to localize. Nothing was downloaded or changed.`;
  }
  if (operation === 'replace') {
    return status === 'missing'
      ? `"${title}" has no existing image to replace. Ask me to generate one instead; nothing was generated.`
      : `"${title}" is not in a state eligible for replacement (${status}). Nothing was generated.`;
  }
  if (status === 'valid' || status === 'external') {
    return `"${title}" already has an image. Ask me to replace it if you want a different picture; nothing was generated.`;
  }
  return `"${title}" has an unverified image state (${status}), so I did not treat it as a confirmed missing-image target. Nothing was generated.`;
}

export async function resolveShisoImageTask(
  input: ResolveShisoImageTaskInput,
): Promise<ShisoImageTaskResolution> {
  const maxTargets = Math.max(1, Math.min(8, input.maxTargets ?? 8));
  const explicitIds = normalizeRecipeIds(input.recipeIds);
  if (input.recipeIds !== undefined && explicitIds === null) {
    return { ok: false, reason: 'invalid_request', message: 'The image target list is invalid or exceeds the supported batch size. Nothing was generated or downloaded.' };
  }
  if (explicitIds !== undefined && explicitIds.length > maxTargets) {
    return { ok: false, reason: 'invalid_request', message: `Image tasks are limited to ${maxTargets} recipes at a time. Narrow the target set; nothing was generated or downloaded.` };
  }

  const selected: Array<{ recipe: ObsidianRecipe; expectedStatus?: ShisoImageStatus; recordedRef?: string; expectedTitle?: string }> = [];
  if (explicitIds !== undefined) {
    for (const id of explicitIds) {
      const recipe = input.getRecipeById?.(id)
        ?? (input.fallbackRecipe && recipeIdOf(input.fallbackRecipe) === id ? input.fallbackRecipe : null);
      if (recipe === null || recipe === undefined) {
        return {
          ok: false,
          reason: 'no_targets',
          message: 'I could not resolve one or more requested recipes in the active Vault. Nothing was generated or downloaded.',
        };
      }
      selected.push({ recipe });
    }
  } else if (input.survey !== undefined && input.survey !== null) {
    const survey = input.survey;
    if (survey.hasMore || !survey.coverageComplete || survey.entries.length < survey.totalMatches) {
      return {
        ok: false,
        reason: 'no_targets',
        message: 'The image inventory was incomplete, so I did not treat the shown entries as the complete target set. Finish the inventory or name the exact recipes; nothing was generated or downloaded.',
      };
    }
    const eligible = survey.entries.filter((entry) => imageStatusEligibleForOperation(input.operation, entry.status));
    if (eligible.length === 0) {
      const message = input.operation === 'localize'
        ? 'The image inventory identified no externally linked images to localize. Nothing was downloaded or changed.'
        : input.operation === 'replace'
          ? 'The image inventory identified no existing image targets to replace. Nothing was generated.'
          : 'The image inventory identified no missing or broken-image recipes to generate. Nothing was generated.';
      return { ok: false, reason: 'no_targets', message };
    }
    if (eligible.length > maxTargets) {
      return {
        ok: false,
        reason: 'invalid_request',
        message: `The contextual image target set contains ${eligible.length} recipes, more than the ${maxTargets}-recipe batch limit. Ask for a narrower set; nothing was generated or downloaded.`,
      };
    }
    for (const entry of eligible) {
      const recipe = input.getRecipeById?.(entry.recipeId) ?? null;
      if (recipe === null) {
        return {
          ok: false,
          reason: 'stale_recipe',
          message: 'The active Vault changed after that image inventory. Run the inventory again before using it; nothing was generated or downloaded.',
        };
      }
      selected.push({
        recipe,
        expectedStatus: entry.status,
        recordedRef: entry.imageRef,
        expectedTitle: entry.title,
      });
    }
  } else if (input.surveyInvalidation) {
    return {
      ok: false,
      reason: 'stale_recipe',
      message: `${input.surveyInvalidation} Nothing was generated or downloaded.`,
    };
  } else if (input.fallbackRecipe !== null && input.fallbackRecipe !== undefined) {
    selected.push({ recipe: input.fallbackRecipe });
  } else {
    return {
      ok: false,
      reason: 'no_targets',
      message: 'No authoritative recipe target is bound to this image request. Tell me which recipe you mean; nothing was generated or downloaded.',
    };
  }

  const targets: ShisoImageTaskTarget[] = [];
  for (const item of selected) {
    const recipe = item.recipe;
    const recipeId = recipeIdOf(recipe);
    const filePath = recipePathOf(recipe);
    if (!recipeId || !filePath) {
      return {
        ok: false,
        reason: 'invalid_request',
        message: 'A requested recipe does not have a canonical Vault identity. Nothing was generated or downloaded.',
      };
    }
    const rawImage = typeof recipe.image === 'string' ? recipe.image : '';
    if (item.recordedRef !== undefined && rawImage !== item.recordedRef) {
      return {
        ok: false,
        reason: 'stale_recipe',
        message: 'The image state changed after that image inventory. Run the inventory again before using it; nothing was generated or downloaded.',
      };
    }
    const health = await assessRecipeImageHealth({ image: recipe.image }, { asset: input.asset });
    const status = shisoImageStatusOfHealth(health);
    if (item.expectedStatus !== undefined && status !== item.expectedStatus) {
      return {
        ok: false,
        reason: 'stale_recipe',
        message: 'The image state changed after that image inventory. Run the inventory again before using it; nothing was generated or downloaded.',
      };
    }
    if (!imageStatusEligibleForOperation(input.operation, status)) {
      return { ok: false, reason: 'operation_mismatch', message: mismatchMessage(input.operation, recipe.title, status) };
    }
    let recipeRevision: string;
    try {
      recipeRevision = await input.computeContentHash(recipe);
    } catch {
      return {
        ok: false,
        reason: 'stale_recipe',
        message: 'The recipe revision could not be verified against the active Vault. Nothing was generated or downloaded.',
      };
    }
    if (!/^[0-9a-f]{64}$/i.test(recipeRevision)) {
      return {
        ok: false,
        reason: 'stale_recipe',
        message: 'The recipe revision could not be verified against the active Vault. Nothing was generated or downloaded.',
      };
    }
    targets.push(Object.freeze({
      recipeId,
      title: boundedText(item.expectedTitle ?? recipe.title, 200),
      filePath,
      recipeRevision: recipeRevision.toLowerCase(),
      imageRef: rawImage,
      imageStatus: status,
    }));
  }

  return {
    ok: true,
    task: createShisoImageTask({
      taskId: input.taskId,
      conversationKey: input.conversationKey,
      vaultId: input.vaultId,
      vaultLifecycle: input.vaultLifecycle,
      operation: input.operation,
      targets,
      ...(boundedText(input.visualDirection, 500) ? { visualDirection: boundedText(input.visualDirection, 500) } : {}),
      ...(input.providerAssignment ? { providerAssignment: input.providerAssignment } : {}),
    }),
  };
}
