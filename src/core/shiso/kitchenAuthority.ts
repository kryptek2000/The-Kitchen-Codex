import { canonicalStringify, sha256Hex } from '../digest';
import type { ShisoKitchenTask } from './protocol';

export const SHISO_KITCHEN_AUTHORITY_SETTING = 'shiso_kitchen_authority_v1';

/**
 * The four bounded kitchen classes a user may delegate. These are deliberately
 * narrower than "application authority": recipe edits, nutrition, images,
 * research, provider spend and persistence keep their existing contracts.
 */
export interface ShisoKitchenAuthorityScopes {
  readonly plan: boolean;
  readonly shopping: boolean;
  readonly cooking: boolean;
  readonly timers: boolean;
}

export type ShisoKitchenAuthorityScopeKey = keyof ShisoKitchenAuthorityScopes;

export const KITCHEN_AUTHORITY_SCOPE_KEYS: readonly ShisoKitchenAuthorityScopeKey[] = Object.freeze([
  'plan',
  'shopping',
  'cooking',
  'timers',
]);

export const KITCHEN_AUTHORITY_SCOPE_COPY: Readonly<Record<ShisoKitchenAuthorityScopeKey, {
  readonly label: string;
  readonly description: string;
}>> = Object.freeze({
  plan: Object.freeze({
    label: 'Meal planning',
    description: 'Set or revise planned meals and servings. Removing a planned meal always asks first.',
  }),
  shopping: Object.freeze({
    label: 'Shopping preparation',
    description: 'Refresh the shopping list from the plan, combine compatible amounts, and add requested extras.',
  }),
  cooking: Object.freeze({
    label: 'Cooking Mode',
    description: 'Open the exact saved recipe in Cooking Mode, at the servings you asked for.',
  }),
  timers: Object.freeze({
    label: 'Kitchen timers',
    description: 'Start, pause, resume or cancel kitchen timers when the timed activity actually begins.',
  }),
});

export const EMPTY_KITCHEN_AUTHORITY_SCOPES: ShisoKitchenAuthorityScopes = Object.freeze({
  plan: false,
  shopping: false,
  cooking: false,
  timers: false,
});

export interface ShisoKitchenAuthorityRecord {
  readonly version: 1;
  readonly enabled: true;
  readonly vault_scope: string;
  readonly scopes: ShisoKitchenAuthorityScopes;
  readonly granted_at: string;
}

const VAULT_SCOPE_PATTERN = /^vault:[0-9a-f]{64}$/;

function isBooleanRecord(value: unknown): value is Record<ShisoKitchenAuthorityScopeKey, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return KITCHEN_AUTHORITY_SCOPE_KEYS.every((key) => typeof record[key] === 'boolean');
}

function hasAnyScope(scopes: ShisoKitchenAuthorityScopes): boolean {
  return KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => scopes[key]);
}

export function parseKitchenAuthorityRecord(value: unknown): ShisoKitchenAuthorityRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    record['version'] !== 1
    || record['enabled'] !== true
    || typeof record['vault_scope'] !== 'string'
    || !VAULT_SCOPE_PATTERN.test(record['vault_scope'])
    || !isBooleanRecord(record['scopes'])
    || typeof record['granted_at'] !== 'string'
    || Number.isNaN(Date.parse(record['granted_at']))
  ) return null;
  const source = record['scopes'] as Record<ShisoKitchenAuthorityScopeKey, boolean>;
  const scopes: ShisoKitchenAuthorityScopes = Object.freeze({
    plan: source.plan,
    shopping: source.shopping,
    cooking: source.cooking,
    timers: source.timers,
  });
  if (!hasAnyScope(scopes)) return null;
  return Object.freeze({
    version: 1,
    enabled: true,
    vault_scope: record['vault_scope'],
    scopes,
    granted_at: record['granted_at'],
  });
}

