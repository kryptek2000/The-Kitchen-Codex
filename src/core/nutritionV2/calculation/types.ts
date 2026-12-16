/**
 * The Kitchen Codex — Advanced Nutrition Phase 3: advisory calculation contract.
 *
 * PURE, platform-neutral, offline, ADVISORY ONLY. Phase 3 answers: given
 * ingredients, reviewed USDA identities, and defensible masses, what are the
 * advisory entire-recipe totals, coverage, per-serving values, and derived %DV?
 *
 * It NEVER creates/writes a `codex_nutrition` block, serializes Markdown,
 * modifies frontmatter, writes a recipe/vault file, adds UI/Apply, persists
 * anything, or authorizes machine application. This is an isolated module: it is
 * NOT re-exported from any public production barrel.
 */

import type { NutrientId } from '../nutrients';
import type { CanonicalUnit } from '../units';
import type { WrittenMassRangeEvidence } from '../schema';
import type { UsdaDataType } from '../usda/types';
import type { AiNutrientContribution, AiNutrientSupplement } from '../aiContribution';

export const CALCULATION_SCHEMA = 1;
/**
 * Advisory calculation contract version (part of digests/bindings).
 * v2 (Phase 4.5C) adds volume-compatible source-portion scaling, the
 * `user_mass` mass source, and canonical portion-semantics binding.
 * v3 (Phase 4.5D) binds the home-recipe-eligible catalog membership and the
 * eligibility/query-projection versions; stale v2 portion/user-mass selections
 * and previews are rejected rather than reused.
 * v4 (Phase 4.5E) adds authenticated count-portion resolution (the
 * `count_portion` mass source and the count-portion contract version); stale v3
 * portion/count/user-mass selections and previews are rejected rather than
 * reused.
 */
export const CALCULATION_VERSION = 'usda_advisory_calc_v5';
export const CALCULATION_CONTEXT_VERSION = 'usda_calc_context_v3';

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

export const MAX_CALCULATION_INGREDIENTS = 200;
export const MAX_CALCULATION_LINE_REF_LENGTH = 500;
export const MAX_CALCULATION_REQUEST_BYTES = 64 * 1024;
export const MAX_CALCULATION_SERVINGS = 1000;
export const MAX_CALCULATION_SERVING_DECIMAL_PLACES = 6;
/** Upper bound for any single resolved mass (grams). */
export const MAX_CALCULATION_GRAMS = 1_000_000_000;
/** Canonical totals are rounded once to at most this many decimal places. */
export const MAX_CALCULATION_TOTAL_DECIMAL_PLACES = 6;

// ---------------------------------------------------------------------------
// Failure taxonomy
// ---------------------------------------------------------------------------

export type Phase3FailureCode =
  | 'invalid_context'
  | 'invalid_request'
  | 'unsafe_request'
  | 'oversized_request'
  | 'unknown_field'
  | 'empty_ingredients'
  | 'too_many_ingredients'
  | 'duplicate_line_ref'
  | 'invalid_line_ref'
  | 'invalid_servings'
  | 'invalid_nutrient_scope'
  | 'invalid_ingredient_input'
  | 'invalid_portion_selection'
  | 'invalid_user_mass'
  | 'numeric_overflow'
  | 'validation_error';

export const PHASE3_FAILURE_MESSAGE: Readonly<Record<Phase3FailureCode, string>> = Object.freeze({
  invalid_context: 'phase3_invalid_context',
  invalid_request: 'phase3_invalid_request',
  unsafe_request: 'phase3_unsafe_request',
  oversized_request: 'phase3_oversized_request',
  unknown_field: 'phase3_unknown_field',
  empty_ingredients: 'phase3_empty_ingredients',
  too_many_ingredients: 'phase3_too_many_ingredients',
  duplicate_line_ref: 'phase3_duplicate_line_ref',
  invalid_line_ref: 'phase3_invalid_line_ref',
  invalid_servings: 'phase3_invalid_servings',
  invalid_nutrient_scope: 'phase3_invalid_nutrient_scope',
  invalid_ingredient_input: 'phase3_invalid_ingredient_input',
  invalid_portion_selection: 'phase3_invalid_portion_selection',
  invalid_user_mass: 'phase3_invalid_user_mass',
  numeric_overflow: 'phase3_numeric_overflow',
  validation_error: 'phase3_validation_error',
});

