/**
 * The Kitchen Codex — SHISO pending culinary-judgment evidence binding.
 *
 * PURE, offline, deterministic. A model judgment is valid ONLY for the
 * evidence it actually evaluated. This module captures the request-time
 * evidence context under application control (never from model output) and
 * compares it with the owner's live evidence after the async judgment returns
 * and before any decision is accepted.
 */

import { canonicalStringify, sha256Hex } from '../digest';

export const COOKING_EVIDENCE_BINDING_VERSION = 'shiso_cooking_evidence_binding_v1' as const;

export interface ShisoCookingTargetEvidence {
  readonly line_ref: string;
  readonly outcome: string;
  readonly original_text: string;
  readonly fdc_id: number | null;
  readonly record_digest: string | null;
  readonly ingredient_identity_digest: string | null;
  readonly ingredient_digest: string | null;
  readonly resolved_grams: number | null;
  readonly mass_source: string | null;
  readonly portion_index: number | null;
  readonly selection_origin: string | null;
  readonly user_confirmed: boolean;
  readonly match_status: string | null;
  readonly food_authority: string | null;
  readonly status: string | null;
}

export interface ShisoCookingEvidenceBinding {
  readonly version: typeof COOKING_EVIDENCE_BINDING_VERSION;
  readonly recipeKey: string;
  readonly recipeRevision: string;
  readonly sessionIdentity: string;
  readonly reviewIdentity: string;
  /** Authoritative source/review revision excluding cooking-adjustment choices. */
  readonly reviewRevision: string;
  readonly previewIngredientDigest: string;
  readonly previewStatus: string;
  /** Digest of the live review rows (catches any review-state mutation). */
  readonly rowsDigest: string;
  readonly vaultScope: string;
  readonly vaultLifecycle: string;
  readonly targets: ReadonlyArray<ShisoCookingTargetEvidence>;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function servingsOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const match = /(\d+(?:\.\d+)?)/.exec(value);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

/**
 * Normalizes the authored recipe content across the Obsidian recipe record and
 * the bounded SHISO recipe view. Detects recipe/instruction/serving changes
 * without depending on either presentation shape.
 */
export function cookingRecipeContentRevision(recipe: unknown): string {
  const root = recordOf(recipe);
  if (root === null) return '';
  const rawIngredients = Array.isArray(root['ingredients']) ? root['ingredients'] : [];
  const ingredients = rawIngredients.map((entry) => {
    const row = recordOf(entry) ?? {};
    return {
      name: textOf(row['name']),
      original: textOf(row['original'] ?? row['text']),
      amount: numberOrNull(row['amount'] ?? row['quantity']),
      unit: textOf(row['unit']),
      preparation: textOf(row['preparation'] ?? row['note']),
    };
  });
  const rawInstructions = Array.isArray(root['instructions']) ? root['instructions'] : [];
  const instructions = rawInstructions.map((entry) => {
    const step = recordOf(entry) ?? {};
    return { text: textOf(step['text']) };
  });
  const payload = {
    title: textOf(root['title']),
    servings: servingsOf(root['servings']),
    ingredients,
    instructions,
  };
  return sha256Hex(canonicalStringify(payload)).slice(0, 32);
}

/**
 * Reviews the authoritative source/choice state excluding cooking-adjustment
 * choices, so applying one decision in an accepted multi-target batch does not
 * invalidate later decisions from the same batch. Any source, portion, mass
 * basis, AI-estimate/contribution or recipeKey change DOES change this digest.
 */
export function cookingReviewSourceRevision(state: unknown, recipeKey: string): string {
  const root = recordOf(state);
  if (root === null) return '';
  const payload = {
    recipeKey,
    baseServings: numberOrNull(root['baseServings']),
    matches: root['matches'] ?? null,
    portions: root['portions'] ?? null,
    countPortions: root['countPortions'] ?? null,
    householdPortions: root['householdPortions'] ?? null,
    userMasses: root['userMasses'] ?? null,
    edibleYields: root['edibleYields'] ?? null,
    aiEstimates: root['aiEstimates'] ?? null,
    aiNutrition: root['aiNutrition'] ?? null,
  };
  try {
    return sha256Hex(canonicalStringify(payload)).slice(0, 32);
  } catch {
    try {
      return sha256Hex(JSON.stringify(payload)).slice(0, 32);
    } catch {
      return '';
    }
  }
}

/** Deterministic projection of the live review rows for full-acceptance checks. */
export function cookingLiveRowsRevision(rows: unknown): string {
  if (!Array.isArray(rows)) return '';
  try {
    return sha256Hex(canonicalStringify(rows)).slice(0, 32);
  } catch {
    try {
      return sha256Hex(JSON.stringify(rows)).slice(0, 32);
    } catch {
      return '';
    }
  }
}

/** Extracts one target's authenticated calculation evidence from a preview. */
export function cookingTargetEvidenceFromPreview(
  preview: unknown,
  lineRef: string,
): ShisoCookingTargetEvidence | null {
  const previewRecord = recordOf(preview);
  if (previewRecord === null) return null;
  const ingredients = Array.isArray(previewRecord['ingredients']) ? previewRecord['ingredients'] : [];
  for (const entry of ingredients) {
    const row = recordOf(entry);
    if (row === null || row['line_ref'] !== lineRef) continue;
    return Object.freeze({
      line_ref: lineRef,
      outcome: textOf(row['outcome']),
      original_text: textOf(row['original_text']),
      fdc_id: numberOrNull(row['fdc_id']),
      record_digest: textOf(row['record_digest']) || null,
      ingredient_identity_digest: textOf(row['ingredient_identity_digest']) || null,
      ingredient_digest: textOf(row['ingredient_digest']) || null,
      resolved_grams: numberOrNull(row['resolved_grams']),
      mass_source: textOf(row['mass_source']) || null,
      portion_index: numberOrNull(row['portion_index']),
      selection_origin: textOf(row['selection_origin']) || null,
      user_confirmed: row['user_confirmed'] === true,
      match_status: textOf(row['match_status']) || null,
      food_authority: null,
      status: null,
    });
  }
  return null;
}

/** Fallback evidence projection from a live review row when no preview exists. */
export function cookingTargetEvidenceFromLiveRow(
  row: unknown,
  lineRef: string,
): ShisoCookingTargetEvidence | null {
  const entry = recordOf(row);
  if (entry === null || entry['line_ref'] !== lineRef) return null;
  return Object.freeze({
    line_ref: lineRef,
    outcome: textOf(entry['status']) || 'live_row',
    original_text: textOf(entry['original_text']),
    fdc_id: numberOrNull(entry['selected_fdc_id']),
    record_digest: null,
    ingredient_identity_digest: null,
    ingredient_digest: null,
    resolved_grams: numberOrNull(entry['resolved_grams']),
    mass_source: textOf(entry['mass_source']) || null,
    portion_index: numberOrNull(entry['portion_index']),
    selection_origin: null,
    user_confirmed: entry['food_authority'] === 'user_confirmed',
    match_status: null,
    food_authority: textOf(entry['food_authority']) || null,
    status: textOf(entry['status']) || null,
  });
}

export function buildCookingEvidenceBinding(input: {
  readonly recipeKey: string;
  readonly recipeRevision: string;
  readonly sessionIdentity: string;
  readonly reviewIdentity: string;
  readonly reviewRevision: string;
  readonly previewIngredientDigest: string;
  readonly previewStatus: string;
  readonly rowsDigest?: string;
  readonly vaultScope: string;
  readonly vaultLifecycle: string;
  readonly targets: ReadonlyArray<ShisoCookingTargetEvidence>;
}): ShisoCookingEvidenceBinding {
  return Object.freeze({
    version: COOKING_EVIDENCE_BINDING_VERSION,
    recipeKey: input.recipeKey,
    recipeRevision: input.recipeRevision,
    sessionIdentity: input.sessionIdentity,
    reviewIdentity: input.reviewIdentity,
    reviewRevision: input.reviewRevision,
    previewIngredientDigest: input.previewIngredientDigest,
    previewStatus: input.previewStatus,
    rowsDigest: input.rowsDigest ?? '',
    vaultScope: input.vaultScope,
    vaultLifecycle: input.vaultLifecycle,
    targets: Object.freeze([...input.targets]),
  });
}

export function sameCookingTargetEvidence(
  a: ShisoCookingTargetEvidence | undefined,
  b: ShisoCookingTargetEvidence | undefined,
): boolean {
  if (a === undefined || b === undefined) return false;
  return a.line_ref === b.line_ref
    && a.outcome === b.outcome
    && a.original_text === b.original_text
    && a.fdc_id === b.fdc_id
    && a.record_digest === b.record_digest
    && a.ingredient_identity_digest === b.ingredient_identity_digest
    && a.ingredient_digest === b.ingredient_digest
    && a.resolved_grams === b.resolved_grams
    && a.mass_source === b.mass_source
    && a.portion_index === b.portion_index
    && a.selection_origin === b.selection_origin
    && a.user_confirmed === b.user_confirmed
    && a.match_status === b.match_status
    && a.food_authority === b.food_authority
    && a.status === b.status;
}

function targetFor(
  binding: ShisoCookingEvidenceBinding,
  lineRef: string,
): ShisoCookingTargetEvidence | undefined {
  return binding.targets.find((target) => target.line_ref === lineRef);
}

/** Full request-time vs acceptance-time binding equality (including batch targets). */
export function sameCookingEvidenceBinding(
  a: ShisoCookingEvidenceBinding | null | undefined,
  b: ShisoCookingEvidenceBinding | null | undefined,
): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  if (
    a.version !== b.version
    || a.recipeKey !== b.recipeKey
    || a.recipeRevision !== b.recipeRevision
    || a.sessionIdentity !== b.sessionIdentity
    || a.reviewIdentity !== b.reviewIdentity
    || a.reviewRevision !== b.reviewRevision
    || a.previewIngredientDigest !== b.previewIngredientDigest
    || a.previewStatus !== b.previewStatus
    || a.rowsDigest !== b.rowsDigest
    || a.vaultScope !== b.vaultScope
    || a.vaultLifecycle !== b.vaultLifecycle
    || a.targets.length !== b.targets.length
  ) return false;
  for (let index = 0; index < a.targets.length; index += 1) {
    if (!sameCookingTargetEvidence(a.targets[index], b.targets[index])) return false;
  }
  return true;
}

