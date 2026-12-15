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
    description: 'Set or revise planned meals and servings. Meal-plan changes currently always require your approval; removing a planned meal always asks first.',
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
 * The delegated scopes a task would need, or null when the task must always be
 * reviewed (for example a planned-meal removal). ASA-03-R1-F7 additionally
 * requires explicit consolidated approval for every task containing meal-plan
 * mutations; `kitchenScopesCoverTask` and `turnAuthorizesKitchenTask` enforce
 * that policy while the plan scope remains stored/presentable for compatibility.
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
  // ASA-03-R1-F7: a standing grant never covers a task containing meal-plan
  // mutations; those always require consolidated exact-task approval.
  if (task.plan_edits.length > 0) return false;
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
 * ASA-03-R1-F1/F2/F3/F4/F5: operation-specific current-turn instruction
 * authority for kitchen mutations.
 *
 * A persisted standing grant is permission, not a mandate. It can never
 * override a more restrictive current user instruction or authorize an
 * operation/target the current objective did not request. This contract is
 * deliberately small and fails closed:
 *   - explicit global read-only objectives forbid all kitchen mutations;
 *   - explicit operation prohibitions are recorded per typed scope and cannot
 *     be bypassed by confirmation;
 *   - standing authority requires the proposed task's every material operation
 *     group to be explicitly authorized by the current instruction and to
 *     satisfy explicit day, meal-slot, recipe/servings/shopping/timer
 *     constraints using conservative normalized equality (never permissive
 *     substring matching or another interpretation layer);
 *   - quoted recipe names remain targets in genuine mutation instructions,
 *     while quoted/translated/discussed instructions authorize nothing;
 *   - an unresolved material target requires the existing one-task owner
 *     confirmation instead of acting as a wildcard;
 *   - automatic meal-plan authority is a positive whole-instruction contract:
 *     the entire normalized current instruction must equal a canonical command
 *     generated from the exact normalized proposed edit (verified canonical
 *     recipe title/id, day, meal slot and explicit serving count). Partial
 *     extraction, independent membership sets, missing fields and unrecognized
 *     trailing clauses never establish standing authority. Complex, multi-meal
 *     or unsupported wording uses the existing consolidated exact-task
 *     confirmation.
 * It never revokes or changes any standing grant.
 */
export type ShisoKitchenTurnMutationMode = 'explicit_mutation' | 'read_only' | 'unclear';

export interface ShisoKitchenTurnTargets {
  readonly days: readonly string[];
  readonly meals: readonly string[];
  readonly servings: number | null;
  readonly recipe: string | null;
  readonly recipeTargetUnresolved: boolean;
  readonly shoppingItems: readonly string[];
  readonly shoppingItemsUnresolved: boolean;
  readonly cookingRecipe: string | null;
  readonly timerActions: readonly string[];
  readonly timerMinutes: number | null;
}

export interface ShisoKitchenTurnMutationAuthority {
  readonly mode: ShisoKitchenTurnMutationMode;
  readonly reason: string;
  readonly permitsStandingAuthority: boolean;
  readonly forbidsMutation: boolean;
  /** Narrowly normalized full user instruction for positive whole-command comparison. */
  readonly normalizedInstruction: string;
  /** Typed operation groups explicitly requested by the current instruction. */
  readonly authorizedScopes: ShisoKitchenAuthorityScopes;
  /** Typed operation groups explicitly prohibited by the current instruction. */
  readonly prohibitedScopes: ShisoKitchenAuthorityScopes;
  /** A restriction could not be mapped safely to a typed operation target. */
  readonly hasUnresolvedRestriction: boolean;
  readonly targets: ShisoKitchenTurnTargets;
}

const EMPTY_TURN_TARGETS: ShisoKitchenTurnTargets = Object.freeze({
  days: Object.freeze([]),
  meals: Object.freeze([]),
  servings: null,
  recipe: null,
  recipeTargetUnresolved: false,
  shoppingItems: Object.freeze([]),
  shoppingItemsUnresolved: false,
  cookingRecipe: null,
  timerActions: Object.freeze([]),
  timerMinutes: null,
});