export interface Phase3Failure {
  readonly code: Phase3FailureCode;
  readonly message: string;
}

export function phase3Failure(code: Phase3FailureCode): Phase3Failure {
  return { code, message: PHASE3_FAILURE_MESSAGE[code] };
}

// ---------------------------------------------------------------------------
// Calculation context
// ---------------------------------------------------------------------------

export interface CalculationContextMetadata {
  readonly context_version: string;
  readonly calculation_version: string;
  readonly bundle_release: string;
  readonly catalog_digest: string;
  readonly nutrient_map_version: string;
  /** Eligible home-recipe records indexed for matching/calculation. */
  readonly record_count: number;
  /** Complete authenticated source-record count (13,559 for the pinned bundle). */
  readonly source_record_count: number;
  /** Authenticated records excluded by the eligibility policy. */
  readonly excluded_record_count: number;
  readonly data_types: ReadonlyArray<UsdaDataType>;
}

/** Opaque, factory-created calculation context (authority is private). */
export interface NutritionCalculationContext {
  metadata(): CalculationContextMetadata;
}

export type CalculationContextResult =
  | { ok: true; context: NutritionCalculationContext }
  | { ok: false; failure: Phase3Failure };

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export interface CalculationIngredientInput {
  readonly line_ref: string;
  /** Raw/structured Phase 2 ingredient input. */
  readonly ingredient: unknown;
  /** Phase 2 review snapshot (required for `review_required`). */
  readonly review?: unknown;
  /** Phase 2 explicit confirmation/rejection selection. */
  readonly selection?: unknown;
  /** Explicitly reviewed source-portion selection (optional). */
  readonly portion_selection?: unknown;
  /** Explicitly reviewed authenticated count-portion selection (optional). */
  readonly count_portion_selection?: unknown;
  /** Explicit user-entered total ingredient-line weight (optional). */
  readonly user_mass_selection?: unknown;
  /**
   * Post-mass cooking contribution adjustment. It transforms the resolved
   * source/edible mass into a retained/consumed mass for nutrient contribution
   * only; it is not a competing mass authority and never replaces authored text.
   */
  readonly cooking_adjustment_selection?: unknown;
  /**
   * Explicit unresolved cooking-retention decision. It withholds this line from
   * nutrient contribution (partial coverage) instead of counting the full
   * source quantity or inventing a factor.
   */
  readonly cooking_adjustment_issue?: unknown;
  /**
   * Justified edible-yield assumption over the AUTHORED purchased mass. It is
   * a transformation of direct mass, never a competing mass claim: the
   * purchased quantity stays authored and this records how much of it is
   * edible/consumed.
   */
  readonly edible_yield_selection?: unknown;
}

export interface CalculationRequest {
  readonly servings: number;
  readonly nutrient_scope: ReadonlyArray<NutrientId>;
  readonly ingredients: ReadonlyArray<CalculationIngredientInput>;
}

// ---------------------------------------------------------------------------
// Outcomes
// ---------------------------------------------------------------------------

export type IngredientOutcome =
  | 'calculated'
  | 'qualitative'
  | 'no_match'
  | 'ambiguous'
  | 'no_mass'
  | 'no_nutrition';

export type MatchStatus = 'unique_exact' | 'user_confirmed' | 'assistant_user_directed' | 'assistant_delegated' | 'auto_confirmed' | 'none';

/**
 * A BOUNDED AI MASS ESTIMATE selection supplied to the calculator (AI-3).
 *
 * It carries a RANGE plus the deterministic-midpoint policy, never a bare
 * scalar, and the calculator RE-DERIVES the representative from the range. The
 * model never authors the identity, the record binding, the snapshot binding
 * or the calculation grams.
 */
export interface AiEstimateSelection {
  readonly calculation_version: string;
  readonly line_ref: string;
  readonly ingredient_identity_digest: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly lower_grams: number;
  readonly upper_grams: number;
  readonly representative_policy: 'midpoint';
  readonly provenance: 'ai_estimate';
  readonly snapshot_binding: string;
}