/**
 * Owner/context revalidation for one accepted target immediately before it is
 * applied. Preview-level digest may legitimately change after an earlier
 * decision from the same accepted batch; the authoritative source/review
 * revision and this target's own evidence must still match exactly.
 */
export function cookingEvidenceBindingMatchesForTarget(
  expected: ShisoCookingEvidenceBinding | null | undefined,
  current: ShisoCookingEvidenceBinding | null | undefined,
  lineRef: string,
  options: { readonly includeVault?: boolean; readonly requireOwnerRevision?: boolean } = {},
): boolean {
  if (expected === null || expected === undefined || current === null || current === undefined) return false;
  if (expected.recipeRevision !== current.recipeRevision) return false;
  // The card publishes a branded review identity while the independent
  // controller publishes its canonical session|recipe|servings projection.
  // When both sides carry the underlying session + recipe keys, those already
  // prove owner identity equivalence across layers; otherwise require the
  // published review identity itself to match.
  const hasCanonicalOwnerKeys =
    expected.sessionIdentity.length > 0 &&
    current.sessionIdentity.length > 0 &&
    expected.recipeKey.length > 0 &&
    current.recipeKey.length > 0;
  if (!hasCanonicalOwnerKeys && expected.reviewIdentity !== current.reviewIdentity) return false;
  if (expected.recipeKey.length > 0 && expected.recipeKey !== current.recipeKey) return false;
  if (expected.sessionIdentity.length > 0 && expected.sessionIdentity !== current.sessionIdentity) return false;
  if (
    (options.requireOwnerRevision === true || expected.reviewRevision.length > 0) &&
    expected.reviewRevision.length > 0 &&
    expected.reviewRevision !== current.reviewRevision
  ) return false;
  if (options.includeVault === true) {
    if (expected.vaultScope !== current.vaultScope) return false;
    if (expected.vaultLifecycle !== current.vaultLifecycle) return false;
  }
  const expectedTarget = targetFor(expected, lineRef);
  const currentTarget = targetFor(current, lineRef);
  return sameCookingTargetEvidence(expectedTarget, currentTarget);
}

