/**
 * The Kitchen Codex — Advanced Nutrition Phase 4: advisory review/display contract.
 *
 * PURE, platform-neutral, offline, ADVISORY REVIEW AND DISPLAY ONLY. Phase 4
 * consumes the trusted Phase 1–3 contracts without weakening them. It NEVER
 * creates or persists a `codex_nutrition` block, modifies Markdown/frontmatter,
 * writes a recipe/vault file, enables Apply, or authorizes machine application.
 * Phase 5 owns explicit Apply/persistence.
 *
 * This module is the closed vocabulary shared by the Phase 4 session boundary,
 * the UI state machine, and the React presentation layer. It is NOT re-exported
 * from any public production barrel.
 */

import { canonicalStringify, sha256Hex } from '../usda/digest';
import type { NutrientId } from '../nutrients';
import type { CanonicalUnit } from '../units';
import type { UsdaDataType } from '../usda/types';
import type {
  AdvisoryNutritionPreview,
  AiEstimateSelection,
  CalculationResult,
  PortionReviewResult,
} from '../calculation/types';
import type { CountPortionReviewResult } from '../calculation/countPortion';
import type { ConfirmationResult, IngredientReviewResult } from '../matching/types';
import type { AiNutrientContribution, AiNutrientSupplement } from '../aiContribution';

export const PHASE4_SESSION_VERSION = 'usda_phase4_session_v3';
export const PHASE4_STATE_VERSION = 'usda_phase4_state_v5';

/**
 * Canonical, value-based identity of a Phase 4 session's authority. It is a
 * deterministic projection of the authoritative `Phase4SessionMetadata`, so two
 * sessions built from the same manifest/records share an identity and ANY
 * authoritative change (bundle release, catalog identity/eligibility digest,
 * session/context/calculation version, nutrient map, membership counts, data
 * types) yields a different identity. It carries no new authority; it exists so
 * UI state can invalidate stale selections and previews when the session
 * authority changes even though the recipe identity is unchanged.
 */
export function phase4SessionIdentity(metadata: Phase4SessionMetadata): string {
  return sha256Hex(
    canonicalStringify({
      session_version: metadata.session_version,
      context_version: metadata.context_version,
      calculation_version: metadata.calculation_version,
      bundle_release: metadata.bundle_release,
      catalog_digest: metadata.catalog_digest,
      nutrient_map_version: metadata.nutrient_map_version,
      record_count: metadata.record_count,
      source_record_count: metadata.source_record_count,
      excluded_record_count: metadata.excluded_record_count,
      data_types: [...metadata.data_types],
    })
  );
}

/** Working bound on adapted recipe ingredients (mirrors Phase 3). */
export const MAX_PHASE4_INGREDIENTS = 200;

/**
 * Honest production-unavailability copy. Calm product wording; it is NOT an
 * error in the recipe itself.
 */
export const PHASE4_UNAVAILABLE_MESSAGE =
  'Advanced Nutrition requires a trusted local USDA data bundle. No source data are configured in this build.';

export const PHASE4_NOT_MEDICAL_ADVICE =
  'Advisory nutrition preview. Estimates only — not medical advice, not individualized dietary advice, and not a claim of complete nutritional coverage.';

export const PHASE4_UNCONFIGURED_LABEL = 'Source data unavailable';

/**
 * Phase 4.5B lazy local-bundle copy. Calm product language; the recipe is never
 * described as defective, no path/URL/exception/digest detail is exposed, and
 * success is never claimed before the locked bundle and genuine session exist.
 */
export const PHASE4_IDLE_MESSAGE = 'Trusted USDA source data are ready to load.';
export const PHASE4_LOADING_MESSAGE = 'Authenticating local USDA nutrition data…';
export const PHASE4_BUNDLE_FAILED_MESSAGE =
  'Advanced Nutrition could not authenticate its local USDA data.';
export const PHASE4_UNSUPPORTED_MESSAGE =
  'This browser cannot safely open the local USDA nutrition bundle.';
export const PHASE4_BUNDLE_RETRY_LABEL = 'Retry';

/** Fixed, bounded copy shown when a hostile/unreadable recipe fails adaptation. */
export const PHASE4_UNREADABLE_MESSAGE =
  "This recipe's ingredient data could not be read safely, so Advanced Nutrition is unavailable.";