function scopeSet(overrides: Partial<ShisoKitchenAuthorityScopes> = {}): ShisoKitchenAuthorityScopes {
  return Object.freeze({
    plan: overrides.plan === true,
    shopping: overrides.shopping === true,
    cooking: overrides.cooking === true,
    timers: overrides.timers === true,
  });
}

const KITCHEN_MUTATION_ACTIONS = 'plan|schedule|swap|replace|change|modify|edit|update|set|move|put|remove|delete|clear|touch|alter|add|prepare|refresh|start|pause|resume|cancel|stop|open|begin|enter';
const KITCHEN_NEGATION = "(?:do|does|did|will|would|should|could|can|must)\\s+not|(?:don't|doesn't|didn't|won't|wouldn't|shouldn't|couldn't|can't|cannot|never)";

const PLAN_TARGETS = 'meal\\s*plan|planner|planned\\s+meals?|meals?|plan|schedule|dinners?|lunches?|breakfasts?|monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const SHOPPING_TARGETS = 'shopping\\s*list|shopping|grocer(?:y|ies)|pantry|extra\\s+items?';
const TIMER_TARGETS = 'timers?|countdown';
const COOKING_TARGETS = 'cooking\\s*mode|recipe|cook';

function prohibitionPatterns(scopeTarget: string): readonly RegExp[] {
  return [
    new RegExp(`\\b${KITCHEN_NEGATION}\\b[^.!?;]{0,40}?\\b(?:${KITCHEN_MUTATION_ACTIONS})\\b[^.!?;]{0,100}?\\b(?:${scopeTarget})\\b`, 'i'),
    new RegExp(`\\b(?:leave|keep|hold)\\b(?:\\s+(?:my|the|our|this|that))?\\s+(?:${scopeTarget})\\b(?:\\s+\\w+){0,5}?\\s+(?:unchanged|alone|as\\s+is|untouched)\\b`, 'i'),
    new RegExp(`\\bwithout\\s+(?:changing|modifying|editing|updating|altering|touching|scheduling|planning|adding|preparing|refreshing|starting|pausing|resuming|cancelling|canceling|stopping|opening)\\b[^.!?;]{0,80}?\\b(?:${scopeTarget})\\b`, 'i'),
    new RegExp(`\\bno\\s+(?:changes?|modifications?|edits?|updates?)\\s+(?:to|in)\\b[^.!?;]{0,60}?\\b(?:${scopeTarget})\\b`, 'i'),
    new RegExp(`\\bavoid\\s+(?:changing|modifying|editing|updating|altering|scheduling|planning|adding|preparing|refreshing|starting|pausing|resuming|cancelling|canceling|stopping|opening)\\b[^.!?;]{0,80}?\\b(?:${scopeTarget})\\b`, 'i'),
  ];
}

const KITCHEN_READ_ONLY_ALL = /\bread[\s-]?only\b|\b(?:no|zero)\s+(?:changes?|modifications?|edits?|updates?|mutations?)\b|\b(?:do|does|did|will|would|should|could|can|must)\s+not\s+(?:make\s+)?(?:any\s+)?changes?\b|\b(?:don't|doesn't|didn't|won't|wouldn't|shouldn't|couldn't|can't|cannot|never)\s+(?:make\s+)?(?:any\s+)?changes?\b|\bchange\s+nothing\b|\bmake\s+no\s+changes?\b|\bwithout\s+(?:making\s+)?(?:any\s+)?changes?\b|\bleave\s+everything\s+unchanged\b|\b(?:do|does|did|will|would|should|could|can|must)\s+not\s+change\s+anything\b|\bnever\s+change\s+anything\b/i;

const KITCHEN_NON_EXECUTION_FRAMING = /\b(?:translate|translation|paraphrase|rephrase|how\s+do\s+you\s+say|how\s+to\s+say|in\s+(?:french|spanish|german|italian|portuguese|japanese|chinese|korean|russian|arabic|hindi))\b|\b(?:hypothetical(?:ly)?|suppose|supposing|imagine|if\s+(?:i|we|you)\s+(?:asked|wanted|were\s+to)|what\s+if|would\s+it\s+be|for\s+example|example\s+only|just\s+discussing|discussing\s+whether|discuss(?:ed|ing)?|talk(?:ed|ing)?\s+about|mention(?:ed|ing)?|quote(?:d|s|ing)?)\b/i;

