/**
 * The Kitchen Codex — Advanced Nutrition Phase 5A: persistence-candidate builder
 * and Apply authorization.
 *
 * PURE, platform-neutral, offline, ADVISORY-BUILD ONLY. This module consumes the
 * exact current reviewed nutrition result ONLY through the genuine Phase 4
 * session boundary, then produces a canonical `codex_nutrition` persistence
 * candidate (schema v1, or schema v2 when any applied line carries verified
 * household provenance) plus a closed authorization result for the future
 * Phase 5B Apply/write step.
 *
 * TRUST PRINCIPLE
 * ---------------
 * A caller-supplied nutrition object is NEVER authority, and a caller-supplied
 * session object is NEVER authenticated structurally. The trusted result comes
 * exclusively from `recomputeReviewedNutrition`, which resolves the genuine
 * Phase 4 session through the module-private `SESSION_AUTHORITY` WeakMap and
 * fails closed for any fake, clone, spread, inherited object, proxy, wrapper,
 * primitive, or `null` — before invoking any caller-supplied method. This module
 * then owns only:
 *   - persistence candidate construction and schema v1/v2 mapping,
 *   - persistence identity construction, and
 *   - the final schema validation + canonical encode gate.
 * The caller's preview is used only as a stale-detection binding against the
 * genuine re-derivation; the emitted block is always built from the genuine
 * result.
 *
 * NO WRITE PRIVILEGE
 * ------------------
 * This module contains no Markdown/frontmatter/vault/FileSystem/localStorage/
 * IndexedDB/CacheStorage/service-worker/backend write path. It constructs and
 * validates an in-memory block only; Phase 5B owns the explicit Apply.
 *
 * UNTRUSTED-VALUE POLICY
 * ----------------------
 * Public boundaries read only guarded own enumerable data properties (never
 * invoking getters/setters/proxies) and reuse the Phase 0/4 inert materializers.
 * Accessors, proxies, symbols, dangerous keys, cycles, non-plain prototypes,
 * functions, bigints, undefined-own fields, and oversized values fail closed
 * with fixed, bounded, input-redacted diagnostics. No attacker exception object
 * or message can escape.
 */

import {
  isPlainObject,
  MAX_TIMESTAMP_LENGTH,
  MAX_RANGE_UNIT_LENGTH,
  type CodexNutritionV1,
  type CodexNutritionV2,
  type CodexNutritionV3,
  type CodexNutritionV4,
  type CodexNutritionV5,
  type CodexNutritionV6, CodexNutritionV7, CodexNutritionV8,
  type IngredientEvidenceV2,
  type IngredientEvidenceV3,
  type IngredientEvidenceV4,
  type NutrientResult,
  type NutritionBlockStatus,
  type NutritionSourceId,
  type UnresolvedIngredientRef,
  type UnresolvedReason,
  type WrittenMassRangeEvidence,
} from '../schema';
import { canonicalStringify, sha256Hex } from '../usda/digest';
import { DV_STANDARD_ID } from '../dailyValues';
import { USDA_BRANDED_API_RELEASE_ID } from '../brandedFoods';
import {
  authenticateBrandedContributionsForApply,
  brandedReviewIdentity,
  type BrandedApplyAuthentication,
} from '../brandedEvidenceTrust';
import { decodeCodexNutrition, encodeCodexNutrition, validateCodexNutrition } from '../validate';
import { combineAiContributionsWithPreview, validateAiNutrientContributions, validateAiNutrientSupplements, type AiNutrientContribution, type AiNutrientSupplement } from '../aiContribution';
import { isNutrientId, NUTRIENT_IDS, type NutrientId } from '../nutrients';
import { isValidStrictServingCount } from '../calculation/servings';
import { roundCanonicalTotal } from '../calculation/numeric';
import type { AdvisoryNutritionPreview } from '../calculation/types';
import { recomputeReviewedNutrition } from '../phase4/session';
import { adaptRecipe } from '../phase4/adapt';
import { ingredientMeasurement } from '../phase4/rows';
import {
  sanitizeCookingAdjustmentIssueSelection,
  sanitizeCookingAdjustmentSelection,
} from '../calculation/cookingAdjustment';
import { projectIngredientAlternatives } from '../phase4';
import { hasDangerousOwnKey, hasSymbolKeys, materializeNarrow, readOwnDataField } from '../phase4/materialize';
import {
  PHASE5_AUTHORIZATION_VERSION,
  phase5Failure,
  type Phase5AuthorizationFailureCode,
  type Phase5AuthorizationResult,
  type Phase5PersistenceMode,
} from './types';

// ---------------------------------------------------------------------------
// Small result helpers
// ---------------------------------------------------------------------------

function fail(code: Phase5AuthorizationFailureCode): Phase5AuthorizationResult {
  return { ok: false, failure: phase5Failure(code) };
}

type FieldRead = { ok: true; present: boolean; value: unknown } | { ok: false };

function ownField(object: object, key: string): FieldRead {
  return readOwnDataField(object, key);
}

/** Reads an optional bounded string binding field. */
function readStringBinding(
  object: object,
  key: string
): { ok: true; value: string | undefined } | { ok: false } {
  const field = ownField(object, key);
  if (!field.ok) return { ok: false };
  if (!field.present || field.value === null || field.value === undefined) return { ok: true, value: undefined };
  if (typeof field.value !== 'string') return { ok: false };
  return { ok: true, value: field.value };
}

/**
 * Strictly validates the recipe's OWN serving denominator. Unlike the Phase 4
 * adapter (which historically defaults to 1), persistence authorization rejects
 * an absent, zero, negative, non-finite, `-0`, over-precise, or out-of-range
 * denominator rather than silently defaulting it.
 */
function readRecipeServings(
  recipe: unknown
): { ok: true; value: number } | { ok: false; code: Phase5AuthorizationFailureCode } {
  if (!isPlainObject(recipe)) return { ok: false, code: 'invalid_request' };
  const field = ownField(recipe, 'servings');
  if (!field.ok) return { ok: false, code: 'unsafe_request' };
  if (!field.present) return { ok: false, code: 'invalid_servings' };
  const materialized = materializeNarrow(field.value);
  if (!materialized.ok) return { ok: false, code: 'unsafe_request' };
  if (!isValidStrictServingCount(materialized.value)) return { ok: false, code: 'invalid_servings' };
  return { ok: true, value: materialized.value };
}

/** The single wall-clock seam. Tests and the UI supply an explicit timestamp. */
function defaultClock(): string {
  return new Date().toISOString();
}

function isValidTimestampString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TIMESTAMP_LENGTH &&
    Number.isFinite(Date.parse(value))
  );
}

function readComputedAt(request: object): { ok: true; value: string } | { ok: false } {
  const field = ownField(request, 'computedAt');
  if (!field.ok) return { ok: false };
  if (!field.present) return { ok: true, value: defaultClock() };
  const materialized = materializeNarrow(field.value);
  if (!materialized.ok) return { ok: false };
  if (!isValidTimestampString(materialized.value)) return { ok: false };
  return { ok: true, value: materialized.value };
}