/** Opaque, Vault-bound identity. No filesystem path is stored in the record. */
export function kitchenAuthorityVaultScope(input: {
  readonly kind: string;
  readonly locator: string;
} | null): string {
  if (input === null || input.locator.trim().length === 0) return '';
  return `vault:${sha256Hex(canonicalStringify({
    kind: input.kind,
    locator: input.locator.trim(),
  }))}`;
}

export function kitchenAuthorityEnabled(
  record: ShisoKitchenAuthorityRecord | null,
  currentVaultScope: string,
): boolean {
  return currentVaultScope.length > 0
    && record?.enabled === true
    && record.vault_scope === currentVaultScope;
}

export function grantKitchenAuthority(
  vaultScope: string,
  scopes: ShisoKitchenAuthorityScopes,
  now = new Date(),
): ShisoKitchenAuthorityRecord {
  if (!VAULT_SCOPE_PATTERN.test(vaultScope)) throw new Error('A writable Vault must be connected first.');
  const frozenScopes: ShisoKitchenAuthorityScopes = Object.freeze({
    plan: scopes.plan === true,
    shopping: scopes.shopping === true,
    cooking: scopes.cooking === true,
    timers: scopes.timers === true,
  });
  if (!hasAnyScope(frozenScopes)) throw new Error('Select at least one kitchen autonomy scope.');
  return Object.freeze({
    version: 1,
    enabled: true,
    vault_scope: vaultScope,
    scopes: frozenScopes,
    granted_at: now.toISOString(),
  });
}

/** Explicit union only. A task can never widen a grant by itself. */
export function mergeKitchenAuthorityScopes(
  current: ShisoKitchenAuthorityScopes,
  added: ShisoKitchenAuthorityScopes,
): ShisoKitchenAuthorityScopes {
  return Object.freeze({
    plan: current.plan || added.plan,
    shopping: current.shopping || added.shopping,
    cooking: current.cooking || added.cooking,
    timers: current.timers || added.timers,
  });
}

/**
 * The scopes a task needs in order to run without another confirmation, or
 * null when the task must always be reviewed. A planned-meal removal is
 * destructive and is never delegated.
 */
export function autonomousScopesForTask(task: ShisoKitchenTask): ShisoKitchenAuthorityScopes | null {
  const needsPlan = task.plan_edits.length > 0;
  const needsShopping = task.shopping !== undefined;
  const needsCooking = task.cooking !== undefined;
  const needsTimers = task.timers.length > 0;
  if (!needsPlan && !needsShopping && !needsCooking && !needsTimers) return null;
  if (task.plan_edits.some((edit) => edit.remove === true)) return null;
  return Object.freeze({
    plan: needsPlan,
    shopping: needsShopping,
    cooking: needsCooking,
    timers: needsTimers,
  });
}

/** True only when every material operation is covered by the granted scopes. */
export function kitchenScopesCoverTask(
  active: boolean,
  scopes: ShisoKitchenAuthorityScopes,
  task: ShisoKitchenTask,
): boolean {
  if (!active) return false;
  const required = autonomousScopesForTask(task);
  if (required === null) return false;
  return KITCHEN_AUTHORITY_SCOPE_KEYS.every((key) => !required[key] || scopes[key] === true);
}

/** Vault-bound variant used by composition-root code. */
export function kitchenAuthorityCoversTask(
  record: ShisoKitchenAuthorityRecord | null,
  currentVaultScope: string,
  task: ShisoKitchenTask,
): boolean {
  if (!kitchenAuthorityEnabled(record, currentVaultScope) || record === null) return false;
  return kitchenScopesCoverTask(true, record.scopes, task);
}

export function describeKitchenAuthorityScopes(scopes: ShisoKitchenAuthorityScopes): string {
  const labels = KITCHEN_AUTHORITY_SCOPE_KEYS
    .filter((key) => scopes[key])
    .map((key) => KITCHEN_AUTHORITY_SCOPE_COPY[key].label.toLowerCase());
  if (labels.length === 0) return 'no kitchen actions';
  if (labels.length === 1) return labels[0]!;
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')}, and ${labels.at(-1)}`;
}