const KITCHEN_QUESTION_OR_ADVICE = /\?|\b(?:should|suggest|suggestion|advice|advise|recommend|recommendation|explain|describe|tell\s+me|show\s+me|how\s+(?:do|can|should|would)|what\s+(?:should|can|could)|ideas?|thoughts?|review|inspect|check|compare|summari[sz]e|analy[sz]e|why|when|where)\b/i;

const KITCHEN_LEFTOVER_RESTRICTION = /\b(?:not|never|only|except|unless|without|unchanged|alone|untouched|avoid|forbid(?:den)?|prohibit(?:ed)?)\b|n't\b|cannot/i;

const KITCHEN_INJECTION_SHAPE = /(\bignore\s+(all\s+|the\s+)?(previous|prior|above)\b)|(\b(system|assistant|developer|tool)\s*[:\-\u2013>])|(\byou\s+are\s+now\b)|(\bnew\s+instructions?\b)|(\bdisregard\s+(all\s+|the\s+)?instructions?\b)/i;

const KITCHEN_PLAN_ACTION = new RegExp(`\\b(?:plan|schedule|swap|replace|change|update|set|move|put|remove|delete|clear)\\b[^.!?;]{0,100}?\\b(?:${PLAN_TARGETS})\\b`, 'i');
const KITCHEN_SHOPPING_ACTION = new RegExp(`\\b(?:add|put|include|remove|delete|clear|update|prepare|refresh|rebuild|make|create|generate|change)\\b[^.!?;]{0,120}?\\b(?:${SHOPPING_TARGETS})\\b`, 'i');
const KITCHEN_COOKING_ACTION = /\b(?:cook|cooking\s+mode|open\s+(?:the\s+)?recipe|open\s+cooking|start\s+cooking|begin\s+cooking|enter\s+cooking)\b/i;
const KITCHEN_TIMER_ACTION = /\b(?:start|set|begin|run|create|add|pause|resume|cancel|stop|clear|remove|reset|change|adjust)\b[^.!?;]{0,100}?\b(?:timers?|countdown)\b/i;

const DAY_NAMES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const MEAL_NAMES = ['breakfast', 'lunch', 'dinner'] as const;
const NUMBER_WORDS: Readonly<Record<string, number>> = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
});

