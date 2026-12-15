/**
 * ASA-04 — canonical SHISO image-task identity.
 *
 * The model interprets the owner's conversational intent. The application owns
 * the exact canonical recipe targets, current image state, Vault lifecycle and
 * provider assignment. This module holds the bounded, immutable task record
 * shared by the conversation surface and its verification tests.
 */

import type { RecipeImageHealth } from '../recipeImage';

export type ShisoImageStatus = 'missing' | 'broken' | 'valid' | 'external' | 'unknown';

export type ShisoImageOperation = 'generate' | 'replace' | 'localize';

export function shisoImageStatusOfHealth(health: RecipeImageHealth | null): ShisoImageStatus {
  if (!health) return 'unknown';
  switch (health.kind) {
    case 'missing':
      return 'missing';
    case 'broken_local':
    case 'invalid_remote':
      return 'broken';
    case 'valid_local':
      return 'valid';
    case 'remote_present':
      return 'external';
    case 'unverifiable_local':
    default:
      return 'unknown';
  }
}

export interface ShisoImageTaskTarget {
  /** Canonical Vault recipe id resolved by the application. */
  readonly recipeId: string;
  /** Authored title for presentation only; never an identity key. */
  readonly title: string;
  /** Canonical Vault-relative Markdown path. */
  readonly filePath: string;
  /** SHA-256 of the full canonical Markdown at resolution time. */
  readonly recipeRevision: string;
  /** Exact canonical recipe.image value at resolution time ('' when missing). */
  readonly imageRef: string;
  /** Deterministic image-health state at resolution time. */
  readonly imageStatus: ShisoImageStatus;
}

export interface ShisoImageProviderAssignment {
  readonly mode: 'server_default' | 'user_selected';
  readonly providerId?: string;
  readonly modelId?: string;
  readonly credentialSource?: string;
}

export interface ShisoImageTask {
  readonly taskId: string;
  readonly conversationKey: string;
  readonly vaultId: string;
  readonly vaultLifecycle: string;
  readonly operation: ShisoImageOperation;
  readonly targets: readonly ShisoImageTaskTarget[];
  readonly visualDirection?: string;
  readonly providerAssignment?: ShisoImageProviderAssignment;
  /** Stable logical identity of this exact authorized operation. */
  readonly fingerprint: string;
}

export interface ShisoImageTaskInput {
  readonly taskId: string;
  readonly conversationKey: string;
  readonly vaultId: string;
  readonly vaultLifecycle: string;
  readonly operation: ShisoImageOperation;
  readonly targets: readonly ShisoImageTaskTarget[];
  readonly visualDirection?: string;
  readonly providerAssignment?: ShisoImageProviderAssignment;
}

function canonicalTarget(target: ShisoImageTaskTarget): readonly unknown[] {
  return [
    target.recipeId,
    target.filePath,
    target.recipeRevision,
    target.imageRef,
    target.imageStatus,
  ];
}

export function imageTaskFingerprint(input: Omit<ShisoImageTaskInput, 'taskId' | 'fingerprint'>): string {
  return JSON.stringify({
    c: input.conversationKey,
    v: input.vaultId,
    l: input.vaultLifecycle,
    o: input.operation,
    d: input.visualDirection ?? '',
    p: input.providerAssignment === undefined
      ? []
      : [
          input.providerAssignment.mode,
          input.providerAssignment.providerId ?? '',
          input.providerAssignment.modelId ?? '',
          input.providerAssignment.credentialSource ?? '',
        ],
    t: input.targets.map(canonicalTarget),
  });
}

/**
 * Binds the server-resolved provider assignment to an existing task and
 * recomputes its canonical fingerprint (same task identity and targets).
 */
export function attachImageTaskProvider(
  task: ShisoImageTask,
  providerAssignment: ShisoImageProviderAssignment,
): ShisoImageTask {
  return createShisoImageTask({
    taskId: task.taskId,
    conversationKey: task.conversationKey,
    vaultId: task.vaultId,
    vaultLifecycle: task.vaultLifecycle,
    operation: task.operation,
    targets: task.targets,
    ...(task.visualDirection ? { visualDirection: task.visualDirection } : {}),
    providerAssignment,
  });
}

export function createShisoImageTask(input: ShisoImageTaskInput): ShisoImageTask {
  const boundedTargets = Object.freeze(input.targets.slice(0, 8).map((target) => Object.freeze({ ...target })));
  const direction = typeof input.visualDirection === 'string'
    ? input.visualDirection.trim().slice(0, 500)
    : '';
  const fingerprint = imageTaskFingerprint({
    conversationKey: input.conversationKey,
    vaultId: input.vaultId,
    vaultLifecycle: input.vaultLifecycle,
    operation: input.operation,
    targets: boundedTargets,
    ...(direction ? { visualDirection: direction } : {}),
    ...(input.providerAssignment !== undefined ? { providerAssignment: input.providerAssignment } : {}),
  });
  return Object.freeze({
    taskId: input.taskId,
    conversationKey: input.conversationKey,
    vaultId: input.vaultId,
    vaultLifecycle: input.vaultLifecycle,
    operation: input.operation,
    targets: boundedTargets,
    ...(direction ? { visualDirection: direction } : {}),
    ...(input.providerAssignment !== undefined
      ? { providerAssignment: Object.freeze({ ...input.providerAssignment }) }
      : {}),
    fingerprint,
  });
}

/** Which inventory states are eligible for each operation. */
export function imageStatusEligibleForOperation(
  operation: ShisoImageOperation,
  status: ShisoImageStatus,
): boolean {
  if (operation === 'localize') return status === 'external';
  if (operation === 'replace') return status === 'valid' || status === 'external' || status === 'broken';
  return status === 'missing' || status === 'broken';
}

export function contextualImageStatuses(operation: ShisoImageOperation): readonly ShisoImageStatus[] {
  if (operation === 'localize') return Object.freeze(['external'] as const);
  if (operation === 'replace') return Object.freeze(['valid', 'external', 'broken'] as const);
  return Object.freeze(['missing', 'broken'] as const);
}

export function describeImageTaskOperation(operation: ShisoImageOperation): string {
  if (operation === 'localize') return 'Localize external images';
  if (operation === 'replace') return 'Replace recipe images';
  return 'Generate recipe images';
}

/** Short, bounded user-facing target list (titles are untrusted display data). */
export function describeImageTaskTargets(task: ShisoImageTask, maxTitles = 8): string {
  const titles = task.targets.slice(0, maxTitles).map((target) => target.title);
  const extra = task.targets.length > titles.length ? `, +${task.targets.length - titles.length} more` : '';
  return `${titles.join(', ')}${extra}`;
}

export function taskTargetMatchesLive(
  target: ShisoImageTaskTarget,
  live: {
    readonly recipeId: string;
    readonly title: string;
    readonly filePath: string;
    readonly recipeRevision: string;
    readonly imageRef: string;
  },
): boolean {
  return target.recipeId === live.recipeId
    && target.filePath === live.filePath
    && target.recipeRevision === live.recipeRevision
    && target.imageRef === live.imageRef
    && target.title === live.title;
}