/** Closed create/replace/fail-closed decision for an existing stored block. */
function resolvePersistenceMode(
  existingBlock: unknown
): { ok: true; mode: Phase5PersistenceMode } | { ok: false; code: Phase5AuthorizationFailureCode } {
  const decoded = decodeCodexNutrition(existingBlock);
  switch (decoded.kind) {
    case 'none':
      return { ok: true, mode: 'create' };
    case 'v1':
    case 'v2':
    case 'v3':
    case 'v4':
    case 'v5':
    case 'v6':
    case 'v7':
      return { ok: true, mode: 'replace' };
    case 'opaque':
      // A safe but unknown FUTURE schema is never authorized for overwrite.
      return { ok: false, code: 'unknown_future_schema' };
    case 'malformed':
    default:
      return { ok: false, code: 'schema_invalid' };
  }
}

/** Maps a genuine Phase 4 re-derivation failure onto the closed Phase 5A set. */function mapPhase4Failure(code: string): Phase5AuthorizationFailureCode {
  switch (code) {
    case 'invalid_session':
      return 'unresolved_authority';
    case 'invalid_servings':
      return 'invalid_servings';
    case 'unsafe_request':
      return 'unsafe_request';
    case 'stale_binding':
      return 'stale_preview';
    case 'validation_error':
      return 'validation_error';
    case 'invalid_recipe':
    case 'invalid_request':
    case 'unknown_field':
    case 'not_available':
    case 'invalid_selection':
    default:
      return 'invalid_request';
  }
}