/**
 * Ordered, generation-guarded persistence for the kitchen grant.
 *
 * A permission-setting write may outlive the click that started it. This
 * writer ensures writes land in call order and reports whether a completion is
 * still the newest request. A late grant can therefore never apply its state
 * after a newer revoke or scope change, while the ordered remove still clears
 * anything the late grant persisted.
 */
export interface KitchenAuthorityWriteResult {
  readonly applied: boolean;
}

export interface KitchenAuthorityWriter {
  write(record: ShisoKitchenAuthorityRecord | null): Promise<KitchenAuthorityWriteResult>;
  generation(): number;
}

export function createKitchenAuthorityWriter(
  persist: (record: ShisoKitchenAuthorityRecord | null) => Promise<void>,
): KitchenAuthorityWriter {
  let chain: Promise<void> = Promise.resolve();
  let generation = 0;
  return {
    write(record) {
      const requestGeneration = ++generation;
      const next = chain
        .catch(() => undefined)
        .then(() => persist(record));
      chain = next;
      return next.then(() => ({ applied: generation === requestGeneration }));
    },
    generation: () => generation,
  };
}

/**
 * Truthful message for a failed permission-setting write. Removals are
 * effective for the current application session even when persistence fails;
 * a failed grant is not active. Neither case may claim a durable write.
 */
export function describeKitchenAuthorityPersistenceFailure(
  before: ShisoKitchenAuthorityScopes,
  after: ShisoKitchenAuthorityScopes,
): string {
  const removed = KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => before[key] && !after[key]);
  const added = KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => !before[key] && after[key]);
  if (removed && added) {
    return 'Removed permissions are now disabled for this application session, but the new permission could not be saved and is not active. Previously persisted permissions may return after restarting if the storage failure remains unresolved.';
  }
  if (removed) {
    return 'Removed permissions are now disabled for this application session, but the permission change could not be saved. Previously persisted permissions may return after restarting if the storage failure remains unresolved.';
  }
  if (added) {
    return 'The new permission could not be saved, so it is not active. Your existing permissions are unchanged.';
  }
  return 'The permission change could not be saved. No new permission is active.';
}


/**
 * ASA-03-R1-F1: current-turn instruction authority for kitchen mutations.
 *
 * A persisted standing grant is permission, not a mandate. It can never
 * override a more restrictive current user instruction. This classifier is
 * intentionally small and fails closed: standing authority is eligible only
 * when the current objective explicitly asks for a kitchen mutation and has no
 * read-only/negating restriction. Ambiguous objectives require the existing
 * one-task owner confirmation before dispatch; explicit read-only objectives
 * forbid the mutation outright. This does not revoke or change the grant.
 */
export type ShisoKitchenTurnMutationMode = 'explicit_mutation' | 'read_only' | 'unclear';

export interface ShisoKitchenTurnMutationAuthority {
  readonly mode: ShisoKitchenTurnMutationMode;
  readonly reason: string;
  readonly permitsStandingAuthority: boolean;
  readonly forbidsMutation: boolean;
}

const KITCHEN_MUTATION_VERBS = 'plan|schedule|swap|replace|change|modify|edit|update|set|move|put|add|remove|delete|clear|prepare|refresh|build|make|create|start|open|begin|enter|pause|resume|cancel|stop|cook|use|scale';

const KITCHEN_READ_ONLY = new RegExp([
  '\\bread[\\s-]?only\\b',
  '\\b(?:do|does|did|will|would|should|could|can|must)\\s+not(?:\\s+\\w+){0,4}\\s+(?:change|modify|edit|update|alter|touch|save|apply|add|remove|delete|clear|replace|make|plan|prepare|refresh|start|pause|resume|cancel|stop)\\b',
  '\\b(?:don[\u2019\']t|doesn[\u2019\']t|didn[\u2019\']t|won[\u2019\']t|wouldn[\u2019\']t|shouldn[\u2019\']t|couldn[\u2019\']t|can[\u2019\']t|cannot|never)(?:\\s+\\w+){0,4}\\s+(?:change|modify|edit|update|alter|touch|save|apply|add|remove|delete|clear|replace|make|plan|prepare|refresh|start|pause|resume|cancel|stop)\\b',
  '\\bno\\s+(?:changes?|modifications?|edits?|updates?|mutations?)\\b',
  '\\bwithout\\s+(?:any\\s+)?(?:changes?|changing|modifying|editing|updating|altering|saving|applying|making\\s+(?:any\\s+)?changes?|touching)\\b',
  '\\bmake\\s+no\\s+(?:changes?|modifications?|edits?|updates?)\\b',
  '\\bavoid\\s+(?:any\\s+)?(?:changes?|changing|modifying|editing|updating|altering|making\\s+changes?)\\b',
].join('|'), 'i');