/**
 * Phase 4.5C explicit total-weight fallback copy. This is a user-entered total
 * weight for one ingredient line — NOT a density.
 */
export const PHASE4_USER_MASS_LABEL = 'Enter total weight for this ingredient line';
export const PHASE4_USER_MASS_NOTE =
  'A user-entered total weight applies to this ingredient line only. It is not a density and is never saved.';
export const PHASE4_USER_MASS_CONFIRM_LABEL = 'Use this weight';
/**
 * Phase 0B direct-mass note. A line that already declares its own recipe mass
 * (g/kg/oz/lb) uses that authoritative recipe mass; the manual total-weight
 * fallback is deliberately not offered for it (the calculator refuses the
 * conflicting state closed rather than silently preferring one source).
 */
export const PHASE4_DIRECT_MASS_NOTE =
  'This ingredient line already declares a recipe weight, so the recipe weight is used. A manual total weight is not needed.';
export const PHASE4_PORTION_SECTION_LABEL = 'USDA source portions';
export const PHASE4_USER_MASS_SECTION_LABEL = 'Or enter a total weight';

// ---------------------------------------------------------------------------
// Failure taxonomy
// ---------------------------------------------------------------------------

export type Phase4FailureCode =
  | 'invalid_session'
  | 'invalid_request'
  | 'unsafe_request'
  | 'unknown_field'
  | 'not_available'
  | 'invalid_recipe'
  | 'invalid_servings'
  | 'invalid_selection'
  | 'stale_binding'
  | 'validation_error';

export const PHASE4_FAILURE_MESSAGE: Readonly<Record<Phase4FailureCode, string>> = Object.freeze({
  invalid_session: 'phase4_invalid_session',
  invalid_request: 'phase4_invalid_request',
  unsafe_request: 'phase4_unsafe_request',
  unknown_field: 'phase4_unknown_field',
  not_available: 'phase4_not_available',
  invalid_recipe: 'phase4_invalid_recipe',
  invalid_servings: 'phase4_invalid_servings',
  invalid_selection: 'phase4_invalid_selection',
  stale_binding: 'phase4_stale_binding',
  validation_error: 'phase4_validation_error',
});

export interface Phase4Failure {
  readonly code: Phase4FailureCode;
  /** Fixed, bounded, input-redacted message. Never echoes caller input. */
  readonly message: string;
}