export function cookingEvidenceBindingMatchesForTargets(
  expected: ShisoCookingEvidenceBinding | null | undefined,
  current: ShisoCookingEvidenceBinding | null | undefined,
  targetRefs: ReadonlyArray<string>,
  options: { readonly includeVault?: boolean; readonly requireOwnerRevision?: boolean } = {},
): boolean {
  if (expected === null || expected === undefined || current === null || current === undefined) return false;
  if (targetRefs.length === 0) return false;
  if (expected.targets.length !== targetRefs.length || current.targets.length !== targetRefs.length) return false;
  if (expected.previewIngredientDigest !== current.previewIngredientDigest) return false;
  if (expected.previewStatus !== current.previewStatus) return false;
  if (expected.rowsDigest.length > 0 && current.rowsDigest.length > 0 && expected.rowsDigest !== current.rowsDigest) return false;
  if (
    options.includeVault === true &&
    expected.vaultScope.length > 0 &&
    current.vaultScope.length > 0 &&
    expected.vaultScope !== current.vaultScope
  ) return false;
  if (
    options.includeVault === true &&
    expected.vaultLifecycle.length > 0 &&
    current.vaultLifecycle.length > 0 &&
    expected.vaultLifecycle !== current.vaultLifecycle
  ) return false;
  const seen = new Set<string>();
  for (const lineRef of targetRefs) {
    if (typeof lineRef !== 'string' || lineRef.length === 0 || seen.has(lineRef)) return false;
    seen.add(lineRef);
    if (!cookingEvidenceBindingMatchesForTarget(expected, current, lineRef, options)) return false;
  }
  return true;
}