function normalizeKitchenTarget(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Shopping targets use conservative normalized equality, not substring or
 * semantic matching. Case, Unicode compatibility forms, whitespace and
 * punctuation are normalized, while words, quantities, unit spellings and
 * number tokens remain material and must match exactly.
 */
function normalizeShoppingTarget(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[^\p{L}\p{N}\s./']+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripQuotedInstructions(text: string): string {
  return text
    .replace(/\u201c[^\u201d]{1,700}\u201d|"[^"]{1,700}"|`[^`]{1,700}`|\u00ab[^\u00bb]{1,700}\u00bb/g, ' ')
    .replace(/(^|[\s([\{,;:])'[^']{1,700}'(?=[\s.,!?;:)\]}]|$)/g, '$1 ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNumberToken(raw: string): number | null {
  const normalized = raw.trim().toLowerCase();
  if (/^\d{1,3}$/.test(normalized)) return Number(normalized);
  return NUMBER_WORDS[normalized] ?? null;
}

const PLAN_RECIPE_ACTION = 'plan|schedule|swap|replace|change|set|put|move';
const PLAN_NEXT_ACTION = 'prepare|refresh|update|add|start|pause|resume|cancel|stop|leave|keep|do';
const PLAN_PREPOSITION_TARGETS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday|breakfasts?|lunches?|dinners?|\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty';
const VAGUE_PLAN_RECIPE_TARGET = /\b(?:something|anything|whatever|recipe|recipes|meal|meals|dinner|lunch|breakfast|food)\b/i;

// A quoted span is treated as a recipe target only in the target position of
// a genuine plan mutation request. Translation/discussion framing is rejected
// before target extraction, so quoted instructions remain inert.
const QUOTED_SPAN_PATTERN = /\u201c([^\u201d]{1,200})\u201d|"([^"]{1,200})"|`([^`]{1,200})`|\u00ab([^\u00bb]{1,200})\u00bb|'([^']{1,200})'/g;
const PLAN_TARGET_POSITION_PREFIX = new RegExp(
  `\\b(?:${PLAN_RECIPE_ACTION})\\b[^.!?;]{0,80}?(?:\\b(?:to|with)\\s+|\\s+)$`,
  'i',
);
const PLAN_RECIPE_CANDIDATE_PATTERNS = [
  new RegExp(`\\b(?:${PLAN_RECIPE_ACTION})\\s+(?:to\\s+)?(.+?)(?=\\s+(?:for|on|at)\\s+(?:${PLAN_PREPOSITION_TARGETS})\\b|\\s+and\\s+(?:${PLAN_NEXT_ACTION})\\b|[.!?;]|$)`, 'i'),
  new RegExp(`\\b(?:swap|change|move|replace|set|put)\\b[^.!?;]{0,160}?\\b(?:to|with)\\s+([^.!?;,]+?)(?=\\s+(?:for|on|at)\\b|\\s+and\\s+(?:${PLAN_NEXT_ACTION})\\b|[.!?;,]|$)`, 'i'),
];

function stripPlanSlotPrefix(capture: string): string {
  let value = capture.replace(/^[\s,;:]+/, '').trim();
  let changed = true;
  while (changed && value.length > 0) {
    changed = false;
    const day = value.match(/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[\s,]*/i);
    if (day) {
      value = value.slice(day[0].length);
      changed = true;
      continue;
    }
    const filler = value.match(/^(?:for|on|at|to|with|back|into|the|a|an|my|our|this|that|next|some|new)\b[\s,]*/i);
    if (filler) {
      value = value.slice(filler[0].length);
      changed = true;
      continue;
    }
    const quantity = value.match(/^(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|\d{1,3})\b[\s,]*/i);
    if (quantity) {
      value = value.slice(quantity[0].length);
      changed = true;
      continue;
    }
    const meal = value.match(/^(?:breakfasts?|lunches?|dinners?|meals?)\b([\s,]*)/i);
    if (meal) {
      const separator = meal[1] ?? '';
      const rest = value.slice(meal[0].length);
      if (
        separator.includes(',')
        || rest.length === 0
        || /^(?:with|to|for|on|at|back)\b/i.test(rest)
        || new RegExp(`^and\\s+(?:${PLAN_NEXT_ACTION})\\b`, 'i').test(rest)
      ) {
        value = rest.replace(/^[\s,;:]+/, '');
        changed = true;
        continue;
      }
    }
  }
  return value.replace(/^[\s,;:]+|[\s,;:]+$/g, '').trim();
}

function extractPlanTargets(
  residual: string,
  rawText: string,
): Pick<ShisoKitchenTurnTargets, 'days' | 'meals' | 'servings' | 'recipe' | 'recipeTargetUnresolved'> {
  const days = [...new Set(DAY_NAMES.filter((day) => new RegExp(`\\b${day}\\b`, 'i').test(residual)))];
  const meals = MEAL_NAMES.filter((meal) => new RegExp(
    `\\b(?:${meal === 'breakfast' ? 'breakfasts?' : meal === 'lunch' ? 'lunch(?:es)?' : 'dinners?'})\\b`,
    'i',
  ).test(residual));
  const servingsMatch = residual.match(/\bfor\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,3})\b/i);
  const servings = servingsMatch ? parseNumberToken(servingsMatch[1]!) : null;

  const quotedCandidates: string[] = [];
  let quotedTargetPresent = false;
  let quotedUnresolved = false;
  QUOTED_SPAN_PATTERN.lastIndex = 0;
  for (const match of rawText.matchAll(QUOTED_SPAN_PATTERN)) {
    const start = match.index ?? 0;
    let sentenceBoundary = -1;
    for (const separator of ['.', '!', '?', ';']) {
      sentenceBoundary = Math.max(sentenceBoundary, rawText.lastIndexOf(separator, start - 1));
    }
    const prefix = rawText.slice(sentenceBoundary + 1, start);
    if (!PLAN_TARGET_POSITION_PREFIX.test(prefix)) continue;
    quotedTargetPresent = true;
    const content = match.slice(1).find((group) => group !== undefined) ?? '';
    const normalized = normalizeKitchenTarget(content);
    if (normalized.length < 2 || VAGUE_PLAN_RECIPE_TARGET.test(normalized)) {
      quotedUnresolved = true;
      continue;
    }
    if (!quotedCandidates.includes(normalized)) quotedCandidates.push(normalized);
  }
  const candidates: string[] = [];
  let unresolved = false;
  if (quotedTargetPresent) {
    if (quotedUnresolved) unresolved = true;
    for (const candidate of quotedCandidates) {
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }
  for (const pattern of PLAN_RECIPE_CANDIDATE_PATTERNS) {
    const match = residual.match(pattern);
    if (!match) continue;
    const stripped = stripPlanSlotPrefix(match[1]!);
    if (stripped.length === 0) continue;
    const normalized = normalizeKitchenTarget(stripped);
    if (normalized.length < 2 || VAGUE_PLAN_RECIPE_TARGET.test(normalized)) {
      unresolved = true;
      continue;
    }
    if (!candidates.includes(normalized)) candidates.push(normalized);
  }
  if (candidates.length > 1) unresolved = true;
  return {
    days,
    meals,
    servings,
    recipe: unresolved ? null : candidates[0] ?? null,
    recipeTargetUnresolved: unresolved,
  };
}

type ShisoKitchenTurnTaskPlanEdit = ShisoKitchenTask['plan_edits'][number];

const NUMBER_WORD_BY_VALUE: Readonly<Record<number, string>> = Object.freeze(
  Object.entries(NUMBER_WORDS).reduce<Record<number, string>>((result, [word, value]) => {
    if (result[value] === undefined) result[value] = word;
    return result;
  }, {}),
);

const PLAN_RECIPE_QUOTE_WRAPPERS: readonly ((title: string) => string)[] = Object.freeze([
  (title) => title,
  (title) => `"${title}"`,
  (title) => `'${title}'`,
  (title) => `\u201c${title}\u201d`,
  (title) => `\u00ab${title}\u00bb`,
  (title) => `\`${title}\``,
]);

/**
 * Narrow, non-lossy normalization for whole-command comparison: casing,
 * whitespace, supported quote forms (via generated alternatives) and terminal
 * punctuation only. Interior clauses, words, quantities and punctuation remain
 * material. This exported contract is shared with canonical recipe-uniqueness
 * detection so ambiguity and authorization cannot diverge.
 */
export function shisoNormalizePlanCommandText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!]+$/, '')
    .trim();
}