export function phase4Failure(code: Phase4FailureCode): Phase4Failure {
  return Object.freeze({ code, message: PHASE4_FAILURE_MESSAGE[code] });
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export interface Phase4SessionMetadata {
  readonly session_version: string;
  readonly context_version: string;
  readonly calculation_version: string;
  readonly bundle_release: string;
  readonly catalog_digest: string;
  readonly nutrient_map_version: string;
  /** Eligible home-recipe records available to the matcher. */
  readonly record_count: number;
  /** Complete authenticated source-record count. */
  readonly source_record_count: number;
  /** Authenticated records excluded from home-recipe matching. */
  readonly excluded_record_count: number;
  readonly data_types: ReadonlyArray<UsdaDataType>;
}

/**
 * A genuine Phase 4 review session. Authority is lexically private; operations
 * resolve authority only for the exact receiver object, so a structural fake,
 * clone, spread, proxy, inherited object, wrapper, primitive, or `null` cannot
 * impersonate a genuine session.
 *
 * Public UI-facing operations expose only bounded review/display results and
 * user-intent operations — never canonical food records or mutable authority.
 */
export interface AdvancedNutritionSession {
  metadata(this: AdvancedNutritionSession): Phase4SessionMetadata;
  /** Bounded Phase 2 review outcome (candidate identities only). */
  reviewIngredient(this: AdvancedNutritionSession, raw: unknown): IngredientReviewResult;
  /** Bounded Phase 3 portion candidates for one matched food. */
  reviewPortions(this: AdvancedNutritionSession, fdcId: unknown): PortionReviewResult;
  /**
   * Bounded Phase 4.5E authenticated count-portion candidates for one matched
   * food. The optional `requirementHint` (closed count vocabulary) may only FILL
   * a missing unit/size of the recipe's own parsed count requirement; it never
   * supplies the amount.
   */
  reviewCountPortions(
    this: AdvancedNutritionSession,
    ingredient: unknown,
    fdcId: unknown,
    requirementHint?: unknown
  ): CountPortionReviewResult;
  /** User-intent confirmation/rejection against the genuine current catalog. */
  confirmMatch(
    this: AdvancedNutritionSession,
    review: unknown,
    selection: unknown
  ): ConfirmationResult;
  /** Explicit advisory calculation (never automatic). */
  calculate(this: AdvancedNutritionSession, request: unknown): CalculationResult;
  /**
   * User-directed manual USDA search over the SAME pinned bundle. Deterministic,
   * local, no network/AI. Returns bounded discovery results only; a selection
   * made from them is authenticated by the calculation engine.
   */
  searchFoods(
    this: AdvancedNutritionSession,
    rawQuery: unknown,
    limit?: unknown
  ): FoodSearchResultUnion;
}

export type AdvancedNutritionSessionResult =
  | { ok: true; session: AdvancedNutritionSession }
  | { ok: false; failure: Phase4Failure };

/**
 * One bounded result of a USER-DIRECTED manual USDA search. This is discovery
 * only: it never grants authority by itself. A selection built from it is
 * re-authenticated against the pinned bundle by the calculation engine.
 */
export interface FoodSearchResult {
  readonly fdc_id: number;
  readonly data_type: string;
  readonly description: string;
  readonly record_digest: string;
  readonly match_class: string;
  readonly has_portion: boolean;
  readonly portion_summary: string | undefined;
  readonly exact_fdc_id: boolean;
  readonly exact_description: boolean;
}

export type FoodSearchResultUnion =
  | {
      readonly ok: true;
      readonly query: string;
      readonly results: ReadonlyArray<FoodSearchResult>;
      /** Total full-catalog matches before the bounded limit. */
      readonly total: number;
      /** True when more matches exist than the returned bounded set. */
      readonly truncated: boolean;
      readonly limit: number;
    }
  | { readonly ok: false; readonly failure: Phase4Failure };

// ---------------------------------------------------------------------------
// Recipe adaptation
// ---------------------------------------------------------------------------

/** Minimal structural recipe-ingredient input (avoids a production coupling). */
export interface RecipeIngredientInput {
  readonly original?: string;
  readonly amount?: number | null;
  readonly unit?: string;
  readonly name?: string;
  readonly note?: string;
}

export interface AdaptedIngredient {
  readonly line_ref: string;
  readonly ingredient: {
    readonly original: string;
    readonly amount?: number | null;
    readonly unit?: string;
    readonly name?: string;
    readonly note?: string;
    readonly line_ref: string;
  };
}

// ---------------------------------------------------------------------------
// Review state
// ---------------------------------------------------------------------------

export type Phase4Status =
  | 'unavailable'
  | 'ready'
  | 'preview_current'
  | 'preview_stale'
  | 'invalid';

export type BasisMode = 'entire_recipe' | 'per_serving' | 'selected_servings';

/** Authoritative per-ingredient matching outcome shown to the user. */
export type ReviewOutcome =
  | 'matched_exact'
  | 'review_required'
  | 'unmatched'
  | 'qualitative'
  | 'invalid'
  | 'none_selected';

export interface Phase4CandidateView {
  readonly fdc_id: number;
  readonly data_type: UsdaDataType;
  readonly description: string;
  readonly match_class: string;
  readonly rank_evidence: string;
  /** Bounded portion-availability annotation for the current ingredient. */
  readonly portion_annotation: string;
}

export interface Phase4Row {
  readonly line_ref: string;
  readonly original_text: string;
  readonly outcome: ReviewOutcome;
  readonly query: string;
  readonly candidates: ReadonlyArray<Phase4CandidateView>;
  readonly review_digest: string | undefined;
  /** Present ONLY for an automatic unique-exact match. */
  readonly selected_fdc_id: number | undefined;
  /** The opaque Phase 2 review snapshot used for confirmation/calculation. */
  readonly review: unknown;
  readonly note: string | undefined;
}

export interface MatchChoice {
  readonly kind: 'candidate' | 'none' | 'manual';
  readonly fdc_id?: number;
  readonly review_digest: string;
  /**
   * True ONLY when the choice was made by the deterministic automatic analyzer
   * (`analyzeRecipe`), never by an explicit user edit. It is re-validated against
   * the deterministic confidence contract by the calculation engine, so it can
   * never forge automatic authority. Absent/false means an explicit user choice.
   */
  readonly automatic?: boolean;
  /**
   * Auditable assistant-directed selection. This is distinct from a human
   * `user_confirmed` selection and is only issued after the current user turn
   * authorizes SHISO to choose an authenticated source.
   */
  readonly selectionOrigin?: 'shiso_user_directed' | 'shiso_delegated';
  /**
   * Present ONLY for a `kind: 'manual'` selection (explicit user-directed manual
   * USDA search). The record digest and catalog digest bind the chosen record to
   * the authenticated pinned bundle; the calculation engine verifies them and
   * fails closed on a forged/stale/wrong-bundle selection.
   */
  readonly record_digest?: string;
  readonly catalog_digest?: string;
  /**
   * Display-only marker: this manual selection was found with AI-assisted
   * interpretation (the AI suggested a search phrase; the deterministic local
   * catalog + confidence contract selected the record). It carries NO extra
   * authority and is never persisted; the calculation re-authenticates the
   * selection exactly like any other manual choice.
   */
  readonly aiAssisted?: boolean;
  /**
   * True ONLY for an AI-assisted DETERMINISTIC acceptance: the deterministic
   * matcher independently accepted the genuine pinned-USDA record after an AI
   * search phrase. This is an AUTOMATIC match (`auto_confirmed`), NOT
   * human-reviewed authority (`user_confirmed`). It is not preserved by
   * Re-analyze as a reviewed decision.
   */
  readonly aiAccepted?: boolean;
  /**
   * DISPLAY-ONLY provenance for the AI-first workflow: the model evaluated the
   * ACTUAL bounded USDA candidate records and proposed this one, and local
   * deterministic verification (record authenticity + source constraints)
   * accepted it. It carries NO extra authority; the calculator re-authenticates
   * the manual selection exactly like any other. Never persisted by Apply.
   */
  readonly aiFirst?: boolean;
  /** DISPLAY-ONLY culinary comparison from the pass-2 decision. Never authority. */
  readonly aiFirstJustification?: string;
  /** DISPLAY-ONLY remaining difference/uncertainty from the pass-2 decision. */
  readonly aiFirstUncertainty?: string;
  /**
   * Display-only human-readable description for a manual selection. Never
   * authority; the calculation engine resolves the description from the
   * authenticated record it verifies.
   */
  readonly description?: string;
}

export interface PortionChoice {
  readonly fdc_id: number;
  readonly portion_index: number;
  readonly selection: unknown;
  readonly review: unknown;
  /**
   * True ONLY when the deterministic analyzer auto-selected this authenticated
   * portion. Display-only provenance; it carries no authority (the calculator
   * independently re-verifies the selection). Absent/false means an explicit
   * user selection.
   */
  readonly automatic?: boolean;
}

/** An explicitly reviewed authenticated count-portion selection (`count_portion`). */
export interface CountPortionChoice {
  readonly fdc_id: number;
  readonly portion_index: number;
  readonly selection: unknown;
  readonly review: unknown;
  /** True ONLY when the deterministic analyzer auto-selected this count portion. */
  readonly automatic?: boolean;
  /**
   * Display-only marker: the count IDENTITY (e.g. `clove`) was interpreted with
   * AI assistance, but the mass comes exclusively from the authenticated USDA
   * portion the deterministic calculator independently re-verifies. It carries
   * NO extra authority, is never persisted, and does NOT make the choice
   * user-confirmed.
   */
  readonly aiAssisted?: boolean;
  /**
   * Bounded advisory count-identity hint that accompanied this selection (closed
   * count vocabulary). It is working-state input to the calculator so the
   * candidate-set digest can be re-derived; it never contains an amount/mass.
   */
  readonly countRequirementHint?: { readonly unit: string | null; readonly size: string | null };
}

/** An explicit user-entered total weight for one ingredient line (`user_mass`). */
export interface UserMassChoice {
  readonly fdc_id: number;
  readonly quantity: number;
  readonly unit: 'g' | 'oz' | 'lb';
  readonly selection: unknown;
}

/**
 * A verified Kitchen Codex household-portion choice (`household_portion`). It is
 * the LOWEST mass authority (below direct mass, user mass, USDA source portion,
 * and USDA count portion) and is created only from the authenticated Phase 5
 * registry through the deterministic resolver. The calculator independently
 * re-derives and re-verifies the selection; the working state is never trusted.
 */
export interface HouseholdPortionChoice {
  /** Bound USDA FDC id the household record applies to. */
  readonly fdc_id: number;
  /** Canonical household record key (`food_key|unit|size|state`). */
  readonly record_key: string;
  /** Registry authority class (`usda_derived` | `bounded_estimate`). */
  readonly authority_class: string;
  /** Resolved grams for the recipe quantity (display/evidence only). */
  readonly resolved_grams: number;
  /** The closed, digest-bound household selection verified by the calculator. */
  readonly selection: unknown;
  /** True ONLY when the deterministic analyzer auto-selected this choice. */
  readonly automatic?: boolean;
  /**
   * Display-only marker: the household unit/size/state WORDING was interpreted
   * with AI assistance, but the mass comes exclusively from the authenticated
   * Kitchen Codex household registry record the deterministic core builder and
   * calculator independently re-derive and re-verify. It carries NO extra
   * authority, is never persisted, and does NOT make the choice user-confirmed.
   */
  readonly aiAssisted?: boolean;
  /**
   * Bounded advisory household-requirement hint that accompanied this selection
   * (closed unit/size/state vocabulary). It is working-state input to the
   * calculator so the exact-key lookup and selection binding can be re-derived;
   * it never contains an amount/mass and is never persisted.
   */
  readonly householdRequirementHint?: {
    readonly unit: string | null;
    readonly size: string | null;
    readonly state: string | null;
  };
}

/**
 * A BOUNDED AI MASS ESTIMATE working choice (AI-3). The LOWEST mass authority:
 * it is never written while any other mass source exists, and the user may
 * replace it at any time.
 *
 * It carries LOCAL, already-authenticated evidence only. The model never
 * authors the identity (the fdc id and digests are bound from the CURRENT
 * authenticated match), never authors the grams used for calculation (that is
 * the locally derived midpoint), and never authors nutrients.
 */
/**
 * The sanitized bounded RANGE an estimate contributes, before it is bound to a
 * line identity. It is deliberately identity-free: a range can never imply an
 * FDC id, a portion, a nutrient or a persistence authority.
 */
export interface AiEstimateRangeEvidence {
  /** The sanitized bounded range (never a bare scalar). */
  readonly lower_grams: number;
  readonly upper_grams: number;
  /** Locally derived deterministic midpoint; the calculation value. */
  readonly representative_grams: number;
  /** AI-3 v1 accepts only the deterministic midpoint policy. */
  readonly representative_policy: 'midpoint';
  /** Always the weaker, visibly-distinct estimate provenance class. */
  readonly provenance: 'ai_estimate';
}

export interface AiEstimateChoice extends AiEstimateRangeEvidence {
  /** The already-authenticated USDA identity this estimate is bound to. */
  readonly fdc_id: number;
  /** Current record/review binding copied from the authenticated match. */
  readonly record_digest: string;
  readonly review_digest: string;
  /**
   * LOCAL snapshot binding: a digest of the semantic inputs the estimate was
   * derived from (line text, parsed quantity semantics, identity, record/review
   * binding, bundle/catalog and recipe/session identity). It NEVER reaches the
   * model, the transport body, persistence or Apply. A changed snapshot means
   * the estimate is stale and must not be applied.
   */
  readonly snapshot_binding: string;
  /**
   * The Phase 3 `ai_estimate_selection` for this line, built at acceptance time
   * from the authenticated dry-run evidence (identity, record digest, bundle and
   * ingredient identity digest). The calculator re-derives the identity, the
   * bounds and the midpoint from it; it is never model-authored and it is never
   * persisted.
   */
  readonly selection: AiEstimateSelection;
  /** Bounded display-only metadata; never persisted. */
  readonly evidence_absent_reason?: string;
  /** Display-only marker: an AI estimate was accepted for this line. */
  readonly aiAssisted?: true;
}

export interface Phase4State {
  readonly version: string;
  readonly status: Phase4Status;
  readonly recipeKey: string | null;
  /** Canonical authority identity of the session that owns this state. */
  readonly sessionIdentity: string | null;
  readonly baseServings: number;
  readonly rows: ReadonlyArray<Phase4Row>;
  readonly matches: Readonly<Record<string, MatchChoice>>;
  readonly portions: Readonly<Record<string, PortionChoice>>;
  readonly countPortions: Readonly<Record<string, CountPortionChoice>>;
  readonly userMasses: Readonly<Record<string, UserMassChoice>>;
  readonly householdPortions: Readonly<Record<string, HouseholdPortionChoice>>;
  /** BOUNDED AI mass estimates (AI-3, lowest mass authority). */
  readonly aiEstimates?: Readonly<Record<string, AiEstimateChoice>>;
  /**
   * Justified edible-yield assumptions over authored purchased mass. A yield
   * is a transformation of direct mass, never a competing mass claim.
   */
  readonly edibleYields?: Readonly<Record<string, EdibleYieldChoice>>;
  /**
   * ASA-06 post-mass cooking contribution adjustments (one per line) and
   * explicit unresolved cooking-retention limitations (partial coverage).
   */
  readonly cookingAdjustments?: Readonly<Record<string, CookingAdjustmentChoice>>;
  readonly cookingAdjustmentIssues?: Readonly<Record<string, CookingAdjustmentIssueChoice>>;
  readonly aiNutrition?: { readonly recipe_key: string; readonly servings: number; readonly contributions: ReadonlyArray<AiNutrientContribution>; readonly supplements?: ReadonlyArray<AiNutrientSupplement> };
  readonly basis: BasisMode;
  readonly selectedServings: number;
  readonly preview: AdvisoryNutritionPreview | null;
  readonly previewKey: string | null;
  readonly failure: Phase4Failure | null;
  readonly operationSeq: number;
}

/**
 * One accepted edible-yield assumption. Every field is application-derived from
 * authenticated evidence; the model supplies only a bounded percentage and a
 * rationale through the authorized capability.
 */
export interface EdibleYieldChoice {
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly review_digest: string;
  /** Authored purchased mass the assumption applies to. */
  readonly purchased_grams: number;
  readonly yield_percent: number;
  /** Derived edible/consumed mass (validated by the calculator). */
  readonly edible_grams: number;
  readonly basis: 'shiso_estimate' | 'authenticated_source';
  /** Disclosed, bounded rationale stored with the working review. */
  readonly rationale: string;
  /** Local binding of the semantic inputs; never sent to a model. */
  readonly snapshot_binding: string;
  /** The Phase 3 selection re-verified by the calculator. */
  readonly selection: import('../calculation/types').EdibleYieldSelection;
}

/**
 * One accepted ASA-06 post-mass cooking contribution adjustment. The numeric
 * evidence is rebuilt through the genuine calculation dry-run; the model never
 * supplies these bindings or grams directly.
 */
export interface CookingAdjustmentChoice {
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly review_digest: string;
  /** Resolved source/edible mass before the cooking adjustment. */
  readonly source_grams: number;
  readonly retention_percent: number;
  /** Derived source_grams × retention_percent / 100 (re-verified). */
  readonly consumed_grams: number;
  readonly basis: 'owner_measurement' | 'authenticated_reference' | 'sourced_reference' | 'shiso_estimate';
  readonly rationale: string;
  readonly limitations?: string;
  readonly snapshot_binding: string;
  readonly selection: import('../calculation/types').CookingAdjustmentSelection;
}

/** One explicit unresolved cooking-retention limitation for a line. */
export interface CookingAdjustmentIssueChoice {
  readonly fdc_id: number;
  readonly record_digest: string;
  readonly source_grams: number;
  readonly reason: string;
  readonly snapshot_binding: string;
  readonly selection: import('../calculation/types').CookingAdjustmentIssueSelection;
}

export type Phase4Action =
  | {
      readonly type: 'initialize';
      readonly recipeKey: string;
      /** Canonical session authority identity (`phase4SessionIdentity`). */
      readonly sessionIdentity: string;
      readonly rows: ReadonlyArray<Phase4Row>;
      readonly baseServings: number;
    }
  | { readonly type: 'reset' }
  | { readonly type: 'select_match'; readonly lineRef: string; readonly choice: MatchChoice }
  | { readonly type: 'select_portion'; readonly lineRef: string; readonly choice: PortionChoice }
  | { readonly type: 'clear_portion'; readonly lineRef: string }
  | {
      readonly type: 'select_count_portion';
      readonly lineRef: string;
      readonly choice: CountPortionChoice;
    }
  | { readonly type: 'clear_count_portion'; readonly lineRef: string }
  | { readonly type: 'select_user_mass'; readonly lineRef: string; readonly choice: UserMassChoice }
  | {
      readonly type: 'select_ai_estimate';
      readonly lineRef: string;
      readonly choice: AiEstimateChoice;
    }
  | { readonly type: 'clear_ai_estimate'; readonly lineRef: string }
  | { readonly type: 'accept_ai_nutrition'; readonly recipeKey: string; readonly servings: number; readonly contributions: ReadonlyArray<AiNutrientContribution>; readonly supplements?: ReadonlyArray<AiNutrientSupplement> }
  | { readonly type: 'clear_ai_nutrition' }
  | { readonly type: 'clear_user_mass'; readonly lineRef: string }
  | {
      readonly type: 'select_household_portion';
      readonly lineRef: string;
      readonly choice: HouseholdPortionChoice;
    }
  | { readonly type: 'clear_household_portion'; readonly lineRef: string }
  | { readonly type: 'set_basis'; readonly basis: BasisMode }
  | { readonly type: 'set_servings'; readonly value: unknown }
  | {
      /**
       * Reconstructs the working review from a saved Advanced result for an
       * unchanged recipe. Unlike `select_*`, this does not mark the working
       * review dirty and does not invalidate a preview (there is none yet).
       */
      readonly type: 'hydrate';
      readonly aiEstimates?: Readonly<Record<string, AiEstimateChoice>>;
      readonly matches: Readonly<Record<string, MatchChoice>>;
      readonly portions: Readonly<Record<string, PortionChoice>>;
      readonly countPortions: Readonly<Record<string, CountPortionChoice>>;
      readonly userMasses: Readonly<Record<string, UserMassChoice>>;
      readonly householdPortions: Readonly<Record<string, HouseholdPortionChoice>>;
      readonly edibleYields?: Readonly<Record<string, EdibleYieldChoice>>;
      readonly cookingAdjustments?: Readonly<Record<string, CookingAdjustmentChoice>>;
      readonly cookingAdjustmentIssues?: Readonly<Record<string, CookingAdjustmentIssueChoice>>;
      readonly aiNutrition?: { readonly recipe_key: string; readonly servings: number; readonly contributions: ReadonlyArray<AiNutrientContribution>; readonly supplements?: ReadonlyArray<AiNutrientSupplement> };
    }
  | {
      /**
       * Applies the deterministic analyzer result atomically: every automatic
       * match/portion selection plus the advisory preview it produced. The
       * preview was computed by the analyzer through the genuine session, so no
       * separate calculation round-trip is required.
       */
      readonly type: 'apply_analysis';
      readonly aiEstimates?: Readonly<Record<string, AiEstimateChoice>>;
      readonly matches: Readonly<Record<string, MatchChoice>>;
      readonly portions: Readonly<Record<string, PortionChoice>>;
      readonly countPortions: Readonly<Record<string, CountPortionChoice>>;
      /** Verified household-portion choices produced by the analyzer. */
      readonly householdPortions: Readonly<Record<string, HouseholdPortionChoice>>;
      /**
       * User-entered total weights preserved across a Re-analyze. Absent for a
       * plain analyzer run (the reducer then clears them).
       */
      readonly userMasses?: Readonly<Record<string, UserMassChoice>>;
      readonly edibleYields?: Readonly<Record<string, EdibleYieldChoice>>;
      readonly cookingAdjustments?: Readonly<Record<string, CookingAdjustmentChoice>>;
      readonly cookingAdjustmentIssues?: Readonly<Record<string, CookingAdjustmentIssueChoice>>;
      readonly preview: AdvisoryNutritionPreview | undefined;
    }
  | {
      /**
       * Replaces the line-keyed cooking contribution adjustments and unresolved
       * cooking-retention limitations in one authoritative working-state step.
       * The calculator independently validates every entry; this action only
       * stores application-built choices for rows that still exist.
       */
      readonly type: 'set_cooking_adjustments';
      readonly cookingAdjustments: Readonly<Record<string, CookingAdjustmentChoice>>;
      readonly cookingAdjustmentIssues?: Readonly<Record<string, CookingAdjustmentIssueChoice>>;
    }
  | { readonly type: 'clear_cooking_adjustment'; readonly lineRef: string }
  | {
      /**
       * Records ONE justified edible-yield assumption over the authored direct
       * mass. It clears every competing non-direct mass choice for the line so
       * the same assumption can never be applied twice.
       */
      readonly type: 'set_edible_yield';
      readonly lineRef: string;
      readonly choice: EdibleYieldChoice;
    }
  | {
      readonly type: 'clear_edible_yield';
      readonly lineRef: string;
    }
  | {
      readonly type: 'preview_succeeded';
      readonly seq: number;
      readonly recipeKey: string;
      readonly preview: AdvisoryNutritionPreview;
    }
  | { readonly type: 'preview_failed'; readonly seq: number; readonly failure: Phase4Failure }
  | { readonly type: 'dismiss_failure' };

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

export interface NutrientGroup {
  readonly id: string;
  readonly label: string;
  readonly nutrients: ReadonlyArray<NutrientId>;
}

export interface DisplayNutrient {
  readonly nutrient: NutrientId;
  readonly label: string;
  readonly unit: CanonicalUnit;
  /** Canonical display unit text (`µg`, `µg RAE`, `mg NE`, `µg DFE`, ...). */
  readonly unit_label: string;
  /** Derived amount for the current basis, or undefined when missing. */
  readonly amount: number | undefined;
  readonly explicit_zero: boolean;
  readonly coverage: 'complete' | 'partial' | 'missing';
  readonly covered_ingredient_count: number;
  readonly measurable_ingredient_count: number;
  readonly percent_daily_value:
    | { readonly available: true; readonly percent: number; readonly standard: string }
    | { readonly available: false; readonly reason: string };
}

export interface IngredientEvidenceView {
  readonly line_ref: string;
  readonly original_text: string;
  readonly outcome: string;
  readonly match_status: string;
  readonly user_confirmed: boolean;
  readonly fdc_id: number | undefined;
  readonly mass_source: string | undefined;
  readonly resolved_grams: number | undefined;
  /** ASA-06 resolved post-mass cooking contribution adjustment evidence. */
  readonly cooking_adjustment?: {
    readonly source_grams: number;
    readonly retention_percent: number;
    readonly consumed_grams: number;
    readonly basis: string;
  };
  /** ASA-06 unresolved cooking-retention limitation (line contributes nothing). */
  readonly cooking_adjustment_issue?: string;
  /** Actionable purchased-versus-edible basis uncertainty, if unresolved. */
  readonly mass_basis_issue?: string;
  readonly portion_index: number | undefined;
  readonly count_ingredient_amount: number | undefined;
  readonly count_portion_amount: number | undefined;
  readonly count_gram_weight: number | undefined;
  readonly count_unit: string | undefined;
  readonly count_size: string | undefined;
  readonly count_deterministic: boolean | undefined;
  readonly user_mass_quantity: number | undefined;
  readonly user_mass_unit: string | undefined;
  /** Verified household-portion evidence (present only for `household_portion`). */
  readonly household_unit: string | undefined;
  readonly household_size_class: string | undefined;
  readonly household_requires_state: string | undefined;
  readonly household_authority_class: string | undefined;
  readonly contributing_nutrients: ReadonlyArray<NutrientId>;
}

export interface CoverageSummary {
  readonly status: 'complete' | 'partial' | 'unresolved';
  readonly unresolved_count: number;
  readonly total_ingredients: number;
}