/**
 * Captures a binding from the immutable Phase 4 review state. Used by the
 * Advanced Nutrition card owner, the SHISO review controller, and the
 * application-side owner wrappers; it is pure and stays in core so UI
 * components never reach into the application layer for evidence capture.
 */
export function captureCookingEvidenceFromPhase4(args: {
  readonly state: unknown;
  readonly recipe: unknown;
  readonly reviewIdentity: string;
  readonly lineRefs: ReadonlyArray<string>;
}): ShisoCookingEvidenceBinding | null {
  const root = recordOf(args.state);
  const preview = root?.['preview'] ?? null;
  const targets: ShisoCookingTargetEvidence[] = [];
  for (const lineRef of args.lineRefs) {
    const target = cookingTargetEvidenceFromPreview(preview, lineRef);
    if (target === null) return null;
    targets.push(target);
  }
  const recipeKey = typeof root?.['recipeKey'] === 'string' ? root['recipeKey'] : '';
  const sessionIdentity = typeof root?.['sessionIdentity'] === 'string' ? root['sessionIdentity'] : '';
  const previewRecord = recordOf(preview);
  return buildCookingEvidenceBinding({
    recipeKey,
    recipeRevision: cookingRecipeContentRevision(args.recipe),
    sessionIdentity,
    reviewIdentity: args.reviewIdentity,
    reviewRevision: cookingReviewSourceRevision(args.state, recipeKey),
    previewIngredientDigest: typeof previewRecord?.['ingredient_digest'] === 'string' ? previewRecord['ingredient_digest'] : '',
    previewStatus: typeof previewRecord?.['status'] === 'string' ? previewRecord['status'] : '',
    vaultScope: '',
    vaultLifecycle: '',
    targets,
  });
}