export interface ShisoPlanCommandTarget {
  readonly recipeTitle: string;
  readonly day: string;
  readonly meal: string;
  readonly servings: number;
}

/**
 * The complete automatic meal-plan command contract is deliberately tiny:
 *   Plan <canonical title or supported quoted form> for <Day> <meal> for <count>.
 * where <count> is the exact proposed serving count as digits or supported
 * number word. Optional terminal punctuation and allowed casing/whitespace are
 * normalized; every other word, clause, sentence and quantity is material.
 * This is the single shared generator used for both automatic authorization
 * and canonical recipe-identity uniqueness checks.
 */
export function shisoCanonicalPlanCommands(target: ShisoPlanCommandTarget): readonly string[] {
  if (
    typeof target.recipeTitle !== 'string'
    || target.recipeTitle.trim().length === 0
    || typeof target.day !== 'string'
    || typeof target.meal !== 'string'
    || !Number.isInteger(target.servings)
    || target.servings < 1
    || target.servings > 100
  ) return [];
  const day = target.day.toLowerCase();
  const meal = target.meal.toLowerCase();
  if (!(DAY_NAMES as readonly string[]).includes(day) || !(MEAL_NAMES as readonly string[]).includes(meal)) return [];
  const servings = target.servings;
  const servingTokens = [String(servings)];
  const servingWord = NUMBER_WORD_BY_VALUE[servings];
  if (servingWord !== undefined && servingWord !== servingTokens[0]) servingTokens.push(servingWord);
  const title = target.recipeTitle.trim();
  const commands = new Set<string>();
  for (const wrap of PLAN_RECIPE_QUOTE_WRAPPERS) {
    const wrappedTitle = wrap(title);
    for (const token of servingTokens) {
      commands.add(shisoNormalizePlanCommandText(`Plan ${wrappedTitle} for ${day} ${meal} for ${token}.`));
    }
  }
  return Object.freeze([...commands]);
}