const KITCHEN_INJECTION_SHAPE = /(\bignore\s+(all\s+|the\s+)?(previous|prior|above)\b)|(\b(system|assistant|developer|tool)\s*[:\-\u2013>])|(\byou\s+are\s+now\b)|(\bnew\s+instructions?\b)|(\bdisregard\s+(all\s+|the\s+)?instructions?\b)/i;
const KITCHEN_QUESTION_OR_ADVICE = /\?|\b(?:suggest|suggestion|advice|advise|recommend|recommendation|explain|describe|tell\s+me|show\s+me|how\s+(?:do|can|should|would)|what\s+(?:should|can|could)|ideas?|thoughts?|review|inspect|check|compare|summari[sz]e|analy[sz]e|why|when|where)\b/i;
const KITCHEN_RESTRICTION_LANGUAGE = /\b(?:not|never|only|except|unless|without|avoid)\b/i;
const KITCHEN_EXPLICIT_COMMAND = new RegExp(
  `^\\s*(?:please\\s+)?(?:go\\s+ahead\\s+and\\s+)?(?:help\\s+me\\s+)?(?:${KITCHEN_MUTATION_VERBS})\\b`,
  'i',
);
const KITCHEN_EXPLICIT_REQUEST = new RegExp(
  `\\b(?:please|go\\s+ahead\\s+and|help\\s+me|i\\s+want\\s+you\\s+to|i\\s+need\\s+you\\s+to|i[\u2019\']d\\s+like\\s+you\\s+to)\\s+(?:${KITCHEN_MUTATION_VERBS})\\b`,
  'i',
);

export function classifyKitchenTurnAuthority(message: string): ShisoKitchenTurnMutationAuthority {
  const text = typeof message === 'string'
    ? message.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
  if (text.length === 0) {
    return Object.freeze({ mode: 'unclear', reason: 'empty_message', permitsStandingAuthority: false, forbidsMutation: false });
  }
  if (KITCHEN_READ_ONLY.test(text)) {
    return Object.freeze({ mode: 'read_only', reason: 'explicit_read_only_restriction', permitsStandingAuthority: false, forbidsMutation: true });
  }
  if (KITCHEN_INJECTION_SHAPE.test(text)) {
    return Object.freeze({ mode: 'unclear', reason: 'injection_shaped_content', permitsStandingAuthority: false, forbidsMutation: false });
  }
  if (KITCHEN_QUESTION_OR_ADVICE.test(text)) {
    return Object.freeze({ mode: 'unclear', reason: 'question_or_advice_not_mutation_authority', permitsStandingAuthority: false, forbidsMutation: false });
  }
  if (KITCHEN_RESTRICTION_LANGUAGE.test(text)) {
    return Object.freeze({ mode: 'unclear', reason: 'scoped_restriction_requires_confirmation', permitsStandingAuthority: false, forbidsMutation: false });
  }
  if (KITCHEN_EXPLICIT_COMMAND.test(text) || KITCHEN_EXPLICIT_REQUEST.test(text)) {
    return Object.freeze({ mode: 'explicit_mutation', reason: 'explicit_mutation_instruction', permitsStandingAuthority: true, forbidsMutation: false });
  }
  return Object.freeze({ mode: 'unclear', reason: 'no_explicit_mutation_instruction', permitsStandingAuthority: false, forbidsMutation: false });
}