/** Validates the claimed canonical nutrient scope from the reviewed preview. */
function readClaimedScope(preview: object): NutrientId[] | undefined {
  const field = ownField(preview, 'nutrient_scope');
  if (!field.ok || !field.present) return undefined;
  const materialized = materializeNarrow(field.value);
  if (!materialized.ok) return undefined;
  const raw = materialized.value;
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > NUTRIENT_IDS.length) return undefined;
  const ids: NutrientId[] = [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (!isNutrientId(id) || seen.has(id)) return undefined;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/**
 * True when the caller's reviewed preview still binds the GENUINE re-derivation
 * on every authoritative scalar. Totals are a deterministic function of the
 * ingredient digest + scope + servings, so this is a complete staleness proof.
 */
function previewStillBinds(claimed: object, recomputed: AdvisoryNutritionPreview): boolean {
  const schema = ownField(claimed, 'calculation_schema');
  if (!schema.ok || schema.value !== 1) return false;
  for (const [key, expected] of [
    ['calculation_version', recomputed.calculation_version],
    ['bundle_release', recomputed.bundle_release],
    ['catalog_digest', recomputed.catalog_digest],
    ['nutrient_map_version', recomputed.nutrient_map_version],
    ['status', recomputed.status],
    ['ingredient_digest', recomputed.ingredient_digest],
  ] as ReadonlyArray<[string, string]>) {
    const read = readStringBinding(claimed, key);
    if (!read.ok || read.value !== expected) return false;
  }
  const servings = ownField(claimed, 'servings');
  if (!servings.ok || servings.value !== recomputed.servings) return false;
  const basis = readStringBinding(claimed, 'basis');
  if (!basis.ok || basis.value !== 'total') return false;
  const claimedScope = readClaimedScope(claimed);
  if (!claimedScope || claimedScope.length !== recomputed.nutrient_scope.length) return false;
  for (let i = 0; i < recomputed.nutrient_scope.length; i += 1) {
    if (claimedScope[i] !== recomputed.nutrient_scope[i]) return false;
  }
  return true;
}

function mapUnresolvedReason(outcome: string): UnresolvedReason | undefined {
  switch (outcome) {
    case 'no_match':
      return 'no_match';
    case 'ambiguous':
      return 'ambiguous';
    case 'no_mass':
      return 'no_mass';
    case 'no_nutrition':
      return 'no_nutrition';
    default:
      return undefined;
  }
}

/**
 * Maps a resolved Phase 3 ingredient's mass source onto the schema's closed
 * `conversion_basis`. A `user_mass` line has no schema representation (neither
 * v1 nor v2 distinguishes a user-entered total weight) and is therefore
 * omitted rather than mislabelled. See §22.9 of the architecture document.
 */
function conversionBasisFor(
  massSource: string | undefined
): 'direct_mass' | 'source_portion' | 'household_portion' | undefined {
  if (massSource === 'direct_mass') return 'direct_mass';
  if (massSource === 'source_portion' || massSource === 'count_portion') return 'source_portion';
  if (massSource === 'household_portion') return 'household_portion';
  // The edible-yield assumption transforms the authored direct mass; the
  // persisted basis remains direct mass with the explicit yield evidence.
  if (massSource === 'edible_yield') return 'direct_mass';
  return undefined;
}

type BlockBuild =
  | {
      readonly ok: true;
      readonly block: CodexNutritionV1 | CodexNutritionV2 | CodexNutritionV3 | CodexNutritionV4 | CodexNutritionV5 | CodexNutritionV6 | CodexNutritionV7 | CodexNutritionV8;
    }
  | { readonly ok: false };

/**
 * Canonicalizes a Phase 3 written-mass-range representative from the GENUINE
 * re-derived preview. A persisted marker is admitted ONLY when the authored
 * endpoints/unit are well-formed and the representative midpoint matches the
 * resolved direct mass within the canonical rounding bound; the marker's
 * `representative_grams` is then written as the SAME canonical rounded scalar as
 * the line `amount`, so a block-only consumer can never see a contradictory
 * pair. Malformed or absent evidence yields no marker (never a fabricated one).
 */
function persistedRangeRepresentative(
  raw: WrittenMassRangeEvidence | undefined,
  grams: number
): WrittenMassRangeEvidence | undefined {
  if (raw === undefined) return undefined;
  if (raw.amount_source !== 'written_mass_range' || raw.policy !== 'midpoint') return undefined;
  const lower = raw.lower;
  const upper = raw.upper;
  if (typeof lower !== 'number' || !Number.isFinite(lower) || lower <= 0 || Object.is(lower, -0)) {
    return undefined;
  }
  if (typeof upper !== 'number' || !Number.isFinite(upper) || upper <= 0 || Object.is(upper, -0)) {
    return undefined;
  }
  if (lower > upper) return undefined;
  if (typeof raw.unit !== 'string') return undefined;
  const unit = raw.unit.trim();
  if (unit.length === 0 || unit.length > MAX_RANGE_UNIT_LENGTH || /[\u0000-\u001f\u007f-\u009f]/.test(unit)) {
    return undefined;
  }
  if (typeof raw.representative_grams !== 'number' || !Number.isFinite(raw.representative_grams)) {
    return undefined;
  }
  // The preview midpoint is derived from the same parse as the resolved grams;
  // it may only differ by the canonical 6-decimal rounding of the stored amount.
  if (Math.abs(raw.representative_grams - grams) > 1e-6) return undefined;
  return {
    amount_source: 'written_mass_range',
    policy: 'midpoint',
    lower,
    upper,
    unit,
    representative_grams: grams,
  };
}

/**
 * Canonical conditional write policy (Phase 6 + persisted-range repair):
 *   - when ANY applied line carries the `household_portion` basis, the block is
 *     serialized as schema v2 (household provenance is a v2/v3 meaning);
 *   - when ANY applied line carries a written-mass-range representative, the
 *     WHOLE block is serialized as schema v3 (the range marker is a v3 meaning;
 *     v3 retains household evidence, so a household + range block is v3);
 *   - when neither extension exists, the canonical write remains schema v1
 *     exactly as before.
 * A recipe that drops its last extended-provenance line therefore
 * deterministically returns to the smallest truthful schema version on the next
 * Apply (v2 with household only, v1 with neither).
 */
interface PersistedCookingAdjustmentChoice {
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly source_grams: number;
  readonly retention_percent: number;
  readonly consumed_grams: number;
  readonly basis: 'owner_measurement' | 'authenticated_reference' | 'sourced_reference' | 'shiso_estimate';
  readonly rationale: string;
  readonly limitations?: string;
}
interface PersistedCookingAdjustmentIssueChoice {
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly source_grams: number;
  readonly reason: string;
}

function buildPersistenceBlock(
  preview: AdvisoryNutritionPreview,
  computedAt: string,
  reviewReasonByRef: ReadonlyMap<string, 'needs_review'>,
  sourcePreview: AdvisoryNutritionPreview,
  edibleYieldsByRef: ReadonlyMap<string, {
    readonly purchased_grams: number;
    readonly yield_percent: number;
    readonly edible_grams: number;
    readonly basis: 'shiso_estimate' | 'authenticated_source';
    readonly rationale: string;
  }> = new Map(),
  cookingAdjustmentsByRef: ReadonlyMap<string, PersistedCookingAdjustmentChoice> = new Map(),
  cookingAdjustmentIssuesByRef: ReadonlyMap<string, PersistedCookingAdjustmentIssueChoice> = new Map(),
): BlockBuild {
  const supplements = preview.nutrient_supplements ?? [];
  const hasSupplements = supplements.length > 0;
  const hasAiEvidence = Boolean(preview.ai_contributions?.length || hasSupplements);
  const hasBrandedEvidence = Boolean(
    preview.ai_contributions?.some((entry) => entry.source_kind === 'usda_branded')
  );
  const hasAiEstimateEvidence = Boolean(
    hasSupplements || preview.ai_contributions?.some((entry) => entry.source_kind !== 'usda_branded')
  );
  // An all-unresolved USDA review still has a dataset source, with no nutrient
  // amounts. Preserve that canonical v1 representation instead of building an
  // invalid source-less block when the last resolved line is cleared.
  const hasUsdaEvidence = preview.ingredients.some(
    (entry) => entry.outcome === 'calculated' && entry.fdc_id !== undefined
  ) || (!hasAiEvidence && !hasBrandedEvidence);
  const sources: NutritionSourceId[] = [
    ...(hasUsdaEvidence ? ['usda_fdc' as const] : []),
    ...(hasBrandedEvidence ? ['usda_branded' as const] : []),
    ...(hasAiEstimateEvidence ? ['ai_estimate' as const] : []),
  ];
  const sourceReleases: Partial<Record<NutritionSourceId, string>> = {
    ...(hasUsdaEvidence ? { usda_fdc: preview.bundle_release } : {}),
    ...(hasBrandedEvidence ? { usda_branded: USDA_BRANDED_API_RELEASE_ID } : {}),
  };

  const nutrients: Partial<Record<NutrientId, NutrientResult>> = {};
  for (const id of preview.nutrient_scope) {
    const total = preview.totals[id];
    if (!total) continue;
    nutrients[id] = {
      amount: total.amount,
      unit: total.unit,
      status: total.status,
      coverage: total.coverage,
      covered_ingredient_count: total.covered_ingredient_count,
      measurable_ingredient_count: total.measurable_ingredient_count,
    };
  }

  const ingredients: Array<IngredientEvidenceV4 & { source_nutrients?: ReadonlyArray<NutrientId> }> = [];
  const appliedCookingAdjustments = new Set<string>();
  const appliedCookingIssues = new Set<string>();
  let hasEstimate = false;
  let hasCountEvidence = false;
  let hasHouseholdBasis = false;
  let hasRangeRepresentative = false;
  let hasEdibleYield = false;
  let hasCookingAdjustment = false;
  for (const entry of preview.ingredients) {
    if (entry.outcome !== 'calculated') continue;
    if (entry.fdc_id === undefined || entry.resolved_grams === undefined) continue;
    const conversion = entry.mass_source === 'ai_estimate' ? 'estimated_quantity' : conversionBasisFor(entry.mass_source);
    if (conversion === 'estimated_quantity') hasEstimate = true;
    if (entry.mass_source === 'count_portion') hasCountEvidence = true;
    if (conversion === 'household_portion') hasHouseholdBasis = true;
    const canonicalGrams = roundCanonicalTotal(entry.resolved_grams);
    // Edible-yield provenance: the assumption is SHISO's disclosed judgment
    // over the authored purchased mass, re-bound to the authenticated source.
    // It is never represented as USDA nutrient evidence.
    let edibleYield: import('../schema').IngredientEvidenceV7['edible_yield'];
    if (entry.mass_source === 'edible_yield') {
      const choice = edibleYieldsByRef.get(entry.line_ref);
      if (choice === undefined || entry.edible_yield === undefined) return { ok: false };
      if (
        choice.purchased_grams !== entry.edible_yield.purchased_grams ||
        choice.yield_percent !== entry.edible_yield.yield_percent ||
        Math.abs(choice.edible_grams - canonicalGrams) > 1e-6 ||
        choice.basis !== entry.edible_yield.basis
      ) {
        return { ok: false };
      }
      edibleYield = {
        purchased_grams: choice.purchased_grams,
        yield_percent: choice.yield_percent,
        edible_grams: choice.edible_grams,
        basis: choice.basis,
        rationale: choice.rationale,
      };
      hasEdibleYield = true;
    }
    // ASA-06 persisted post-mass cooking contribution adjustment. The
    // executable evidence is rebuilt from the GENUINE preview; the working-state
    // choice may contribute only its bounded rationale/limitations text.
    let cookingAdjustment: import('../schema').IngredientEvidenceV8['cooking_adjustment'];
    if (entry.cooking_adjustment !== undefined) {
      const choice = cookingAdjustmentsByRef.get(entry.line_ref);
      const applied = entry.cooking_adjustment;
      if (
        choice === undefined ||
        choice.fdc_id !== entry.fdc_id ||
        choice.record_digest !== entry.record_digest ||
        Math.abs(choice.source_grams - applied.source_grams) > 1e-6 ||
        choice.retention_percent !== applied.retention_percent ||
        Math.abs(choice.consumed_grams - applied.consumed_grams) > 1e-6 ||
        choice.basis !== applied.basis ||
        Math.abs(entry.resolved_grams - applied.source_grams) > 1e-6
      ) {
        return { ok: false };
      }
      cookingAdjustment = {
        source_grams: applied.source_grams,
        retention_percent: applied.retention_percent,
        consumed_grams: applied.consumed_grams,
        basis: applied.basis,
        rationale: choice.rationale,
        ...(choice.limitations !== undefined ? { limitations: choice.limitations } : {}),
      };
      hasCookingAdjustment = true;
      appliedCookingAdjustments.add(entry.line_ref);
    }
    // Persisted written-mass-range provenance: the marker exists ONLY for a
    // resolved `direct_mass` line and is coherent with the stored amount. It is
    // deterministic recipe-authored evidence, never AI-supplied and never
    // re-derived from the caller's claimed preview.
    const rangeRepresentative =
      entry.mass_source === 'direct_mass'
        ? persistedRangeRepresentative(entry.range_representative, canonicalGrams)
        : undefined;
    if (rangeRepresentative !== undefined) hasRangeRepresentative = true;
    // Phase 6 household provenance: persist ONLY the bounded re-authentication
    // evidence (registry release + record binding + quantity + selection digest).
    // A household basis without complete evidence is persisted WITHOUT the
    // evidence object on purpose: schema validation then fails the whole block
    // closed rather than writing a household result that cannot be re-proven.
    const householdPortion =
      entry.mass_source === 'household_portion' &&
      typeof entry.household_registry_release === 'string' &&
      typeof entry.household_record_key === 'string' &&
      typeof entry.household_record_digest === 'string' &&
      typeof entry.household_unit === 'string' &&
      typeof entry.household_quantity === 'number' &&
      typeof entry.household_selection_digest === 'string'
        ? {
            registry_release: entry.household_registry_release,
            record_key: entry.household_record_key,
            record_digest: entry.household_record_digest,
            household_unit: entry.household_unit,
            size_class: entry.household_size_class ?? null,
            requires_state: entry.household_requires_state ?? null,
            quantity: entry.household_quantity,
            selection_digest: entry.household_selection_digest,
          }
        : undefined;
    // ESTABLISHED Phase 5 persisted-review semantics (see §22.2 / §22.12): the
    // `confirmed` / `resolved: true` / `user_confirmed: true` triple means "this
    // evidence was part of the explicit reviewed result the user authorized for
    // Apply" — not "the original match required a manual click". A unique-exact
    // match, an explicit user confirmation, and a deterministic ANALYZER
    // selection (`auto_confirmed`) are all resolved evidence once the user
    // explicitly Applies. The automatic-vs-user distinction is preserved in the
    // live Phase 3 calculation evidence (`match_status`), never lost.
    ingredients.push({
      line_ref: entry.line_ref,
      source: 'usda_fdc',
      source_food_id: String(entry.fdc_id),
      source_release: preview.bundle_release,
      match_status: 'confirmed',
      resolved: true,
      // Existing Apply semantics treat every verified calculation entry as
      // reviewed evidence. SHISO-directed selections are the one explicit
      // exception: retain their distinct origin without relabeling them as a
      // human click.
      user_confirmed: entry.match_status !== 'assistant_user_directed' && entry.match_status !== 'assistant_delegated',
      ...(entry.selection_origin === 'shiso_user_directed'
        ? { selection_origin: 'shiso_user_directed' as const }
        : entry.selection_origin === 'shiso_delegated'
          ? { selection_origin: 'shiso_delegated' as const }
          : {}),
      amount: { value: canonicalGrams, unit: 'g' },
      ...(conversion ? { conversion_basis: conversion } : {}),
      ...(entry.mass_source === 'count_portion' ? { count_portion: { unit: entry.count_unit ?? null, size: entry.count_size ?? null, quantity: entry.count_ingredient_amount, portion_amount: entry.count_portion_amount, gram_weight: entry.count_gram_weight } } : {}),
      ...(entry.mass_source === 'ai_estimate' && entry.ai_estimate ? { quantity_estimate: { ...entry.ai_estimate, representative_grams: canonicalGrams } } : {}),
      ...(householdPortion ? { household_portion: householdPortion } : {}),
      ...(rangeRepresentative ? { range_representative: rangeRepresentative } : {}),
      ...(edibleYield !== undefined ? { edible_yield: edibleYield } : {}),
      ...(cookingAdjustment !== undefined ? { cooking_adjustment: cookingAdjustment } : {}),
      // SINC-4R1: persisted source coverage is copied from the GENUINE
      // Apply-time preview, never from the client. It is the proof later
      // decode/hydration use to reject a conflicting supplement.
      ...(hasSupplements ? { source_nutrients: [...entry.contributing_nutrients] } : {}),
    });
  }

  const unresolved: UnresolvedIngredientRef[] = [];
  const evidenceByRef = new Map(preview.ingredients.map((entry) => [entry.line_ref, entry]));
  for (const entry of preview.unresolved) {
    const reason = mapUnresolvedReason(entry.outcome);
    if (!reason) continue;
    const evidence = evidenceByRef.get(entry.line_ref);
    let cookingIssue: import('../schema').CookingAdjustmentIssuePersisted | undefined;
    if (entry.cooking_adjustment_issue !== undefined || evidence?.cooking_adjustment_issue !== undefined) {
      const issueChoice = cookingAdjustmentIssuesByRef.get(entry.line_ref);
      const issueText = evidence?.cooking_adjustment_issue ?? entry.cooking_adjustment_issue;
      const sourceGrams = evidence?.cooking_adjustment_source_grams ?? entry.cooking_adjustment_source_grams;
      if (
        issueChoice === undefined ||
        evidence === undefined ||
        evidence.outcome !== 'no_mass' ||
        typeof issueText !== 'string' ||
        issueChoice.reason !== issueText ||
        issueChoice.fdc_id !== evidence.fdc_id ||
        issueChoice.record_digest !== evidence.record_digest ||
        typeof sourceGrams !== 'number' ||
        !Number.isFinite(sourceGrams) ||
        Math.abs(issueChoice.source_grams - sourceGrams) > 1e-6
      ) {
        return { ok: false };
      }
      cookingIssue = {
        source_grams: issueChoice.source_grams,
        reason: issueChoice.reason,
      };
      appliedCookingIssues.add(entry.line_ref);
      hasCookingAdjustment = true;
    }
    // FOOD-VS-MASS INDEPENDENCE: when the user explicitly confirmed a USDA food
    // for a line whose MASS is still unresolved, persist that reviewed food
    // identity so the selection survives reopen (the line still contributes ZERO
    // to nutrient totals). Only a user-confirmed choice is persisted; an
    // automatic candidate is never promoted to reviewed evidence. An explicit
    // unresolved cooking-retention limitation also keeps its authenticated food
    // identity so reopen can re-prove the limitation.
    const reviewedFood =
      evidence !== undefined &&
      ((evidence.user_confirmed === true || evidence.selection_origin === 'shiso_user_directed' || evidence.selection_origin === 'shiso_delegated') &&
      (evidence.match_status === 'user_confirmed' || evidence.match_status === 'assistant_user_directed' || evidence.match_status === 'assistant_delegated') ||
        cookingIssue !== undefined) &&
      typeof evidence.fdc_id === 'number' &&
      Number.isSafeInteger(evidence.fdc_id) &&
      evidence.fdc_id > 0;
    unresolved.push({
      line_ref: entry.line_ref,
      reason,
      ...(reviewReasonByRef.get(entry.line_ref) === 'needs_review'
        ? { review_reason: 'needs_review' as const }
        : {}),
      ...(reviewedFood
        ? {
            source_food_id: String((evidence as { fdc_id: number }).fdc_id),
            source_release: preview.bundle_release,
          }
        : {}),
      ...(cookingIssue !== undefined ? { cooking_adjustment_issue: cookingIssue } : {}),
    });
  }

  // Every working-state cooking decision must have been reproduced in the
  // genuine preview; an ignored/stale choice fails closed.
  if (
    appliedCookingAdjustments.size !== cookingAdjustmentsByRef.size ||
    appliedCookingIssues.size !== cookingAdjustmentIssuesByRef.size
  ) {
    return { ok: false };
  }

  // v6 is written ONLY when separately attributed supplements exist, so an
  // unchanged v5 workflow keeps producing the identical v5 contract.
  // Authoritative source-only subtotal per nutrient. Copied from the source
  // preview BEFORE AI contributions/supplements are combined; it is validation
  // metadata, not a display total.
  const sourceAmounts: Partial<Record<NutrientId, number>> = {};
  if (hasSupplements) {
    for (const id of preview.nutrient_scope) {
      const total = sourcePreview.totals[id];
      if (total && total.covered_ingredient_count > 0) sourceAmounts[id] = total.amount;
    }
  }
  const schema = hasCookingAdjustment
    ? 8
    : hasEdibleYield
    ? 7
    : hasSupplements
    ? 6
    : preview.ai_contributions?.length
      ? 5
      : hasEstimate || hasCountEvidence
        ? 4
        : hasRangeRepresentative
          ? 3
          : hasHouseholdBasis
            ? 2
            : 1;
  const block = {
    schema,
    basis: 'total',
    servings: preview.servings,
    status: preview.status as NutritionBlockStatus,
    computed_at: computedAt,
    ingredient_digest: preview.ingredient_digest,
    dv_standard: DV_STANDARD_ID,
    sources,
    source_releases: sourceReleases,
    nutrient_scope: [...preview.nutrient_scope],
    nutrients,
    ingredients,
    unresolved,
    ...(preview.ai_contributions?.length ? { ai_contributions: [...preview.ai_contributions] } : {}),
    ...(hasSupplements ? { nutrient_supplements: [...supplements] } : {}),
    ...(hasSupplements ? { source_amounts: sourceAmounts } : {}),
  } as CodexNutritionV1 | CodexNutritionV2 | CodexNutritionV3 | CodexNutritionV4 | CodexNutritionV5 | CodexNutritionV6 | CodexNutritionV7 | CodexNutritionV8;
  return { ok: true, block };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Authorizes (or refuses) construction of a `codex_nutrition` persistence
 * candidate from the current authenticated authority. The nutrition result is
 * re-derived ONLY through the genuine Phase 4 session boundary; a fake session
 * fails closed before any caller-supplied method is invoked. Never persists,
 * never throws; always returns a closed result with bounded, input-redacted
 * failures.
 */
type Phase5AuthorizationMode = 'apply' | 'preview';

interface Phase5AuthorizationOptions {
  readonly mode: Phase5AuthorizationMode;
  /** Present only on the real Apply path, after exact assertion verification. */
  readonly authenticatedBranded?: BrandedApplyAuthentication;
  /**
   * ACI-LA1-F1: application-owned standing nutrition authority. When true, a
   * single-branch SHISO-delegated selection may satisfy an authored equal
   * alternative. The flag is never part of the request object and is supplied
   * only by the trusted Apply/preview caller.
   */
  readonly delegatedNutritionSelection?: boolean;
}

/**
 * Reuses the authenticated session's own search authority to prove that a
 * delegated FDC selection belongs to one authored alternative branch. This is
 * not a new phrase classifier: the authored projection and the USDA search are
 * the same authorities used by the visible review.
 */
function selectedSourceMatchesAuthoredAlternative(
  session: import('../phase4/types').AdvancedNutritionSession,
  lineText: string,
  fdcId: number,
): boolean {
  const projection = projectIngredientAlternatives(lineText);
  if (projection === null) return false;
  return projection.alternatives.some((branch) => {
    const search = session.searchFoods(branch, 20);
    return search.ok && search.results.some((result) => result.fdc_id === fdcId);
  });
}

function authorizeNutritionPersistenceInternal(
  requestRaw: unknown,
  options: Phase5AuthorizationOptions,
): Phase5AuthorizationResult {
  try {
    if (!isPlainObject(requestRaw)) return fail('invalid_request');
    if (hasSymbolKeys(requestRaw) || hasDangerousOwnKey(requestRaw)) return fail('unsafe_request');

    const sessionField = ownField(requestRaw, 'session');
    if (!sessionField.ok) return fail('unsafe_request');
    if (!sessionField.present) return fail('unresolved_authority');

    const recipeField = ownField(requestRaw, 'recipe');
    if (!recipeField.ok) return fail('unsafe_request');
    if (!recipeField.present) return fail('invalid_request');

    // Strict serving-denominator validation happens BEFORE any authority use, so
    // an absent/invalid denominator is never silently defaulted.
    const rawServings = readRecipeServings(recipeField.value);
    if (!rawServings.ok) {
      return fail((rawServings as { ok: false; code: Phase5AuthorizationFailureCode }).code);
    }

    const stateField = ownField(requestRaw, 'state');
    if (!stateField.ok) return fail('unsafe_request');
    if (!stateField.present || !isPlainObject(stateField.value)) return fail('invalid_request');
    const state = stateField.value;

    // AI-FIRST review metadata is DISPLAY-ONLY. It can only mark an ALREADY
    // unresolved line as `needs_review`; it never creates/removes an unresolved
    // entry, changes its `reason`, or affects matching/mass/nutrients.
    const reviewReasonsField = ownField(requestRaw, 'reviewReasons');
    if (!reviewReasonsField.ok) return fail('unsafe_request');
    const reviewReasonByRef = new Map<string, 'needs_review'>();
    if (
      reviewReasonsField.present &&
      reviewReasonsField.value !== null &&
      reviewReasonsField.value !== undefined
    ) {
      const materialized = materializeNarrow(reviewReasonsField.value);
      if (!materialized.ok || !isPlainObject(materialized.value)) return fail('unsafe_request');
      for (const [lineRef, reason] of Object.entries(materialized.value)) {
        if (lineRef.length === 0 || lineRef.length > 200) return fail('invalid_request');
        if (reason !== 'needs_review') return fail('invalid_request');
        reviewReasonByRef.set(lineRef, 'needs_review');
      }
    }

    // The reviewed preview is a stale-detection claim only — never authority.
    const edibleYieldsField = ownField(state, 'edibleYields');
    const edibleYieldsByRef = new Map<string, {
      readonly purchased_grams: number;
      readonly yield_percent: number;
      readonly edible_grams: number;
      readonly basis: 'shiso_estimate' | 'authenticated_source';
      readonly rationale: string;
    }>();
    if (edibleYieldsField.ok && edibleYieldsField.present && edibleYieldsField.value !== null && edibleYieldsField.value !== undefined) {
      const materializedYields = materializeNarrow(edibleYieldsField.value);
      if (!materializedYields.ok || !isPlainObject(materializedYields.value)) return fail('invalid_request');
      for (const [lineRef, rawChoice] of Object.entries(materializedYields.value)) {
        if (lineRef.length === 0 || lineRef.length > 500 || !isPlainObject(rawChoice)) return fail('invalid_request');
        const c = rawChoice;
        const purchased = c['purchased_grams'];
        const percent = c['yield_percent'];
        const edible = c['edible_grams'];
        const basis = c['basis'];
        const rationale = c['rationale'];
        if (
          typeof purchased !== 'number' || !Number.isFinite(purchased) || purchased <= 0 ||
          typeof percent !== 'number' || !Number.isFinite(percent) || percent <= 0 || percent >= 100 ||
          typeof edible !== 'number' || !Number.isFinite(edible) || edible <= 0 ||
          Math.abs(purchased * (percent / 100) - edible) > 1e-6 ||
          (basis !== 'shiso_estimate' && basis !== 'authenticated_source') ||
          typeof rationale !== 'string' || rationale.trim().length === 0 || rationale.length > 240
        ) {
          return fail('invalid_request');
        }
        edibleYieldsByRef.set(lineRef, {
          purchased_grams: purchased,
          yield_percent: percent,
          edible_grams: edible,
          basis,
          rationale: rationale.trim(),
        });
      }
    }

    const cookingAdjustmentsByRef = new Map<string, PersistedCookingAdjustmentChoice>();
    const cookingAdjustmentIssuesByRef = new Map<string, PersistedCookingAdjustmentIssueChoice>();
    const readOptionalChoiceMap = (key: string): Record<string, unknown> | null => {
      const field = ownField(state, key);
      if (!field.ok) return null;
      if (!field.present || field.value === null || field.value === undefined) return {};
      const materialized = materializeNarrow(field.value);
      if (!materialized.ok || !isPlainObject(materialized.value)) return null;
      return materialized.value;
    };
    const rawAdjustments = readOptionalChoiceMap('cookingAdjustments');
    if (rawAdjustments === null) return fail('invalid_request');
    for (const [lineRef, rawChoice] of Object.entries(rawAdjustments)) {
      if (lineRef.length === 0 || lineRef.length > 500 || !isPlainObject(rawChoice)) return fail('invalid_request');
      const sanitized = sanitizeCookingAdjustmentSelection(rawChoice['selection']);
      if (sanitized.ok !== true) return fail('invalid_request');
      const selection = sanitized.selection;
      const rationale = typeof rawChoice['rationale'] === 'string' ? rawChoice['rationale'].trim() : '';
      const rawLimitations = rawChoice['limitations'];
      const limitations = rawLimitations === undefined
        ? undefined
        : typeof rawLimitations === 'string'
          ? rawLimitations.trim()
          : null;
      if (
        rationale.length === 0 || rationale.length > 240 || /[\u0000-\u001f\u007f-\u009f]/.test(rationale) ||
        limitations === null ||
        (limitations !== undefined && (limitations.length === 0 || limitations.length > 240 || /[\u0000-\u001f\u007f-\u009f]/.test(limitations))) ||
        selection.line_ref !== lineRef ||
        rawChoice['fdc_id'] !== selection.fdc_id ||
        rawChoice['record_digest'] !== selection.record_digest ||
        rawChoice['source_grams'] !== selection.source_grams ||
        rawChoice['retention_percent'] !== selection.retention_percent ||
        rawChoice['consumed_grams'] !== selection.consumed_grams ||
        rawChoice['basis'] !== selection.basis
      ) {
        return fail('invalid_request');
      }
      cookingAdjustmentsByRef.set(lineRef, {
        fdc_id: selection.fdc_id,
        record_digest: selection.record_digest,
        source_grams: selection.source_grams,
        retention_percent: selection.retention_percent,
        consumed_grams: selection.consumed_grams,
        basis: selection.basis,
        rationale,
        ...(limitations !== undefined ? { limitations } : {}),
      });
    }
    const rawIssues = readOptionalChoiceMap('cookingAdjustmentIssues');
    if (rawIssues === null) return fail('invalid_request');
    for (const [lineRef, rawChoice] of Object.entries(rawIssues)) {
      if (lineRef.length === 0 || lineRef.length > 500 || !isPlainObject(rawChoice)) return fail('invalid_request');
      const sanitized = sanitizeCookingAdjustmentIssueSelection(rawChoice['selection']);
      if (sanitized.ok !== true) return fail('invalid_request');
      const selection = sanitized.selection;
      if (
        selection.line_ref !== lineRef ||
        rawChoice['fdc_id'] !== selection.fdc_id ||
        rawChoice['record_digest'] !== selection.record_digest ||
        rawChoice['source_grams'] !== selection.source_grams ||
        rawChoice['reason'] !== selection.reason
      ) {
        return fail('invalid_request');
      }
      cookingAdjustmentIssuesByRef.set(lineRef, {
        fdc_id: selection.fdc_id,
        record_digest: selection.record_digest,
        source_grams: selection.source_grams,
        reason: selection.reason,
      });
    }

    const previewField = ownField(state, 'preview');
    if (!previewField.ok) return fail('unsafe_request');
    if (!previewField.present || !isPlainObject(previewField.value)) return fail('stale_preview');
    const claimedPreview = previewField.value;

    const computedAt = readComputedAt(requestRaw);
    if (!computedAt.ok) return fail('unsafe_request');

    const existingField = ownField(requestRaw, 'existingBlock');
    if (!existingField.ok) return fail('unsafe_request');
    const modeResult = resolvePersistenceMode(existingField.present ? existingField.value : undefined);
    if (!modeResult.ok) {
      return fail((modeResult as { ok: false; code: Phase5AuthorizationFailureCode }).code);
    }

    // --- Genuine Phase 4 authority re-derivation ---------------------------
    // Authority is resolved through the module-private WeakMap for the exact
    // receiver; a forged session fails closed before any of its methods run.
    const recompute = recomputeReviewedNutrition(sessionField.value, recipeField.value, state);
    if (!recompute.ok) {
      const failure = (recompute as { ok: false; failure: { code: string } }).failure;
      return fail(mapPhase4Failure(failure.code));
    }
    const trusted = recompute.result;

    // Equal authored alternatives are a hard Apply boundary. The Phase 3
    // calculator may expose both branches for investigation, but only an
    // explicit user-confirmed review selection can authorize a definitive
    // persisted result. This is intentionally general and does not identify
    // individual foods or weights.
    const adaptedForAlternativeCheck = adaptRecipe(recipeField.value);
    if (!adaptedForAlternativeCheck.ok) return fail('invalid_request');
    const equalAlternativeRefs = adaptedForAlternativeCheck.recipe.adapted
      .filter((entry) => projectIngredientAlternatives(entry.ingredient.original)?.primary_index === null)
      .map((entry) => entry.line_ref);
    const adaptedByRef = new Map(
      adaptedForAlternativeCheck.recipe.adapted.map((entry) => [entry.line_ref, entry] as const),
    );
    for (const lineRef of equalAlternativeRefs) {
      const evidence = trusted.preview.ingredients.find((entry) => entry.line_ref === lineRef);
      if (evidence?.match_status === 'assistant_delegated') {
        // Delegated judgment is accepted ONLY at a trusted standing-authority
        // boundary AND only when the selected record belongs to one authored
        // alternative. A provenance marker alone is never sufficient.
        if (options.delegatedNutritionSelection !== true) return fail('explicit_choice_required');
        const adaptedLine = adaptedByRef.get(lineRef);
        if (
          adaptedLine === undefined ||
          typeof evidence.fdc_id !== 'number' ||
          !selectedSourceMatchesAuthoredAlternative(
            sessionField.value as import('../phase4/types').AdvancedNutritionSession,
            adaptedLine.ingredient.original,
            evidence.fdc_id,
          )
        ) return fail('explicit_choice_required');
      } else if (evidence?.match_status !== 'user_confirmed' && evidence?.match_status !== 'assistant_user_directed') {
        return fail('explicit_choice_required');
      }
    }

    if (rawServings.value !== trusted.servings) return fail('stale_preview');
    let persistencePreview = trusted.preview;
    const aiNutritionField = ownField(state, 'aiNutrition');
    if (!aiNutritionField.ok) return fail('unsafe_request');
    if (aiNutritionField.present && aiNutritionField.value !== undefined) {
      const aiNutrition = materializeNarrow(aiNutritionField.value);
      if (!aiNutrition.ok || !isPlainObject(aiNutrition.value)) return fail('stale_preview');
      if (aiNutrition.value.recipe_key !== trusted.recipe_key || aiNutrition.value.servings !== trusted.servings || !Array.isArray(aiNutrition.value.contributions)) return fail('stale_preview');
      const lineRefs = [...trusted.preview.ingredients.map((entry) => entry.line_ref), ...trusted.preview.unresolved.map((entry) => entry.line_ref)];
      const lineTextByRef: Record<string, string> = {};
      const rowsField = ownField(state, 'rows');
      if (rowsField.ok && rowsField.present && Array.isArray(rowsField.value)) for (const rawRow of rowsField.value) {
        if (!isPlainObject(rawRow)) continue;
        const ref = ownField(rawRow, 'line_ref');
        const text = ownField(rawRow, 'original_text');
        if (ref.ok && typeof ref.value === 'string' && text.ok && typeof text.value === 'string') lineTextByRef[ref.value] = text.value;
      }
      const instructions: string[] = [];
      const recipeInstructions = isPlainObject(recipeField.value) ? ownField(recipeField.value, 'instructions') : { ok: true as const, present: false, value: undefined };
      if (recipeInstructions.ok && recipeInstructions.present && Array.isArray(recipeInstructions.value)) for (const step of recipeInstructions.value) {
        if (typeof step === 'string') instructions.push(step);
        else if (isPlainObject(step)) {
          const text = ownField(step, 'text');
          if (text.ok && typeof text.value === 'string') instructions.push(text.value);
        }
      }
      // A supplement-only review legitimately has no line contributions. An
      // EMPTY list is not an invalid contribution list; it simply skips the
      // contribution validator and still validates every supplement below.
      let validatedContributions: readonly AiNutrientContribution[] = [];
      if (aiNutrition.value.contributions.length > 0) {
        const validatedAi = validateAiNutrientContributions(aiNutrition.value.contributions, {
          recipe_digest: trusted.preview.ingredient_digest,
          line_refs: lineRefs,
          line_text_by_ref: lineTextByRef,
          instructions,
          requireExclusionContext: true,
          requireTrustedBranded: options.mode === 'apply',
          ...(options.mode === 'apply' && options.authenticatedBranded !== undefined
            ? { brandedAuthentication: options.authenticatedBranded }
            : {}),
        }, { allowBrandedRecipeDigestRefresh: options.mode === 'preview', allowPendingBranded: options.mode === 'preview' });
        if (!validatedAi.ok) return fail('stale_preview');
        // SINC-2R2: a branded contribution is bound to the exact authored target
        // the server verified. Re-adapt the CURRENT recipe and require a full
        // target match; a client cannot apply a verification issued for a
        // different ingredient, quantity, unit, or measurement basis.
        const branded = validatedAi.contributions.filter((entry) => entry.source_kind === 'usda_branded');
        if (branded.length > 0) {
          const adaptation = adaptRecipe(recipeField.value);
          if (!adaptation.ok) return fail('stale_preview');
          const adaptedByRef = new Map(adaptation.recipe.adapted.map((entry) => [entry.line_ref, entry]));
          for (const contribution of branded) {
            const entry = adaptedByRef.get(contribution.line_ref);
            const target = contribution.usda_branded?.target;
            const verification = contribution.usda_branded?.verification;
            if (!entry || !target) return fail('stale_preview');
            if (verification === undefined && options.mode === 'preview') {
              if (contribution.ingredient.trim() !== entry.ingredient.original.trim()) return fail('stale_preview');
              continue;
            }
            if (!verification) return fail('stale_preview');
            const expectedReviewIdentity = brandedReviewIdentity(
              trusted.session_identity,
              trusted.recipe_key,
              trusted.servings
            );
            if (
              verification.review_identity !== expectedReviewIdentity ||
              (options.mode !== 'preview' && verification.recipe_digest !== trusted.preview.ingredient_digest)
            ) {
              return fail('stale_preview');
            }
            const measurement = ingredientMeasurement(entry);
            if (contribution.ingredient.trim() !== entry.ingredient.original.trim()) return fail('stale_preview');
            if (
              target.amount !== measurement.amount ||
              target.unit !== (measurement.raw_unit ?? null) ||
              target.measurement_kind !== measurement.measurement_kind ||
              (target.quantity_grams ?? undefined) !== (measurement.grams ?? undefined) ||
              (target.quantity_ml ?? undefined) !== (measurement.milliliters ?? undefined)
            ) {
              return fail('stale_preview');
            }
          }
        }
        validatedContributions = validatedAi.contributions;
      }
      // SINC-4: supplemental estimates are validated against the SAME genuine
      // source-backed preview. They can only cover a nutrient the source line
      // genuinely lacks; source identity, release, and resolved weight must match
      // exactly, and duplicates are rejected. They never replace USDA evidence.
      const supplementsField = ownField(aiNutrition.value, 'supplements');
      if (!supplementsField.ok) return fail('unsafe_request');
      let validatedSupplements: readonly AiNutrientSupplement[] = [];
      // Empty is "no supplements", not an invalid supplement payload. Older
      // accepted state could persist the empty array verbatim.
      if (supplementsField.present && supplementsField.value !== undefined && !Array.isArray(supplementsField.value)) {
        return fail('stale_preview');
      }
      const hasSupplements = supplementsField.present &&
        Array.isArray(supplementsField.value) &&
        supplementsField.value.length > 0;
      if (supplementsField.present && supplementsField.value !== undefined && hasSupplements) {
        const sourcesByRef = new Map<string, {
          nutrient_ids: ReadonlyArray<NutrientId>;
          source_food_id?: string;
          source_release?: string;
          weight_grams?: number;
        }>();
        for (const entry of trusted.preview.ingredients) {
          if (entry.outcome !== 'calculated' || entry.fdc_id === undefined) continue;
          sourcesByRef.set(entry.line_ref, {
            nutrient_ids: entry.contributing_nutrients,
            source_food_id: String(entry.fdc_id),
            source_release: trusted.preview.bundle_release,
            ...(entry.resolved_grams !== undefined ? { weight_grams: entry.resolved_grams } : {}),
          });
        }
        const validated = validateAiNutrientSupplements(supplementsField.value, {
          recipe_digest: trusted.preview.ingredient_digest,
          line_text_by_ref: lineTextByRef,
          sources_by_ref: sourcesByRef,
        });
        if (!validated.ok) return fail('stale_preview');
        validatedSupplements = validated.supplements;
      }
      persistencePreview = combineAiContributionsWithPreview(
        trusted.preview,
        validatedContributions,
        validatedSupplements,
      );
    }
    if (!previewStillBinds(claimedPreview, persistencePreview)) return fail('calculation_mismatch');

    // --- Build the canonical block from the GENUINE result ------------------
    const built = buildPersistenceBlock(persistencePreview, computedAt.value, reviewReasonByRef, trusted.preview, edibleYieldsByRef, cookingAdjustmentsByRef, cookingAdjustmentIssuesByRef);
    if (built.ok !== true) return fail('invalid_request');

    // --- REPLACE-MODE REGRESSION GATE ---------------------------------------
    // An explicit re-Apply must never silently downgrade a previously applied
    // and reviewed ingredient line from resolved mass to unresolved. When the
    // existing block binds a line that the freshly derived result can no
    // longer resolve (for example a hint-dependent count portion the current
    // context cannot re-authenticate), authorization fails closed until the
    // user resolves that mass again — the saved applied report stays
    // untouched and no provenance downgrade is ever written. Lines whose
    // line_ref no longer exists in the derived result (edited recipe lines)
    // are not comparable and never block.
    if (existingField.present) {
      // The existing block may be stored in its encoded frontmatter form; use
      // the SAME decoding the mode resolution already performed.
      const decodedExisting = decodeCodexNutrition(existingField.value);
      if (decodedExisting.kind === 'v1' || decodedExisting.kind === 'v2' || (decodedExisting.kind === 'v3' || decodedExisting.kind === 'v4' || decodedExisting.kind === 'v5' || decodedExisting.kind === 'v6' || decodedExisting.kind === 'v7' || decodedExisting.kind === 'v8')) {
        const derivedResolved = new Set(
          built.block.ingredients.filter((entry) => entry.resolved === true).map((entry) => entry.line_ref)
        );
        for (const applied of decodedExisting.value.ingredients) {
          if (applied.resolved !== true) continue;
          if (derivedResolved.has(applied.line_ref)) continue;
          const stillInRecipe = trusted.preview.ingredients.some(
            (entry) => entry.line_ref === applied.line_ref
          );
          if (stillInRecipe) return fail('applied_line_unresolved');
        }
      }
    }

    // --- Final schema validation gate (never bypass) ------------------------
    // The schema discriminator selects the version-specific contract; a
    // household-bearing candidate is validated as v2, a non-household candidate
    // as canonical v1.
    // Preview eligibility may re-mint a signed Branded assertion at Apply. Use
    // the current preview digest for the PREVIEW-ONLY schema check; the actual
    // Apply mode keeps the persisted assertion and is validated strictly.
    let blockForValidation = built.block;
    if (options.mode === 'preview') {
      const contributions = (blockForValidation as unknown as { readonly ai_contributions?: ReadonlyArray<import('../aiContribution').AiNutrientContribution> }).ai_contributions;
      if (Array.isArray(contributions) && contributions.some((entry) => entry.source_kind === 'usda_branded')) {
        blockForValidation = {
          ...blockForValidation,
          ai_contributions: contributions.map((entry) => entry.source_kind === 'usda_branded' && entry.usda_branded?.verification !== undefined
            ? {
                ...entry,
                usda_branded: {
                  ...entry.usda_branded,
                  verification: {
                    ...entry.usda_branded.verification,
                    recipe_digest: trusted.preview.ingredient_digest,
                  },
                },
              }
            : entry),
        } as typeof blockForValidation;
      }
    }
    const validation = validateCodexNutrition(blockForValidation, {
      allowPendingBranded: options.mode === 'preview',
      allowBrandedRecipeDigestRefresh: options.mode === 'preview',
    });
    if (!validation.ok || !validation.value) return fail('schema_invalid');
    const canonical = validation.value;

    let encoded: Record<string, unknown>;
    try {
      encoded = encodeCodexNutrition(canonical);
    } catch {
      return fail('schema_invalid');
    }

    let candidateDigest: string;
    try {
      candidateDigest = `sha256:${sha256Hex(canonicalStringify(encoded))}`;
    } catch {
      return fail('schema_invalid');
    }

    const metadata = trusted.metadata;
    const identity = Object.freeze({
      authorization_version: PHASE5_AUTHORIZATION_VERSION,
      recipe_key: trusted.recipe_key,
      session_identity: trusted.session_identity,
      calculation_version: metadata.calculation_version,
      bundle_release: metadata.bundle_release,
      catalog_digest: metadata.catalog_digest,
      nutrient_map_version: metadata.nutrient_map_version,
      ingredient_digest: trusted.preview.ingredient_digest,
      servings: trusted.servings,
      mode: modeResult.mode,
      candidate_digest: candidateDigest,
    });

    return {
      ok: true,
      candidate: Object.freeze({
        identity,
        block: canonical,
        encoded: Object.freeze(encoded),
      }),
    };
  } catch {
    return fail('validation_error');
  }
}

/**
 * The authoritative Phase 5 Apply authorization. Branded contributions are
 * accepted only with a per-Apply capability minted after cryptographic
 * verification of the exact attached assertion. A direct call without that
 * capability fails closed for branded evidence.
 */
export function authorizeNutritionPersistence(
  requestRaw: unknown,
  authenticatedBranded?: BrandedApplyAuthentication,
): Phase5AuthorizationResult {
  return authorizeNutritionPersistenceInternal(requestRaw, {
    mode: 'apply',
    ...(authenticatedBranded !== undefined ? { authenticatedBranded } : {}),
  });
}

/**
 * UI-only structural eligibility preview. It never returns a persistence
 * candidate and never authorizes a write. The real Apply path re-authenticates
 * every branded assertion before constructing its candidate.
 */
export function previewNutritionApplyEligibility(
  requestRaw: unknown,
  options?: { readonly delegatedNutritionSelection?: boolean },
): boolean {
  if (options?.delegatedNutritionSelection !== true) {
    return authorizeNutritionPersistenceInternal(requestRaw, { mode: 'preview' }).ok;
  }
  return authorizeNutritionPersistenceInternal(requestRaw, {
    mode: 'preview',
    delegatedNutritionSelection: true,
  }).ok;
}

/**
 * NUT-INTEL-01-F2: the typed preview result, so the UI can explain the ACTUAL
 * eligibility reason instead of inferring an equal-alternative conflict from a
 * generic failure.
 */
export function previewNutritionApplyEligibilityResult(
  requestRaw: unknown,
  options?: { readonly delegatedNutritionSelection?: boolean },
): Phase5AuthorizationResult {
  return authorizeNutritionPersistenceInternal(requestRaw, {
    mode: 'preview',
    ...(options?.delegatedNutritionSelection === true ? { delegatedNutritionSelection: true } : {}),
  });
}

/**
 * The real Apply boundary. It first builds a structurally valid candidate,
 * verifies the exact ECDSA assertion attached to every branded contribution in
 * that candidate, then re-authorizes with a one-shot capability bound to the
 * exact contribution, signature, key, recipe, review, and expiration.
 */
export async function authorizeNutritionPersistenceForApply(
  requestRaw: unknown,
  options?: { readonly delegatedNutritionSelection?: boolean },
): Promise<Phase5AuthorizationResult> {
  const delegated = options?.delegatedNutritionSelection === true
    ? { delegatedNutritionSelection: true as const }
    : {};
  const structural = options?.delegatedNutritionSelection === true
    ? authorizeNutritionPersistenceInternal(requestRaw, { mode: 'preview', delegatedNutritionSelection: true })
    : authorizeNutritionPersistenceInternal(requestRaw, { mode: 'preview' });
  if (!structural.ok) return structural;

  const block = structural.candidate.block as { readonly ai_contributions?: ReadonlyArray<import('../aiContribution').AiNutrientContribution> };
  const contributions = Array.isArray(block.ai_contributions) ? block.ai_contributions : [];
  const branded = contributions.filter((entry) => entry.source_kind === 'usda_branded');
  if (branded.length === 0) return structural;

  const authentication = await authenticateBrandedContributionsForApply(branded, {
    recipe_digest: structural.candidate.identity.ingredient_digest,
    review_identity: brandedReviewIdentity(
      structural.candidate.identity.session_identity,
      structural.candidate.identity.recipe_key,
      structural.candidate.identity.servings,
    ),
  });
  if (!authentication.ok) return fail('stale_preview');

  return authorizeNutritionPersistenceInternal(requestRaw, {
    mode: 'apply',
    authenticatedBranded: authentication.authentication,
    ...delegated,
  });
}