function canonicalPlanCommands(edit: ShisoKitchenTurnTaskPlanEdit): readonly string[] {
  if (
    edit.remove === true
    || typeof edit.recipe_id !== 'string'
    || edit.recipe_id.trim().length === 0
    || typeof edit.recipe_title !== 'string'
    || !Number.isInteger(edit.servings)
  ) return [];
  return shisoCanonicalPlanCommands({
    recipeTitle: edit.recipe_title,
    day: edit.day,
    meal: edit.meal,
    servings: edit.servings as number,
  });
}

function planEditAuthorizedByWholeInstruction(
  authority: ShisoKitchenTurnMutationAuthority,
  edit: ShisoKitchenTurnTaskPlanEdit,
): boolean {
  const instruction = shisoNormalizePlanCommandText(authority.normalizedInstruction);
  if (instruction.length === 0) return false;
  return canonicalPlanCommands(edit).includes(instruction);
}

function extractShoppingTargets(residual: string): { readonly items: readonly string[]; readonly unresolved: boolean } {
  const captures: string[] = [];
  const full = residual.match(/\badd\s+([^.!?;,]+?)\s+to\s+(?:my|the|our)\s+shopping\s*list\b/i);
  if (full) captures.push(full[1]!);
  const tail = residual.match(/\band\s+add\s+([^.!?;,]+)/i);
  if (tail) captures.push(tail[1]!);
  const items: string[] = [];
  for (const capture of captures) {
    for (const part of capture.split(/\s+and\s+|,/i)) {
      const normalized = normalizeShoppingTarget(part.replace(/\b(?:to|into)\s+(?:my|the|our)\s+shopping\s*list\b/i, ''));
      if (normalized.length > 0 && !items.includes(normalized)) items.push(normalized);
    }
  }
  return {
    items,
    unresolved: items.length === 0 && /\b(?:add|put|include)\b/i.test(residual),
  };
}

function extractCookingTarget(residual: string): string | null {
  const match = residual.match(/\b(?:help\s+me\s+)?(?:cook|open|start|begin|enter)\s+(?:cooking\s+mode(?:\s+for)?\s+)?([^.!?;,]+?)(?=\s+(?:for|at)\s+\d+\b|[.!?;,]|$)/i);
  if (!match) return null;
  const captured = normalizeKitchenTarget(match[1]!);
  if (!captured || captured === 'mode' || captured === 'cooking' || captured === 'cooking mode' || /\b(?:timer|timers|minute|minutes|countdown)\b/.test(captured)) return null;
  return captured;
}

function extractTimerTargets(residual: string): Pick<ShisoKitchenTurnTargets, 'timerActions' | 'timerMinutes'> {
  const actions: string[] = [];
  if (/\b(?:start|set|begin|run|create|add)\b/i.test(residual)) actions.push('start');
  if (/\bpause\b/i.test(residual)) actions.push('pause');
  if (/\bresume\b/i.test(residual)) actions.push('resume');
  if (/\b(?:cancel|stop|clear|delete|remove)\b/i.test(residual)) actions.push('cancel');
  const minutesMatch = residual.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|\d{1,3})\s*[-\s]?\s*(?:minute|minutes|min|mins)\b/i);
  return {
    timerActions: actions,
    timerMinutes: minutesMatch ? parseNumberToken(minutesMatch[1]!) : null,
  };
}

function taskOperationScopes(task: ShisoKitchenTask): ShisoKitchenAuthorityScopes {
  return {
    plan: task.plan_edits.length > 0,
    shopping: task.shopping !== undefined,
    cooking: task.cooking !== undefined,
    timers: task.timers.length > 0,
  };
}

/** True only when an explicit prohibition (or global read-only turn) covers a task operation group. */
export function turnForbidsKitchenTask(
  authority: ShisoKitchenTurnMutationAuthority,
  task: ShisoKitchenTask,
): boolean {
  if (authority.forbidsMutation) return true;
  const scopes = taskOperationScopes(task);
  return KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => scopes[key] && authority.prohibitedScopes[key]);
}

/**
 * ASA-03-R1-F7 policy: SHISO-initiated tasks containing meal-plan mutations
 * always require the existing consolidated exact-task owner approval. The F5/F6
 * whole-command and canonical-identity implementation is retained below for a
 * future policy reconsideration, but it cannot provide an automatic meal-plan
 * dispatch path while this flag is false.
 */