/** Bounded, truthful estimate evidence retained for display and explicitly authorized schema-v4 persistence. */
export interface AiEstimateEvidence {
  readonly lower_grams: number;
  readonly upper_grams: number;
  readonly representative_grams: number;
  readonly representative_policy: 'midpoint';
  readonly provenance: 'ai_estimate';
}

/**
 * A justified edible-yield assumption over one authored purchased mass. The
 * calculator re-derives every binding: the authored direct mass, the ingredient
 * identity, the authenticated food record, the percentage bounds and the
 * arithmetic. It never trusts a caller-supplied edible mass.
 */
export interface EdibleYieldSelection {
  readonly calculation_version: string;
  readonly line_ref: string;
  readonly ingredient_identity_digest: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  /** The authored purchased mass this assumption applies to. */
  readonly purchased_grams: number;
  /** Edible/consumed fraction, strictly between 0 and 100. */
  readonly yield_percent: number;
  /** Derived `purchased_grams * yield_percent / 100` (re-verified). */
  readonly edible_grams: number;
  readonly basis: 'shiso_estimate' | 'authenticated_source';
  /** Bounded digest of the disclosed rationale; the prose is stored with the review. */
  readonly rationale_digest: string;
  readonly selection_digest: string;
}

export interface EdibleYieldEvidence {
  readonly purchased_grams: number;
  readonly yield_percent: number;
  readonly edible_grams: number;
  readonly basis: 'shiso_estimate' | 'authenticated_source';
}

export const COOKING_ADJUSTMENT_BASES = Object.freeze([
  'owner_measurement',
  'authenticated_reference',
  'sourced_reference',
  'shiso_estimate',
] as const);
export type CookingAdjustmentBasis = (typeof COOKING_ADJUSTMENT_BASES)[number];

/**
 * A validated post-mass cooking contribution adjustment. `source_grams` is the
 * already-resolved source/edible mass; `consumed_grams` is what contributes
 * nutrients. `resolved_grams` on the calculation evidence keeps its historical
 * source/edible-mass meaning and is never silently redefined.
 */
export interface CookingAdjustmentSelection {
  readonly adjustment_version: string;
  readonly calculation_version: string;
  readonly line_ref: string;
  readonly ingredient_identity_digest: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly source_grams: number;
  readonly retention_percent: number;
  readonly consumed_grams: number;
  readonly basis: CookingAdjustmentBasis;
  readonly rationale_digest: string;
  readonly limitations_digest?: string;
  readonly selection_digest: string;
}

/** Explicit unresolved cooking-retention decision (withholds contribution). */
export interface CookingAdjustmentIssueSelection {
  readonly issue_version: string;
  readonly calculation_version: string;
  readonly line_ref: string;
  readonly ingredient_identity_digest: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly source_grams: number;
  readonly reason: string;
  readonly rationale_digest: string;
  readonly selection_digest: string;
}

/** Bounded calculation evidence for a resolved post-mass cooking adjustment. */
export interface CookingAdjustmentEvidence {
  readonly source_grams: number;
  readonly retention_percent: number;
  readonly consumed_grams: number;
  readonly basis: CookingAdjustmentBasis;
}

export type MassSource =
  | 'direct_mass'
  /**
   * The authored direct mass reduced by a justified edible-yield assumption
   * (bone, shells, peels, pits). The purchased mass remains authored; the
   * assumption is disclosed and persisted, never presented as USDA evidence.
   */
  | 'edible_yield'
  | 'source_portion'
  | 'count_portion'
  | 'user_mass'
  | 'household_portion'
  /**
   * BOUNDED AI MASS ESTIMATE (AI-3). The lowest mass authority, mutually
   * exclusive with every other source. Explicit Apply preserves it under
   * schema-v4 `estimated_quantity` evidence, never as an authenticated portion.
   */
  | 'ai_estimate';

export interface IngredientCalculationEvidence {
  readonly line_ref: string;
  readonly original_text: string;
  readonly outcome: IngredientOutcome;
  readonly qualitative: boolean;
  readonly match_status: MatchStatus;
  /** True ONLY for an explicitly user-confirmed ambiguous match. */
  readonly user_confirmed: boolean;
  readonly selection_origin?: 'shiso_user_directed' | 'shiso_delegated';
  readonly fdc_id?: number;
  readonly record_digest?: string;
  readonly mass_source?: MassSource;
  readonly resolved_grams?: number;
  /** Canonical portion index for a `source_portion`/`count_portion` result. */
  readonly portion_index?: number;
  /** Authenticated count-portion evidence for a `count_portion` result. */
  readonly count_ingredient_amount?: number;
  readonly count_portion_amount?: number;
  readonly count_gram_weight?: number;
  readonly count_unit?: string;
  readonly count_size?: string;
  /** True when the count portion was chosen deterministically (no user choice). */
  readonly count_deterministic?: boolean;
  /** Entered total-weight quantity/unit for a `user_mass` result. */
  readonly user_mass_quantity?: number;
  readonly user_mass_unit?: string;
  /**
   * Deterministic written-mass-range representative evidence for a `direct_mass`
   * result whose gram amount is the MIDPOINT of the recipe author's own written
   * range. Present ONLY for a range-derived direct mass; an exact authored
   * scalar omits it. This is recipe-authored deterministic evidence, NEVER an AI
   * estimate, and it never changes the resolved grams.
   */
  readonly range_representative?: WrittenMassRangeEvidence;
  /**
   * Bounded AI-3 estimate evidence. Present ONLY for a resolved `ai_estimate`
   * line; it retains the range and the locally derived representative for
   * truthful display and explicitly authorized persistence.
   */
  readonly ai_estimate?: AiEstimateEvidence;
  /**
   * Edible-yield evidence for an `edible_yield` result: authored purchased
   * grams, the applied percentage and the resulting edible grams. The
   * assumption is SHISO's bounded estimate (or an authenticated source
   * fraction), never USDA nutrient evidence.
   */
  readonly edible_yield?: EdibleYieldEvidence;
  /**
   * Cooking contribution adjustment applied AFTER source/edible mass
   * resolution. `resolved_grams` still reports the source/edible mass.
   */
  readonly cooking_adjustment?: CookingAdjustmentEvidence;
  /**
   * Explicit unresolved cooking retention. The line contributes nothing and
   * the whole recipe stays partial until this is resolved.
   */
  readonly cooking_adjustment_issue?: string;
  /** Resolved source mass retained for display/persistence even when cooking
   * retention is unresolved and no nutrient contribution is made. */
  readonly cooking_adjustment_source_grams?: number;
  /**
   * Actionable purchased-versus-edible measurement-basis uncertainty. Present
   * when the selected record names an edible fraction but the authored direct
   * mass is a whole/purchased form and no justified yield resolves it. The line
   * has no resolved edible mass and contributes no nutrients.
   */
  readonly mass_basis_issue?: string;
  /**
   * Verified Kitchen Codex household-portion evidence for a
   * `household_portion` result. Every field is re-derived and re-verified by the
   * calculation boundary; the working-state selection is never trusted alone.
   */
  readonly household_registry_release?: string;
  readonly household_record_key?: string;
  readonly household_record_digest?: string;
  readonly household_unit?: string;
  readonly household_size_class?: string | null;
  readonly household_requires_state?: string | null;
  /** Registry authority class (`usda_derived` | `bounded_estimate`). */
  readonly household_authority_class?: string;
  /** Recipe quantity the household conversion was applied to. */
  readonly household_quantity?: number;
  /** Deterministic selection digest of the verified binding. */
  readonly household_selection_digest?: string;
  /** Binds the ingredient identity WITHOUT any portion selection. */
  readonly ingredient_identity_digest: string;
  /** Binds the ingredient identity WITH the applied portion selection. */
  readonly ingredient_digest: string;
  readonly contributing_nutrients: ReadonlyArray<NutrientId>;
}

export interface UnresolvedIngredient {
  readonly line_ref: string;
  readonly outcome: IngredientOutcome;
  /** Review-only actionable basis issue; never persisted as schema evidence. */
  readonly mass_basis_issue?: string;
  /** Bounded unresolved cooking-retention limitation for this line. */
  readonly cooking_adjustment_issue?: string;
  /** Resolved source mass for an unresolved cooking-retention line. */
  readonly cooking_adjustment_source_grams?: number;
}