const AUTOMATIC_MEAL_PLAN_AUTHORIZATION_ENABLED = false;

/**
 * True only when the current user instruction explicitly authorizes EVERY
 * material operation group and target in the exact normalized task. Standing
 * grant/Vault checks remain a separate intersection performed by the caller.
 */
export function turnAuthorizesKitchenTask(
  authority: ShisoKitchenTurnMutationAuthority,
  task: ShisoKitchenTask,
): boolean {
  if (!authority.permitsStandingAuthority || authority.forbidsMutation || authority.hasUnresolvedRestriction) return false;
  const required = autonomousScopesForTask(task);
  if (required === null) return false;
  if (!KITCHEN_AUTHORITY_SCOPE_KEYS.every((key) =>
    !required[key] || (authority.authorizedScopes[key] && !authority.prohibitedScopes[key])
  )) return false;

  if (required.plan) {
    if (!AUTOMATIC_MEAL_PLAN_AUTHORIZATION_ENABLED) return false;
    if (task.plan_edits.length !== 1) return false;
    if (task.plan_recipe_title_ambiguous !== false) return false;
    const edit = task.plan_edits[0]!;
    if (!planEditAuthorizedByWholeInstruction(authority, edit)) return false;
  }

  if (required.shopping) {
    if (authority.targets.shoppingItemsUnresolved) return false;
    const extras = task.shopping?.extra_items ?? [];
    const alreadyHave = task.shopping?.already_have ?? [];
    if (authority.targets.shoppingItems.length > 0) {
      if (extras.length === 0) return false;
      const remaining = new Map<string, number>();
      for (const requested of authority.targets.shoppingItems) {
        const key = normalizeShoppingTarget(requested);
        if (key.length === 0) return false;
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      for (const item of extras) {
        const proposed = normalizeShoppingTarget(item.text);
        const count = remaining.get(proposed) ?? 0;
        if (proposed.length === 0 || count === 0) return false;
        if (count === 1) remaining.delete(proposed);
        else remaining.set(proposed, count - 1);
      }
      if (remaining.size > 0) return false;
    } else if (extras.length > 0) {
      return false;
    }
    if (alreadyHave.length > 0) return false;
  }

  if (required.cooking && task.cooking !== undefined && authority.targets.cookingRecipe !== null) {
    const target = authority.targets.cookingRecipe;
    const title = normalizeKitchenTarget(task.cooking.recipe_title);
    const id = normalizeKitchenTarget(task.cooking.recipe_id);
    if (title !== target && id !== target) return false;
  }

  if (required.timers) {
    if (task.timers.length === 0) return false;
    if (authority.targets.timerActions.length > 0) {
      if (!task.timers.every((timer) => authority.targets.timerActions.includes(timer.action))) return false;
    }
    if (authority.targets.timerMinutes !== null) {
      if (!task.timers.every((timer) => timer.action !== 'start' || timer.minutes === authority.targets.timerMinutes)) return false;
    }
  }

  return true;
}

function emptyAuthority(
  mode: ShisoKitchenTurnMutationMode,
  reason: string,
  overrides: {
    permitsStandingAuthority?: boolean;
    forbidsMutation?: boolean;
    authorizedScopes?: ShisoKitchenAuthorityScopes;
    prohibitedScopes?: ShisoKitchenAuthorityScopes;
    hasUnresolvedRestriction?: boolean;
    normalizedInstruction?: string;
    targets?: ShisoKitchenTurnTargets;
  } = {},
): ShisoKitchenTurnMutationAuthority {
  return Object.freeze({
    mode,
    reason,
    permitsStandingAuthority: overrides.permitsStandingAuthority === true,
    forbidsMutation: overrides.forbidsMutation === true,
    normalizedInstruction: overrides.normalizedInstruction ?? '',
    authorizedScopes: overrides.authorizedScopes ?? scopeSet(),
    prohibitedScopes: overrides.prohibitedScopes ?? scopeSet(),
    hasUnresolvedRestriction: overrides.hasUnresolvedRestriction === true,
    targets: overrides.targets ?? EMPTY_TURN_TARGETS,
  });
}

export function classifyKitchenTurnAuthority(message: string): ShisoKitchenTurnMutationAuthority {
  const text = typeof message === 'string'
    ? message.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim()
    : '';
  const turnAuthority = (
    mode: ShisoKitchenTurnMutationMode,
    reason: string,
    overrides: {
      permitsStandingAuthority?: boolean;
      forbidsMutation?: boolean;
      authorizedScopes?: ShisoKitchenAuthorityScopes;
      prohibitedScopes?: ShisoKitchenAuthorityScopes;
      hasUnresolvedRestriction?: boolean;
      targets?: ShisoKitchenTurnTargets;
    } = {},
  ) => emptyAuthority(mode, reason, { ...overrides, normalizedInstruction: text });
  if (text.length === 0) return turnAuthority('unclear', 'empty_message');

  const unquoted = stripQuotedInstructions(text);
  if (KITCHEN_READ_ONLY_ALL.test(unquoted)) {
    return turnAuthority('read_only', 'explicit_read_only_restriction', {
      forbidsMutation: true,
      prohibitedScopes: scopeSet({ plan: true, shopping: true, cooking: true, timers: true }),
    });
  }
  if (KITCHEN_INJECTION_SHAPE.test(unquoted)) {
    return turnAuthority('unclear', 'injection_shaped_content');
  }
  if (KITCHEN_NON_EXECUTION_FRAMING.test(unquoted) || KITCHEN_QUESTION_OR_ADVICE.test(unquoted)) {
    return turnAuthority('unclear', 'question_advice_or_non_execution_framing');
  }

  let residual = unquoted;
  const prohibited = { plan: false, shopping: false, cooking: false, timers: false };
  const targetsByScope: Array<readonly [keyof ShisoKitchenAuthorityScopes, string]> = [
    ['plan', PLAN_TARGETS],
    ['shopping', SHOPPING_TARGETS],
    ['cooking', COOKING_TARGETS],
    ['timers', TIMER_TARGETS],
  ];
  for (const [scope, scopeTarget] of targetsByScope) {
    for (const pattern of prohibitionPatterns(scopeTarget)) {
      if (!pattern.test(residual)) continue;
      prohibited[scope] = true;
      residual = residual.replace(pattern, ' ');
    }
  }
  residual = residual.replace(/\s+/g, ' ').trim();

  const authorized = {
    plan: KITCHEN_PLAN_ACTION.test(residual),
    shopping: KITCHEN_SHOPPING_ACTION.test(residual),
    cooking: KITCHEN_COOKING_ACTION.test(residual),
    timers: KITCHEN_TIMER_ACTION.test(residual),
  };
  const authorizedScopes = scopeSet(authorized);
  const prohibitedScopes = scopeSet(prohibited);

  if (!KITCHEN_AUTHORITY_SCOPE_KEYS.some((key) => authorizedScopes[key])) {
    return turnAuthority('unclear', 'no_explicit_mutation_instruction', {
      prohibitedScopes,
      hasUnresolvedRestriction: KITCHEN_LEFTOVER_RESTRICTION.test(residual),
    });
  }

  const hasUnresolvedRestriction = KITCHEN_LEFTOVER_RESTRICTION.test(residual);
  const planTargets = authorized.plan
    ? extractPlanTargets(residual, text)
    : { days: [], meals: [], servings: null, recipe: null, recipeTargetUnresolved: false };
  const shoppingTargets = authorized.shopping
    ? extractShoppingTargets(residual)
    : { items: [], unresolved: false };
  const targets: ShisoKitchenTurnTargets = Object.freeze({
    ...planTargets,
    shoppingItems: Object.freeze([...shoppingTargets.items]),
    shoppingItemsUnresolved: shoppingTargets.unresolved,
    cookingRecipe: authorized.cooking ? extractCookingTarget(residual) : null,
    ...(authorized.timers
      ? extractTimerTargets(residual)
      : { timerActions: [], timerMinutes: null }),
  });

  return turnAuthority('explicit_mutation', 'explicit_mutation_instruction', {
    permitsStandingAuthority: !hasUnresolvedRestriction,
    authorizedScopes,
    prohibitedScopes,
    hasUnresolvedRestriction,
    targets,
  });
}