export interface NutrientTotalResult {
  readonly amount: number;
  readonly unit: CanonicalUnit;
  readonly coverage: number;
  readonly covered_ingredient_count: number;
  readonly measurable_ingredient_count: number;
  readonly status: 'complete' | 'partial';
}

export type CalculationStatus = 'complete' | 'partial' | 'unresolved';

export interface AdvisoryNutritionPreview {
  readonly calculation_schema: 1;
  readonly calculation_version: string;
  readonly bundle_release: string;
  readonly catalog_digest: string;
  readonly nutrient_map_version: string;
  readonly servings: number;
  readonly ingredient_digest: string;
  readonly nutrient_scope: ReadonlyArray<NutrientId>;
  readonly basis: 'total';
  readonly status: CalculationStatus;
  readonly totals: Readonly<Partial<Record<NutrientId, NutrientTotalResult>>>;
  readonly ingredients: ReadonlyArray<IngredientCalculationEvidence>;
  readonly unresolved: ReadonlyArray<UnresolvedIngredient>;
  /** Validated AI contributions for unresolved lines; never USDA identity evidence. */
  readonly ai_contributions?: ReadonlyArray<AiNutrientContribution>;
  /** Separately attributed AI estimates for nutrients missing from source-backed lines. */
  readonly nutrient_supplements?: ReadonlyArray<AiNutrientSupplement>;
  readonly advisory_only: true;
  readonly application_authorized: false;
}

export type CalculationResult =
  | { ok: true; preview: AdvisoryNutritionPreview }
  | { ok: false; failure: Phase3Failure };

// ---------------------------------------------------------------------------
// Portion review / selection
// ---------------------------------------------------------------------------

export interface PortionCandidate {
  readonly index: number;
  readonly measure: string;
  readonly amount?: number;
  readonly gram_weight: number;
  readonly modifier?: string;
  readonly sequence?: number;
  /** Canonical portion-semantics binding (recomputed from the raw fields). */
  readonly semantics_version: string;
  readonly kind: 'volume' | 'mass' | 'count' | 'unusable';
  readonly unit: string | null;
  /** Positive finite effective amount (raw field or explicit measure text). */
  readonly effective_amount: number | null;
  readonly volume_ml: number | null;
  readonly amount_source: string;
  /** Optional bounded descriptor (never a numeric FNDDS source code). */
  readonly descriptor: string | null;
  /** Safe bounded human label (e.g. `1 cup = 122 g`). */
  readonly display_label: string;
}

export interface PortionReview {
  readonly calculation_version: string;
  readonly portion_semantics_version: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly candidates: ReadonlyArray<PortionCandidate>;
  readonly candidates_digest: string;
}

export type PortionReviewResult =
  | { ok: true; review: PortionReview }
  | { ok: false; failure: Phase3Failure };

export interface PortionSelection {
  readonly calculation_version: string;
  readonly portion_semantics_version: string;
  readonly line_ref: string;
  readonly ingredient_identity_digest: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly candidates_digest: string;
  readonly portion_index: number;
  /** Effective portion amount (raw field or explicit measure text). */
  readonly portion_amount: number;
  readonly measure: string;
  readonly gram_weight: number;
  readonly modifier?: string;
  /** Recomputed semantics binding (never trusted from the caller). */
  readonly semantics_kind: 'volume' | 'mass' | 'count' | 'unusable';
  readonly semantics_unit: string | null;
  readonly semantics_volume_ml: number | null;
  readonly semantics_amount: number;
  readonly semantics_gram_weight: number;
}

/**
 * An explicit user-entered total weight for one recipe ingredient line. It is a
 * separate, mutually exclusive mass source (`user_mass`); it is NOT a density.
 * The calculator recomputes grams from `quantity` + `unit`.
 */
export interface UserMassSelection {
  readonly calculation_version: string;
  readonly line_ref: string;
  readonly ingredient_identity_digest: string;
  readonly bundle_release: string;
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly quantity: number;
  readonly unit: 'g' | 'oz' | 'lb';
  /** Recomputed gram value (never trusted from the caller). */
  readonly grams: number;
  readonly selection_digest: string;
}
