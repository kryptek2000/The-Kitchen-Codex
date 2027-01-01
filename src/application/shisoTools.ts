/**
 * The Kitchen Codex — SHISO capabilities (browser side).
 *
 * Every capability SHISO can request is executed HERE, in the browser, against
 * the genuine authorities:
 *
 *   - the current recipe and Advanced Nutrition working state, which the
 *     application already owns;
 *   - the authenticated pinned USDA bundle, which is composed and verified in
 *     the browser and which no server module can read.
 *
 * This split is the whole safety story. The model asks; this module does. It
 * returns BOUNDED, VERIFIED observations and never invents one. In particular:
 *
 *   - a food identity always comes from `session.searchFoods` /
 *     `session.reviewIngredient`, never from the model;
 *   - a gram weight always comes from an authenticated portion record, never
 *     from a model number;
 *   - a record that has no usable portion is reported as exactly that, so SHISO
 *     can explain the limitation instead of inventing a number.
 *
 * Every network/analysis call is delegated through an application port owned by
 * the surface that holds the live review. No tool can write to disk or reach the
 * Vault; `complete_nutrition` only prepares proposals in the UNSAVED review.
 */

import {
  SHISO_LIMITS,
  type ShisoAnalysisOutcome,
  type ShisoNutritionCorrectionsOutcome,
  type ShisoNutritionCorrectionIntent,
  type ShisoNutritionIngredientCorrectionOutcome,
  type ShisoNutritionSourceSelectionOutcome,
  type ShisoCookingAdjustmentOutcome,
  type ShisoCookingRetentionProposalOutcome,
  type ShisoObservation,
  type ShisoObservationFailureCode,
  type ShisoRecipeEditOutcome,
  type ShisoRecipeScaleOutcome,
  type ShisoRecipeSaveOutcome,
  type ShisoRecipeDraftOutcome,
  type ShisoToolArgs,
  type ShisoIngredientEditArgs,
  type ShisoCulinaryResearchResult,
  type ShisoRecipeDiscoveryCandidate,
  type ShisoRecipeDiscoveryResult,
  type ShisoRecipeImportChoiceView,
  type ShisoRecipeImportOutcome,
  type ShisoMealPlanEditArgs,
  type ShisoShoppingExtraItem,
  type ShisoKitchenContextOutcome,
  type ShisoMealPlanUpdateOutcome,
  type ShisoShoppingOutcome,
  type ShisoCookingOutcome,
  type ShisoTimerOutcome,
} from '../core/shiso/protocol';

import { buildKitchenTask } from './shisoKitchenTask';
import {
  cookingEvidenceBindingMatchesForTarget,
  type ShisoCookingEvidenceBinding,
} from '../core/shiso/cookingEvidenceBinding';
import {
  prohibitedTurnOperation,
  type ShisoTurnRestrictions,
} from '../core/shiso/turnRestrictions';
import {
  requiredNutritionExecutionScopes,
} from '../core/shiso/nutritionExecutionAuthority';
import { captureCookingEvidenceFromToolContext } from './shisoCookingEvidence';
import { runBatchInvestigation } from '../core/shiso/batchInvestigation';
import { normalizeCanonicalPath } from '../core/recipeIdentity';
import { normalizeGeneratedRecipeDraft, type GeneratedRecipeDraft } from '../schema/generatedRecipe';

import {
  adaptRecipe,
  analyzeRecipe,
  candidateIdentityVerdict,
  projectCulinaryIngredient,
  projectIngredientAlternatives,
  selectDeterministicVolumePortionIndex,
  type AdvancedNutritionSession,
} from '../core/nutritionV2/phase4';
import { buildPortionChoice } from '../core/nutritionV2/phase4/portion';
import {
  buildBrandedContribution,
  type BrandedLookupTarget,
  type UsdaBrandedFoodCandidate,
} from '../core/nutritionV2/brandedFoods';
import type { LiveRowState } from '../core/nutritionV2/phase4/liveRow';
import { bestEffortDiscoveryCandidates, completionLookupTarget } from '../core/nutritionV2/phase4/rows';
import { sumNutrientSupplements, validateAiNutrientSupplements, type AiNutrientContribution, type AiNutrientSupplement } from '../core/nutritionV2/aiContribution';
import { NUTRIENT_REGISTRY, type NutrientId } from '../core/nutritionV2/nutrients';
import { deriveNutritionCoverage, nutritionCoverageSummary, type EffectiveNutritionLine, type NutritionCoverage, type ShisoNutrientCoverageEntry } from '../core/shiso/nutritionCoverage';
import {
  buildSavedNutritionObservation,
  buildWorkingNutritionObservation,
  compactNutritionObservation,
  roundObservationTotalsForPresentation,
  type ShisoNutritionObservation,
} from './shisoNutritionObservation';
import type { ResearchTarget } from '../core/nutritionV2/aiResearch';
import type { AdvisoryNutritionPreview } from '../core/nutritionV2/calculation/types';
import {
  shisoRecipeRevision,
  shisoVaultScopeFingerprint,
  type ShisoVaultCapability,
  type ShisoVaultInvestigationRequest,
} from './shisoVaultCapabilities';
import type { ShisoKitchenCapability } from './shisoKitchen';

export interface ShisoBrandedSearchOutcome {
  readonly ok: boolean;
  readonly candidates?: ReadonlyArray<UsdaBrandedFoodCandidate>;
  readonly message?: string;
  readonly code?: string;
}

export interface ShisoNutrientGapFocus {
  readonly line_ref: string;
  readonly unknown_nutrients: readonly string[];
}

export interface ShisoAiNutritionOptions {
  /** Default true. Gap-fill passes set false and let completeNutrition merge once. */
  readonly apply?: boolean;
  readonly nutrientGapFocus?: readonly ShisoNutrientGapFocus[];
  /**
   * ACI-01: exact still-unresolved line refs. The whole recipe remains the
   * estimate context; the provider is asked to return contributions only for
   * these lines, keeping the bounded response (and latency) proportional to
   * the real gap instead of the full recipe size.
   */
  readonly targetLineRefs?: readonly string[];
}

export interface ShisoImageGenerationOutcome {
  readonly ok: boolean;
  readonly status: 'preview' | 'confirmation_required' | 'generating' | 'saved' | 'error';
  readonly message: string;
  readonly provider?: string;
  readonly model?: string;
  readonly costLabel?: string;
  readonly requiresConfirmation?: boolean;
  /** ASA-04A: exact application-resolved batch summary (titles only). */
  readonly targetCount?: number;
  readonly targets?: readonly string[];
  readonly operation?: 'generate' | 'replace';
}

export interface ShisoImageLocalizationOutcome {
  readonly ok: boolean;
  readonly status: 'localized' | 'partial' | 'declined' | 'error';
  readonly message: string;
  readonly code?: 'image_localization_unavailable' | 'image_localization_declined' | 'image_task_rejected' | 'stale_recipe' | 'unsupported';
  readonly results?: ReadonlyArray<{
    readonly recipe_id: string;
    readonly title: string;
    readonly status: 'localized' | 'failed';
    readonly reason?: string;
  }>;
}

export interface ShisoExternalResearchOutcome {
  readonly ok: boolean;
  readonly contributions?: ReadonlyArray<AiNutrientContribution>;
  readonly sources?: ReadonlyArray<{ readonly title: string; readonly url: string }>;
  readonly skipped?: ReadonlyArray<{ readonly line_ref: string; readonly reason: string }>;
  readonly message?: string;
  readonly code?: string;
}

/** Everything a capability may read. Supplied by the application, never the model. */
export interface ShisoToolContext {
  /** Application-owned, read-only Vault capabilities. Absent fails closed. */
  readonly vault?: ShisoVaultCapability;
  /** ACI-05 application-owned kitchen coordination capability. */
  readonly kitchen?: ShisoKitchenCapability | undefined;
  /** App-shell handoff that binds a selected capability recipe to the normal
   * recipe/review owner. The capability itself remains read-only. */
  readonly onVaultRecipeSelected?: ((recipeId: string) => void) | undefined;
  /** Live status of the existing authenticated USDA bundle controller. */
  readonly catalogueStatus?: 'idle' | 'loading' | 'ready' | 'failed' | 'unsupported';
  readonly session: AdvancedNutritionSession | null;
  readonly recipe: {
    /**
     * Canonical recipe/Vault identity, distinct from the ingredient-content
     * revision represented by each ingredient `line_ref`.
     */
    readonly identity?: string;
    readonly title: string;
    readonly description?: string;
    readonly servings: number | null;
    readonly category?: string;
    readonly cuisine?: string;
    readonly difficulty?: string;
    readonly tags?: readonly string[];
    readonly prepTime?: string;
    readonly cookTime?: string;
    readonly totalTime?: string;
    readonly ingredients: ReadonlyArray<{
      readonly text: string;
      readonly name: string;
      readonly amount?: number | null;
      readonly unit?: string;
      readonly preparation?: string;
      /** H-2 stable handle for edits; null when the recipe cannot be adapted. */
      readonly line_ref?: string | null;
    }>;
    readonly instructions: ReadonlyArray<{ readonly text: string; readonly step_ref?: string }>;
  } | null;
  readonly nutrition: {
    readonly rows: ReadonlyArray<LiveRowState>;
    /** The current Phase 4 review rows, including authenticated review digests. */
    readonly reviewRows?: ReadonlyArray<import('../core/nutritionV2/phase4').Phase4Row>;
    readonly aiContributions?: ReadonlyArray<AiNutrientContribution>;
    readonly summary: string | null;
    readonly unsaved: boolean;
    /** True when this review has been applied to the unsaved working recipe. */
    readonly workingCopyApplied?: boolean;
    /** Canonical ingredient digest of the open review, when available. */
    readonly recipeDigest?: string | null;
    /** Canonical review/recipe binding fields, when the owner publishes them. */
    readonly recipeKey?: string | null;
    readonly sessionIdentity?: string | null;
    /** Current review/session identity (same canonical binding as Apply). */
    readonly reviewIdentity?: string;
    /** Authoritative source/review revision excluding cooking adjustments. */
    readonly reviewRevision?: string | null;
    /** Whole-recipe 34-nutrient coverage from the existing calculated preview. */
    readonly nutrientCoverage?: ReadonlyArray<ShisoNutrientCoverageEntry>;
    /** Accepted supplemental AI estimates for source-backed nutrient gaps. */
    readonly nutrientSupplements?: ReadonlyArray<AiNutrientSupplement>;
    /** The EXISTING calculated preview; totals are projected, never recalculated. */
    readonly preview?: AdvisoryNutritionPreview | null;
  } | null;
  /**
   * Live canonical COMMITTED recipe owner for SAVED nutrition. This reads the
   * application's committed state at tool-call time, so a save completed earlier
   * in the SAME conversation turn is visible immediately. It must never return
   * the applied working draft. Absent means no live saved-nutrition owner; the
   * tool falls back to the bounded recipe view (never to invented values).
   */
  readonly getSavedNutritionRecipe?: (() => unknown | null) | undefined;
  /**
   * Canonical identity of the committed recipe returned by
   * `getSavedNutritionRecipe`. The identity is stable across ingredient-content
   * revisions, so a saved nutrition block for the same bound recipe remains
   * readable after an authorized correction. Absent on legacy/isolated
   * surfaces; the tool then retains the stricter line-handle check.
   */
  readonly getSavedNutritionRecipeIdentity?: (() => string | null) | undefined;
  /**
   * SINC-3 ports. They are supplied by the surface that owns the live review
   * and the existing Advanced Nutrition transports. Absent means the
   * corresponding source is unavailable; Shiso reports that honestly and
   * continues with the next stage instead of inventing evidence.
   */
  readonly searchBrandedFoods?: ((args: {
    readonly lineRef: string;
    readonly query: string;
    readonly signal?: AbortSignal;
  }) => Promise<ShisoBrandedSearchOutcome>) | undefined;
  readonly researchNutrition?: ((args: {
    readonly targets: ReadonlyArray<ResearchTarget>;
    readonly lineRefs: ReadonlyArray<string>;
    readonly lineTextByRef: Readonly<Record<string, string>>;
    readonly signal?: AbortSignal;
  }) => Promise<ShisoExternalResearchOutcome>) | undefined;
  /**
   * ACI-04 bounded culinary research port. Registered by the surface that owns
   * the authenticated network transport. Absent means research is unavailable;
   * Shiso must say so and answer from its own knowledge instead of inventing
   * evidence. The port is read-only and cannot edit or save.
   */
  readonly researchCulinary?: ((args: {
    readonly question: string;
    readonly aspects?: ReadonlyArray<string>;
    readonly context?: string;
    readonly signal?: AbortSignal;
  }) => Promise<ShisoCulinaryResearchResult>) | undefined;
  /**
   * KCI-01 bounded provider-backed recipe discovery port. Registered by the
   * surface that owns the authenticated network transport. It returns search
   * candidates ONLY and never extracts, imports or saves.
   */
  readonly discoverRecipes?: ((args: {
    readonly query: string;
    readonly maxResults?: number;
    readonly signal?: AbortSignal;
  }) => Promise<ShisoRecipeDiscoveryResult>) | undefined;
  /**
   * KCI-01 application-owned import port. Resolves candidate identity or an
   * owner-supplied direct URL, runs the existing Recipe Grabber extraction and
   * installs an UNSAVED imported working recipe. Never persists to the Vault.
   */
  readonly importRecipe?: ((args: {
    readonly candidateId?: string;
    readonly url?: string;
    readonly signal?: AbortSignal;
    /** Automated discovery requires a complete extraction; manual imports may preserve incomplete drafts. */
    readonly requireComplete?: boolean;
  }) => Promise<ShisoRecipeImportOutcome>) | undefined;
  /**
   * Application-owned policy flag for automated candidate imports. Never
   * model-supplied; when true the import port rejects incomplete extractions so
   * bounded fallback can try the next cited candidate.
   */
  readonly requireCompleteRecipeImport?: boolean | undefined;
  /** Accepts prepared contributions into the UNSAVED working review. */
  readonly acceptNutritionContributions?:
    | ((contributions: ReadonlyArray<AiNutrientContribution>, supplements?: ReadonlyArray<AiNutrientSupplement>) => boolean)
    | undefined;
  /** Current eligible line refs, owned by the Advanced Nutrition review. */
  readonly researchEligibleRefs?: ReadonlyArray<string> | undefined;
  readonly brandedEligibleRefs?: ReadonlyArray<string> | undefined;
  /**
   * Runs the EXISTING Advanced Nutrition analysis through the component that
   * owns it. Registered by that owner; absent means Advanced Nutrition is not
   * open, and SHISO says so instead of simulating a result.
   */
  readonly runAnalysis?: ((signal?: AbortSignal) => Promise<ShisoAnalysisOutcome>) | undefined;
  /**
   * NSR-01: when the shell owns a synchronous independent SHISO nutrition
   * review controller, SHISO must initialize/use that single authoritative
   * owner for every nutrition mutation instead of the mounted card's
   * React-lagged reducer state.
   */
  readonly preferIndependentNutritionOwner?: boolean | undefined;
  /** Structured whole-recipe or nutrient-gap AI contribution pass, independently validated by the application. */
  readonly runAiNutrition?: ((signal?: AbortSignal, options?: ShisoAiNutritionOptions) => Promise<{ readonly ok: boolean; readonly contributions?: readonly AiNutrientContribution[]; readonly totals?: Readonly<Record<string, unknown>>; readonly message?: string }>) | undefined;
  /**
   * H-1F. Loads the authenticated USDA bundle through the EXISTING application
   * controller (`useAdvancedNutritionBundle().load`).
   *
   * This is not a new authority and not a bypass: it is the very same button the
   * user would press. The application deliberately NEVER loads the catalogue at
   * startup, which is precisely why "generate nutrition" failed from the recipe
   * page. Offering this lets SHISO clear the one genuine prerequisite itself
   * instead of failing and telling the user to go and do it.
   */
  readonly loadBundle?: (() => Promise<AdvancedNutritionSession | null | void>) | undefined;
  /**
   * H-2. Applies structured ingredient edits to the UNSAVED working recipe
   * through the application's own editor/state owner. Registered by that owner;
   * absent means no recipe surface is mounted, and Shiso reports that honestly
   * instead of pretending a change happened.
   */
  readonly applyIngredientEdits?:
    | ((edits: readonly ShisoIngredientEditArgs[]) => Promise<ShisoRecipeEditOutcome>)
    | undefined;
  /**
   * ACI-03. Scales the CURRENT saved recipe or unsaved working copy through the
   * application's own working-copy owner. The port performs the deterministic
   * scaling and returns the new recipe value; nothing is persisted here.
   */
  readonly scaleRecipe?:
    | ((args: {
        readonly targetServings: number;
        readonly adjustments: readonly import('../core/shiso/protocol').ShisoRecipeScaleAdjustmentArgs[];
        readonly instructionEdits: readonly import('../core/shiso/protocol').ShisoRecipeInstructionEditArgs[];
      }) => Promise<ShisoRecipeScaleOutcome>)
    | undefined;
  /**
   * NUT-INTEL-01-F1. Trusted NUTRITION-specific ingredient correction. The owner
   * captures the exact before text, creates the immutable pre-Apply operation,
   * writes only the corrected working copy and recalculates the nutrition review.
   * It never applies or saves.
   */
  readonly correctNutritionIngredient?:
    | ((input: {
        readonly line_ref: string;
        readonly corrected_text: string;
        readonly authorization_id?: string;
      }) => Promise<ShisoNutritionIngredientCorrectionOutcome>)
    | undefined;
  /** F3: issue a one-use grant for an exact user-affirmed correction. */
  readonly issueCorrectionAuthorization?:
    | ((intent: ShisoNutritionCorrectionIntent) => string | null)
    | undefined;
  /** Internal per-turn grant id injected by the conversation runner, not the model. */
  trustedCorrectionGrantId?: string | undefined;
  /** Internal primitive current-turn operation restrictions; never model-supplied. */
  readonly turnRestrictions?: ShisoTurnRestrictions | undefined;
  /**
   * TKC-NSR-01-F3 internal execution-boundary marker. Set only by the SHISO
   * conversation turn wrapper; raw capability callers/tests do not carry it.
   */
  readonly nutritionExecutionBoundary?: boolean | undefined;
  /** Application-owned positive authority check for the current turn/tool. */
  readonly verifyNutritionExecution?:
    | ((tool: string) => { readonly ok: boolean; readonly message?: string })
    | undefined;
  /** True only when the current turn independently authorized an ordinary recipe save. */
  readonly applicationOrdinarySaveAuthorized?: boolean | undefined;
  /** Application-owned post-execution observer (advances internal turn state). */
  readonly noteNutritionExecution?:
    | ((tool: string, observation: ShisoObservation) => void)
    | undefined;
  /** Internal accepted batch evidence binding for pending culinary judgments. */
  readonly trustedCookingEvidenceBinding?: ShisoCookingEvidenceBinding | undefined;
  /**
   * H-2. Applies every supported AUTHENTICATED nutrition correction to the
   * working review through the component that owns the Phase 4 reducer, then
   * recalculates through the existing engine. Absent means the nutrition owner
   * is not mounted.
   */
  readonly applyNutritionCorrections?:
    | ((lineRefs: readonly string[] | undefined) => Promise<ShisoNutritionCorrectionsOutcome>)
    | undefined;
  /** Promotes one authenticated USDA food + portion through the Phase 4 owner. */
  readonly applyNutritionSourceSelection?:
    | ((input: {
        readonly lineRef: string;
        readonly fdcId: number;
        readonly portionIndex?: number;
        readonly selectionOrigin?: 'shiso_user_directed' | 'shiso_delegated';
        readonly edibleYieldPercent?: number;
        readonly edibleYieldRationale?: string;
      }) => Promise<ShisoNutritionSourceSelectionOutcome>)
    | undefined;
  /** ASA-06. Applies one validated post-mass cooking-retention decision through the Phase 4 owner. */
  readonly applyNutritionCookingAdjustment?:
    | ((input: {
        readonly lineRef: string;
        readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
        readonly retentionPercent?: number;
        readonly rationale: string;
        readonly limitations?: string;
        readonly expectedEvidenceBinding?: ShisoCookingEvidenceBinding;
      }) => Promise<ShisoCookingAdjustmentOutcome>)
    | undefined;
  /** ASA-06-F1. Requests bounded model/fallback cooking proposals through the active owner. */
  readonly proposeNutritionCookingRetention?:
    | ((input: {
        readonly signal?: AbortSignal;
        /** Exact authorized target line refs for this culinary request. */
        readonly targetLineRefs?: readonly string[];
      }) => Promise<ShisoCookingRetentionProposalOutcome>)
    | undefined;
  /** ASA-06-L2. Applies one coherent, all-or-nothing cooking-adjustment batch. */
  readonly applyNutritionCookingBatch?:
    | ((input: {
        readonly proposals: readonly import('../core/shiso/protocol').ShisoCookingBatchProposal[];
        readonly expectedTargetRefs: readonly string[];
        readonly expectedEvidenceBinding?: ShisoCookingEvidenceBinding;
      }) => Promise<import('../core/shiso/protocol').ShisoCookingBatchOutcome>)
    | undefined;
  /** F3. Applies the application-owned SHISO nutrition review to the unsaved recipe. */
  readonly applyNutritionReview?: (() => Promise<{
    readonly ok: boolean;
    readonly applied: boolean;
    readonly message: string;
  }>) | undefined;
  /**
   * H-2. Persists the UNSAVED working recipe through the EXISTING application
   * save path. Registered by the application shell; it fails closed when there
   * is nothing unsaved. Explicit user save authorization is required before the
   * model is allowed to call this.
   */
  readonly saveWorkingRecipe?: (() => Promise<ShisoRecipeSaveOutcome>) | undefined;
  /**
   * SCR-01. Hands the exact agreed conversational recipe to the existing
   * validated editable draft owner. The application owns conversation/Vault
   * binding, identity checks, image-request continuity and any authorized
   * canonical save; this capability never writes by itself.
   */
  readonly createRecipeDraft?: ((input: {
    readonly draft: GeneratedRecipeDraft;
    readonly provider: { readonly providerId: string; readonly model: string } | null;
    readonly imageRequested: boolean;
    readonly saveAuthorized: boolean;
    readonly signal?: AbortSignal;
  }) => Promise<ShisoRecipeDraftOutcome>) | undefined;
  /** Trusted current-turn image intent captured from the raw user message. */
  readonly turnImageRequested?: boolean | undefined;
  /**
   * SCR-01-F1. Application-owned, single-use creation-save authorization bound
   * to the exact normalized draft being handed over (and behind it to the
   * current conversation, Vault and draft revision/proposal). The application
   * claims and consumes it once; the model never supplies it.
   */
  readonly consumeCreationSaveAuthorization?: ((draft: GeneratedRecipeDraft) => boolean) | undefined;
  /**
   * Legacy boolean form kept for isolated executor probes. It is consumed at
   * most once per context object; mounted surfaces use the bound callback.
   */
  readonly turnSaveAuthorized?: boolean | undefined;
  /** Actual provider/model selected for this conversational decision. */
  readonly turnProvider?: { readonly providerId: string; readonly model: string } | undefined;
  /**
   * Trusted current-user directive for an equal authored alternative. The
   * model cannot set this; the conversation surface derives it from the user
   * message and the authenticated selected record label.
   */
  readonly isTrustedNutritionSourceSelection?: ((lineRef: string, description: string) => boolean) | undefined;
  /**
   * ACI-LA1-F1: the application's live, Vault-scoped standing nutrition grant.
   * The model cannot set this; the mounted surface supplies it. It permits one
   * justified single-branch selection, never a blend, edit or save.
   */
  readonly standingNutritionAuthority?: boolean;
  /**
   * R2. Starts the application's EXISTING image-recovery controller for the
   * current canonical recipe. The controller owns the quote/confirmation,
   * provider selection, preview, and explicit Save controls. This port never
   * saves; absent means image generation is unavailable on this surface.
   */
  readonly generateRecipeImage?: ((args: {
    readonly recipe_ids?: readonly string[];
    readonly operation?: 'generate' | 'replace';
    readonly visual_direction?: string;
  }) => Promise<ShisoImageGenerationOutcome>) | undefined;
  /** Truthful reason image generation is unavailable on this surface. */
  readonly imageGenerationUnavailableReason?: string | undefined;
  /** ASA-04-F2: truthful reason image localization is unavailable on this surface. */
  readonly imageLocalizationUnavailableReason?: string | undefined;
  /**
   * ASA-04B: localizes exact externally linked recipe images after one explicit
   * application-resolved approval. Absent means unavailable on this surface.
   */
  readonly localizeRecipeImages?: ((args: {
    readonly recipe_ids?: readonly string[];
  }) => Promise<ShisoImageLocalizationOutcome>) | undefined;
  /**
   * Application-owned observation of a successful inventory. The conversation
   * surface stores only authoritative recipe IDs/titles/status/refs so a later
   * contextual request can be bound to the exact live Vault records. The model
   * never supplies this evidence.
   */
  readonly onImageInventory?: ((result: {
    readonly entries: ReadonlyArray<{
      readonly recipe_id: string;
      readonly title: string;
      readonly status: 'missing' | 'broken' | 'valid' | 'external' | 'unknown';
      readonly reason?: string;
    }>;
    readonly status_filter: 'all' | 'missing' | 'broken' | 'valid' | 'external' | 'unknown';
    readonly counts: Readonly<Record<'missing' | 'broken' | 'valid' | 'external' | 'unknown', number>>;
    readonly total_matches: number;
    readonly total_recipes: number;
    readonly scanned_recipes?: number;
    readonly coverage_complete?: boolean;
    readonly has_more: boolean;
    readonly truncated: boolean;
  }) => void) | undefined;
}

function ok(
  tool: ShisoObservation['tool'],
  summary: string,
  data: Record<string, unknown>,
): ShisoObservation {
  return { ok: true, tool, summary, data: Object.freeze(data) };
}

function fail(
  tool: ShisoObservation['tool'],
  code: Extract<ShisoObservation, { ok: false }>['code'],
  message: string,
): ShisoObservation {
  return { ok: false, tool, code, message };
}

// ---------------------------------------------------------------------------

function vaultScopeForTool(ctx: ShisoToolContext): string {
  if (ctx.vault === undefined) return '';
  try {
    return shisoVaultScopeFingerprint(ctx.vault.getStatus());
  } catch {
    return '';
  }
}

function getCurrentRecipe(
  ctx: ShisoToolContext,
  instructionOffset = 0,
  instructionLimit = 12,
): ShisoObservation {
  const vaultAccessAllowed = ctx.turnRestrictions?.prohibitVaultAccess !== true;
  const recipe = ctx.recipe ?? (vaultAccessAllowed ? ctx.vault?.getSelectedRecipe() : null);
  if (recipe === null || recipe === undefined) {
    return fail('get_current_recipe', 'no_active_recipe', 'No recipe is currently open.');
  }
  const totalSteps = recipe.instructions.length;
  const offset = Math.max(0, Math.min(totalSteps, Math.floor(instructionOffset)));
  const limit = Math.max(1, Math.min(SHISO_LIMITS.maxInstructionPage, Math.floor(instructionLimit)));
  const page = recipe.instructions.slice(offset, offset + limit).map((step, index) => ({
    index: offset + index,
    text: step.text.slice(0, SHISO_LIMITS.maxInstructionTextChars),
    step_ref: typeof step.step_ref === 'string' ? step.step_ref : `step:${offset + index}`,
    text_truncated: step.text.length > SHISO_LIMITS.maxInstructionTextChars,
  }));
  const returned = page.length;
  const nextOffset = offset + returned;
  const instructionsComplete = nextOffset >= totalSteps;
  const nutrition = activeNutritionForContext(ctx);
  const selectedVaultRecipe = vaultAccessAllowed ? ctx.vault?.getSelectedRecipe() ?? null : null;
  const canonicalRecipeId = selectedVaultRecipe?.id
    ?? (typeof ctx.recipe.identity === 'string' && ctx.recipe.identity.length > 0 ? ctx.recipe.identity : '');
  const canonicalFilePath = selectedVaultRecipe?.file_path ?? '';
  const canonicalRevision = selectedVaultRecipe?.recipe_revision ?? shisoRecipeRevision({
    id: canonicalRecipeId,
    title: recipe.title,
    servings: ctx.recipe.servings,
    ingredients: recipe.ingredients.map((entry) => ({
      name: entry.name,
      original: entry.text,
      amount: typeof entry.amount === 'number' ? entry.amount : null,
      unit: entry.unit,
      preparation: entry.preparation,
    })),
    instructions: recipe.instructions.map((entry) => ({ text: entry.text })),
  });
  const canonicalVaultScope = vaultAccessAllowed ? vaultScopeForTool(ctx) : '';
  return ok('get_current_recipe', `${recipe.title} — ${recipe.ingredients.length} ingredients, ${totalSteps} step(s)`, {
    ...(canonicalRecipeId ? { recipe_id: canonicalRecipeId } : {}),
    ...(canonicalFilePath ? { file_path: canonicalFilePath } : {}),
    ...(canonicalVaultScope ? { vault_scope: canonicalVaultScope } : {}),
    recipe_revision: canonicalRevision,
    title: recipe.title,
    ...(recipe.description !== undefined ? { description: recipe.description } : {}),
    servings: recipe.servings,
    ...(recipe.category !== undefined ? { category: recipe.category } : {}),
    ...(recipe.cuisine !== undefined ? { cuisine: recipe.cuisine } : {}),
    ...(recipe.difficulty !== undefined ? { difficulty: recipe.difficulty } : {}),
    ...(recipe.tags !== undefined ? { tags: recipe.tags } : {}),
    ...(recipe.prepTime !== undefined ? { prep_time: recipe.prepTime } : {}),
    ...(recipe.cookTime !== undefined ? { cook_time: recipe.cookTime } : {}),
    ...(recipe.totalTime !== undefined ? { total_time: recipe.totalTime } : {}),
    ingredients: recipe.ingredients.slice(0, 80).map((i) => ({
      text: i.text.slice(0, 300),
      name: i.name.slice(0, 160),
      ...(i.amount !== undefined ? { amount: i.amount } : {}),
      ...(i.unit !== undefined ? { unit: i.unit } : {}),
      ...(i.preparation !== undefined ? { preparation: i.preparation } : {}),
      // H-2: the stable handle an edit is addressed by. It is INTERNAL plumbing
      // (like the review line_ref) and is revalidated against live recipe state
      // before any edit is applied; it is never shown to the user.
      line_ref: typeof i.line_ref === 'string' ? i.line_ref : null,
    })),
    ingredients_total: recipe.ingredients.length,
    ingredients_truncated: recipe.ingredients.length > 80,
    // Canonical nutrition summary. Detailed 34-nutrient totals are returned by
    // get_nutrition_review; this compact block is enough for ordinary questions
    // and remains absent when no nutrition is recorded.
    nutrition: compactNutritionObservation(nutrition.active),
    saved_nutrition_state: nutrition.saved?.state ?? null,
    working_nutrition_state: nutrition.working?.state ?? null,
    instructions: page,
    instructions_total: totalSteps,
    instructions_offset: offset,
    instructions_returned: returned,
    instructions_complete: instructionsComplete,
    next_instruction_offset: instructionsComplete ? null : nextOffset,
    instructions_page_truncated: !instructionsComplete,
  });
}

function getVaultStatus(ctx: ShisoToolContext): ShisoObservation {
  if (ctx.vault === undefined) return fail('get_vault_status', 'vault_unavailable', 'The active Vault capability is not available.');
  const status = ctx.vault.getStatus();
  return ok(
    'get_vault_status',
    `${status.recipe_count} recipes are available in the ${status.source === 'personal' ? 'connected personal' : status.source === 'imported' ? 'read-only imported' : 'built-in starter'} Vault.`,
    status as unknown as Record<string, unknown>,
  );
}

function getVaultIndex(ctx: ShisoToolContext, offset: number, limit: number, signal?: AbortSignal): ShisoObservation {
  if (ctx.vault === undefined || ctx.vault.indexRecipes === undefined) {
    return fail('get_vault_index', 'vault_unavailable', 'The active Vault capability does not expose a collection index.');
  }
  const result = ctx.vault.indexRecipes({ offset, limit }, signal);
  const unknown = result.unknown_cuisine_count;
  const nextOffset = result.has_more ? result.offset + result.entries.length : null;
  return ok(
    'get_vault_index',
    `Vault index: ${result.entries.length} of ${result.total_recipes} recipes shown` +
      `${result.complete ? ' (complete collection)' : ''}` +
      `${nextOffset !== null ? `; next_offset=${nextOffset}` : ''}` +
      `${unknown > 0 ? `; ${unknown} recipe(s) have no authored cuisine` : ''}.`,
    { ...result, next_offset: nextOffset } as unknown as Record<string, unknown>,
  );
}

function searchVaultRecipes(
  ctx: ShisoToolContext,
  query: string,
  field: 'all' | 'title' | 'ingredient' | 'category' | 'metadata',
  limit: number,
  signal?: AbortSignal,
): ShisoObservation {
  if (ctx.vault === undefined) return fail('search_vault_recipes', 'vault_unavailable', 'The active Vault capability is not available.');
  const result = ctx.vault.searchRecipes({ query, field, limit }, signal);
  // A search that completes with zero matches is a successful observation, not
  // a failed objective. The model may legitimately continue with another query
  // or the complete collection index without treating this as an execution fault.
  return ok(
    'search_vault_recipes',
    result.total_matches === 0
      ? `No recipes matched “${query.slice(0, 120)}” in the active Vault.`
      : `${result.total_matches} recipe${result.total_matches === 1 ? '' : 's'} matched “${query.slice(0, 120)}”.`,
    result as unknown as Record<string, unknown>,
  );
}

function getVaultRecipe(
  ctx: ShisoToolContext,
  recipeId: string,
  instructionOffset?: number,
  instructionLimit?: number,
): ShisoObservation {
  if (ctx.vault === undefined) return fail('get_vault_recipe', 'vault_unavailable', 'The active Vault capability is not available.');
  const recipe = ctx.vault.getRecipe(recipeId);
  if (recipe === null) return fail('get_vault_recipe', 'vault_recipe_not_found', 'That recipe is not present in the active Vault.');
  const vaultScope = vaultScopeForTool(ctx);
  const revision = typeof recipe.recipe_revision === 'string' && recipe.recipe_revision.length > 0
    ? recipe.recipe_revision
    : shisoRecipeRevision({
        id: recipe.id,
        fileName: recipe.file_name,
        filePath: recipe.file_path,
        title: recipe.title,
        servings: recipe.servings,
        ingredients: recipe.ingredients,
        instructions: recipe.instructions,
      });
  const paged = instructionOffset !== undefined || instructionLimit !== undefined;
  if (!paged) {
    return ok('get_vault_recipe', `${recipe.title} — ${recipe.ingredients.length} ingredients`, {
      ...recipe,
      recipe_revision: revision,
      ...(vaultScope ? { vault_scope: vaultScope } : {}),
    });
  }
  const totalSteps = typeof recipe.instructions_total === 'number' && Number.isFinite(recipe.instructions_total)
    ? Math.max(0, Math.floor(recipe.instructions_total))
    : recipe.instructions.length;
  const offset = Math.max(0, Math.min(totalSteps, Math.floor(instructionOffset ?? 0)));
  const limit = Math.max(1, Math.min(SHISO_LIMITS.maxInstructionPage, Math.floor(instructionLimit ?? 12)));
  const page = recipe.instructions.slice(offset, offset + limit).map((step, index) => ({
    index: offset + index,
    text: step.text.slice(0, SHISO_LIMITS.maxInstructionTextChars),
    step_ref: step.step_ref,
    text_truncated: step.text.length > SHISO_LIMITS.maxInstructionTextChars,
  }));
  const pageEnd = offset + page.length;
  const sourceTruncated = recipe.instructions_truncated === true || recipe.instructions.length < totalSteps;
  const instructionsComplete = !sourceTruncated && pageEnd >= totalSteps;
  const nextOffset = !instructionsComplete && page.length > 0 && pageEnd < totalSteps && pageEnd < recipe.instructions.length
    ? pageEnd
    : null;
  return ok('get_vault_recipe', `${recipe.title} — ${recipe.ingredients.length} ingredients, instructions ${offset + 1}-${pageEnd} of ${totalSteps}`, {
    ...recipe,
    recipe_revision: revision,
    ...(vaultScope ? { vault_scope: vaultScope } : {}),
    instructions: page,
    instructions_total: totalSteps,
    instructions_offset: offset,
    instructions_returned: page.length,
    instructions_complete: instructionsComplete,
    next_instruction_offset: nextOffset,
    instructions_page_truncated: !instructionsComplete,
    instructions_truncated: sourceTruncated,
  });
}

function selectVaultRecipe(ctx: ShisoToolContext, recipeId: string): ShisoObservation {
  if (ctx.vault === undefined) return fail('select_vault_recipe', 'vault_unavailable', 'The active Vault capability is not available.');
  const selection = ctx.vault.selectRecipe(recipeId);
  if (selection === null) return fail('select_vault_recipe', 'vault_selection_rejected', 'That recipe could not be selected from the active Vault.');
  ctx.onVaultRecipeSelected?.(selection.recipe_id);
  return ok('select_vault_recipe', `Selected ${selection.title} as the current SHISO recipe subject.`, selection as unknown as Record<string, unknown>);
}

function investigateVaultRecipes(
  ctx: ShisoToolContext,
  args: Extract<ShisoToolArgs, { tool: 'investigate_vault_recipes' }>,
  signal?: AbortSignal,
): ShisoObservation {
  if (ctx.vault?.investigateRecipes === undefined) {
    return fail(
      'investigate_vault_recipes',
      'vault_unavailable',
      'The active Vault capability does not expose composite recipe investigation.',
    );
  }
  if (signal?.aborted) {
    return fail('investigate_vault_recipes', 'investigation_cancelled', 'The Vault investigation was cancelled before it started.');
  }
  const mode = args.mode;
  if (mode !== 'compare' && mode !== 'similar' && mode !== 'shared') {
    return fail('investigate_vault_recipes', 'invalid_arguments', 'The Vault investigation mode is invalid.');
  }
  let recipeIds: string[] | undefined;
  if (args.recipe_ids !== undefined) {
    if (!Array.isArray(args.recipe_ids) || args.recipe_ids.length === 0 || args.recipe_ids.length > SHISO_LIMITS.maxVaultInvestigationRecipes) {
      return fail('investigate_vault_recipes', 'invalid_arguments', 'Provide between one and six exact canonical recipe ids.');
    }
    const normalized: string[] = [];
    for (const entry of args.recipe_ids) {
      if (typeof entry !== 'string') {
        return fail('investigate_vault_recipes', 'invalid_arguments', 'The recipe id list is invalid.');
      }
      const id = entry.trim().slice(0, SHISO_LIMITS.maxVaultRecipeIdChars);
      if (!id) return fail('investigate_vault_recipes', 'invalid_arguments', 'The recipe id list is invalid.');
      if (!normalized.includes(id)) normalized.push(id);
    }
    if (normalized.length === 0) {
      return fail('investigate_vault_recipes', 'invalid_arguments', 'The recipe id list is invalid.');
    }
    recipeIds = normalized;
  }
  if (args.query !== undefined && typeof args.query !== 'string') {
    return fail('investigate_vault_recipes', 'invalid_arguments', 'The investigation query is invalid.');
  }
  const query = typeof args.query === 'string' ? args.query.trim().slice(0, 160) : '';
  const field = args.field === 'title'
    || args.field === 'ingredient'
    || args.field === 'category'
    || args.field === 'metadata'
    ? args.field
    : 'all';
  let sourceId = typeof args.source_recipe_id === 'string'
    ? args.source_recipe_id.trim().slice(0, SHISO_LIMITS.maxVaultRecipeIdChars)
    : '';
  if (mode === 'similar' && !sourceId) {
    sourceId = typeof ctx.recipe?.identity === 'string'
      ? ctx.recipe.identity.trim().slice(0, SHISO_LIMITS.maxVaultRecipeIdChars)
      : '';
    if (!sourceId) {
      try {
        sourceId = ctx.vault.getSelectedRecipe()?.id?.trim().slice(0, SHISO_LIMITS.maxVaultRecipeIdChars) ?? '';
      } catch {
        sourceId = '';
      }
    }
  }
  if (mode === 'compare' && (recipeIds === undefined || recipeIds.length === 0) && query.length === 0) {
    return fail('investigate_vault_recipes', 'invalid_arguments', 'Compare mode requires exact recipe_ids or a non-empty query.');
  }
  if (mode === 'similar' && sourceId.length === 0) {
    return fail('investigate_vault_recipes', 'invalid_arguments', 'Similar mode requires a canonical source recipe id or an active recipe.');
  }
  const maxLimit = mode === 'similar'
    ? SHISO_LIMITS.maxVaultInvestigationSimilarResults
    : SHISO_LIMITS.maxVaultInvestigationRecipes;
  const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) && args.limit > 0
    ? Math.floor(args.limit)
    : undefined;
  const limit = rawLimit === undefined ? undefined : Math.max(1, Math.min(maxLimit, rawLimit));
  const request: ShisoVaultInvestigationRequest = {
    mode,
    ...(recipeIds !== undefined ? { recipe_ids: recipeIds } : {}),
    ...(mode !== 'similar' && query.length > 0 ? { query } : {}),
    field,
    ...(mode === 'similar' ? { source_recipe_id: sourceId } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
  let result;
  try {
    result = ctx.vault.investigateRecipes(request, signal);
  } catch {
    return fail('investigate_vault_recipes', 'vault_read_failed', 'The active Vault could not be read. No evidence was returned and nothing was changed.');
  }
  if (signal?.aborted || result.termination === 'cancelled') {
    return fail('investigate_vault_recipes', 'investigation_cancelled', 'The Vault investigation was cancelled. No evidence was accepted and nothing was changed.');
  }
  if (result.termination === 'changed_source') {
    return fail('investigate_vault_recipes', 'vault_changed', 'The active Vault or source recipe changed during the investigation. The stale result was discarded; nothing was changed.');
  }
  if (result.termination === 'read_failed') {
    return fail('investigate_vault_recipes', 'vault_read_failed', 'The active Vault could not be read. No evidence was returned and nothing was changed.');
  }
  if (result.termination === 'source_not_found') {
    return fail('investigate_vault_recipes', 'vault_recipe_not_found', 'The source recipe is not present in the active Vault.');
  }
  if (result.termination === 'invalid_request') {
    return fail('investigate_vault_recipes', 'invalid_arguments', result.message ?? 'The Vault investigation request is invalid.');
  }
  const coverageLabel = result.scan_complete
    ? 'complete collection scan'
    : `partial coverage: scanned ${result.scanned_recipes} of ${result.total_recipes} Vault recipes`;
  let summary: string;
  if (mode === 'compare') {
    const missingCount = result.missing_recipe_ids?.length ?? 0;
    if (result.termination === 'exhausted_matches') {
      summary = `No recipes matched within ${coverageLabel}.${missingCount > 0 ? ` ${missingCount} requested recipe(s) were not found.` : ''}`;
    } else {
      summary = `Compared ${result.included_recipes} recipe(s) from ${result.total_matches} match(es) within ${coverageLabel}` +
        `${result.omitted_matches > 0 ? `; ${result.omitted_matches} match(es) omitted` : ''}` +
        `${missingCount > 0 ? `; ${missingCount} requested recipe(s) missing` : ''}` +
        `${result.truncated ? ' (result partial)' : ''}.`;
    }
  } else if (mode === 'similar') {
    const sourceTitle = result.source_recipe?.title ?? sourceId;
    summary = result.termination === 'exhausted_matches'
      ? `No recipes related to ${sourceTitle} were found within ${coverageLabel}.`
      : `Found ${result.total_matches} related recipe(s) for ${sourceTitle} within ${coverageLabel}; showing ${result.included_recipes}` +
        `${result.omitted_matches > 0 ? ` (${result.omitted_matches} omitted)` : ''}${result.truncated ? ' (result partial)' : ''}.`;
  } else {
    summary = result.termination === 'exhausted_matches'
      ? (result.scanned_recipes === 0
          ? `No recipes matched within ${coverageLabel}.`
          : `No meaningful shared ingredients were found across ${result.scanned_recipes} scanned recipe(s).`)
      : `Shared-ingredient investigation within ${coverageLabel} found ${result.total_matches} participating recipe(s), ` +
        `${result.shared_ingredients?.length ?? 0} shared ingredient group(s) and ${result.pairs?.length ?? 0} recipe pair(s); ` +
        `${result.included_recipes} recipe summaries included${result.truncated ? ' (result partial)' : ''}.`;
  }
  return ok('investigate_vault_recipes', summary, result as unknown as Record<string, unknown>);
}

async function loadUsdaCatalog(ctx: ShisoToolContext, signal?: AbortSignal): Promise<ShisoObservation> {
  if (ctx.session !== null) {
    return ok('load_usda_catalog', 'The authenticated USDA catalogue is already loaded and ready.', {
      catalogue_loaded: true,
      catalogue_status: 'ready',
    });
  }
  if (ctx.loadBundle === undefined) {
    return fail('load_usda_catalog', 'no_nutrition_review', 'The authenticated USDA catalogue loader is not available in this deployment.');
  }
  if (signal?.aborted) return fail('load_usda_catalog', 'analysis_unavailable', 'The USDA catalogue load was cancelled.');
  try {
    await ctx.loadBundle();
  } catch {
    return fail('load_usda_catalog', 'analysis_unavailable', 'The authenticated USDA catalogue could not be loaded.');
  }
  if (signal?.aborted) return fail('load_usda_catalog', 'analysis_unavailable', 'The USDA catalogue load was cancelled.');
  // Prefer the exact session returned by the authenticated loader over the
  // render-owned status. This keeps the next tool in the SAME conversation turn
  // on the newly installed session, even before React commits a new render.
  const currentSession = ctx.session;
  const status = currentSession !== null ? 'ready' : (ctx.catalogueStatus ?? 'loading');
  if (status === 'failed' || status === 'unsupported') {
    return fail('load_usda_catalog', 'analysis_unavailable', `The authenticated USDA catalogue is ${status}.`);
  }
  return ok(
    'load_usda_catalog',
    status === 'ready'
      ? 'The authenticated USDA catalogue is loaded and ready for food search.'
      : 'The application started loading the authenticated USDA catalogue. It is not ready to search yet; SHISO will check its status on the next step.',
    { catalogue_loaded: status === 'ready' || currentSession !== null, catalogue_status: status, load_started: true },
  );
}

/** Refuse to answer from a review whose stable ingredient handles no longer match the open recipe. */
function nutritionMatchesActiveRecipe(ctx: ShisoToolContext): boolean {
  if (ctx.recipe === null || ctx.nutrition === null) return false;
  const recipeRefs = ctx.recipe.ingredients.map((line) => line.line_ref);
  if (recipeRefs.length !== ctx.nutrition.rows.length || recipeRefs.some((ref) => typeof ref !== 'string')) return false;
  const recipeSet = new Set(recipeRefs as string[]);
  return recipeSet.size === recipeRefs.length && ctx.nutrition.rows.every((row) => recipeSet.has(row.line_ref));
}

function currentRecipeLineRefs(ctx: ShisoToolContext): string[] {
  return (ctx.recipe?.ingredients ?? [])
    .map((line) => line.line_ref)
    .filter((ref): ref is string => typeof ref === 'string' && ref.length > 0);
}

function sameLineRefSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = new Set(a);
  if (left.size !== a.length) return false;
  return b.every((ref) => left.has(ref));
}

const SAVED_REVISION_CHANGED_NOTE =
  'These saved values belong to the previous ingredient revision; the current working ingredients have changed.';

/**
 * A committed observation remains readable as saved nutrition, but it is no
 * longer CURRENT for a changed working revision. State, provenance, and notes
 * all say so; totals are never discarded.
 */
function markSavedObservationStale(
  observation: ShisoNutritionObservation,
  reason: string,
): ShisoNutritionObservation {
  if (!observation.available || observation.provenance.stale) return observation;
  const state: ShisoNutritionObservation['state'] =
    observation.state === 'saved' || observation.state === 'legacy'
      ? 'saved_stale'
      : observation.state;
  return Object.freeze({
    ...observation,
    state,
    current: false,
    provenance: Object.freeze({
      ...observation.provenance,
      stale: true,
      stale_reasons: Object.freeze([...observation.provenance.stale_reasons, reason]),
    }),
    notes: Object.freeze([...observation.notes, reason]),
  });
}

function detailedNutrientRowsEqual(
  saved: ShisoNutritionObservation['nutrients']['entire_recipe'],
  working: ShisoNutritionObservation['nutrients']['entire_recipe'],
): boolean {
  if (saved.length !== working.length) return false;
  for (let index = 0; index < saved.length; index += 1) {
    const a = saved[index];
    const b = working[index];
    if (
      a.id !== b.id ||
      a.amount !== b.amount ||
      a.coverage !== b.coverage ||
      a.explicit_zero !== b.explicit_zero
    ) {
      return false;
    }
  }
  return true;
}

/**
 * True only when a calculated working review is demonstrably the SAME
 * authoritative nutrition revision as the saved result.
 *
 * The six compact totals are NOT sufficient: they can hide a newly calculated
 * partial nutrient (for example calcium) and they cannot establish revision
 * identity. Equivalence requires both sides to carry the advanced saved/working
 * evidence, the same non-empty ingredient digest and line refs, the same serving
 * denominator, the same detailed nutrient amounts/coverage, and compatible
 * coverage truth. Missing evidence fails closed (the working review stays
 * visible).
 */
function workingNutritionMatchesSaved(
  saved: ShisoNutritionObservation | null,
  working: ShisoNutritionObservation | null,
): boolean {
  if (saved === null || working === null) return false;
  if (
    saved.provenance.kind !== 'advanced_saved' ||
    working.provenance.kind !== 'advanced_working'
  ) {
    return false;
  }
  const savedDigest = saved.provenance.ingredient_digest;
  const workingDigest = working.provenance.ingredient_digest;
  if (
    savedDigest === null ||
    workingDigest === null ||
    savedDigest !== workingDigest ||
    saved.line_refs.length === 0 ||
    working.line_refs.length === 0 ||
    !sameLineRefSet(saved.line_refs, working.line_refs)
  ) {
    return false;
  }
  if (
    saved.servings.base !== working.servings.base ||
    saved.servings.current_recipe !== working.servings.current_recipe ||
    saved.coverage.complete !== working.coverage.complete ||
    saved.coverage.unresolved !== working.coverage.unresolved ||
    saved.coverage.source_backed !== working.coverage.source_backed ||
    saved.coverage.ai_estimated !== working.coverage.ai_estimated ||
    saved.coverage.excluded !== working.coverage.excluded ||
    saved.coverage.reconciled !== working.coverage.reconciled
  ) {
    return false;
  }
  if (JSON.stringify(saved.totals) !== JSON.stringify(working.totals)) return false;
  return detailedNutrientRowsEqual(saved.nutrients.entire_recipe, working.nutrients.entire_recipe) &&
    detailedNutrientRowsEqual(saved.nutrients.per_serving, working.nutrients.per_serving);
}

/**
 * Live COMMITTED nutrition owner. A successful Save earlier in the SAME
 * conversation turn updates the application's committed recipe synchronously, so
 * this getter exposes the newly saved block instead of a stale turn-start view.
 * It never decodes the applied working draft.
 *
 * The committed block belongs to the SAVED recipe revision. Its validity is
 * therefore established against the committed recipe's canonical
 * recipe/Vault identity, not against the working draft's potentially corrected
 * ingredient handles. When a surface does not expose canonical identity, the
 * stricter original line-handle check is retained so an unrelated revision can
 * never leak.
 */
function savedNutritionForContext(ctx: ShisoToolContext): ShisoNutritionObservation | null {
  if (ctx.getSavedNutritionRecipe === undefined) return null;
  let recipe: unknown;
  try {
    recipe = ctx.getSavedNutritionRecipe();
  } catch {
    return null;
  }
  if (recipe === null || recipe === undefined) return null;
  let observation: ShisoNutritionObservation | null;
  try {
    observation = buildSavedNutritionObservation(recipe, ctx.recipe?.servings ?? null);
  } catch {
    return null;
  }
  if (observation === null) return null;
  // A saved observation must still belong to an adaptable recipe revision.
  if (observation.line_refs.length === 0) return null;

  let committedIdentity: string | null = null;
  if (ctx.getSavedNutritionRecipeIdentity !== undefined) {
    try {
      const identity = ctx.getSavedNutritionRecipeIdentity();
      committedIdentity = typeof identity === 'string' && identity.length > 0 ? identity : null;
    } catch {
      return null;
    }
  }
  const workingIdentity = typeof ctx.recipe?.identity === 'string' && ctx.recipe.identity.length > 0
    ? ctx.recipe.identity
    : null;

  if (committedIdentity !== null && workingIdentity !== null) {
    // Identity is stable across ingredient revisions. A different canonical
    // recipe/Vault binding must never expose this committed block. Canonical
    // path normalization matches the app's own recipe-identity policy.
    const committedKey = normalizeCanonicalPath(committedIdentity);
    const workingKey = normalizeCanonicalPath(workingIdentity);
    if (committedKey.length === 0 || committedKey !== workingKey) return null;

    // The block is from the same recipe/Vault, but its ingredient revision may
    // differ from the working draft. Keep it readable as SAVED nutrition and
    // make the revision relationship explicit instead of calling it current.
    const workingRefs = currentRecipeLineRefs(ctx);
    if (
      ctx.recipe !== null &&
      (workingRefs.length === 0 || !sameLineRefSet(observation.line_refs, workingRefs))
    ) {
      return markSavedObservationStale(observation, SAVED_REVISION_CHANGED_NOTE);
    }
    return observation;
  }

  // Legacy/isolated surface: no canonical identity is available. Keep the
  // stricter content-revision check.
  const expected = currentRecipeLineRefs(ctx);
  if (expected.length === 0 || !sameLineRefSet(observation.line_refs, expected)) {
    return null;
  }
  return observation;
}

function workingNutritionForContext(ctx: ShisoToolContext): ShisoNutritionObservation | null {
  const preview = ctx.nutrition?.preview;
  if (!preview) return null;
  const coverage = ctx.nutrition
    ? deriveNutritionCoverage(ctx.nutrition.rows, ctx.nutrition.aiContributions ?? [])
    : null;
  return buildWorkingNutritionObservation({
    preview,
    currentRecipeServings: ctx.recipe?.servings ?? null,
    applied: ctx.nutrition?.workingCopyApplied === true,
    coverage,
  });
}

/**
 * NSR-01: machine-readable continuation truth for an unfinished nutrition task.
 * A conversation follow-up must act on the live saved/working state rather than
 * promise future work. This reads only existing observation owners.
 */
export function nutritionContinuationPending(ctx: ShisoToolContext): {
  readonly pending: boolean;
  readonly reason: 'working_pending' | 'saved_unresolved' | 'saved_incomplete' | 'no_saved_nutrition' | null;
} {
  if (ctx.recipe === null) return { pending: false, reason: null };
  const liveReviewCurrent = ctx.nutrition !== null && nutritionMatchesActiveRecipe(ctx);
  const saved = savedNutritionForContext(ctx);
  const working = liveReviewCurrent ? workingNutritionForContext(ctx) : null;
  if (working !== null
    && !workingNutritionMatchesSaved(saved, working)
    && (working.state === 'working_unsaved' || working.state === 'working_applied')) {
    return { pending: true, reason: 'working_pending' };
  }
  if (saved === null) return { pending: true, reason: 'no_saved_nutrition' };
  if (saved.coverage.unresolved !== null && saved.coverage.unresolved > 0) {
    return { pending: true, reason: 'saved_unresolved' };
  }
  if (!saved.current || saved.state === 'saved_stale' || !saved.complete) {
    return { pending: true, reason: 'saved_incomplete' };
  }
  return { pending: false, reason: null };
}

function activeNutritionForContext(ctx: ShisoToolContext): {
  active: ShisoNutritionObservation | null;
  saved: ShisoNutritionObservation | null;
  working: ShisoNutritionObservation | null;
  liveReviewCurrent: boolean;
  workingMatchesSaved: boolean;
} {
  // ONE revision-validity authority for BOTH the compact and detailed tools.
  // A working review is usable only while its rows still match the working
  // recipe. A calculated review that exactly matches the saved revision is not
  // pending work and is not duplicated in the response.
  const liveReviewCurrent = ctx.nutrition !== null && nutritionMatchesActiveRecipe(ctx);
  const saved = savedNutritionForContext(ctx);
  const working = liveReviewCurrent ? workingNutritionForContext(ctx) : null;
  const workingMatchesSaved = workingNutritionMatchesSaved(saved, working);
  const visibleWorking = workingMatchesSaved ? null : working;
  const active = visibleWorking?.state === 'working_applied'
    ? visibleWorking
    : saved ?? visibleWorking;
  return { active, saved, working: visibleWorking, liveReviewCurrent, workingMatchesSaved };
}

function authenticatedAlternativeScenarios(ctx: ShisoToolContext): readonly Record<string, unknown>[] {
  if (ctx.session === null || ctx.recipe === null) return [];
  const scenarios: Record<string, unknown>[] = [];
  for (const line of ctx.recipe.ingredients) {
    if (typeof line.line_ref !== 'string') continue;
    const projected = projectIngredientAlternatives(line.text);
    if (projected === null) continue;
    const branches = projected.alternatives.slice(0, 4).map((name, index) => {
      const branchReview = ctx.session!.reviewIngredient({ name });
      const queryTokens = new Set(name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((token) => token.replace(/s$/, '')));
      const requestedUnit = (line.unit ?? '').toLowerCase().replace(/s$/, '');
      const rankedSearch = ctx.session!.searchFoods(name, 12);
      const portionCompatible = (rankedSearch.ok ? rankedSearch.results : branchReview.candidates).find((candidate) => {
        const candidateTokens = candidate.description.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((token) => token.replace(/s$/, ''));
        if (candidateTokens.length > queryTokens.size + 1 || ![...queryTokens].every((token) => candidateTokens.includes(token))) return false;
        const portions = ctx.session!.reviewPortions(candidate.fdc_id);
        return portions.ok && portions.review.candidates.some((portion) =>
          portion.kind !== 'unusable' &&
          portion.gram_weight > 0 &&
          (requestedUnit.length === 0 || portion.unit?.replace(/s$/, '') === requestedUnit),
        );
      });
      // Once the bounded identity + requested-portion policy has selected a
      // genuine catalogue candidate, re-enter it through the existing exact
      // FDC lookup authority.  A `manual` selection would falsely describe an
      // autonomous choice as user-confirmed, while `ai_assisted` is reserved
      // for the base matcher's own unique deterministic acceptance.
      const scenarioQuery = portionCompatible === undefined
        ? name
        : String(portionCompatible.fdc_id);
      const ingredient = {
        original: `${line.amount ?? ''} ${line.unit ?? ''} ${name}`.trim(),
        amount: line.amount ?? null,
        unit: line.unit ?? '',
        name,
      };
      const review = ctx.session!.reviewIngredient(ingredient);
      const scenarioLineRef = `${line.line_ref}:alternative:${index}`;
      const exactPortions = portionCompatible === undefined
        ? []
        : ctx.session!.reviewPortions(portionCompatible.fdc_id);
      const portionIndex = exactPortions && 'ok' in exactPortions && exactPortions.ok
        ? exactPortions.review.candidates.find((portion) =>
            portion.kind !== 'unusable' &&
            portion.gram_weight > 0 &&
            (requestedUnit.length === 0 || portion.unit?.replace(/s$/, '') === requestedUnit),
          )?.index
        : undefined;
      const selection = portionCompatible === undefined
        ? undefined
        : {
            kind: 'manual' as const,
            fdc_id: portionCompatible.fdc_id,
            record_digest: portionCompatible.record_digest,
            catalog_digest: ctx.session!.metadata().catalog_digest,
            line_ref: scenarioLineRef,
            review_digest: review.review_digest,
            ai_assisted: true,
          };
      const portionChoice = selection !== undefined && portionIndex !== undefined
        ? buildPortionChoice(ctx.session!, {
            lineRef: scenarioLineRef,
            ingredient,
            review,
            selection,
            fdcId: portionCompatible!.fdc_id,
            portionIndex,
          })
        : null;
      const selectedCalculation = portionChoice?.ok
        ? ctx.session!.calculate({
            servings: ctx.recipe!.servings ?? 1,
            nutrient_scope: Object.keys(NUTRIENT_REGISTRY) as NutrientId[],
            ingredients: [{
              line_ref: scenarioLineRef,
              ingredient,
              selection,
              portion_selection: portionChoice.choice.selection,
            }],
          })
        : null;
      const adaptation = selectedCalculation?.ok ? null : adaptRecipe({
        title: `Alternative scenario: ${scenarioQuery}`,
        servings: ctx.recipe!.servings ?? 1,
        ingredients: [{ ...ingredient, name: scenarioQuery, original: `${line.amount ?? ''} ${line.unit ?? ''} ${scenarioQuery}`.trim() }],
      });
      const analysis = adaptation?.ok
        ? analyzeRecipe(ctx.session!, adaptation.recipe.adapted, adaptation.recipe.base_servings)
        : null;
      const preview = selectedCalculation?.ok ? selectedCalculation.preview : analysis?.preview;
      if (preview === undefined) {
        return {
          name,
          primary: projected.primary_index === index,
          resolved: false,
          reason: 'The authenticated calculator could not resolve this branch without an unsupported assumption.',
          diagnostic: portionChoice === null
            ? 'no_compatible_source_portion'
            : 'failure' in portionChoice
              ? portionChoice.failure.code
              : selectedCalculation !== null && 'failure' in selectedCalculation
                ? selectedCalculation.failure.code
                : 'analysis_unresolved',
          candidates: review.outcome === 'review_required'
            ? review.candidates.slice(0, 4).map((candidate) => ({ fdc_id: candidate.fdc_id, description: candidate.description }))
            : [],
        };
      }
      const evidence = preview.ingredients[0];
      const source = portionCompatible ?? (review.outcome === 'matched_exact'
        ? review.candidates.find((candidate) => candidate.fdc_id === review.selected_fdc_id)
        : undefined);
      const resolved = evidence?.outcome === 'calculated' && evidence.fdc_id !== undefined && evidence.resolved_grams !== undefined;
      return {
        name,
        primary: projected.primary_index === index,
        resolved,
        fdc_id: evidence?.fdc_id ?? null,
        source_description: source?.description ?? null,
        resolved_grams: evidence?.resolved_grams ?? null,
        mass_source: evidence?.mass_source ?? null,
        provenance: resolved ? 'authenticated_usda_scenario' : 'unresolved',
        totals: Object.fromEntries(Object.entries(preview.totals).map(([nutrient, total]) => [nutrient, total === undefined ? null : {
          amount: total.amount,
          unit: total.unit,
          status: total.status,
          coverage: total.coverage,
        }])),
        reason: resolved ? null : 'This branch remains unresolved; it is not included in a definitive recipe total.',
      };
    });
    const currentEvidence = ctx.nutrition?.preview?.ingredients.find(
      (entry) => entry.line_ref === line.line_ref,
    );
    const resolvedSingleBranch = currentEvidence !== undefined &&
      currentEvidence.fdc_id !== undefined &&
      (currentEvidence.match_status === 'user_confirmed' ||
        currentEvidence.match_status === 'assistant_user_directed' ||
        currentEvidence.match_status === 'assistant_delegated');
    scenarios.push({
      line_ref: line.line_ref,
      ingredient: line.text.slice(0, 200),
      mutually_exclusive: true,
      primary_index: projected.primary_index,
      definitive_choice_required: projected.primary_index === null && !resolvedSingleBranch,
      branches,
      note: projected.primary_index === null
        ? resolvedSingleBranch
          ? 'A single authored branch is selected; the alternatives remain separate.'
          : 'These alternatives are equal authored choices. Select one before saving definitive nutrition.'
        : 'The first branch is the as-written primary scenario; alternate totals remain separate.',
    });
  }
  return Object.freeze(scenarios.slice(0, 8));
}

function provenanceForContext(
  coverage: ReturnType<typeof deriveNutritionCoverage> | null,
  saved: ShisoNutritionObservation | null,
  working: ShisoNutritionObservation | null,
  active: ShisoNutritionObservation | null,
): ShisoNutritionObservation['coverage'] | null {
  if (coverage !== null) return null;
  if (active?.coverage) return active.coverage;
  if (working?.coverage) return working.coverage;
  return saved?.coverage ?? null;
}

function getNutritionReview(ctx: ShisoToolContext, includeIngredients: boolean): ShisoObservation {
  const n = ctx.nutrition;
  const nutrition = activeNutritionForContext(ctx);
  const { active, saved, working, liveReviewCurrent, workingMatchesSaved } = nutrition;

  // No live review and no saved nutrition. A modern shell with the live saved
  // owner still gets a truthful "none" answer; legacy isolated surfaces retain
  // the historical no-review failure.
  if (n === null && saved === null) {
    if (ctx.getSavedNutritionRecipe !== undefined) {
      return ok(
        'get_nutrition_review',
        'No nutrition is recorded for the current recipe.',
        {
          nutrition_state: 'none',
          review_open: false,
          review_current: false,
          active_nutrition: null,
          saved_nutrition: null,
          working_review: null,
          canonical_totals: null,
        },
      );
    }
    return fail(
      'get_nutrition_review',
      'no_nutrition_review',
      'Advanced Nutrition is not currently open for this recipe.',
    );
  }
  if (n !== null && !liveReviewCurrent && saved === null) {
    return fail('get_nutrition_review', 'stale_recipe', 'This nutrition review no longer matches the open recipe. Re-analyse the current recipe before reviewing coverage.');
  }

  // H-1F: the counts now reconcile. The previous summary counted
  // `review_suggested` inside `unresolved_count` but displayed it nowhere, so
  // the visible categories summed to one less than the total and the human test
  // reported 3 + 5 + 3 = 11 for a 12-ingredient recipe.
  const contributions = liveReviewCurrent && n !== null ? n.aiContributions ?? [] : [];
  const coverage = liveReviewCurrent && n !== null ? deriveNutritionCoverage(n.rows, contributions) : null;
  const savedCoverage = saved?.coverage;
  const workingCoverage = working?.coverage ?? null;
  const revisionCoverage = active?.coverage ?? null;
  const fallbackCoverage = provenanceForContext(coverage, saved, working, active);
  const linesByRef = new Map(coverage?.lines.map((line) => [line.line_ref, line]) ?? []);
  // Canonical saved/working observations keep EXACT internal precision so
  // save/reopen, Apply and the change log remain byte-consistent. A separate
  // rounded projection is provided for conversational presentation only.
  const presentedActive = active === null ? null : roundObservationTotalsForPresentation(active);
  const data: Record<string, unknown> = {
    // Canonical state separation. `active_nutrition` is what the current recipe
    // actually presents; `working_review` is a calculated review that may or may
    // not have been applied; `saved_nutrition` is the persisted authority.
    nutrition_state: active?.state ?? 'none',
    review_open: n !== null,
    review_current: liveReviewCurrent,
    review_stale: n !== null && !liveReviewCurrent,
    active_nutrition: active,
    saved_nutrition: saved,
    working_review: working,
    canonical_totals: active?.totals ?? null,
    display_totals: presentedActive?.totals ?? null,
    summary: coverage !== null
      ? nutritionCoverageSummary(coverage)
      : saved !== null
        ? `Saved Advanced Nutrition: ${saved.coverage.resolved ?? 0} of ${saved.coverage.total ?? 0} ingredient lines accounted for.`
        : 'No nutrition is recorded for the current recipe.',
    unsaved_working_review: (n?.unsaved ?? false) && !workingMatchesSaved,
    working_copy_applied: n?.workingCopyApplied === true,
    total_ingredient_lines: coverage?.total ?? savedCoverage?.total ?? null,
    provenance_source: coverage !== null
      ? 'live_review'
      : active?.state === 'saved' || active?.state === 'saved_stale'
        ? 'saved'
        : active?.state?.startsWith('working')
          ? 'working'
          : saved !== null
            ? 'saved'
            : working !== null
              ? 'working'
              : active?.state === 'legacy' ? 'legacy' : 'none',
    resolved: coverage?.resolved ?? revisionCoverage?.resolved ?? savedCoverage?.resolved ?? workingCoverage?.resolved ?? null,
    unresolved_count: coverage?.unresolved ?? revisionCoverage?.unresolved ?? savedCoverage?.unresolved ?? workingCoverage?.unresolved ?? null,
    source_backed: coverage?.source_backed ?? fallbackCoverage?.source_backed ?? null,
    ai_estimated: coverage?.ai_estimated ?? fallbackCoverage?.ai_estimated ?? null,
    source_backed_contributions: coverage?.source_backed_contributions ?? null,
    excluded: coverage?.excluded ?? revisionCoverage?.excluded ?? savedCoverage?.excluded ?? workingCoverage?.excluded ?? null,
    partial_known: coverage?.partial_known ?? revisionCoverage?.partial_known ?? savedCoverage?.partial_known ?? workingCoverage?.partial_known ?? null,
    needs_attention: coverage?.unresolved ?? savedCoverage?.unresolved ?? null,
    needs_amount: coverage?.needs_amount ?? null,
    needs_match: coverage?.needs_match ?? null,
    review_suggested: coverage?.review_suggested ?? null,
    counts_reconcile: coverage?.reconciled ?? (saved !== null ? true : null),
    coverage_summary: coverage !== null
      ? nutritionCoverageSummary(coverage)
      : saved !== null
        ? `Saved coverage: ${saved.coverage.resolved ?? 0}/${saved.coverage.total ?? 0} accounted for; ${saved.coverage.unresolved ?? 0} unresolved.`
        : null,
    alternative_scenarios: liveReviewCurrent ? authenticatedAlternativeScenarios(ctx) : [],
    unresolved_lines: active?.unresolved_lines ?? saved?.unresolved_lines ?? working?.unresolved_lines ?? [],
  };
  if (includeIngredients && liveReviewCurrent && n !== null) {
    data['ingredients'] = n.rows.slice(0, 60).map((r) => {
      const effective = linesByRef.get(r.line_ref);
      const contribution = effective?.contribution ?? effective?.candidate_contribution ??
        contributions.find((entry) => entry.line_ref === r.line_ref);
      return ({
      line_ref: r.line_ref,
      // The NAME is what may be shown to the user. `line_ref` is an internal
      // handle for binding and staleness only.
      label: r.original_text.slice(0, 120),
      status: effective?.status ?? r.status,
      source_status: r.status,
      contribution_used: effective?.contribution !== undefined,
      disposition: contribution?.disposition ?? 'edible',
      exclusion_role: contribution?.exclusion_role ?? 'none',
      exclusion_assumption: contribution?.exclusion_assumption ?? '',
      contribution_provenance: contribution?.classification ?? 'unknown',
      weight_provenance: contribution?.weight_grams !== undefined
        ? contribution.classification === 'source_backed' ? 'source_backed' : 'estimated_weight'
        : r.resolved_grams ? 'source_backed' : 'unknown',
      estimated_weight_grams: contribution?.weight_grams ?? null,
      nutrient_assumptions: contribution?.assumptions ?? [],
      known_nutrients: effective?.known_nutrients ?? [],
      unknown_nutrients: contribution?.unknown_nutrients ?? [],
      nutrient_contribution: contribution?.nutrients ?? {},
      food: r.selected_description ?? null,
      fdc_id: r.selected_fdc_id ?? null,
      food_authority: r.food_authority,
      mass_source: r.mass_source,
      resolved_grams: r.resolved_grams ?? null,
      ...(r.cooking_adjustment !== undefined ? { cooking_adjustment: r.cooking_adjustment } : {}),
      ...(r.cooking_adjustment_issue !== undefined ? { cooking_adjustment_issue: r.cooking_adjustment_issue } : {}),
      mass_basis_issue: effective?.mass_basis_issue ?? null,
      });
    });
  }
  return ok(
    'get_nutrition_review',
    coverage?.total === 0
      ? 'No ingredient lines in this recipe yet.'
      : coverage !== null
        ? nutritionCoverageSummary(coverage)
        : saved !== null
          ? `Saved Advanced Nutrition: ${saved.coverage.resolved ?? 0} of ${saved.coverage.total ?? 0} ingredient lines accounted for.`
          : 'No nutrition is recorded for the current recipe.',
    data,
  );
}

/**
 * SINC-2: read-only summary of USDA Branded contributions already explicitly
 * accepted into the working review. SHISO can explain and compare this evidence,
 * but this tool cannot search USDA, create a candidate, or apply nutrition.
 */
function getBrandedEvidence(ctx: ShisoToolContext): ShisoObservation {
  const n = ctx.nutrition;
  if (n === null) {
    return fail(
      'get_branded_evidence',
      'no_nutrition_review',
      'Advanced Nutrition is not currently open for this recipe.',
    );
  }
  if (!nutritionMatchesActiveRecipe(ctx)) {
    return fail(
      'get_branded_evidence',
      'stale_recipe',
      'This nutrition review no longer matches the open recipe. Re-analyse the current recipe before reviewing branded evidence.',
    );
  }
  const branded = (n.aiContributions ?? []).filter(
    (entry) => entry.source_kind === 'usda_branded' && entry.usda_branded !== undefined
  );
  if (branded.length === 0) {
    return ok(
      'get_branded_evidence',
      'No USDA Branded product evidence has been accepted into this working review.',
      { count: 0, items: [] },
    );
  }
  const items = branded.slice(0, 10).map((entry) => ({
    line_ref: entry.line_ref,
    ingredient: entry.ingredient.slice(0, 200),
    fdc_id: entry.usda_branded?.fdc_id,
    product: entry.usda_branded?.description,
    brand: entry.usda_branded?.brand_owner ?? entry.usda_branded?.brand_name ?? null,
    basis: entry.usda_branded?.basis,
    quantity_basis: entry.quantity_basis,
    confidence: entry.confidence,
    assumptions: entry.assumptions.slice(0, 8),
    nutrients: entry.nutrients,
    limitations: entry.usda_branded?.publication_date !== undefined
      ? [`USDA publication date: ${entry.usda_branded.publication_date}`]
      : [],
  }));
  return ok(
    'get_branded_evidence',
    `${items.length} accepted USDA Branded contribution${items.length === 1 ? '' : 's'} in the working review.`,
    { count: items.length, items },
  );
}

/** Only accepted recipe-bound values on currently unresolved lines change coverage. */
function acceptedAiEstimatedLines(
  rows: ReadonlyArray<LiveRowState>,
  contributions: ReadonlyArray<AiNutrientContribution>,
): Set<string> {
  return acceptedNutritionLines(rows, contributions, 'ai_estimate');
}

function acceptedNutritionLines(
  rows: ReadonlyArray<LiveRowState>,
  contributions: ReadonlyArray<AiNutrientContribution>,
  classification?: AiNutrientContribution['classification'],
): Set<string> {
  return new Set(deriveNutritionCoverage(rows, contributions).lines
    .filter((line) => line.contribution && (classification === undefined || line.contribution.classification === classification))
    .map((line) => line.line_ref));
}

function searchUsdaFoods(ctx: ShisoToolContext, query: string, limit: number): ShisoObservation {
  if (ctx.session === null) {
    return fail('search_usda_foods', 'no_nutrition_review', 'The USDA catalogue is not loaded.');
  }

  const boundedLimit = Math.min(limit, SHISO_LIMITS.maxSearchResults);
  const numericId = /^\d+$/.test(query.trim());
  if (numericId) {
    const direct = ctx.session.searchFoods(query, boundedLimit);
    if (!direct.ok || direct.results.length === 0) {
      return fail('search_usda_foods', 'catalog_search_empty', 'No matching USDA record was found.');
    }
    return ok('search_usda_foods', `${direct.results.length} matching USDA record(s)`, {
      query,
      identity: query,
      total_matches: direct.total,
      results: direct.results.map((result) => ({
        fdc_id: result.fdc_id,
        description: result.description.slice(0, 160),
        data_type: result.data_type,
        match_class: result.match_class,
        has_portion: result.has_portion,
        portion_summary: result.portion_summary ?? null,
        record_digest: result.record_digest,
      })),
    });
  }

  // The model may pass an authored phrase or a whole ingredient line. Project
  // the culinary identity first so preparation/quantity words never become
  // mandatory search tokens. The authenticated review still ranks; this layer
  // only rejects a different food head or a composite dish before the model sees
  // it. Exact authority results are never filtered.
  const projection = projectCulinaryIngredient(query);
  const results: Array<Record<string, unknown>> = [];
  const seen = new Set<number>();
  let rejected = 0;
  for (const identity of projection.identities.slice(0, 4)) {
    const review = ctx.session.reviewIngredient({ name: identity });
    const exact = review.outcome === 'matched_exact';
    const candidates = exact
      ? review.candidates.filter((candidate) => candidate.fdc_id === review.selected_fdc_id)
      : review.outcome === 'review_required'
        ? bestEffortDiscoveryCandidates(review)
        : [];
    for (const candidate of candidates) {
      const verdict = exact ? { compatible: true, reason: null } : candidateIdentityVerdict(identity, candidate.description);
      if (!verdict.compatible) {
        rejected += 1;
        continue;
      }
      if (seen.has(candidate.fdc_id)) continue;
      seen.add(candidate.fdc_id);
      const portions = ctx.session.reviewPortions(candidate.fdc_id);
      const usable = portions.ok
        ? portions.review.candidates.filter((portion) => portion.kind !== 'unusable' && portion.gram_weight > 0)
        : [];
      results.push({
        fdc_id: candidate.fdc_id,
        description: candidate.description.slice(0, 160),
        data_type: candidate.data_type,
        match_class: candidate.match_class,
        has_portion: usable.length > 0,
        portion_summary: usable[0]?.display_label ?? null,
        record_digest: candidate.record_digest,
        branch: identity,
        authority_exact: exact,
        compatible: true,
      });
    }
  }
  if (results.length === 0) {
    return fail(
      'search_usda_foods',
      'catalog_search_empty',
      `No identity-compatible USDA record was found for “${projection.identity.slice(0, 100)}”. Do not substitute an unrelated record; ask for a more specific ingredient or use a measured amount.`,
    );
  }
  return ok('search_usda_foods', `${results.length} matching USDA record(s) — identity-compatible`, {
    query,
    identity: projection.identity,
    identities: projection.identities,
    alternatives: projection.alternatives,
    flexible_mixture: projection.flexible_mixture,
    equal_choice: projection.equal_choice,
    choice_required: projection.choice_required,
    measurement_note: projection.measurement_note,
    total_matches: results.length,
    rejected_matches: rejected,
    results: results.slice(0, boundedLimit),
  });
}

function inspectUsdaFood(ctx: ShisoToolContext, fdcId: number): ShisoObservation {
  if (ctx.session === null) {
    return fail('inspect_usda_food', 'no_nutrition_review', 'The USDA catalogue is not loaded.');
  }
  const portions = ctx.session.reviewPortions(fdcId);
  if (!portions.ok) {
    return fail('inspect_usda_food', 'record_not_found', 'That record is not in the authenticated catalogue.');
  }
  const review = portions.review;
  const candidates = review.candidates.slice(0, SHISO_LIMITS.maxPortionCandidates);
  const usable = candidates.filter(
    (c) => c.kind !== 'unusable' && c.gram_weight > 0 && c.gram_weight < 100000,
  );
  const label = candidates[0]?.measure ?? `record ${review.fdc_id}`;
  return ok(
    'inspect_usda_food',
    usable.length === 0
      ? `Record ${review.fdc_id} has no usable portion`
      : `Record ${review.fdc_id} — ${usable.length} usable portion(s)`,
    {
      fdc_id: review.fdc_id,
      first_measure: label.slice(0, 120),
      record_digest: review.record_digest,
      has_usable_portion: usable.length > 0,
      unusable_reason:
        usable.length === 0
          ? 'No portion in this record carries a usable gram weight.'
          : null,
      portions: candidates.map((c) => ({
        index: c.index,
        portion_index: c.index,
        measure: c.measure.slice(0, 120),
        kind: c.kind,
        amount: c.amount ?? null,
        effective_amount: c.effective_amount,
        gram_weight: c.gram_weight,
        usable: c.kind !== 'unusable' && c.gram_weight > 0 && c.gram_weight < 100000,
      })),
    },
  );
}


/**
 * Scans the SAME deterministic ranked candidate set for records that carry a
 * usable authenticated portion. Purely read-only: it selects nothing, it only
 * reports what the authority already ranked.
 */
function compatiblePortionAlternatives(
  session: AdvancedNutritionSession,
  originalText: string,
  excludeFdcId: number,
): Array<Record<string, unknown>> {
  const review = session.reviewIngredient({ name: originalText });
  if (review.outcome !== 'review_required' && review.outcome !== 'matched_exact') return [];
  const out: Array<Record<string, unknown>> = [];
  for (const candidate of review.candidates.slice(0, 10)) {
    if (candidate.fdc_id === excludeFdcId) continue;
    const portions = session.reviewPortions(candidate.fdc_id);
    if (!portions.ok) continue;
    const usable = portions.review.candidates.filter(
      (c) => c.kind !== 'unusable' && c.gram_weight > 0 && c.gram_weight < 100000,
    );
    if (usable.length === 0) continue;
    out.push({
      fdc_id: candidate.fdc_id,
      description: candidate.description.slice(0, 160),
      match_class: candidate.match_class,
      record_digest: candidate.record_digest,
      review_digest: review.review_digest ?? null,
      usable_portions: usable.slice(0, 6).map((c) => ({
        index: c.index,
        portion_index: c.index,
        measure: c.measure.slice(0, 120),
        kind: c.kind,
        effective_amount: c.effective_amount,
        gram_weight: c.gram_weight,
      })),
    });
  }
  return out;
}

function findRow(ctx: ShisoToolContext, lineRef: string): LiveRowState | undefined {
  return (ctx.nutrition?.rows ?? []).find((r) => r.line_ref === lineRef);
}

function investigateIngredientAmount(ctx: ShisoToolContext, lineRef: string): ShisoObservation {
  if (!lineRef) return fail('investigate_ingredient_amount', 'unknown_line_ref', 'That ingredient is not part of the current recipe review.');
  if (ctx.nutrition === null) {
    return fail(
      'investigate_ingredient_amount',
      'no_nutrition_review',
      'Advanced Nutrition is not currently open.',
    );
  }
  if (!nutritionMatchesActiveRecipe(ctx)) {
    return fail('investigate_ingredient_amount', 'stale_recipe', 'The nutrition review changed with the recipe. Refresh the current review before investigating unresolved ingredients.');
  }
  const row = findRow(ctx, lineRef);
  if (row === undefined) {
    return fail(
      'investigate_ingredient_amount',
      'unknown_line_ref',
      'That ingredient is not part of the current recipe review.',
    );
  }
  if (ctx.session === null) {
    return fail(
      'investigate_ingredient_amount',
      'no_nutrition_review',
      'The USDA catalogue is not loaded.',
    );
  }

  const base: Record<string, unknown> = {
    line_ref: row.line_ref,
    label: row.original_text.slice(0, 120),
    original_text: row.original_text.slice(0, 200),
    status: row.status,
    food: row.selected_description ?? null,
    fdc_id: row.selected_fdc_id ?? null,
    food_authority: row.food_authority,
    mass_source: row.mass_source,
    resolved_grams: row.resolved_grams ?? null,
    ...(row.cooking_adjustment !== undefined ? { cooking_adjustment: row.cooking_adjustment } : {}),
    ...(row.cooking_adjustment_issue !== undefined ? { cooking_adjustment_issue: row.cooking_adjustment_issue } : {}),
    mass_basis_issue: row.mass_basis_issue ?? null,
  };

  // Why is it unresolved, according to the deterministic engine itself?
  if (row.status === 'needs_match') {
    const review = ctx.session.reviewIngredient({ name: row.original_text });
    const reviewable =
      review.outcome === 'review_required' || review.outcome === 'matched_exact';
    const candidates = reviewable ? review.candidates.slice(0, 6) : [];
    return ok(
      'investigate_ingredient_amount',
      `${row.original_text.slice(0, 60)} has no confident food match`,
      {
        ...base,
        diagnosis: 'no_confident_food_match',
        compatible_candidates: candidates.map((c) => ({
          fdc_id: c.fdc_id,
          description: c.description.slice(0, 160),
          match_class: c.match_class,
          record_digest: c.record_digest,
        })),
      },
    );
  }

  // needs_amount caused by a purchased-versus-edible basis mismatch: the food
  // and the authored mass are known, but the selected record is an edible
  // fraction. The ONLY resolutions are a justified edible yield or a compatible
  // whole-form source; a source portion cannot repair this.
  if (row.mass_basis_issue !== undefined) {
    return ok(
      'investigate_ingredient_amount',
      `${row.original_text.slice(0, 60)} — edible yield required`,
      {
        ...base,
        diagnosis: 'edible_basis_required',
        actionable:
          'Supply a justified edible-yield percentage and rationale through select_usda_nutrition_source, ' +
          'or choose a compatible whole-form source. The authored quantity must not change.',
      },
    );
  }

  // needs_amount: the food is known, the mass is not. Explain exactly why,
  // AND — this is the part that matters — whether a COMPATIBLE ALTERNATIVE
  // record carries authenticated portions the selected one does not.
  const fdcId = row.selected_fdc_id;
  const detail: Record<string, unknown> = { ...base, diagnosis: 'food_known_mass_unresolved' };
  detail['selected_record_portion_count'] = null;
  detail['compatible_alternatives_with_portions'] = [];
  if (typeof fdcId === 'number') {
    const portions = ctx.session.reviewPortions(fdcId);
    if (portions.ok) {
      const candidates = portions.review.candidates.slice(0, SHISO_LIMITS.maxPortionCandidates);
      const usable = candidates.filter((c) => c.kind !== 'unusable' && c.gram_weight > 0 && c.gram_weight < 100000);
      detail['selected_fdc_id'] = fdcId;
      detail['selected_record_digest'] = portions.review.record_digest;
      detail['selected_record_has_usable_portion'] = usable.length > 0;
      void 0;
      detail['selected_portion_count'] = candidates.length;
      detail['usable_portions'] = usable.slice(0, 10).map((c) => ({
        index: c.index,
        measure: c.measure.slice(0, 120),
        kind: c.kind,
        effective_amount: c.effective_amount,
        gram_weight: c.gram_weight,
      }));
      detail['selected_record_portion_count'] = candidates.length;
      if (usable.length === 0) {
        detail['limitation'] =
          'The currently selected USDA record carries no portion with a usable gram weight, so no authenticated mass can be derived for it.';
      }
    }

    // COMPATIBLE-ALTERNATIVE SCAN. The selected record may simply be the wrong
    // record: the ranked candidate set can contain a same-family record that
    // DOES carry authenticated portions. This is investigation, not selection —
    // Shiso reports the evidence and the existing application authority decides.
    const scan = compatiblePortionAlternatives(ctx.session, row.original_text, fdcId);
    detail['compatible_alternatives_with_portions'] = scan;
    if (scan.length > 0) {
      detail['limitation'] =
        'The selected record has no usable portion, but ' + scan.length +
        ' compatible alternative record(s) in the same ranked set DO carry authenticated portions.';
    }
    const counts = ctx.session.reviewCountPortions({ name: row.original_text }, fdcId);
    if (counts.ok) {
      const cr = counts.review;
      detail['count_portion_applicable'] = cr.applicable;
      detail['count_portion_candidates'] = cr.candidates
        .slice(0, SHISO_LIMITS.maxCountPortionCandidates)
        .map((c) => ({
          index: c.index,
          measure: c.measure.slice(0, 120),
          amount: c.amount,
          gram_weight: c.gram_weight,
          unit: c.unit,
          size: c.size,
        }));
    }
  }
  return ok(
    'investigate_ingredient_amount',
    `${row.original_text.slice(0, 60)} — food identified, mass unresolved`,
    detail,
  );
}

/**
 * ONE bounded deterministic pass over every unresolved line.
 *
 * Replaces the model+tool cycle per ingredient that exhausted the turn budget in
 * the human test. The report is grounded entirely in the live review and the
 * authenticated session; when it cannot cover every line it reports exactly how
 * many it examined and hands back a cursor so the user can continue.
 */

/**
 * One culinary investigation for an unresolved line. Pure/read-only; it
 * separates identity, quantity, authored alternatives, flexible composition,
 * and measurable evidence before the model sees candidates. It never selects a
 * source or returns a gram weight that is not an authenticated portion.
 */
function culinaryLineInvestigation(
  ctx: ShisoToolContext,
  row: LiveRowState,
): Record<string, unknown> {
  if (ctx.session === null) {
    return { identity: null, candidates: [], next_action: { kind: 'no_source', reason: 'catalogue_unavailable' } };
  }
  const authored = ctx.recipe?.ingredients.find((entry) => entry.line_ref === row.line_ref);
  const original = authored?.text ?? row.original_text;
  const projection = projectCulinaryIngredient(original);
  const candidates: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();
  let rejected = 0;
  const branchReports: Array<Record<string, unknown>> = [];
  const branchIdentities = [...projection.identities];
  const searchBranch = (identity: string): void => {
    const review = ctx.session!.reviewIngredient({ name: identity });
    const exact = review.outcome === 'matched_exact';
    const ranked = exact
      ? review.candidates.filter((candidate) => candidate.fdc_id === review.selected_fdc_id)
      : review.outcome === 'review_required'
        ? bestEffortDiscoveryCandidates(review)
        : [];
    const branchCandidates: Array<Record<string, unknown>> = [];
    for (const candidate of ranked.slice(0, 12)) {
      const verdict = exact
        ? { compatible: true, reason: null }
        : candidateIdentityVerdict(identity, candidate.description);
      if (!verdict.compatible) {
        rejected += 1;
        continue;
      }
      const portions = ctx.session!.reviewPortions(candidate.fdc_id);
      const usable = portions.ok
        ? portions.review.candidates.filter((portion) => portion.kind !== 'unusable' && portion.gram_weight > 0 && portion.gram_weight < 100000)
        : [];
      // Match the authored measurement, not merely the first portion on the
      // record. Density makes any compatible volume portion equivalent for a
      // volume line and any mass portion equivalent for a mass line, but a
      // count must name the same thing ("tortilla" is not "slice" or "package").
      let preferred: (typeof usable)[number] | undefined;
      const singularTokens = (value: string): readonly string[] =>
        value
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .split(/\s+/)
          .filter((token) => token.length >= 3)
          .map((token) => token.replace(/s$/, ''));
      if (projection.measurement_kind === 'volume' && projection.milliliters !== null) {
        const milliliters = projection.milliliters;
        const index = selectDeterministicVolumePortionIndex(
          ctx.session!,
          candidate.fdc_id,
          milliliters,
          projection.normalized_unit ?? projection.unit ?? undefined,
          identity,
        );
        const volumePortions = usable.filter((portion) => portion.kind === 'volume');
        const gramsFor = (portion: (typeof volumePortions)[number]): number | undefined => {
          if (portion.volume_ml === null || !(portion.volume_ml > 0) || !(portion.gram_weight > 0)) return undefined;
          const grams = (milliliters / portion.volume_ml) * portion.gram_weight;
          return Number.isFinite(grams) && grams > 0 ? grams : undefined;
        };
        const first = volumePortions[0];
        const firstGrams = first === undefined ? undefined : gramsFor(first);
        // Only use a different volume portion when every usable volume portion
        // resolves to the same weight within portion-rounding tolerance. This
        // keeps a tablespoon of butter honest while refusing to guess between
        // genuinely different preparations of the same food.
        const equivalent = firstGrams !== undefined && volumePortions.every((portion) => {
          const grams = gramsFor(portion);
          return grams !== undefined && Math.abs(grams - firstGrams) <= Math.max(0.1, firstGrams * 0.01);
        });
        preferred = index === undefined
          ? equivalent ? first : undefined
          : usable.find((portion) => portion.index === index) ?? (equivalent ? first : undefined);
      } else if (projection.measurement_kind === 'mass' && projection.grams !== null) {
        // The authored mass is authoritative. Never bind a source portion here:
        // the calculator treats direct mass + a source portion as a conflict.
        // Identity selection alone is sufficient and preserves the authored mass.
        preferred = undefined;
      } else {
        // Count-like lines (including lines whose authored count unit did not
        // parse, such as "8 burrito-size tortillas") may use a count portion
        // only when its measure names the same item. The authored unit wins when
        // present, so "1 can tomatoes" can never fall through to "1 tomato".
        const unitTokens = projection.unit !== null ? singularTokens(projection.unit) : [];
        const nounTokens = singularTokens(projection.count_noun ?? projection.identity);
        const requested = new Set(unitTokens.length > 0 ? unitTokens : nounTokens);
        if (projection.amount !== null && requested.size > 0) {
          preferred = usable.find((portion) => {
            if (portion.kind !== 'count') return false;
            return singularTokens(portion.measure).some((token) => requested.has(token));
          });
        }
      }
      const record = {
        branch: identity,
        fdc_id: candidate.fdc_id,
        description: candidate.description.slice(0, 160),
        match_class: candidate.match_class,
        record_digest: candidate.record_digest,
        review_digest: review.review_digest ?? null,
        authority_exact: exact,
        usable_portions: usable.slice(0, 6).map((portion) => ({
          index: portion.index,
          portion_index: portion.index,
          measure: portion.display_label.slice(0, 120),
          gram_weight: portion.gram_weight,
        })),
        direct_mass_selectable: projection.measurement_kind === 'mass' && projection.grams !== null,
        preferred_portion_index: preferred?.index ?? null,
        preferred_grams: projection.measurement_kind === 'mass' ? projection.grams : (preferred?.gram_weight ?? null),
      };
      const key = `${identity}:${candidate.fdc_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      branchCandidates.push(record);
      candidates.push(record);
    }
    branchReports.push({
      identity,
      authority_exact: exact,
      compatible_candidates: branchCandidates,
    });
  };

  for (const identity of branchIdentities.slice(0, 4)) searchBranch(identity);
  // Compound size/format descriptors can hide an otherwise exact food head
  // ("burrito tortillas" -> "tortillas"). Only try the head after the full
  // identity produced no candidate at all; never broaden a line that already
  // has evidence.
  if (candidates.length === 0 && branchIdentities.length === 1) {
    for (const identity of projection.fallback_identities) {
      if (!branchIdentities.includes(identity)) searchBranch(identity);
    }
  }

  const primaryIdentity = projection.identities[0] ?? projection.identity;
  const primaryCandidates = (projection.equal_choice || projection.flexible_mixture)
    ? candidates.filter((candidate) => candidate['branch'] === primaryIdentity)
    : candidates;
  const selectable = primaryCandidates.find((candidate) =>
    candidate['preferred_portion_index'] !== null || candidate['direct_mass_selectable'] === true
  );
  let nextAction: Record<string, unknown>;
  let pendingChoice: Record<string, unknown> | null = null;
  if (projection.measurement_note !== null) {
    nextAction = {
      kind: 'needs_measurement',
      line_ref: row.line_ref,
      note: projection.measurement_note,
      candidates,
    };
    pendingChoice = {
      kind: 'measurement',
      line_ref: row.line_ref,
      label: original.slice(0, 160),
      note: projection.measurement_note,
    };
  } else if (projection.flexible_mixture) {
    nextAction = {
      kind: 'composition_choice',
      line_ref: row.line_ref,
      options: projection.identities,
      candidates,
      note: 'This line is a flexible mixture. A precise composition and proportions require the user’s choice; do not present an invented mixture as verified.',
    };
    pendingChoice = {
      kind: 'composition',
      line_ref: row.line_ref,
      label: original.slice(0, 160),
      options: projection.identities,
    };
  } else if (projection.equal_choice) {
    nextAction = {
      kind: 'ingredient_choice',
      line_ref: row.line_ref,
      options: projection.identities,
      candidates,
      note: 'These are equal authored alternatives. Ask which one was actually used; do not choose one silently.',
    };
    pendingChoice = {
      kind: 'ingredient',
      line_ref: row.line_ref,
      label: original.slice(0, 160),
      options: projection.identities,
    };
  } else if (selectable !== undefined) {
    const directMass = selectable['direct_mass_selectable'] === true;
    nextAction = {
      kind: 'select_source',
      line_ref: row.line_ref,
      fdc_id: selectable['fdc_id'],
      ...(directMass
        ? { direct_mass_grams: selectable['preferred_grams'] }
        : { portion_index: selectable['preferred_portion_index'] }),
      ...(directMass ? {} : { gram_weight: selectable['preferred_grams'] }),
      description: selectable['description'],
      note: directMass
        ? 'Select this authenticated food identity through select_usda_nutrition_source and OMIT portion_index; the authored mass is authoritative.'
        : 'Select this authenticated source through select_usda_nutrition_source, then continue the task.',
    };
  } else if (primaryCandidates.length > 0) {
    nextAction = {
      kind: 'choose_candidate',
      line_ref: row.line_ref,
      candidates: primaryCandidates.slice(0, 3),
      note: 'Compatible candidates exist, but none has an authenticated portion that matches the authored measurement without guessing. A validated AI estimate may resolve the line when authorized; otherwise ask for the measured weight actually used. Do not substitute a package, slice, or different preparation, and do not ask for an amount already authored.',
    };
    pendingChoice = {
      kind: 'measurement',
      line_ref: row.line_ref,
      label: original.slice(0, 160),
      note: 'A compatible authenticated record exists, but its portions do not match the authored measurement. A validated AI estimate may resolve it when authorized; otherwise only a measured weight from the user can resolve it. Do not ask for an amount already authored.',
    };
  } else {
    nextAction = {
      kind: 'no_compatible_source',
      line_ref: row.line_ref,
      note: 'No identity-compatible authenticated record was found. Do not substitute an unrelated food; ask for a more specific ingredient or a measured amount.',
    };
  }

  return {
    line_ref: row.line_ref,
    label: original.slice(0, 160),
    identity: projection.identity,
    identities: projection.identities,
    quantity: {
      amount: projection.amount,
      unit: projection.unit,
      measurement_kind: projection.measurement_kind,
    },
    preparation: authored?.preparation ?? null,
    alternatives: projection.alternatives,
    primary_index: projection.primary_index,
    flexible_mixture: projection.flexible_mixture,
    equal_choice: projection.equal_choice,
    choice_required: projection.choice_required,
    measurement_note: projection.measurement_note,
    current_food: row.selected_description ?? null,
    current_fdc_id: row.selected_fdc_id ?? null,
    resolved_grams: row.resolved_grams ?? null,
    status: row.status,
    compatible_candidates: candidates.slice(0, 8),
    rejected_candidates: rejected,
    branches: branchReports,
    next_action: nextAction,
    pending_choice: pendingChoice,
  };
}

function investigateUnresolvedIngredients(
  ctx: ShisoToolContext,
  cursor: string | undefined,
  statuses: readonly ('needs_amount' | 'needs_match')[] | undefined,
): ShisoObservation {
  if (ctx.nutrition === null) {
    return fail(
      'investigate_unresolved_ingredients',
      'no_nutrition_review',
      'Advanced Nutrition is not currently open for this recipe, so there is no review to investigate.',
    );
  }
  if (ctx.session === null) {
    return fail(
      'investigate_unresolved_ingredients',
      'no_nutrition_review',
      'The authenticated USDA catalogue is not loaded.',
    );
  }
  const coverage = deriveNutritionCoverage(ctx.nutrition.rows, ctx.nutrition.aiContributions ?? []);
  const effectiveByRef = new Map(coverage.lines.map((line) => [line.line_ref, line]));
  const acceptedAi = new Set(coverage.lines.filter((line) => line.contribution?.classification === 'ai_estimate').map((line) => line.line_ref));
  const acceptedSource = new Set(coverage.lines.filter((line) => line.contribution?.classification === 'source_backed').map((line) => line.line_ref));
  const actionableRows = ctx.nutrition.rows.filter((row) => {
    const effective = effectiveByRef.get(row.line_ref);
    return effective?.resolved !== true && effective?.status !== 'excluded';
  });
  const report = runBatchInvestigation({
    session: ctx.session,
    rows: actionableRows,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(statuses !== undefined ? { statuses } : {}),
  });

  const summary =
    report.total_unresolved === 0
      ? `No ingredient lines require more source investigation. ${coverage.ai_estimated} are covered by AI estimates, ${coverage.source_backed_contributions} by source-backed contributions, and ${coverage.partial_known} have remaining unknown nutrients.`
      : report.complete
        ? `Investigated all ${report.total_unresolved} unresolved ingredient(s): ` +
          `${report.counts.alternative_portion_available} can be corrected with an authenticated alternative, ` +
          `${report.counts.suggested_match_awaiting_review} have a suggested match awaiting review, ` +
          `${report.counts.count_portion_available} have a count measure, ` +
          `${report.counts.needs_user_measurement} need a measurement only you can supply, ` +
          `${report.counts.needs_food_identity} have no confident food match.`
        : `Investigated ${report.examined} of ${report.total_unresolved} unresolved ingredient(s) — ` +
          `${report.remaining} ingredient(s) are still to investigate.`;

  const lineReports = report.lines.map((l) => {
    const row = findRow(ctx, l.line_ref);
    // Culinary enrichment is additive. A minimal/injected surface that cannot
    // support it must still receive the existing authoritative batch report.
    let culinary: Record<string, unknown> | null = null;
    if (row !== undefined) {
      try {
        culinary = culinaryLineInvestigation(ctx, row);
      } catch {
        culinary = null;
      }
    }
    return {
      // Internal handle, for binding and staleness only. NEVER printed to the
      // user — `label` is the ingredient's own text and is what may be shown.
      line_ref: l.line_ref,
      label: l.label,
      status: l.status,
      classification: l.classification,
      reason: l.reason,
      current_food: l.current_food,
      current_fdc_id: l.current_fdc_id,
      resolved_grams: l.resolved_grams,
      correction_available: l.correction_available,
      needs_from_user:
        l.classification === 'needs_user_measurement'
          ? 'Enter the weight yourself in Advanced Nutrition; only a measurement you take can supply this.'
          : l.classification === 'needs_food_identity' && l.alternatives.length === 0
            ? 'Rephrase or specify this ingredient more precisely so the catalogue can match it.'
            : null,
      alternatives: l.alternatives.map((a) => ({
        fdc_id: a.fdc_id,
        description: a.description,
        match_class: a.match_class,
        record_digest: a.record_digest,
        review_digest: a.review_digest,
        usable_portions: a.usable_portions,
      })),
      candidates: l.candidates,
      // The model should reason from this culinary projection, not from raw
      // token-overlap candidates above.
      culinary,
      compatible_candidates: culinary?.['compatible_candidates'] ?? [],
      next_action: culinary?.['next_action'] ?? null,
      pending_choice: culinary?.['pending_choice'] ?? null,
    };
  });
  const pendingChoices = lineReports
    .map((line) => line.pending_choice)
    .filter((choice): choice is Record<string, unknown> => choice !== null && choice !== undefined);
  const nextActions = lineReports
    .map((line) => line.next_action)
    .filter((action): action is Record<string, unknown> => action !== null && action !== undefined);
  const questionParts = pendingChoices.slice(0, 6).map((choice, index) => {
    const label = typeof choice['label'] === 'string' ? choice['label'] : 'an ingredient';
    const options = Array.isArray(choice['options'])
      ? choice['options'].filter((option): option is string => typeof option === 'string')
      : [];
    if (choice['kind'] === 'measurement') {
      return `${index + 1}) For “${label}”, the authored amount is already stated. May I use a validated estimate, or what gram weight did you measure?`;
    }
    if (choice['kind'] === 'composition') {
      return `${index + 1}) For “${label}”, which vegetables and roughly what proportions were used${options.length > 0 ? ` (for example ${options.slice(0, 4).join(', ')})` : ''}?`;
    }
    return `${index + 1}) For “${label}”, which did you actually use${options.length > 0 ? `: ${options.join(' or ')}` : ''}?`;
  });
  const consolidatedQuestion = questionParts.length === 0
    ? null
    : `I can finish more of the nutrition after one consolidated choice set: ${questionParts.join(' ')}`;

  return ok('investigate_unresolved_ingredients', summary, {
    ai_estimated: acceptedAi.size,
    source_backed_contributions: acceptedSource.size,
    partial_known: coverage.partial_known,
    source_backed: coverage.source_backed,
    needs_attention: report.total_unresolved,
    examined: report.examined,
    total_unresolved: report.total_unresolved,
    remaining: report.remaining,
    complete: report.complete,
    next_cursor: report.next_cursor,
    classification_counts: report.counts,
    lines: lineReports,
    next_actions: nextActions,
    pending_user_choices: pendingChoices,
    consolidated_question: consolidatedQuestion,
    continuation_hint: report.complete
      ? null
      : `${report.remaining} ingredient(s) remain. Ask me to continue and I will investigate the rest without repeating this work.`,
  });
}

const MAX_COMPLETION_BRANDED_SEARCHES = 4;
const MAX_COMPLETION_RESEARCH_TARGETS = 3;

interface CompletionRecipeSnapshot {
  readonly title: string;
  readonly servings: number | null;
  readonly ingredients: ReadonlyArray<{ readonly line_ref: string | null; readonly text: string; readonly name: string }>;
  readonly instructions: ReadonlyArray<string>;
}

function completionRecipeSnapshot(ctx: ShisoToolContext): CompletionRecipeSnapshot | null {
  if (ctx.recipe === null) return null;
  return Object.freeze({
    title: ctx.recipe.title,
    servings: ctx.recipe.servings,
    ingredients: Object.freeze(ctx.recipe.ingredients.map((entry) => Object.freeze({
      line_ref: typeof entry.line_ref === 'string' ? entry.line_ref : null,
      text: entry.text,
      name: entry.name,
    }))),
    instructions: Object.freeze(ctx.recipe.instructions.map((step) => step.text)),
  });
}

function completionSnapshotKey(snapshot: CompletionRecipeSnapshot | null): string {
  return snapshot === null ? '' : JSON.stringify(snapshot);
}

function completionTarget(line: { readonly line_ref: string; readonly text: string }): {
  readonly target: BrandedLookupTarget;
  readonly research: Omit<ResearchTarget, 'ambiguity'>;
} | null {
  const measurement = completionLookupTarget(line.text);
  if (!measurement) return null;
  const shared = {
    line_ref: line.line_ref,
    ingredient_text: line.text,
    query: measurement.query,
    amount: measurement.amount,
    unit: measurement.unit,
    measurement_kind: measurement.measurement_kind,
    ...(measurement.grams !== undefined ? { quantity_grams: measurement.grams } : {}),
    ...(measurement.milliliters !== undefined ? { quantity_ml: measurement.milliliters } : {}),
  };
  return Object.freeze({
    target: Object.freeze(shared) as BrandedLookupTarget,
    research: Object.freeze(shared) as Omit<ResearchTarget, 'ambiguity'>,
  });
}

/**
 * SINC-3 — bounded, source-first completion of the CURRENT unresolved review.
 *
 * The user's explicit "resolve/finish/complete the missing nutrition" request is
 * the authorization. The pipeline runs entirely through the EXISTING authorities:
 *
 *   1. deterministic generic USDA analysis + calculator (the Calculate button);
 *   2. USDA Branded manufacturer evidence (SINC-2), strong usable candidates only;
 *   3. bounded external nutrition research (AN-WEB-1), eligible identity lines only;
 *   4. validated AI estimates for whatever remains.
 *
 * It only prepares contributions in the UNSAVED working review. It never applies
 * a saved block, never writes to the Vault, and never promotes a branded proposal
 * to trusted provenance (Apply still performs the SINC-2 server verification).
 */
function nutrientGapLines(coverage: NutritionCoverage): ReadonlyArray<EffectiveNutritionLine> {
  return coverage.lines.filter((line) =>
    line.contribution !== undefined &&
    line.contribution.classification === 'ai_estimate' &&
    line.partial_known &&
    line.unknown_nutrients.length > 0
  );
}

function mergeGapContribution(
  existing: AiNutrientContribution,
  gap: AiNutrientContribution,
): { readonly contribution: AiNutrientContribution; readonly filled: ReadonlyArray<{ id: string; amount: number; unit: string }> } {
  if (existing.classification !== 'ai_estimate' || gap.line_ref !== existing.line_ref) {
    return { contribution: existing, filled: [] };
  }
  const nutrients = { ...existing.nutrients };
  const filled: Array<{ id: string; amount: number; unit: string }> = [];
  for (const [id, value] of Object.entries(gap.nutrients)) {
    if (value === undefined) continue;
    if (existing.nutrients[id as keyof typeof existing.nutrients] !== undefined) continue;
    if (!existing.unknown_nutrients.includes(id as never)) continue;
    (nutrients as Record<string, { amount: number; unit: string }>)[id] = { amount: value.amount, unit: value.unit };
    filled.push({ id, amount: value.amount, unit: value.unit });
  }
  if (filled.length === 0) return { contribution: existing, filled };
  const unknownNutrients = existing.unknown_nutrients.filter(
    (id) => (nutrients as Record<string, unknown>)[id] === undefined
  );
  const assumptions = [...new Set([
    ...existing.assumptions,
    ...gap.assumptions,
    'Additional nutrient values were estimated in a focused nutrient-gap pass.',
  ])].slice(0, 12);
  return {
    contribution: Object.freeze({
      ...existing,
      nutrients: Object.freeze(nutrients),
      unknown_nutrients: Object.freeze(unknownNutrients),
      assumptions: Object.freeze(assumptions),
    }),
    filled,
  };
}

function buildWholeRecipeNutrientReport(
  coverage: ReadonlyArray<ShisoNutrientCoverageEntry>,
  contributions: ReadonlyArray<AiNutrientContribution>,
  supplements: ReadonlyArray<AiNutrientSupplement>,
  filledByRef: ReadonlyMap<string, ReadonlyArray<{ id: string; amount: number; unit: string }>>,
) {
  const aiLines = contributions.filter(
    (entry) => entry.classification === 'ai_estimate' && entry.disposition !== 'excluded'
  );
  const supplementTotals = sumNutrientSupplements(supplements) as Record<string, {
    amount: number;
    covered_ingredient_count: number;
    lines: ReadonlySet<string>;
  }>;
  const nutrients = coverage.map((entry) => {
    const remainingAiLines = aiLines
      .filter((line) => line.nutrients[entry.id] === undefined && line.unknown_nutrients.includes(entry.id))
      .map((line) => ({ line_ref: line.line_ref, label: line.ingredient }));
    const filledAiLines = [...filledByRef.values()].filter((values) =>
      values.some((value) => value.id === entry.id)
    ).length;
    const supplementLines = supplementTotals[entry.id]?.lines ?? new Set<string>();
    const remainingSourceLines = entry.missing_source_lines.filter((line) => !supplementLines.has(line.line_ref));
    const supplementedSourceLines = [
      ...(entry.supplemented_lines ?? []),
      ...entry.missing_source_lines.filter((line) => supplementLines.has(line.line_ref)),
    ];
    const totalSupplementAmount = supplementTotals[entry.id]?.amount ?? 0;
    const existingSupplementAmount = entry.supplemental_estimated_amount ?? 0;
    const existingSupplementLines = entry.supplemented_lines?.length ?? 0;
    const totalSupplementLines = supplementTotals[entry.id]?.covered_ingredient_count ?? 0;
    const newSupplementAmount = Math.max(0, totalSupplementAmount - existingSupplementAmount);
    const newSupplementLines = Math.max(0, totalSupplementLines - existingSupplementLines);
    // The published coverage snapshot predates this pass. Add ONLY this pass's
    // supplemental amounts so existing supplements are never double-counted.
    const totalAmount = entry.total_amount === null
      ? totalSupplementAmount > 0 ? Math.round(totalSupplementAmount * 1e6) / 1e6 : null
      : Math.round((entry.total_amount + newSupplementAmount) * 1e6) / 1e6;
    const unknownTotal = totalAmount === null;
    const status = unknownTotal
      ? 'unknown' as const
      : remainingSourceLines.length + remainingAiLines.length > 0
        ? 'partial' as const
        : 'complete' as const;
    return Object.freeze({
      id: entry.id,
      label: entry.label,
      unit: entry.unit,
      status,
      total_amount: totalAmount,
      derived_source_subtotal: entry.derived_source_subtotal,
      ai_estimated_amount: entry.ai_estimated_amount,
      supplemental_estimated_amount: Math.round(totalSupplementAmount * 1e6) / 1e6,
      covered_ingredient_count: entry.covered_ingredient_count + newSupplementLines,
      measurable_ingredient_count: entry.measurable_ingredient_count,
      missing_source_count: remainingSourceLines.length,
      missing_source_line_refs: remainingSourceLines.map((line) => line.line_ref),
      supplemented_source_count: supplementedSourceLines.length,
      supplemented_source_line_refs: supplementedSourceLines.map((line) => line.line_ref),
      missing_ai_count: remainingAiLines.length,
      missing_ai_line_refs: remainingAiLines.map((line) => line.line_ref),
      filled_ai_lines: filledAiLines,
    });
  });
  const sourceGapNutrients = nutrients.filter((entry) => entry.missing_source_count > 0);
  const aiGapNutrients = nutrients.filter((entry) => entry.missing_ai_count > 0 || entry.filled_ai_lines > 0);
  const remainingSourceGapValues = nutrients.reduce((sum, entry) => sum + entry.missing_source_count, 0);
  const remainingAiGapValues = nutrients.reduce((sum, entry) => sum + entry.missing_ai_count, 0);
  const supplementedSourceValues = nutrients.reduce((sum, entry) => sum + entry.supplemented_source_count, 0);
  const reasons: string[] = [];
  if (remainingAiGapValues > 0) {
    reasons.push('AI-estimated line gaps can be retried with a working provider');
  }
  if (remainingSourceGapValues > 0) {
    reasons.push(
      'remaining source-backed gaps can be attempted with another bounded AI supplement pass; values without a defensible estimate remain unknown'
    );
  }
  if (reasons.length === 0) reasons.push('no remaining declared nutrient gaps');
  return Object.freeze({
    total_nutrients: nutrients.length,
    complete_nutrients: nutrients.filter((entry) => entry.status === 'complete').length,
    partial_nutrients: nutrients.filter((entry) => entry.status === 'partial').length,
    unknown_nutrients: nutrients.filter((entry) => entry.status === 'unknown').length,
    nutrients: Object.freeze(nutrients),
    source_gap_nutrients: Object.freeze(sourceGapNutrients),
    ai_gap_nutrients: Object.freeze(aiGapNutrients),
    remaining_source_gap_values: remainingSourceGapValues,
    remaining_ai_gap_values: remainingAiGapValues,
    supplemented_source_values: supplementedSourceValues,
    total_supplements: supplements.length,
    additional_completion: Object.freeze({
      possible: remainingAiGapValues > 0 || remainingSourceGapValues > 0,
      reason: `${reasons.join('; ')}.`,
    }),
  });
}

function wholeRecipeNutrientSummary(report: ReturnType<typeof buildWholeRecipeNutrientReport>): string {
  if (report.total_nutrients === 0) {
    return 'Whole-recipe nutrient coverage is unavailable from the current review snapshot.';
  }
  const priority = new Set(['niacin', 'added_sugars']);
  const orderedSourceGaps = [...report.source_gap_nutrients].sort((left, right) =>
    Number(priority.has(right.id)) - Number(priority.has(left.id))
  );
  const sourceNames = orderedSourceGaps.map((entry) => entry.label).join(', ');
  const supplementedNutrients = report.nutrients.filter((entry) => entry.supplemented_source_count > 0);
  const aiNames = report.ai_gap_nutrients
    .filter((entry) => entry.missing_ai_count > 0)
    .map((entry) => entry.label)
    .join(', ');
  return (
    `Whole-recipe nutrient coverage: ${report.complete_nutrients} of ${report.total_nutrients} nutrients complete, ` +
    `${report.partial_nutrients} partial, ${report.unknown_nutrients} unknown. ` +
    (report.supplemented_source_values > 0
      ? `Supplemental AI estimates cover ${report.supplemented_source_values} source-backed nutrient-line value(s)` +
        `${supplementedNutrients.length > 0 ? ` (${supplementedNutrients.map((entry) => entry.label).join(', ')})` : ''}. `
      : 'No source-backed nutrient value has been supplemented. ') +
    (report.remaining_source_gap_values > 0
      ? `USDA source-backed gaps remain for ${report.remaining_source_gap_values} nutrient-line value(s) across ` +
        `${report.source_gap_nutrients.length} nutrient(s)${sourceNames ? ` (${sourceNames})` : ''}; defensible values can be proposed only as separately labeled supplemental AI estimates, otherwise they remain unknown. `
      : 'No USDA source-backed nutrient-line gaps remain. ') +
    (report.remaining_ai_gap_values > 0
      ? `AI-estimated gaps remain for ${report.remaining_ai_gap_values} nutrient-line value(s)${aiNames ? ` (${aiNames})` : ''}. `
      : 'No AI-estimated nutrient gaps remain. ') +
    'Known source-backed subtotals and AI-estimated amounts remain separate; verified USDA values are never overwritten by AI estimates. ' +
    `Additional completion: ${report.additional_completion.reason}`
  );
}

const MAX_SOURCE_SUPPLEMENT_GAPS = 160;

interface SourceSupplementPlanLine {
  readonly line_ref: string;
  readonly label: string;
  readonly fdc_id?: number;
  readonly record_digest?: string;
  readonly weight_grams?: number;
  readonly source_release?: string;
  readonly nutrients: Set<string>;
}

/**
 * Plans a bounded set of source-backed line/nutrient gaps. Priority nutrients
 * (added sugars, niacin, fiber, fats, cholesterol, vitamins/minerals) are
 * considered first; at most MAX_SOURCE_SUPPLEMENT_GAPS pairs are sent to one AI
 * request. The full gap count is retained for truthful reporting.
 */
function planSourceSupplementGaps(nutrition: NonNullable<ShisoToolContext['nutrition']>): {
  readonly focus: ReadonlyArray<{ line_ref: string; unknown_nutrients: ReadonlyArray<string> }>;
  readonly lines: ReadonlyArray<SourceSupplementPlanLine>;
  readonly total: number;
  readonly sourcesByRef: ReadonlyMap<string, { nutrient_ids: ReadonlyArray<NutrientId>; source_food_id?: string; source_release?: string; weight_grams?: number }>;
} {
  const coverage = nutrition.nutrientCoverage ?? [];
  const priority = (id: string): number => {
    if (id === 'added_sugars') return 0;
    if (id === 'niacin') return 1;
    if (id === 'fiber') return 2;
    if (id === 'saturated_fat') return 3;
    if (id === 'trans_fat') return 4;
    if (id === 'cholesterol') return 5;
    if (id.startsWith('vitamin_') || ['thiamin', 'riboflavin', 'pantothenic_acid', 'vitamin_b6', 'biotin', 'folate', 'vitamin_b12', 'choline', 'manganese', 'selenium', 'potassium', 'calcium', 'iron', 'magnesium', 'phosphorus', 'zinc', 'copper'].includes(id)) return 6;
    return 10;
  };
  const entries = [...coverage].sort((left, right) => priority(left.id) - priority(right.id));
  // The set of nutrients each source line genuinely contributes, derived from
  // the authoritative coverage projection. A nutrient is present for a line
  // exactly when the line is NOT listed among that nutrient's missing lines.
  const missingByRef = new Map<string, Set<string>>();
  for (const entry of coverage) {
    for (const line of entry.missing_source_lines) {
      const ids = missingByRef.get(line.line_ref) ?? new Set<string>();
      ids.add(entry.id);
      missingByRef.set(line.line_ref, ids);
    }
  }
  const byRef = new Map<string, SourceSupplementPlanLine>();
  let total = 0;
  let plannedPairs = 0;
  for (const entry of entries) {
    for (const line of entry.missing_source_lines) {
      total += 1;
      if (plannedPairs >= MAX_SOURCE_SUPPLEMENT_GAPS) continue;
      let planned = byRef.get(line.line_ref);
      if (!planned) {
        planned = {
          line_ref: line.line_ref,
          label: line.label,
          ...(line.fdc_id !== undefined ? { fdc_id: line.fdc_id } : {}),
          ...(line.record_digest !== undefined ? { record_digest: line.record_digest } : {}),
          ...(line.weight_grams !== undefined ? { weight_grams: line.weight_grams } : {}),
          ...(line.source_release !== undefined ? { source_release: line.source_release } : {}),
          nutrients: new Set<string>(),
        };
        byRef.set(line.line_ref, planned);
      }
      planned.nutrients.add(entry.id);
      plannedPairs += 1;
    }
  }
  const lines = [...byRef.values()];
  const sourcesByRef = new Map<string, { nutrient_ids: ReadonlyArray<NutrientId>; source_food_id?: string; source_release?: string; weight_grams?: number }>();
  for (const line of lines) {
    const missing = missingByRef.get(line.line_ref) ?? new Set<string>();
    sourcesByRef.set(line.line_ref, {
      nutrient_ids: coverage.filter((entry) => !missing.has(entry.id)).map((entry) => entry.id as NutrientId),
      ...(line.fdc_id !== undefined ? { source_food_id: String(line.fdc_id) } : {}),
      ...(line.source_release !== undefined ? { source_release: line.source_release } : {}),
      ...(line.weight_grams !== undefined ? { weight_grams: line.weight_grams } : {}),
    });
  }
  return {
    focus: lines.map((line) => ({ line_ref: line.line_ref, unknown_nutrients: [...line.nutrients] })),
    lines,
    total,
    sourcesByRef,
  };
}

async function completeNutrientGaps(
  ctx: ShisoToolContext,
  nutrition: NonNullable<ShisoToolContext['nutrition']>,
  initialCoverage: NutritionCoverage,
  gaps: ReadonlyArray<EffectiveNutritionLine>,
  recipeTextByRef: ReadonlyMap<string, string>,
  unchanged: () => boolean,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  const steps: Array<Record<string, unknown>> = [];
  const notes: Array<{ line_ref?: string; stage: 'usda_branded' | 'external_research' | 'ai_estimate'; message: string }> = [];
  const existingByRef = new Map<string, AiNutrientContribution>();
  for (const contribution of nutrition.aiContributions ?? []) existingByRef.set(contribution.line_ref, contribution);
  const researchUpgrades = new Map<string, AiNutrientContribution>();
  const filledByRef = new Map<string, ReadonlyArray<{ id: string; amount: number; unit: string }>>();
  let researchAttempted = false;
  let aiAttempted = false;

  // Credible evidence first: the existing AN-WEB-1 research operation may upgrade
  // an AI-estimated line to source-backed evidence. It is bounded to the same
  // three-target request limit and never touches source-backed USDA lines.
  const researchTargets = gaps
    .slice(0, MAX_COMPLETION_RESEARCH_TARGETS)
    .flatMap((line) => {
      const lineText = recipeTextByRef.get(line.line_ref);
      if (lineText === undefined) return [];
      const targets = completionTarget({ line_ref: line.line_ref, text: lineText });
      if (!targets) return [];
      return [{ line: { ...line, text: lineText }, target: { ...targets.research, ambiguity: 'missing_information' as const } }];
    });

  if (ctx.researchNutrition === undefined) {
    steps.push({ stage: 'external_research', attempted: false, selected: 0, message: 'External nutrition research is not available in this deployment.' });
  } else if (researchTargets.length === 0) {
    steps.push({ stage: 'external_research', attempted: false, selected: 0, message: 'No nutrient-gap line is eligible for external research.' });
  } else {
    researchAttempted = true;
    const lineRefs = researchTargets.map((entry) => entry.line.line_ref);
    const lineTextByRef = Object.fromEntries(researchTargets.map((entry) => [entry.line.line_ref, entry.line.text]));
    let result: ShisoExternalResearchOutcome | undefined;
    try {
      result = await ctx.researchNutrition({
        targets: researchTargets.map((entry) => entry.target),
        lineRefs,
        lineTextByRef,
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch {
      notes.push({ stage: 'external_research', message: 'External nutrition research failed.' });
    }
    if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
    if (!unchanged()) return fail('complete_nutrition', 'stale_recipe', 'The recipe changed during external research. No contribution was accepted.');
    if (result?.ok === true) {
      const allowed = new Set(lineRefs);
      for (const contribution of result.contributions ?? []) {
        if (!allowed.has(contribution.line_ref) || contribution.classification !== 'source_backed') continue;
        const existing = existingByRef.get(contribution.line_ref);
        if (!existing) continue;
        const existingKnown = Object.keys(existing.nutrients);
        const sourceCoversExisting = existingKnown.every(
          (id) => (contribution.nutrients as Record<string, unknown>)[id] !== undefined
        );
        if (!sourceCoversExisting) {
          notes.push({
            line_ref: contribution.line_ref,
            stage: 'external_research',
            message: 'Research evidence was less complete than the existing AI estimate and was not used.',
          });
          continue;
        }
        researchUpgrades.set(contribution.line_ref, contribution);
      }
      for (const skipped of result.skipped ?? []) {
        notes.push({ line_ref: skipped.line_ref, stage: 'external_research', message: `External research skipped (${skipped.reason}).` });
      }
      if (researchUpgrades.size === 0) {
        notes.push({ stage: 'external_research', message: 'External research returned no usable source-backed nutrient evidence.' });
      }
    } else if (result !== undefined) {
      notes.push({ stage: 'external_research', message: 'External nutrition research is unavailable.' });
    }
    steps.push({ stage: 'external_research', attempted: true, selected: researchUpgrades.size });
  }

  // One bounded AI request covers both:
  //   - declared unknown nutrients on EXISTING ai_estimate lines;
  //   - missing nutrients on source-backed lines, proposed as separate supplements.
  const sourcePlan = planSourceSupplementGaps(nutrition);
  const existingSupplements = [...(nutrition.nutrientSupplements ?? [])];
  const allSupplements = [...existingSupplements];
  const supplementSeen = new Set(existingSupplements.map((entry) => `${entry.line_ref}\u0000${entry.nutrient_id}`));
  const newSupplements: AiNutrientSupplement[] = [];
  const remainingGaps = gaps.filter((line) => !researchUpgrades.has(line.line_ref));
  const focusByRef = new Map<string, Set<string>>();
  for (const line of remainingGaps) {
    const ids = focusByRef.get(line.line_ref) ?? new Set<string>();
    for (const id of line.unknown_nutrients) ids.add(id);
    focusByRef.set(line.line_ref, ids);
  }
  for (const line of sourcePlan.focus) {
    const ids = focusByRef.get(line.line_ref) ?? new Set<string>();
    for (const id of line.unknown_nutrients) ids.add(id);
    focusByRef.set(line.line_ref, ids);
  }
  const combinedFocus = [...focusByRef.entries()].map(([lineRef, ids]) => ({
    line_ref: lineRef,
    unknown_nutrients: [...ids],
  }));

  if (ctx.runAiNutrition === undefined) {
    steps.push({ stage: 'ai_estimate', attempted: false, selected: 0, message: 'AI nutrition estimation is not available in this deployment.' });
    steps.push({ stage: 'source_supplements', attempted: false, selected: 0, examined: sourcePlan.total, message: 'AI supplemental estimation is not available in this deployment.' });
  } else if (combinedFocus.length === 0) {
    steps.push({ stage: 'ai_estimate', attempted: false, selected: 0, message: 'No AI-estimated or source-backed nutrient gaps remain.' });
    steps.push({ stage: 'source_supplements', attempted: false, selected: 0, examined: sourcePlan.total, message: 'No source-backed nutrient gaps remain.' });
  } else {
    aiAttempted = true;
    let aiResult: Awaited<ReturnType<NonNullable<ShisoToolContext['runAiNutrition']>>> | undefined;
    try {
      aiResult = await ctx.runAiNutrition(signal, {
        apply: false,
        nutrientGapFocus: combinedFocus,
        targetLineRefs: combinedFocus.map((entry) => entry.line_ref),
      });
    } catch {
      aiResult = { ok: false, message: 'The AI estimate service could not be reached.' };
    }
    if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
    if (!unchanged()) return fail('complete_nutrition', 'stale_recipe', 'The recipe changed during AI nutrient-gap estimation. No contribution was accepted.');
    if (aiResult?.ok === true) {
      const gapByRef = new Map(remainingGaps.map((line) => [line.line_ref, line]));
      for (const contribution of aiResult.contributions ?? []) {
        const line = gapByRef.get(contribution.line_ref);
        const existing = existingByRef.get(contribution.line_ref);
        if (!line || !existing) continue;
        const merged = mergeGapContribution(existing, contribution);
        if (merged.filled.length > 0) {
          existingByRef.set(contribution.line_ref, merged.contribution);
          filledByRef.set(contribution.line_ref, merged.filled);
        }
      }

      const sourceByRef = new Map(sourcePlan.lines.map((line) => [line.line_ref, line]));
      const recipeDigest = nutrition.recipeDigest;
      const reviewIdentity = nutrition.reviewIdentity;
      if (sourcePlan.lines.length > 0) {
        if (!recipeDigest || !reviewIdentity) {
          notes.push({ stage: 'ai_estimate', message: 'Source-backed supplements could not be bound to the current recipe/review identity.' });
        } else {
          const proposed: AiNutrientSupplement[] = [];
          for (const contribution of aiResult.contributions ?? []) {
            if (contribution.disposition === 'excluded') continue;
            const line = sourceByRef.get(contribution.line_ref);
            if (!line) continue;
            if (
              contribution.weight_grams !== undefined &&
              line.weight_grams !== undefined &&
              Math.abs(contribution.weight_grams - line.weight_grams) > 0.05
            ) {
              notes.push({
                line_ref: line.line_ref,
                stage: 'ai_estimate',
                message: 'The AI estimate used a different weight basis than the verified source line, so no supplement was proposed.',
              });
              continue;
            }
            const authoredLine = (recipeTextByRef.get(line.line_ref) ?? line.label).slice(0, 200);
            for (const nutrientId of line.nutrients) {
              const key = `${line.line_ref}\u0000${nutrientId}`;
              if (supplementSeen.has(key)) continue;
              const value = contribution.nutrients[nutrientId as NutrientId];
              if (!value || !Number.isFinite(value.amount) || value.amount <= 0) continue;
              const definition = NUTRIENT_REGISTRY[nutrientId as NutrientId];
              if (!definition || value.unit !== definition.unit) continue;
              if (line.fdc_id === undefined || line.weight_grams === undefined || line.source_release === undefined) {
                notes.push({ line_ref: line.line_ref, stage: 'ai_estimate', message: 'The source identity or resolved weight is unavailable, so no supplement was proposed.' });
                continue;
              }
              const assumptions = [...new Set([
                ...contribution.assumptions,
                'Supplemental AI estimate for a nutrient absent from the verified USDA record; the USDA values are unchanged.',
              ])].slice(0, 12);
              proposed.push({
                supplement_version: 'ai_nutrient_supplement_v1',
                line_ref: line.line_ref,
                ingredient: authoredLine,
                nutrient_id: nutrientId as NutrientId,
                amount: value.amount,
                unit: definition.unit,
                classification: 'ai_estimate',
                source_kind: 'ai_supplement',
                source_food_id: String(line.fdc_id),
                source_release: line.source_release,
                weight_grams: line.weight_grams,
                quantity_basis: `${line.label} — ${line.weight_grams} g resolved source weight`.slice(0, 200),
                assumptions,
                confidence: contribution.confidence,
                recipe_digest: recipeDigest,
                review_identity: reviewIdentity,
              });
            }
          }
          if (proposed.length > 0) {
            const validated = validateAiNutrientSupplements(proposed, {
              recipe_digest: recipeDigest,
              review_identity: reviewIdentity,
              line_text_by_ref: Object.fromEntries(recipeTextByRef),
              sources_by_ref: sourcePlan.sourcesByRef,
            });
            if (validated.ok) {
              for (const supplement of validated.supplements) {
                const key = `${supplement.line_ref}\u0000${supplement.nutrient_id}`;
                if (supplementSeen.has(key)) continue;
                supplementSeen.add(key);
                allSupplements.push(supplement);
                newSupplements.push(supplement);
              }
            } else {
              notes.push({ stage: 'ai_estimate', message: `Supplemental proposals were rejected (${(validated as { code?: string }).code ?? 'invalid'}).` });
            }
          }
        }
      }
      if (filledByRef.size === 0 && newSupplements.length === 0) {
        notes.push({ stage: 'ai_estimate', message: 'The AI estimate returned no additional defensible nutrient values.' });
      }
    } else {
      notes.push({ stage: 'ai_estimate', message: aiResult?.message ?? 'AI nutrition estimation did not return a usable contribution.' });
    }
    steps.push({ stage: 'ai_estimate', attempted: true, selected: filledByRef.size });
    steps.push({ stage: 'source_supplements', attempted: true, examined: sourcePlan.total, selected: newSupplements.length });
  }

  const merged = new Map(existingByRef);
  for (const [lineRef, contribution] of researchUpgrades) merged.set(lineRef, contribution);
  const contributions = [...merged.values()];
  if (!unchanged()) return fail('complete_nutrition', 'stale_recipe', 'The recipe changed before the review could be updated. No contribution was accepted.');
  let accepted = false;
  try {
    accepted = ctx.acceptNutritionContributions(contributions, allSupplements);
  } catch {
    accepted = false;
  }
  if (!accepted) return fail('complete_nutrition', 'no_nutrition_review', 'The Advanced Nutrition review is not open for this recipe revision, so the prepared contributions were not accepted.');

  const finalCoverage = deriveNutritionCoverage(nutrition.rows, contributions);
  const brandedLines = finalCoverage.lines.filter((line) => line.contribution?.source_kind === 'usda_branded');
  const researchLines = finalCoverage.lines.filter((line) => line.contribution !== undefined && line.contribution.classification === 'source_backed' && line.contribution.source_kind !== 'usda_branded');
  const aiLines = finalCoverage.lines.filter((line) => line.contribution?.classification === 'ai_estimate');
  const partialLines = finalCoverage.lines.filter((line) => line.partial_known);
  const filled = [...filledByRef.values()].reduce((sum, ids) => sum + ids.length, 0);
  const upgraded = researchUpgrades.size;
  const wholeReport = buildWholeRecipeNutrientReport(
    ctx.nutrition?.nutrientCoverage ?? [],
    contributions,
    allSupplements,
    filledByRef,
  );
  const summary =
    `Ingredient coverage is ${finalCoverage.resolved + finalCoverage.excluded} of ${finalCoverage.total} lines ` +
    `(${finalCoverage.source_backed} generic USDA, ${brandedLines.length} USDA Branded, ${researchLines.length} external research, ${aiLines.length} AI-estimated). ` +
    `I examined ${gaps.length} AI-estimated line(s) with missing nutrient values: ` +
    (filled > 0
      ? `filled ${filled} nutrient value(s) across ${filledByRef.size} line(s) with validated AI estimates`
      : 'no additional defensible nutrient values were returned') +
    `${upgraded > 0 ? `; ${upgraded} line(s) upgraded to source-backed external research` : ''}. ` +
    `I examined ${sourcePlan.total} source-backed nutrient gap(s); this bounded pass proposed ${newSupplements.length} supplemental AI estimate(s)` +
    `${Math.max(0, sourcePlan.total - newSupplements.length) > 0 ? `, leaving ${Math.max(0, sourcePlan.total - newSupplements.length)} unsupplemented` : ''}. ` +
    `${partialLines.length > 0
      ? `${partialLines.length} line(s) still have unknown nutrients. `
      : wholeReport.total_nutrients === 0 ? 'No AI-estimated nutrient gaps remain. ' : ''}` +
    `${wholeRecipeNutrientSummary(wholeReport)} ` +
    `Verified USDA contributions were preserved. Nothing was applied or saved.`;

  return ok('complete_nutrition', summary, {
    total_lines: finalCoverage.total,
    accounted: finalCoverage.resolved + finalCoverage.excluded,
    remaining: finalCoverage.unresolved,
    initial_unresolved: 0,
    resolved_new: 0,
    ingredient_coverage: {
      total_lines: finalCoverage.total,
      accounted: finalCoverage.resolved + finalCoverage.excluded,
      unresolved: finalCoverage.unresolved,
      generic_usda: finalCoverage.source_backed,
      usda_branded: brandedLines.length,
      external_research: researchLines.length,
      ai_estimated: aiLines.length,
      excluded: finalCoverage.excluded,
    },
    whole_recipe_nutrient_coverage: wholeReport,
    nutrient_coverage: {
      gap_lines_examined: gaps.length,
      filled_values: filled,
      filled_lines: filledByRef.size,
      upgraded_to_source: upgraded,
      source_gaps_examined: sourcePlan.total,
      source_gaps_focused: sourcePlan.focus.length,
      source_supplements_this_pass: newSupplements.length,
      total_supplements: allSupplements.length,
      remaining_source_gap_values: wholeReport.remaining_source_gap_values,
      additional_completion_possible: wholeReport.additional_completion.possible,
      remaining_partial_lines: partialLines.length,
      remaining_partial_line_refs: partialLines.map((line) => line.line_ref),
      remaining_unknown_nutrients: partialLines.map((line) => ({ line_ref: line.line_ref, unknown_nutrients: line.unknown_nutrients })),
      partial_known: finalCoverage.partial_known,
    },
    breakdown: {
      generic_usda: finalCoverage.source_backed,
      usda_branded: brandedLines.length,
      external_research: researchLines.length,
      ai_estimated: aiLines.length,
      excluded: finalCoverage.excluded,
      qualitative: finalCoverage.qualitative,
      partial_known: finalCoverage.partial_known,
    },
    filled_line_refs: [...filledByRef.keys()],
    research_upgrade_line_refs: [...researchUpgrades.keys()],
    supplemental_line_refs: [...new Set(newSupplements.map((entry) => entry.line_ref))],
    supplemental_nutrient_ids: [...new Set(newSupplements.map((entry) => entry.nutrient_id))],
    notes: notes.map((note) => note.line_ref === undefined ? note.message : `${note.line_ref}: ${note.message}`).slice(0, 12),
    steps,
    honesty_note:
      'Existing USDA contributions were preserved unchanged. Only previously unknown nutrients on AI-estimated lines were filled; source-backed lines retained their verified values and received separate AI supplemental estimates only for nutrients absent from the source. ' +
      'No verified value, explicit zero, weight, source identity, or source release was overwritten. Supplemental and filled values remain AI estimates, not verified source records. Apply and Save remain separate explicit actions.',
  });
}

function brandedLookupFailureMessage(search: ShisoBrandedSearchOutcome): string {
  switch (search.code) {
    case 'not_configured': return 'USDA Branded lookup is not configured.';
    case 'rate_limited': return 'USDA Branded lookup was rate limited.';
    case 'auth_failed': return 'USDA Branded lookup is not authorized.';
    case 'timeout': return 'USDA Branded lookup timed out.';
    case 'not_found': return 'No USDA Branded record was found.';
    default: return 'USDA Branded lookup was unavailable.';
  }
}

function nutritionCompletionAlreadyCurrent(
  nutrition: NonNullable<ShisoToolContext['nutrition']>,
  coverage: NutritionCoverage,
): ShisoObservation {
  const wholeReport = buildWholeRecipeNutrientReport(
    nutrition.nutrientCoverage ?? [],
    nutrition.aiContributions ?? [],
    nutrition.nutrientSupplements ?? [],
    new Map(),
  );
  return ok(
    'complete_nutrition',
    `Ingredient coverage is ${coverage.resolved + coverage.excluded} of ${coverage.total} lines. ` +
      `${wholeRecipeNutrientSummary(wholeReport)} ` +
      'No new source or estimate request was needed. Existing verified USDA contributions are unchanged. Nothing was applied or saved.',
    {
      total_lines: coverage.total,
      accounted: coverage.resolved + coverage.excluded,
      remaining: coverage.unresolved,
      initial_unresolved: 0,
      resolved_new: 0,
      ingredient_coverage: {
        total_lines: coverage.total,
        accounted: coverage.resolved + coverage.excluded,
        unresolved: coverage.unresolved,
        generic_usda: coverage.source_backed,
        usda_branded: coverage.lines.filter((line) => line.contribution?.source_kind === 'usda_branded').length,
        external_research: coverage.lines.filter((line) => line.contribution?.classification === 'source_backed' && line.contribution.source_kind !== 'usda_branded').length,
        ai_estimated: coverage.ai_estimated,
        excluded: coverage.excluded,
      },
      nutrient_coverage: {
        gap_lines_examined: 0,
        filled_values: 0,
        filled_lines: 0,
        upgraded_to_source: 0,
        remaining_partial_lines: 0,
        remaining_partial_line_refs: [],
        remaining_unknown_nutrients: [],
        partial_known: 0,
      },
      breakdown: {
        generic_usda: coverage.source_backed,
        usda_branded: coverage.lines.filter((line) => line.contribution?.source_kind === 'usda_branded').length,
        external_research: coverage.lines.filter((line) => line.contribution?.classification === 'source_backed' && line.contribution.source_kind !== 'usda_branded').length,
        ai_estimated: coverage.ai_estimated,
        excluded: coverage.excluded,
        qualitative: coverage.qualitative,
        partial_known: coverage.partial_known,
      },
      nutrition_status: 'partial',
      preview_state: 'partial',
      whole_recipe_nutrient_coverage: wholeReport,
      steps: [],
      notes: [],
      honesty_note: 'No new provider or source request was made. This confirms only the review-declared nutrient gaps; it does not claim analytically complete nutrition for every USDA record.',
    },
  );
}

function proposeKitchenTask(
  ctx: ShisoToolContext,
  args: Extract<ShisoToolArgs, { tool: 'propose_kitchen_task' }>,
  currentInstruction?: string,
): ShisoObservation {
  if (ctx.kitchen === undefined) {
    return fail('propose_kitchen_task', 'kitchen_unavailable', 'The kitchen owners are not mounted on this surface. Nothing was proposed.');
  }
  let context;
  try {
    context = ctx.kitchen.getContext();
  } catch {
    return fail('propose_kitchen_task', 'kitchen_unavailable', 'The kitchen owners could not be read. Nothing was proposed.');
  }
  const built = buildKitchenTask(context, args, currentInstruction);
  if (built.ok !== true) return fail('propose_kitchen_task', built.code, built.message);
  return ok('propose_kitchen_task', `Prepared a kitchen task for owner approval:\n${built.summary}`, {
    approval_required: true,
    kitchen_task: built.task,
  });
}

function getKitchenContext(ctx: ShisoToolContext): ShisoObservation {
  if (ctx.kitchen === undefined) {
    return fail('get_kitchen_context', 'kitchen_unavailable', 'The kitchen coordination owners are not mounted on this surface. Open a connected Vault recipe or the Meal Planner and try again.');
  }
  let context: ShisoKitchenContextOutcome;
  try {
    context = ctx.kitchen.getContext();
  } catch {
    return fail('get_kitchen_context', 'kitchen_unavailable', 'The live kitchen state could not be read. Nothing was changed.');
  }
  const shoppingTotal = typeof context.shopping_total === 'number' && Number.isFinite(context.shopping_total)
    ? Math.max(context.shopping.length, context.shopping_total)
    : context.shopping.length;
  const shoppingReturned = typeof context.shopping_returned === 'number' && Number.isFinite(context.shopping_returned)
    ? Math.max(0, Math.min(shoppingTotal, context.shopping_returned))
    : context.shopping.length;
  const shoppingSummary = shoppingTotal > shoppingReturned
    ? `${shoppingTotal} shopping item${shoppingTotal === 1 ? '' : 's'} (${shoppingReturned} returned by bounded read; ${shoppingTotal - shoppingReturned} not retrieved)`
    : `${shoppingTotal} shopping item${shoppingTotal === 1 ? '' : 's'}`;
  return ok(
    'get_kitchen_context',
    `Read the live kitchen state: ${context.meal_plan.length} planned meal${context.meal_plan.length === 1 ? '' : 's'}, ${shoppingSummary}, ${context.timers.length} active timer${context.timers.length === 1 ? '' : 's'}${context.cooking ? `, cooking "${context.cooking.recipe_title}"` : ''}.`,
    context as unknown as Record<string, unknown>,
  );
}

async function updateMealPlan(
  ctx: ShisoToolContext,
  expectedRevision: string,
  edits: ReadonlyArray<ShisoMealPlanEditArgs>,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (ctx.kitchen === undefined) {
    return fail('update_meal_plan', 'kitchen_unavailable', 'The Meal Planner owner is not mounted on this surface. Nothing was changed.');
  }
  if (signal?.aborted) {
    return fail('update_meal_plan', 'invalid_request', 'The meal-plan update was cancelled. Nothing was changed.');
  }
  let result: ShisoMealPlanUpdateOutcome;
  try {
    result = await ctx.kitchen.updateMealPlan({ expectedRevision, edits }, signal);
  } catch {
    return fail('update_meal_plan', 'kitchen_unavailable', 'The Meal Planner owner failed before returning a receipt. Nothing was confirmed.');
  }
  if (result.ok !== true) return fail('update_meal_plan', result.code, result.message);
  return ok('update_meal_plan', result.summary, {
    applied: result.applied,
    failed: result.failed,
    meal_plan: result.meal_plan,
    plan_revision: result.plan_revision,
    shopping_revision: result.shopping_revision,
    partial: result.partial,
    shopping_needs_refresh: result.shopping_needs_refresh,
    superseded: result.superseded,
    persisted: result.persisted,
    persistence: result.persistence,
  });
}

async function prepareShoppingList(
  ctx: ShisoToolContext,
  expectedPlanRevision: string,
  expectedShoppingRevision: string,
  alreadyHave: ReadonlyArray<string> | undefined,
  extraItems: ReadonlyArray<ShisoShoppingExtraItem> | undefined,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (ctx.kitchen === undefined) {
    return fail('prepare_shopping_list', 'kitchen_unavailable', 'The Shopping List owner is not mounted on this surface. Nothing was changed.');
  }
  if (signal?.aborted) {
    return fail('prepare_shopping_list', 'invalid_request', 'The shopping-list preparation was cancelled. Nothing was changed.');
  }
  let result: ShisoShoppingOutcome;
  try {
    result = await ctx.kitchen.prepareShoppingList({
      expectedPlanRevision,
      expectedShoppingRevision,
      ...(alreadyHave !== undefined ? { alreadyHave } : {}),
      ...(extraItems !== undefined ? { extraItems } : {}),
    }, signal);
  } catch {
    return fail('prepare_shopping_list', 'kitchen_unavailable', 'The Shopping List owner failed before returning a receipt. Nothing was confirmed.');
  }
  if (result.ok !== true) return fail('prepare_shopping_list', result.code, result.message);
  return ok('prepare_shopping_list', result.summary, {
    added: result.added,
    combined: result.combined,
    preserved_categories: result.preserved_categories,
    skipped: result.skipped,
    ambiguous: result.ambiguous,
    shopping: result.shopping,
    ...(result.shopping_total !== undefined ? { shopping_total: result.shopping_total } : {}),
    ...(result.shopping_returned !== undefined ? { shopping_returned: result.shopping_returned } : {}),
    ...(result.shopping_truncated !== undefined ? { shopping_truncated: result.shopping_truncated } : {}),
    shopping_revision: result.shopping_revision,
    plan_revision: result.plan_revision,
    partial: result.partial,
    superseded: result.superseded,
    persisted: result.persisted,
    persistence: result.persistence,
  });
}

async function startCookingMode(
  ctx: ShisoToolContext,
  args: { readonly recipeId?: string; readonly recipeTitle?: string; readonly servings?: number },
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (ctx.kitchen === undefined) {
    return fail('start_cooking_mode', 'cooking_unavailable', 'Cooking Mode is not available on this surface. No recipe was opened.');
  }
  if (signal?.aborted) {
    return fail('start_cooking_mode', 'invalid_request', 'Opening Cooking Mode was cancelled. No recipe was opened.');
  }
  let result: ShisoCookingOutcome;
  try {
    result = await ctx.kitchen.startCooking(args, signal);
  } catch {
    return fail('start_cooking_mode', 'cooking_unavailable', 'The Cooking Mode owner failed before returning a receipt. No recipe was confirmed open.');
  }
  if (result.ok !== true) return fail('start_cooking_mode', result.code, result.message);
  return ok('start_cooking_mode', result.summary, {
    opened: result.opened,
    recipe_id: result.recipe_id,
    recipe_title: result.recipe_title,
    servings: result.servings,
  });
}

async function manageTimer(
  ctx: ShisoToolContext,
  args: {
    readonly action: 'list' | 'start' | 'pause' | 'resume' | 'cancel';
    readonly label?: string;
    readonly minutes?: number;
    readonly recipeTitle?: string;
    readonly semanticKey?: string;
    readonly timerId?: string;
  },
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (ctx.kitchen === undefined) {
    return fail('manage_timer', 'timer_unavailable', 'The existing timer authority is not mounted on this surface. No timer was changed.');
  }
  if (signal?.aborted) {
    return fail('manage_timer', 'invalid_request', 'The timer operation was cancelled. No timer was changed.');
  }
  let result: ShisoTimerOutcome;
  try {
    result = await ctx.kitchen.manageTimer(args, signal);
  } catch {
    return fail('manage_timer', 'timer_unavailable', 'The timer owner failed before returning a receipt. No timer change was confirmed.');
  }
  if (result.ok !== true) return fail('manage_timer', result.code, result.message);
  return ok('manage_timer', result.summary, {
    action: result.action,
    ...(result.timer !== undefined ? { timer: result.timer } : {}),
    ...(result.timers !== undefined ? { timers: result.timers } : {}),
    ...(result.cancelled_timer_id !== undefined ? { cancelled_timer_id: result.cancelled_timer_id } : {}),
  });
}

async function researchCulinary(
  ctx: ShisoToolContext,
  question: string,
  aspects: ReadonlyArray<string> | undefined,
  context: string | undefined,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  const trimmedQuestion = question.trim().slice(0, SHISO_LIMITS.maxResearchQuestionChars);
  if (trimmedQuestion.length === 0) {
    return fail('research_culinary', 'invalid_request', 'A research question is required.');
  }
  if (ctx.researchCulinary === undefined) {
    return fail(
      'research_culinary',
      'research_unavailable',
      'External research is not available on this SHISO surface. Answer from your own culinary knowledge and say that external verification was unavailable.',
    );
  }
  const boundedAspects = (aspects ?? [])
    .filter((aspect) => typeof aspect === 'string' && aspect.trim().length > 0)
    .slice(0, SHISO_LIMITS.maxResearchAspects)
    .map((aspect) => aspect.trim().slice(0, SHISO_LIMITS.maxResearchAspectChars));
  const boundedContext = context?.trim().slice(0, SHISO_LIMITS.maxResearchContextChars);
  let result: ShisoCulinaryResearchResult;
  try {
    result = await ctx.researchCulinary({
      question: trimmedQuestion,
      ...(boundedAspects.length > 0 ? { aspects: boundedAspects } : {}),
      ...(boundedContext !== undefined && boundedContext.length > 0 ? { context: boundedContext } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch {
    return fail(
      'research_culinary',
      'research_unavailable',
      'The research service could not be reached. Answer from your own culinary knowledge and say that external verification was unavailable.',
    );
  }
  if (signal?.aborted) {
    return fail('research_culinary', 'research_unavailable', 'The research was cancelled.');
  }
  if (result.ok !== true) {
    return fail(
      'research_culinary',
      result.code === 'NO_SUPPORTED_RESEARCH_EVIDENCE'
        ? 'research_not_verified'
        : 'research_unavailable',
      result.message,
    );
  }
  if (result.findings.length === 0) {
    return fail(
      'research_culinary',
      'research_not_verified',
      'The search found sources, but no claim could be verified against the retrieved text. Do not present a search lead as evidence.',
    );
  }
  const caution = result.guardian.notes.length > 0
    ? ' Guardian notes are mandatory caveats; relay them.'
    : '';
  const completeness = result.cancelled
    ? ' The investigation was cancelled before completion; these are partial verified findings, not a completed answer.'
    : result.partial
      ? ' The investigation is partial; some sources or claims were unresolved.'
      : '';
  return ok(
    'research_culinary',
    `Researched the question and verified ${result.findings.length} claim${result.findings.length === 1 ? '' : 's'} against ${result.sources.length} inspected source${result.sources.length === 1 ? '' : 's'}.${completeness}${caution}`,
    {
      request_version: result.request_version,
      question: result.question,
      findings: result.findings,
      sources: result.sources,
      skipped_sources: result.skipped_sources,
      queries: result.queries,
      guardian: result.guardian,
      limitations: result.limitations,
      unresolved_aspects: result.unresolved_aspects,
      conflicts: result.conflicts,
      partial: result.partial,
      cancelled: result.cancelled,
      research_route: result.research_route,
    },
  );
}

function canonicalImportToolUrl(raw: string): string | null {
  if (raw.length === 0 || raw.length > SHISO_LIMITS.maxRecipeImportUrlChars) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function validDiscoveryCandidate(raw: unknown): ShisoRecipeDiscoveryCandidate | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const candidateId = typeof row['candidate_id'] === 'string' ? row['candidate_id'].trim() : '';
  const title = typeof row['title'] === 'string' ? row['title'].trim() : '';
  const sourceName = typeof row['source_name'] === 'string' ? row['source_name'].trim() : '';
  const urlRaw = typeof row['url'] === 'string' ? row['url'].trim() : '';
  let url: URL;
  try {
    url = new URL(urlRaw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (!candidateId || candidateId.length > SHISO_LIMITS.maxRecipeImportCandidateIdChars) return null;
  if (!title || title.length > 200 || !sourceName || sourceName.length > 160) return null;
  if (row['verification'] !== 'provider_search_candidate') return null;
  const selectionNoteRaw = row['selection_note'];
  const selectionNote = typeof selectionNoteRaw === 'string' ? selectionNoteRaw.trim() : undefined;
  if (selectionNoteRaw !== undefined && (!selectionNote || selectionNote.length > 240)) return null;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(`${candidateId}${title}${sourceName}${selectionNote ?? ''}`)) return null;
  return {
    candidate_id: candidateId,
    url: url.href,
    title,
    source_name: sourceName,
    ...(selectionNote ? { selection_note: selectionNote } : {}),
    verification: 'provider_search_candidate',
  };
}

async function discoverRecipes(
  ctx: ShisoToolContext,
  queryRaw: string,
  maxResultsRaw: number | undefined,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  const query = typeof queryRaw === 'string'
    ? queryRaw.trim().slice(0, SHISO_LIMITS.maxRecipeDiscoveryQueryChars)
    : '';
  if (query.length === 0) {
    return fail('discover_recipes', 'invalid_arguments', 'A recipe discovery query is required.');
  }
  let maxResults: number | undefined;
  if (maxResultsRaw !== undefined) {
    if (
      !Number.isInteger(maxResultsRaw)
      || maxResultsRaw < 1
      || maxResultsRaw > SHISO_LIMITS.maxRecipeDiscoveryResults
    ) {
      return fail(
        'discover_recipes',
        'invalid_arguments',
        `max_results must be an integer between 1 and ${SHISO_LIMITS.maxRecipeDiscoveryResults}.`,
      );
    }
    maxResults = maxResultsRaw;
  }
  if (ctx.discoverRecipes === undefined) {
    return fail(
      'discover_recipes',
      'recipe_discovery_unavailable',
      'Web recipe discovery is not available on this surface. No search or recipe import was performed. You can still import a recipe from a direct URL supplied by the owner.',
    );
  }
  let result: ShisoRecipeDiscoveryResult;
  try {
    result = await ctx.discoverRecipes({
      query,
      ...(maxResults !== undefined ? { maxResults } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch {
    return fail(
      'discover_recipes',
      'recipe_discovery_unavailable',
      'Web recipe discovery could not be reached. No candidate was found or imported.',
    );
  }
  if (signal?.aborted) {
    return fail('discover_recipes', 'recipe_discovery_unavailable', 'Recipe discovery was cancelled. No candidate was imported.');
  }
  if (result.ok !== true) {
    if (result.code === 'no_candidates') {
      return fail(
        'discover_recipes',
        'no_recipe_candidates',
        result.message || 'No genuine recipe page matching that request was found. No candidate was imported.',
      );
    }
    if (result.code === 'invalid_request') {
      return fail('discover_recipes', 'invalid_arguments', result.message || 'Invalid recipe discovery request.');
    }
    return fail(
      'discover_recipes',
      'recipe_discovery_unavailable',
      result.code === 'cancelled'
        ? 'Recipe discovery was cancelled. No candidate was imported.'
        : result.message || 'Web recipe discovery is unavailable. No candidate was imported.',
    );
  }
  if (result.cancelled) {
    return fail('discover_recipes', 'recipe_discovery_unavailable', 'Recipe discovery was cancelled. No candidate was imported.');
  }
  if (
    result.query.trim() !== query
    || !Array.isArray(result.candidates)
    || result.candidates.length === 0
    || result.candidates.length > (maxResults ?? SHISO_LIMITS.maxRecipeDiscoveryResults)
  ) {
    return fail(
      'discover_recipes',
      'recipe_discovery_unavailable',
      'The discovery response did not match the bounded candidate contract. No candidate was accepted or imported.',
    );
  }
  const candidates: ShisoRecipeDiscoveryCandidate[] = [];
  const ids = new Set<string>();
  const urls = new Set<string>();
  for (const raw of result.candidates) {
    const candidate = validDiscoveryCandidate(raw);
    if (!candidate || ids.has(candidate.candidate_id) || urls.has(candidate.url)) {
      return fail(
        'discover_recipes',
        'recipe_discovery_unavailable',
        'The discovery response contained a malformed or duplicate candidate. No candidate was accepted or imported.',
      );
    }
    ids.add(candidate.candidate_id);
    urls.add(candidate.url);
    candidates.push(candidate);
  }
  let requestedAuthor: string | undefined;
  if (result.requested_author !== undefined) {
    if (
      typeof result.requested_author !== 'string'
      || result.requested_author.trim().length === 0
      || result.requested_author.trim().length > 120
    ) {
      return fail(
        'discover_recipes',
        'recipe_discovery_unavailable',
        'The discovery response carried an invalid requested-author constraint. No candidate was accepted or imported.',
      );
    }
    requestedAuthor = result.requested_author.trim();
  }
  const count = candidates.length;
  const partialNote = result.partial
    ? ' The result is partial; some proposed URLs were ignored or some sources were limited.'
    : '';
  const authorNote = requestedAuthor
    ? ` Requested author constraint preserved: "${requestedAuthor}". Candidate pages are not proof; reliable source authorship must be verified during import.`
    : '';
  return ok(
    'discover_recipes',
    `Found ${count} provider-cited recipe page candidate${count === 1 ? '' : 's'} for "${query}". These are search candidates only — no page has been extracted, imported or saved.${partialNote}${authorNote} SHISO will try suitable candidates automatically; if retrieval is blocked, use Paste Recipe Text / HTML or provide a direct recipe URL.`,
    {
      request_version: result.request_version,
      query: result.query,
      candidates,
      queries: result.queries.slice(0, 8),
      limitations: result.limitations.slice(0, 8),
      partial: result.partial,
      cancelled: result.cancelled,
      discovery_route: result.discovery_route,
      verification: 'provider_search_candidate',
      extracted: false,
      imported: false,
      saved: false,
      ...(requestedAuthor ? { requested_author: requestedAuthor } : {}),
    },
  );
}

const IMPORT_TOOL_FAILURE_CODES: ReadonlySet<ShisoObservationFailureCode> = new Set([
  'invalid_arguments',
  'operation_prohibited',
  'recipe_import_unavailable',
  'recipe_import_rejected',
  'recipe_source_blocked',
  'recipe_source_unavailable',
  'recipe_source_unsupported',
  'recipe_provider_failure',
  'incomplete_extraction',
  'recipe_url_not_authorized',
  'candidate_not_found',
  'existing_working_recipe',
  'import_review_required',
  'recipe_author_mismatch',
  'recipe_author_unverified',
]);

async function importRecipe(
  ctx: ShisoToolContext,
  candidateIdRaw: string | undefined,
  urlRaw: string | undefined,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (ctx.turnRestrictions?.readOnly || ctx.turnRestrictions?.prohibitRecipeMutation) {
    return fail(
      'import_recipe',
      'operation_prohibited',
      'The current instruction prohibits changing the working recipe. Nothing was imported.',
    );
  }
  const candidateId = typeof candidateIdRaw === 'string' ? candidateIdRaw.trim() : '';
  const urlTrimmed = typeof urlRaw === 'string' ? urlRaw.trim() : '';
  if ((candidateId.length > 0) === (urlTrimmed.length > 0)) {
    return fail(
      'import_recipe',
      'invalid_arguments',
      'Provide exactly one of candidate_id (from discovery) or a direct owner-supplied recipe url.',
    );
  }
  if (candidateId.length > 0) {
    if (candidateId.length > SHISO_LIMITS.maxRecipeImportCandidateIdChars || /[\u0000-\u001f\u007f]/.test(candidateId)) {
      return fail('import_recipe', 'invalid_arguments', 'The candidate_id is invalid.');
    }
  }
  const url = urlTrimmed.length > 0 ? canonicalImportToolUrl(urlTrimmed) : undefined;
  if (urlTrimmed.length > 0 && url === null) {
    return fail(
      'import_recipe',
      'invalid_arguments',
      'A valid http(s) recipe URL without credentials is required. Nothing was imported.',
    );
  }
  if (ctx.importRecipe === undefined) {
    return fail(
      'import_recipe',
      'recipe_import_unavailable',
      'Recipe import is not available on this surface. Nothing was imported.',
    );
  }
  let outcome: ShisoRecipeImportOutcome;
  try {
    outcome = await ctx.importRecipe({
      ...(candidateId.length > 0 ? { candidateId } : {}),
      ...(url ? { url } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(ctx.requireCompleteRecipeImport === true ? { requireComplete: true } : {}),
    });
  } catch {
    return fail(
      'import_recipe',
      'recipe_import_unavailable',
      'The recipe import service could not be reached. Nothing was imported.',
    );
  }
  if (signal?.aborted) {
    return fail('import_recipe', 'recipe_import_unavailable', 'Recipe import was cancelled. Nothing was imported.');
  }
  if (outcome.ok !== true) {
    if (outcome.status === 'cancelled' || outcome.code === 'cancelled') {
      return fail('import_recipe', 'recipe_import_unavailable', outcome.message || 'Recipe import was cancelled. Nothing was imported.');
    }
    const code = typeof outcome.code === 'string' && IMPORT_TOOL_FAILURE_CODES.has(outcome.code as ShisoObservationFailureCode)
      ? outcome.code as ShisoObservationFailureCode
      : 'recipe_import_rejected';
    return fail('import_recipe', code, outcome.message || 'The recipe could not be imported. Nothing was imported.');
  }
  if (
    (outcome.status !== 'imported' && outcome.status !== 'incomplete')
    || typeof outcome.title !== 'string'
    || outcome.title.trim().length === 0
    || typeof outcome.working_recipe_id !== 'string'
    || outcome.working_recipe_id.trim().length === 0
    || outcome.saved !== false
  ) {
    return fail(
      'import_recipe',
      'recipe_import_rejected',
      'The import result did not match the bounded unsaved-working-recipe contract. Nothing was accepted or saved.',
    );
  }
  const sourceUrl = typeof outcome.source_url === 'string' ? outcome.source_url : '';
  const sourceAttribution = typeof outcome.source_attribution === 'string' && outcome.source_attribution.trim()
    ? outcome.source_attribution.trim()
    : '';
  const extractionIssues = Array.isArray(outcome.extraction_issues)
    ? outcome.extraction_issues.filter((issue): issue is string => typeof issue === 'string' && issue.trim().length > 0).slice(0, 12)
    : [];
  const choices: ShisoRecipeImportChoiceView[] = Array.isArray(outcome.ingredient_choices)
    ? outcome.ingredient_choices.slice(0, 12).map((choice) => ({
        label: choice.label,
        options: choice.options.slice(0, 8).map((option) => ({
          label: option.label,
          ingredient_count: Math.max(0, Math.floor(option.ingredient_count)),
        })),
      }))
    : [];
  const requestedAuthor = typeof outcome.requested_author === 'string' && outcome.requested_author.trim()
    ? outcome.requested_author.trim().slice(0, 120)
    : undefined;
  const extractedAuthor = typeof outcome.extracted_author === 'string' && outcome.extracted_author.trim()
    ? outcome.extracted_author.trim().slice(0, 240)
    : undefined;
  const authorVerification = outcome.author_verification === 'verified_match'
    || outcome.author_verification === 'not_constrained'
    || outcome.author_verification === 'accepted_different'
    || outcome.author_verification === 'missing'
    || outcome.author_verification === 'ambiguous'
    || outcome.author_verification === 'mismatch'
    ? outcome.author_verification
    : undefined;
  const requiresReview = outcome.extraction_status === 'incomplete' || outcome.status === 'incomplete';
  const requiresChoices = choices.length > 0 || outcome.requires_choices === true;
  const completeness = requiresReview
    ? ` It is flagged INCOMPLETE and requires review before saving${extractionIssues.length > 0 ? `: ${extractionIssues.join('; ')}` : '.'}`
    : '';
  const choiceNote = requiresChoices
    ? ` ${choices.length} ingredient alternative group${choices.length === 1 ? '' : 's'} require${choices.length === 1 ? 's' : ''} an explicit owner choice before saving.`
    : '';
  const attributionNote = sourceAttribution
    ? ` Source attribution preserved from the extracted page: ${sourceAttribution}.`
    : '';
  const authorNote = authorVerification === 'verified_match'
    ? ` Verified source authorship: ${extractedAuthor ?? 'extracted author'} matches the requested author ${requestedAuthor ?? ''}.`
    : authorVerification === 'accepted_different'
      ? ` Source authorship is ${extractedAuthor ?? 'a different author'} (originally requested ${requestedAuthor ?? ''}); the owner explicitly accepted this different recipe in this authorized request.`
      : '';
  return ok(
    'import_recipe',
    `Imported "${outcome.title}"${sourceUrl ? ` from ${sourceUrl}` : ''} into an UNSAVED working recipe in Culinary Studio.${completeness}${choiceNote}${authorNote}${attributionNote} Nothing has been saved to the Vault.`,
    {
      imported: true,
      saved: false,
      status: requiresReview ? 'incomplete' : 'imported',
      working_recipe_id: outcome.working_recipe_id,
      title: outcome.title,
      ...(sourceUrl ? { source_url: sourceUrl } : {}),
      ...(sourceAttribution ? { source_attribution: sourceAttribution } : {}),
      ...(outcome.candidate_id ? { candidate_id: outcome.candidate_id } : {}),
      ...(outcome.yield_label ? { yield_label: outcome.yield_label } : {}),
      ...(outcome.servings !== undefined ? { servings: outcome.servings } : {}),
      ...(typeof outcome.ingredient_count === 'number' ? { ingredient_count: outcome.ingredient_count } : {}),
      ...(typeof outcome.step_count === 'number' ? { step_count: outcome.step_count } : {}),
      extraction_status: requiresReview ? 'incomplete' : 'complete',
      extraction_issues: extractionIssues,
      requires_review: requiresReview,
      requires_choices: requiresChoices,
      ...(choices.length > 0 ? { ingredient_choices: choices } : {}),
      ...(requestedAuthor ? { requested_author: requestedAuthor } : {}),
      ...(extractedAuthor ? { extracted_author: extractedAuthor } : {}),
      ...(authorVerification ? { author_verification: authorVerification } : {}),
    },
  );
}

async function completeNutrition(ctx: ShisoToolContext, signal?: AbortSignal): Promise<ShisoObservation> {
  const recipe = ctx.recipe;
  if (recipe === null) {
    return fail('complete_nutrition', 'no_active_recipe', 'No recipe is currently open, so there is no nutrition to complete.');
  }

  // H-3B: general SHISO is allowed to initialize the application-owned review
  // itself. The review remains the same Phase 4 owner used by the visible
  // Advanced Nutrition surface; this only removes the accidental dependency on
  // that surface having been mounted first.
  let nutrition = ctx.nutrition;
  let initializedAnalysis: ShisoAnalysisOutcome | undefined;
  if (nutrition === null) {
    if (ctx.session === null && ctx.loadBundle !== undefined) {
      try {
        await ctx.loadBundle();
      } catch {
        return fail('complete_nutrition', 'analysis_unavailable', 'The authenticated USDA catalogue could not be loaded, so nutrition completion did not run.');
      }
      if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
    }
    if (ctx.session === null) {
      return fail(
        'complete_nutrition',
        'no_nutrition_review',
        'The authenticated USDA catalogue is not available, so no nutrition review could be initialized.',
      );
    }
    if (ctx.runAnalysis === undefined) {
      return fail(
        'complete_nutrition',
        'no_analysis_owner',
        'The application-owned nutrition review is not available for this recipe.',
      );
    }
    try {
      initializedAnalysis = await ctx.runAnalysis(signal);
    } catch {
      return fail('complete_nutrition', 'analysis_unavailable', 'The source nutrition analysis could not be completed.');
    }
    if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
    if (!initializedAnalysis.ok) {
      return fail('complete_nutrition', 'analysis_unavailable', initializedAnalysis.message ?? 'The source nutrition analysis could not be completed.');
    }
    nutrition = ctx.nutrition;
    if (nutrition === null) {
      return fail(
        'complete_nutrition',
        'no_nutrition_review',
        'The application could not publish the initialized nutrition review, so no values were accepted.',
      );
    }
  }
  if (!nutritionMatchesActiveRecipe(ctx)) {
    return fail(
      'complete_nutrition',
      'stale_recipe',
      'This nutrition review no longer matches the open recipe. Re-analyse the current recipe before completing it.',
    );
  }
  if (ctx.runAnalysis === undefined) {
    return fail(
      'complete_nutrition',
      'no_analysis_owner',
      'Advanced Nutrition is not open for this recipe, so I cannot run the source analysis.',
    );
  }
  if (ctx.acceptNutritionContributions === undefined) {
    return fail(
      'complete_nutrition',
      'no_nutrition_review',
      'The current Advanced Nutrition review cannot accept prepared contributions.',
    );
  }

  const snapshot = completionRecipeSnapshot(ctx);
  const snapshotKey = completionSnapshotKey(snapshot);
  // The preview/ingredient digest is a CALCULATION revision, not a recipe
  // revision: it changes when a source selection or analysis refreshes the
  // preview. Using it as a staleness token made every identity-first completion
  // fail with "the recipe changed" even though the authored recipe was unchanged.
  // The bounded authored snapshot below is the correct recipe-change authority.
  const unchanged = () =>
    completionSnapshotKey(completionRecipeSnapshot(ctx)) === snapshotKey;
  let initialCoverage = deriveNutritionCoverage(nutrition.rows, nutrition.aiContributions ?? []);
  let initialUnresolved = initialCoverage.lines.filter((line) => !line.resolved && line.status !== 'excluded');
  const recipeTextByRef = new Map<string, string>();
  for (const ingredient of ctx.recipe.ingredients) {
    if (typeof ingredient.line_ref === 'string') recipeTextByRef.set(ingredient.line_ref, ingredient.text);
  }

  let initialGaps = nutrientGapLines(initialCoverage);
  if (initialUnresolved.length === 0 && nutrition.rows.length > 0) {
    // SINC-4: a fully resolved source-backed recipe can still have nutrient
    // gaps that are absent from the verified USDA records. Explicit completion
    // must investigate those as separately labeled supplements.
    const hasSourceBackedGaps = (nutrition.nutrientCoverage ?? []).some(
      (entry) => entry.missing_source_lines.length > 0
    );
    if (initialGaps.length > 0 || hasSourceBackedGaps) {
      return completeNutrientGaps(ctx, nutrition, initialCoverage, initialGaps, recipeTextByRef, unchanged, signal);
    }
    return nutritionCompletionAlreadyCurrent(nutrition, initialCoverage);
  }

  let analysis = initializedAnalysis;
  if (analysis === undefined) {
    try {
      analysis = await ctx.runAnalysis(signal);
    } catch {
      return fail('complete_nutrition', 'analysis_unavailable', 'The source nutrition analysis could not be completed.');
    }
  }
  if (signal?.aborted) {
    return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
  }
  if (!analysis.ok) {
    return fail('complete_nutrition', 'analysis_unavailable', analysis.message ?? 'The source nutrition analysis could not be completed.');
  }
  if (!unchanged()) {
    return fail('complete_nutrition', 'stale_recipe', 'The recipe changed while the source analysis was running. No contribution was accepted.');
  }

  // `runAnalysis` updates the application-owned review controller. Read that
  // owner again before deriving completion coverage; the context object that
  // was captured above may still describe the pre-analysis partial review.
  const refreshedNutrition = ctx.nutrition;
  if (refreshedNutrition !== null) nutrition = refreshedNutrition;
  if (!nutritionMatchesActiveRecipe(ctx)) {
    return fail(
      'complete_nutrition',
      'stale_recipe',
      'This nutrition review no longer matches the open recipe. No contribution was accepted.',
    );
  }
  initialCoverage = deriveNutritionCoverage(nutrition.rows, nutrition.aiContributions ?? []);
  initialUnresolved = initialCoverage.lines.filter((line) => !line.resolved && line.status !== 'excluded');
  initialGaps = nutrientGapLines(initialCoverage);

  // The fresh source analysis may have resolved every line that was unresolved
  // in the retained review. In that case, do not continue into branded/web/AI
  // fallbacks merely because the old snapshot was partial.
  if (initialUnresolved.length === 0 && nutrition.rows.length > 0) {
    const hasSourceBackedGaps = (nutrition.nutrientCoverage ?? []).some(
      (entry) => entry.missing_source_lines.length > 0
    );
    if (initialGaps.length > 0 || hasSourceBackedGaps) {
      return completeNutrientGaps(ctx, nutrition, initialCoverage, initialGaps, recipeTextByRef, unchanged, signal);
    }
    return nutritionCompletionAlreadyCurrent(nutrition, initialCoverage);
  }

  // The review snapshot can be empty when the catalogue has just been loaded.
  // The fresh analysis outcome is then the authoritative unresolved set.
  const unresolvedLines = initialUnresolved.length > 0
    ? initialUnresolved
    : analysis.unresolved_line_refs.map((ref) => ({
        line_ref: ref,
        source_status: 'needs_match' as const,
        status: 'needs_match' as const,
      } as unknown as (typeof initialUnresolved)[number]));

  const steps: Array<Record<string, unknown>> = [];
  const notes: Array<{ line_ref?: string; stage: 'usda_branded' | 'external_research' | 'ai_estimate'; message: string }> = [];
  const branded: AiNutrientContribution[] = [];
  const research: AiNutrientContribution[] = [];
  let ai: AiNutrientContribution[] = [];
  let brandedAttempted = false;
  let researchAttempted = false;
  let aiAttempted = false;

  const brandedEligible = ctx.brandedEligibleRefs !== undefined ? new Set(ctx.brandedEligibleRefs) : null;
  const brandedTargets = unresolvedLines
    .filter((line) => line.source_status === 'needs_match')
    .filter((line) => brandedEligible === null || brandedEligible.has(line.line_ref))
    .slice(0, MAX_COMPLETION_BRANDED_SEARCHES);

  if (ctx.searchBrandedFoods === undefined) {
    steps.push({ stage: 'usda_branded', attempted: false, selected: 0, message: 'USDA Branded lookup is not available in this deployment.' });
  } else if (brandedTargets.length === 0) {
    steps.push({ stage: 'usda_branded', attempted: false, selected: 0, message: 'No unresolved identity line is eligible for a branded lookup.' });
  } else {
    brandedAttempted = true;
    for (const line of brandedTargets) {
      if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
      const lineText = recipeTextByRef.get(line.line_ref);
      if (lineText === undefined) {
        notes.push({ line_ref: line.line_ref, stage: 'usda_branded', message: 'The authored ingredient text is unavailable for a branded lookup.' });
        continue;
      }
      const targets = completionTarget({ line_ref: line.line_ref, text: lineText });
      if (!targets) {
        notes.push({ line_ref: line.line_ref, stage: 'usda_branded', message: 'The ingredient text has no usable food name for a branded lookup.' });
        continue;
      }
      let search: ShisoBrandedSearchOutcome;
      try {
        search = await ctx.searchBrandedFoods({
          lineRef: line.line_ref,
          query: targets.target.query,
          ...(signal !== undefined ? { signal } : {}),
        });
      } catch {
        notes.push({ line_ref: line.line_ref, stage: 'usda_branded', message: 'The USDA Branded lookup failed.' });
        continue;
      }
      if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
      if (!unchanged()) {
        return fail('complete_nutrition', 'stale_recipe', 'The recipe changed during the branded lookup. No contribution was accepted.');
      }
      if (!search.ok) {
        notes.push({ line_ref: line.line_ref, stage: 'usda_branded', message: brandedLookupFailureMessage(search) });
        continue;
      }
      const candidate = (search.candidates ?? []).find((entry) =>
        entry.usable === true &&
        entry.match_quality === 'strong' &&
        typeof entry.evidence_id === 'string' &&
        entry.evidence_id.length >= 8
      );
      if (!candidate) {
        notes.push({ line_ref: line.line_ref, stage: 'usda_branded', message: 'No strong, usable USDA Branded product was found.' });
        continue;
      }
      const built = buildBrandedContribution(candidate, targets.target);
      if (!built.ok) {
        notes.push({ line_ref: line.line_ref, stage: 'usda_branded', message: `The branded product could not be scaled safely (${(built as { reason?: string }).reason ?? 'unsupported'}).` });
        continue;
      }
      branded.push(built.contribution);
    }
    steps.push({ stage: 'usda_branded', attempted: true, selected: branded.length });
  }

  const researchEligible = ctx.researchEligibleRefs !== undefined ? new Set(ctx.researchEligibleRefs) : null;
  const brandedRefs = new Set(branded.map((entry) => entry.line_ref));
  const researchTargets = unresolvedLines
    .filter((line) => line.source_status === 'needs_match')
    .filter((line) => !brandedRefs.has(line.line_ref))
    .filter((line) => researchEligible === null || researchEligible.has(line.line_ref))
    .slice(0, MAX_COMPLETION_RESEARCH_TARGETS)
    .flatMap((line) => {
      const lineText = recipeTextByRef.get(line.line_ref);
      if (lineText === undefined) return [];
      const targets = completionTarget({ line_ref: line.line_ref, text: lineText });
      if (!targets) return [];
      return [{ line: { ...line, text: lineText }, target: { ...targets.research, ambiguity: 'missing_information' as const } }];
    });

  if (ctx.researchNutrition === undefined) {
    steps.push({ stage: 'external_research', attempted: false, selected: 0, message: 'External nutrition research is not available in this deployment.' });
  } else if (researchTargets.length === 0) {
    steps.push({ stage: 'external_research', attempted: false, selected: 0, message: 'No remaining identity line is eligible for external research.' });
  } else {
    researchAttempted = true;
    const lineRefs = researchTargets.map((entry) => entry.line.line_ref);
    const lineTextByRef = Object.fromEntries(researchTargets.map((entry) => [entry.line.line_ref, entry.line.text]));
    let result: ShisoExternalResearchOutcome | undefined;
    try {
      result = await ctx.researchNutrition({
        targets: researchTargets.map((entry) => entry.target),
        lineRefs,
        lineTextByRef,
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch {
      notes.push({ stage: 'external_research', message: 'External nutrition research failed.' });
    }
    if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
    if (!unchanged()) {
      return fail('complete_nutrition', 'stale_recipe', 'The recipe changed during external research. No contribution was accepted.');
    }
    if (result?.ok === true) {
      const allowed = new Set(lineRefs);
      for (const contribution of result.contributions ?? []) {
        if (allowed.has(contribution.line_ref) && !brandedRefs.has(contribution.line_ref)) research.push(contribution);
      }
      for (const skipped of result.skipped ?? []) {
        notes.push({ line_ref: skipped.line_ref, stage: 'external_research', message: `External research skipped (${skipped.reason}).` });
      }
      if (research.length === 0) notes.push({ stage: 'external_research', message: 'External research returned no usable source-backed contribution.' });
    } else if (result !== undefined) {
      notes.push({ stage: 'external_research', message: result.message ?? 'External nutrition research did not return usable evidence.' });
    }
    steps.push({ stage: 'external_research', attempted: true, selected: research.length });
  }

  const coveredRefs = new Set([...branded, ...research].map((entry) => entry.line_ref));
  const remainingForAi = unresolvedLines.filter((line) => !coveredRefs.has(line.line_ref));
  if (ctx.runAiNutrition === undefined) {
    steps.push({ stage: 'ai_estimate', attempted: false, selected: 0, message: 'AI nutrition estimation is not available in this deployment.' });
  } else if (remainingForAi.length === 0) {
    steps.push({ stage: 'ai_estimate', attempted: false, selected: 0, message: 'Every remaining unresolved line was covered by verified source evidence.' });
  } else {
    aiAttempted = true;
    let aiResult: Awaited<ReturnType<NonNullable<ShisoToolContext['runAiNutrition']>>> | undefined;
    try {
      // Bound the provider request to the exact remaining lines. Sending the
      // whole unresolved set (possibly the whole recipe) was the timeout path.
      aiResult = await ctx.runAiNutrition(signal, {
        targetLineRefs: remainingForAi.map((line) => line.line_ref),
      });
    } catch {
      aiResult = { ok: false, message: 'The AI estimate service could not be reached.' };
    }
    if (signal?.aborted) return fail('complete_nutrition', 'analysis_unavailable', 'The nutrition completion was cancelled.');
    if (!unchanged()) {
      return fail('complete_nutrition', 'stale_recipe', 'The recipe changed during AI estimation. No contribution was accepted.');
    }
    if (aiResult?.ok === true) {
      const remainingRefs = new Set(remainingForAi.map((line) => line.line_ref));
      ai = (aiResult.contributions ?? []).filter((entry) => remainingRefs.has(entry.line_ref));
      if (ai.length === 0) notes.push({ stage: 'ai_estimate', message: 'The AI estimate returned no usable contribution for the remaining lines.' });
    } else {
      notes.push({ stage: 'ai_estimate', message: aiResult?.message ?? 'AI nutrition estimation did not return a usable contribution.' });
    }
    steps.push({ stage: 'ai_estimate', attempted: true, selected: ai.length });
  }

  // One cumulative write to the UNSAVED review. Existing contributions are
  // preserved; branded and researched evidence outrank an AI estimate on the
  // same line. Source-resolved lines remain source-resolved because the existing
  // combiner never lets a contribution replace deterministic USDA evidence.
  const merged = new Map<string, AiNutrientContribution>();
  for (const entry of nutrition.aiContributions ?? []) merged.set(entry.line_ref, entry);
  for (const entry of ai) merged.set(entry.line_ref, entry);
  for (const entry of research) merged.set(entry.line_ref, entry);
  for (const entry of branded) merged.set(entry.line_ref, entry);
  const contributions = [...merged.values()];

  if (!unchanged()) {
    return fail('complete_nutrition', 'stale_recipe', 'The recipe changed before the review could be updated. No contribution was accepted.');
  }
  let accepted = false;
  try {
    accepted = ctx.acceptNutritionContributions(contributions);
  } catch {
    accepted = false;
  }
  if (!accepted) {
    return fail(
      'complete_nutrition',
      'no_nutrition_review',
      'The Advanced Nutrition review is not open for this recipe revision, so the prepared contributions were not accepted.',
    );
  }

  const finalCoverage = deriveNutritionCoverage(nutrition.rows, contributions);
  const brandedLines = finalCoverage.lines.filter((line) => line.contribution?.source_kind === 'usda_branded');
  const researchLines = finalCoverage.lines.filter((line) =>
    line.contribution !== undefined &&
    line.contribution.classification === 'source_backed' &&
    line.contribution.source_kind !== 'usda_branded'
  );
  const aiLines = finalCoverage.lines.filter((line) => line.contribution?.classification === 'ai_estimate');
  const remainingLines = finalCoverage.lines.filter((line) => !line.resolved && line.status !== 'excluded');
  const accounted = finalCoverage.resolved + finalCoverage.excluded;
  const resolvedNew = Math.max(0, unresolvedLines.length - remainingLines.length);
  const hasEstimatedOrRepresentativeSource =
    brandedLines.length > 0 || researchLines.length > 0 || aiLines.length > 0;
  const nutritionStatus =
    remainingLines.length === 0 && finalCoverage.partial_known === 0 && !hasEstimatedOrRepresentativeSource
      ? 'complete'
      : 'partial';
  const resolvedByAi = new Set(aiLines.map((line) => line.line_ref));
  const stillUnresolvedRefs = new Set(remainingLines.map((line) => line.line_ref));
  const displayNotes = notes.flatMap((note) => {
    if (note.line_ref === undefined) return [note.message];
    const label = recipeTextByRef.get(note.line_ref) ?? note.line_ref;
    if (stillUnresolvedRefs.has(note.line_ref)) {
      return [`${label}: ${note.message} It still needs attention.`];
    }
    if (resolvedByAi.has(note.line_ref)) {
      return [`${label}: ${note.message} Completed by a validated AI estimate.`];
    }
    return [];
  });
  const summary =
    `Completed a bounded source-first nutrition pass: ${resolvedNew} of ${unresolvedLines.length} previously unresolved line(s) resolved. ` +
    `${finalCoverage.source_backed} generic USDA, ${brandedLines.length} USDA Branded, ${researchLines.length} external research, ` +
    `${aiLines.length} AI-estimated; ${accounted} of ${finalCoverage.total} lines are now accounted for` +
    `${remainingLines.length > 0 ? `; ${remainingLines.length} still need attention` : ''}. ` +
    `${finalCoverage.partial_known > 0 ? `${finalCoverage.partial_known} line(s) retain unknown nutrients. ` : ''}Nothing was applied or saved.`;

  return ok('complete_nutrition', summary, {
    total_lines: finalCoverage.total,
    accounted,
    remaining: remainingLines.length,
    initial_unresolved: unresolvedLines.length,
    resolved_new: resolvedNew,
    breakdown: {
      generic_usda: finalCoverage.source_backed,
      usda_branded: brandedLines.length,
      external_research: researchLines.length,
      ai_estimated: aiLines.length,
      excluded: finalCoverage.excluded,
      qualitative: finalCoverage.qualitative,
      partial_known: finalCoverage.partial_known,
    },
    branded_line_refs: brandedLines.map((line) => line.line_ref),
    research_line_refs: researchLines.map((line) => line.line_ref),
    ai_line_refs: aiLines.map((line) => line.line_ref),
    remaining_line_refs: remainingLines.map((line) => line.line_ref),
    remaining_lines: remainingLines.slice(0, 20).map((line) => ({
      line_ref: line.line_ref,
      label: (recipeTextByRef.get(line.line_ref) ?? line.line_ref).slice(0, 200),
      status: line.status,
      known_nutrients: line.known_nutrients,
      unknown_nutrients: line.unknown_nutrients,
    })),
    partial_lines: finalCoverage.lines
      .filter((line) => line.partial_known)
      .slice(0, 20)
      .map((line) => ({
        line_ref: line.line_ref,
        unknown_nutrients: line.unknown_nutrients,
      })),
    nutrition_status: nutritionStatus,
    preview_state: remainingLines.length === 0 ? nutritionStatus : 'partial',
    steps,
    notes: displayNotes.slice(0, 12),
    honesty_note:
      'Branded and researched contributions are proposals in the UNSAVED working review. ' +
      'Apply remains an explicit user action and performs the server-authenticated branded check; Save to Vault remains a separate explicit action. ' +
      (aiAttempted ? 'AI values are estimates, not authenticated source records. ' : '') +
      'Unknown nutrients are not treated as zero.',
  });
}

/**
 * Starts or refreshes the EXISTING Advanced Nutrition analysis through its
 * owner. It delegates entirely: the owner runs the same adaptation, the same
 * deterministic matcher, the same portion authority and the same calculator the
 * Calculate button runs. SHISO learns the outcome; it does not produce it.
 */
async function runNutritionAnalysis(ctx: ShisoToolContext, signal?: AbortSignal): Promise<ShisoObservation> {
  if (ctx.recipe === null) {
    return fail(
      'run_nutrition_analysis',
      'no_active_recipe',
      'No recipe is currently open, so there is nothing to analyse.',
    );
  }

  // H-1F, Test A: the catalogue is never loaded at startup, so on a recipe page
  // this was the single reason nutrition could not run. Clear it through the
  // existing controller instead of failing.
  if (ctx.session === null && ctx.loadBundle !== undefined) {
    try {
      await ctx.loadBundle();
    } catch {
    }
    if (signal?.aborted) return fail('run_nutrition_analysis', 'analysis_unavailable', 'The nutrition analysis was cancelled.');
    if (ctx.session === null) {
      return fail(
        'run_nutrition_analysis',
        'analysis_unavailable',
        'The authenticated USDA catalogue could not be loaded, so nutrition analysis did not run.',
      );
    }
  }

  if (ctx.runAnalysis === undefined) {
    return fail(
      'run_nutrition_analysis',
      'no_analysis_owner',
      'Advanced Nutrition is not open for this recipe. Open Advanced Nutrition for it and the analysis will run there.',
    );
  }
  let outcome: ShisoAnalysisOutcome;
  try {
    outcome = await ctx.runAnalysis(signal);
  } catch {
    return fail(
      'run_nutrition_analysis',
      'analysis_unavailable',
      'Advanced Nutrition could not complete the analysis.',
    );
  }
  if (!outcome.ok) {
    return fail(
      'run_nutrition_analysis',
      'analysis_unavailable',
      outcome.message ?? 'Advanced Nutrition could not complete the analysis.',
    );
  }
  if (signal?.aborted) {
    // Cancellation is represented by the turn-level outcome, not by the
    // capability observation vocabulary. The conversation checks the owning
    // signal immediately after this promise settles and discards the result.
    return fail('run_nutrition_analysis', 'analysis_unavailable', 'The nutrition analysis was cancelled.');
  }
  const beforeAiNutrition = ctx.nutrition;
  if (beforeAiNutrition && !nutritionMatchesActiveRecipe(ctx)) {
    return fail('run_nutrition_analysis', 'stale_recipe', 'The nutrition review belongs to an older recipe revision. Refresh Advanced Nutrition for the current recipe and retry.');
  }
  const beforeAiCoverage = beforeAiNutrition && nutritionMatchesActiveRecipe(ctx)
    ? deriveNutritionCoverage(beforeAiNutrition.rows, beforeAiNutrition.aiContributions ?? [])
    : null;
  let aiResult: Awaited<ReturnType<NonNullable<ShisoToolContext['runAiNutrition']>>> | undefined;
  // Avoid another provider request once every line already has usable nutrition.
  // Remaining unknown nutrients are reported for review instead of triggering
  // the same estimate pass repeatedly. When a real gap remains, name the exact
  // unresolved lines so the provider response stays bounded to the work that is
  // actually needed (ACI-01).
  const pendingAiLineRefs = beforeAiCoverage
    ? beforeAiCoverage.lines
        .filter(
          (line) =>
            !line.resolved &&
            line.status !== 'excluded' &&
            line.status !== 'qualitative'
        )
        .map((line) => line.line_ref)
    : [...outcome.unresolved_line_refs];
  if (ctx.runAiNutrition !== undefined && (beforeAiCoverage === null || beforeAiCoverage.unresolved > 0)) {
    try {
      aiResult = await ctx.runAiNutrition(signal, {
        ...(pendingAiLineRefs.length > 0 ? { targetLineRefs: pendingAiLineRefs } : {}),
      });
    } catch {
      aiResult = { ok: false, message: 'The AI estimate service could not be reached.' };
    }
  }
  const currentNutrition = ctx.nutrition;
  const freshAiContributions = aiResult?.ok ? aiResult.contributions ?? [] : [];
  const freshRefs = new Set(freshAiContributions.map((line) => line.line_ref));
  const allContributions = [
    ...freshAiContributions,
    ...(currentNutrition?.aiContributions ?? []).filter((line) => !freshRefs.has(line.line_ref)),
  ];
  const coverage = currentNutrition
    ? deriveNutritionCoverage(currentNutrition.rows, allContributions)
    : null;
  const acceptedAi = coverage
    ? new Set(coverage.lines.filter((line) => line.contribution?.classification === 'ai_estimate').map((line) => line.line_ref))
    : acceptedAiEstimatedLines([], freshAiContributions);
  const acceptedAiCount = acceptedAi.size;
  const unresolvedRefs = coverage
    ? coverage.lines.filter((line) => !line.resolved && line.status !== 'excluded').map((line) => line.line_ref)
    : outcome.unresolved_line_refs.filter((ref) => !acceptedAi.has(ref));
  const needsAmount = coverage?.needs_amount ?? outcome.needs_amount;
  const needsMatch = coverage?.needs_match ?? outcome.needs_match;
  const reviewSuggested = coverage?.review_suggested ?? 0;
  const aiUnknown = (coverage?.partial_known ?? 0) > 0;
  const previewState = unresolvedRefs.length === 0 && !aiUnknown ? 'complete' : 'partial';
  const resolvedCount = coverage?.resolved ?? (outcome.matched + acceptedAiCount);
  const totalCount = coverage?.total ?? outcome.total_lines;
  const aiCount = coverage?.ai_estimated ?? acceptedAiCount;
  const sourceContributions = coverage?.source_backed_contributions ?? 0;
  const partialKnown = coverage?.partial_known ?? 0;
  const excludedCount = coverage?.excluded ?? 0;
  const aiEstimateStatus = aiResult?.ok === true
    ? 'calculated'
    : beforeAiCoverage?.unresolved === 0 ? 'skipped_covered' : 'unavailable';
  return ok(
    'run_nutrition_analysis',
    `${resolvedCount} of ${totalCount} ingredient lines covered by nutrition: ${coverage?.source_backed ?? outcome.matched} source-backed, ` +
      `${aiCount} AI-estimated, ${sourceContributions} other source-backed contributions, ` +
      `${excludedCount} cooking wrapper(s) excluded, ${partialKnown} with partial known nutrients; ${unresolvedRefs.length} still require attention ` +
      `(${needsAmount} need an amount, ${needsMatch} need a match, ${reviewSuggested} need source review)`,
    {
      analyzed: outcome.analyzed,
      matched: resolvedCount,
      ai_estimated: aiCount,
      source_backed: coverage?.source_backed ?? outcome.matched,
      source_backed_contributions: sourceContributions,
      excluded: excludedCount,
      partial_known: partialKnown,
      needs_attention: unresolvedRefs.length,
      needs_amount: needsAmount,
      needs_match: needsMatch,
      review_suggested: reviewSuggested,
      total_lines: outcome.total_lines,
      unresolved_line_refs: unresolvedRefs,
      preview_state: previewState,
      ai_estimate_status: aiEstimateStatus,
      ...(aiResult?.ok === true ? { ai_contributions: aiResult.contributions, ai_totals: aiResult.totals } : {}),
      ...(aiResult?.ok !== true && aiResult?.message ? { ai_estimate_message: aiResult.message } : {}),
      honesty_note:
        aiResult?.ok === true
          ? 'Only contributions with at least one known nutrient value cover an ingredient line. Accepted estimates remain separate from USDA matches, weight is shown only when provided, and omitted nutrients remain unknown. Lines with unknown-only contributions still require attention.'
          : outcome.preview_state === 'complete'
            ? 'Every line resolved to an authenticated record, so the source nutrition preview is complete.'
            : 'The source preview is PARTIAL. Report it as partial and name unresolved ingredients; no AI contribution was confirmed.',
    },
  );
}

/**
 * NUT-INTEL-01-F1 — one trusted nutrition-specific ingredient correction.
 *
 * The application owner, not the model, captures the exact old line identity,
 * rejects unrelated working-copy changes, creates the immutable pre-Apply
 * reviewed snapshot and recalculates the existing nutrition review. This tool
 * never applies or saves; the ordinary Apply and explicit Save boundaries remain
 * the only persistence authority.
 */
async function correctNutritionIngredient(
  ctx: ShisoToolContext,
  lineRef: string,
  correctedText: string,
): Promise<ShisoObservation> {
  if (ctx.recipe === null) {
    return fail('correct_nutrition_ingredient', 'no_active_recipe', 'No recipe is currently open.');
  }
  if (typeof lineRef !== 'string' || lineRef.trim().length === 0 || lineRef.length > 500) {
    return fail('correct_nutrition_ingredient', 'invalid_arguments', 'An exact ingredient line_ref is required.');
  }
  if (typeof correctedText !== 'string'
    || correctedText.trim().length === 0
    || correctedText.trim().length > 1000
    || /[\r\n]/.test(correctedText)) {
    return fail('correct_nutrition_ingredient', 'invalid_arguments', 'The corrected ingredient must be one bounded, non-empty authored line.');
  }
  if (ctx.correctNutritionIngredient === undefined) {
    return fail(
      'correct_nutrition_ingredient',
      'no_correction_owner',
      'The nutrition correction owner is not available right now. Nothing was changed.',
    );
  }
  let outcome: ShisoNutritionIngredientCorrectionOutcome;
  try {
    outcome = await ctx.correctNutritionIngredient({
      line_ref: lineRef.trim(),
      corrected_text: correctedText.trim(),
      ...(ctx.trustedCorrectionGrantId !== undefined
        ? { authorization_id: ctx.trustedCorrectionGrantId }
        : {}),
    });
  } catch {
    return fail('correct_nutrition_ingredient', 'correction_rejected', 'The nutrition correction could not be applied.');
  }
  if (!outcome.ok) {
    return fail(
      'correct_nutrition_ingredient',
      outcome.code === 'stale_recipe'
        || outcome.code === 'mixed_working_copy'
        || outcome.code === 'no_nutrition_review'
        || outcome.code === 'no_active_recipe'
        || outcome.code === 'invalid_arguments'
        ? outcome.code
        : 'correction_rejected',
      outcome.summary,
    );
  }
  return ok('correct_nutrition_ingredient', outcome.summary, {
    line_ref: outcome.line_ref,
    before_text: outcome.before_text,
    after_text: outcome.after_text,
    operation_id: outcome.operation_id,
    recalculation: outcome.recalculation,
    working_unsaved: true,
    honesty_note:
      'The correction exists ONLY in the UNSAVED working copy. The nutrition review was recalculated. ' +
      'Nothing is applied or saved until the user explicitly uses Apply and Save. State this plainly.',
  });
}

/**
 * H-2. Applies structured ingredient edits to the UNSAVED working recipe
 * through the application owner. The capability itself validates nothing about
 * authority: the OWNER re-derives every line reference against live recipe
 * state, applies the field-scoped edits deterministically, and reports exactly
 * what changed. Nothing is persisted here.
 */
async function applyIngredientEdits(
  ctx: ShisoToolContext,
  edits: readonly ShisoIngredientEditArgs[],
): Promise<ShisoObservation> {
  if (ctx.recipe === null) {
    return fail('apply_ingredient_edits', 'no_active_recipe', 'No recipe is currently open.');
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    return fail(
      'apply_ingredient_edits',
      'invalid_arguments',
      'No edits were supplied. Each edit needs: line_ref (copied exactly from get_current_recipe) plus at ' +
        'least one of new_name, new_amount, new_unit, new_preparation.',
    );
  }
  if (edits.length > SHISO_LIMITS.maxIngredientEditsPerCall) {
    return fail(
      'apply_ingredient_edits',
      'invalid_arguments',
      `At most ${SHISO_LIMITS.maxIngredientEditsPerCall} edits are allowed in one operation.`,
    );
  }
  if (ctx.applyIngredientEdits === undefined) {
    return fail(
      'apply_ingredient_edits',
      'no_edit_owner',
      'The recipe editor is not available right now, so no ingredient change could be applied.',
    );
  }
  let outcome: ShisoRecipeEditOutcome;
  try {
    outcome = await ctx.applyIngredientEdits(edits);
  } catch {
    return fail('apply_ingredient_edits', 'edit_rejected', 'The ingredient change could not be applied.');
  }
  if (!outcome.ok || outcome.applied.length === 0) {
    const refused = outcome.refused.length > 0 ? outcome.refused : [];
    return fail(
      'apply_ingredient_edits',
      'edit_rejected',
      refused.length > 0
        ? refused.map((entry) => entry.message).join(' ')
        : 'No ingredient change could be applied.',
    );
  }
  return ok('apply_ingredient_edits', outcome.summary, {
    applied: outcome.applied.map((entry) => ({
      line_ref: entry.line_ref,
      before: entry.before,
      after: entry.after,
      changes: entry.changes,
    })),
    refused: outcome.refused.map((entry) => ({
      line_ref: entry.line_ref,
      reason: entry.reason,
      message: entry.message,
    })),
    applied_count: outcome.applied.length,
    refused_count: outcome.refused.length,
    working_unsaved: outcome.working_unsaved,
    note: outcome.note,
    honesty_note:
      'These ingredient changes exist ONLY in the UNSAVED working copy. Nothing is written to the vault ' +
      'until the user explicitly saves. State plainly whether the change is saved or unsaved.',
  });
}

/**
 * ACI-03. Scales the CURRENT saved recipe or unsaved working copy to an exact
 * serving count through the application's working-copy owner. The capability
 * itself owns no recipe state and never writes: the owner re-derives every line
 * reference, applies proportional scaling and explicit absolute overrides, and
 * returns a bounded receipt. Save remains a separate explicit action.
 */
async function scaleRecipe(
  ctx: ShisoToolContext,
  targetServings: number,
  adjustments: ReadonlyArray<import('../core/shiso/protocol').ShisoRecipeScaleAdjustmentArgs>,
  instructionEdits: ReadonlyArray<import('../core/shiso/protocol').ShisoRecipeInstructionEditArgs>,
): Promise<ShisoObservation> {
  if (ctx.recipe === null) {
    return fail('scale_recipe', 'no_active_recipe', 'No recipe is currently open to scale.');
  }
  if (ctx.scaleRecipe === undefined) {
    return fail(
      'scale_recipe',
      'no_edit_owner',
      'The recipe editor is not available right now, so the recipe could not be scaled.',
    );
  }
  let outcome: ShisoRecipeScaleOutcome;
  try {
    outcome = await ctx.scaleRecipe({
      targetServings,
      adjustments,
      instructionEdits,
    });
  } catch {
    return fail('scale_recipe', 'edit_rejected', 'The recipe could not be scaled.');
  }
  if (!outcome.ok) {
    return fail('scale_recipe', 'edit_rejected', outcome.message ?? outcome.summary);
  }
  return ok('scale_recipe', outcome.summary, {
    serving_change: outcome.serving_change,
    applied: outcome.applied,
    skipped: outcome.skipped,
    instruction_changes: outcome.instruction_changes,
    working_unsaved: outcome.working_unsaved,
    note: outcome.note,
    honesty_note:
      'The scaled recipe exists ONLY in the UNSAVED working copy. Nothing is written to the vault until the user ' +
      'explicitly saves. State plainly whether the scaled version is saved or unsaved.',
  });
}

/**
 * H-2. Applies every supported authenticated nutrition correction to the
 * working review through the component that owns the Phase 4 reducer, then
 * recalculates through the EXISTING deterministic calculator. Every identity,
 * portion and gram comes from the authenticated session; unresolved lines are
 * reported, never forced.
 */
async function applyNutritionCorrections(
  ctx: ShisoToolContext,
  lineRefs: readonly string[] | undefined,
): Promise<ShisoObservation> {
  if (ctx.nutrition === null) {
    return fail(
      'apply_nutrition_corrections',
      'no_nutrition_review',
      'Advanced Nutrition is not currently open for this recipe, so there is nothing to correct.',
    );
  }
  if (ctx.session === null) {
    return fail(
      'apply_nutrition_corrections',
      'no_nutrition_review',
      'The authenticated USDA catalogue is not loaded.',
    );
  }
  if (ctx.applyNutritionCorrections === undefined) {
    return fail(
      'apply_nutrition_corrections',
      'no_analysis_owner',
      'The nutrition review owner is not available right now.',
    );
  }
  if (Array.isArray(lineRefs) && lineRefs.length > SHISO_LIMITS.maxCorrectionLineRefs) {
    return fail(
      'apply_nutrition_corrections',
      'invalid_arguments',
      `At most ${SHISO_LIMITS.maxCorrectionLineRefs} ingredient lines are allowed in one operation.`,
    );
  }
  let outcome: ShisoNutritionCorrectionsOutcome;
  try {
    outcome = await ctx.applyNutritionCorrections(lineRefs);
  } catch {
    return fail(
      'apply_nutrition_corrections',
      'analysis_unavailable',
      'The nutrition corrections could not be applied.',
    );
  }
  // H-2N: the observation carries the AUTHORITATIVE before/after account. Every
  // "applied" entry was verified resolved in the post-operation projection; a
  // refused operation reports zero applied and the exact refusal reason.
  return ok('apply_nutrition_corrections', outcome.summary, {
    applied: (outcome.applied ?? []).map((entry) => ({
      line_ref: entry.line_ref,
      label: entry.label,
      description: entry.description,
    })),
    applied_count: (outcome.applied ?? []).length,
    failed: (outcome.failed ?? []).map((entry) => ({
      line_ref: entry.line_ref,
      label: entry.label,
      reason: entry.reason,
    })),
    failed_count: (outcome.failed ?? []).length,
    regressed: (outcome.regressed ?? []).map((entry) => ({
      line_ref: entry.line_ref,
      label: entry.label,
      reason: entry.reason,
    })),
    changes: (outcome.changes ?? []).map((entry) => ({
      line_ref: entry.line_ref,
      label: entry.label,
      change: entry.change,
      before_status: entry.before_status,
      after_status: entry.after_status,
    })),
    unresolved: outcome.unresolved.map((entry) => ({
      line_ref: entry.line_ref,
      label: entry.label,
      reason: entry.reason,
    })),
    unresolved_count: outcome.unresolved.length,
    before_resolved_count: outcome.before_resolved_count ?? null,
    resolved_count: outcome.resolved_count,
    total_count: outcome.total_count,
    recalculation: outcome.recalculation,
    working_unsaved: outcome.working_unsaved,
    honesty_note:
      outcome.applied.length === 0
        ? 'NOTHING was corrected and the working review is unchanged. Say exactly why (see failed/regressed) and never claim any correction was applied.'
        : 'Only the entries in `applied` were verified resolved in the authoritative recalculation. ' +
          'Report the resolved count using before_resolved_count → resolved_count; name what remains unresolved; ' +
          (outcome.recalculation === 'complete'
            ? 'the review is now fully resolved but still UNSAVED.'
            : 'the recalculated review is PARTIAL — never claim complete nutrition.'),
  });
}

/**
 * Promotes one already-investigated USDA record and authenticated portion into
 * the live Phase 4 review. This is deliberately separate from the batch
 * correction pass: a source selection is a bounded identity decision, while
 * correction discovery remains deterministic and conservative.
 */
/** Uses the authenticated session search to prove a delegated record belongs to one authored branch. */
function delegatedSourceMatchesAuthoredAlternative(
  ctx: ShisoToolContext,
  lineText: string,
  fdcId: number,
): boolean {
  if (ctx.session === null) return false;
  const projection = projectIngredientAlternatives(lineText);
  if (projection === null) return false;
  return projection.alternatives.some((branch) => {
    const search = ctx.session!.searchFoods(branch, 20);
    return search.ok && search.results.some((result) => result.fdc_id === fdcId);
  });
}

async function selectUsdaNutritionSource(
  ctx: ShisoToolContext,
  lineRef: string,
  fdcId: number,
  portionIndex: number | undefined,
  edibleYieldPercent?: number,
  edibleYieldRationale?: string,
): Promise<ShisoObservation> {
  const failSelection = (code: ShisoObservationFailureCode, message: string): ShisoObservation =>
    fail('select_usda_nutrition_source', code, message);
  if (!ctx.session || !ctx.recipe || !ctx.nutrition || ctx.applyNutritionSourceSelection === undefined) {
    return failSelection('no_nutrition_review', 'The authenticated nutrition review is not available for source selection.');
  }
  if (typeof lineRef !== 'string' || lineRef.length === 0 || lineRef.length > SHISO_LIMITS.maxSelectionLineRefChars) {
    return failSelection('invalid_request', 'That ingredient line reference is invalid.');
  }
  if (!Number.isSafeInteger(fdcId) || fdcId <= 0) {
    return failSelection('invalid_request', 'The USDA food selection is invalid.');
  }
  if (portionIndex !== undefined && (!Number.isSafeInteger(portionIndex) || portionIndex < 0)) {
    return failSelection('invalid_request', 'The USDA portion selection is invalid.');
  }
  if (edibleYieldPercent !== undefined) {
    if (
      typeof edibleYieldPercent !== 'number' ||
      !Number.isFinite(edibleYieldPercent) ||
      edibleYieldPercent <= 0 ||
      edibleYieldPercent >= 100
    ) {
      return failSelection('invalid_request', 'The edible-yield percentage must be greater than 0 and less than 100.');
    }
    const rationale = typeof edibleYieldRationale === 'string' ? edibleYieldRationale.trim() : '';
    if (rationale.length === 0 || rationale.length > SHISO_LIMITS.maxEdibleYieldRationaleChars) {
      return failSelection('invalid_request', 'A short reason for the edible-yield assumption is required (240 characters or fewer).');
    }
  }
  const row = ctx.nutrition.reviewRows?.find((candidate) => candidate.line_ref === lineRef);
  const ingredient = ctx.recipe.ingredients.find((candidate) => candidate.line_ref === lineRef);
  if (!row || !ingredient) {
    return failSelection('stale_recipe', 'That ingredient line is not part of the current authenticated nutrition review.');
  }

  // Re-authenticate the record and portion here before the owner is asked to
  // mutate state. The owner repeats the same checks, so this cannot become a
  // trust shortcut if the review changes between these two steps.
  const exact = ctx.session.searchFoods(String(fdcId), 5);
  if (!exact.ok || !exact.results.some((result) => result.fdc_id === fdcId && result.exact_fdc_id)) {
    return failSelection('invalid_selection', 'That USDA record is not present in the authenticated catalog.');
  }
  if (portionIndex !== undefined) {
    const portionReview = ctx.session.reviewPortions(fdcId);
    if (!portionReview.ok || !portionReview.review.candidates.some((candidate) => candidate.index === portionIndex && candidate.kind !== 'unusable' && candidate.effective_amount !== null && candidate.gram_weight > 0)) {
      return failSelection('invalid_selection', 'That USDA portion is not available for the authenticated food record.');
    }
  }

  // Equal authored alternatives require either an explicit owner direction or
  // the application's live standing nutrition grant. The model cannot
  // manufacture either one through tool arguments. A delegated selection is
  // accepted only when the authenticated record belongs to one authored branch.
  const alternatives = projectIngredientAlternatives(ingredient.text);
  const hit = exact.results.find((result) => result.fdc_id === fdcId && result.exact_fdc_id);
  const explicitlyDirected = hit !== undefined && ctx.isTrustedNutritionSourceSelection?.(lineRef, hit.description) === true;
  const delegated = ctx.standingNutritionAuthority === true;
  if (alternatives?.primary_index === null && !explicitlyDirected && !delegated) {
    return failSelection('explicit_choice_required', 'This ingredient has equal alternatives. Tell me which food was actually used before I select a definitive source.');
  }
  if (alternatives?.primary_index === null && !explicitlyDirected && delegated && !delegatedSourceMatchesAuthoredAlternative(ctx, ingredient.text, fdcId)) {
    return failSelection('explicit_choice_required', 'That selection is not one of the authored alternatives. Choose one authored branch or tell me which food was actually used.');
  }
  const selectionOrigin: 'shiso_user_directed' | 'shiso_delegated' = explicitlyDirected
    ? 'shiso_user_directed'
    : delegated
      ? 'shiso_delegated'
      : 'shiso_user_directed';

  const outcome = await ctx.applyNutritionSourceSelection({
    lineRef,
    fdcId,
    ...(portionIndex !== undefined ? { portionIndex } : {}),
    selectionOrigin,
    ...(edibleYieldPercent !== undefined
      ? { edibleYieldPercent, edibleYieldRationale: edibleYieldRationale!.trim() }
      : {}),
  });
  if (!outcome.ok) {
    const code = outcome.code === 'invalid_request' || outcome.code === 'invalid_selection' ||
      outcome.code === 'stale_recipe' || outcome.code === 'no_nutrition_review' ||
      outcome.code === 'explicit_choice_required' || outcome.code === 'edible_basis_required'
      ? outcome.code
      : outcome.code === 'no_active_review'
        ? 'no_nutrition_review'
      : 'selection_rejected';
    return failSelection(code, outcome.summary);
  }
  return ok('select_usda_nutrition_source', outcome.summary, {
    line_ref: outcome.line_ref,
    fdc_id: outcome.fdc_id ?? fdcId,
    ...(outcome.description ? { description: outcome.description } : {}),
    ...(outcome.portion ? { portion: outcome.portion } : {}),
    ...(outcome.resolved_grams !== undefined ? { resolved_grams: outcome.resolved_grams } : {}),
    changed: outcome.changed === true,
    ...(outcome.edible_yield !== undefined ? { edible_yield: outcome.edible_yield } : {}),
    recalculation: outcome.recalculation,
    working_unsaved: outcome.working_unsaved,
  });
}

/**
 * ASA-06. Applies one bounded post-mass cooking-retention decision through the
 * live Phase 4 owner. The model supplies only the decision/percentage/rationale;
 * all grams, bindings and verification come from the calculator dry run.
 */
async function setCookingAdjustment(
  ctx: ShisoToolContext,
  input: {
    readonly line_ref: string;
    readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
    readonly retention_percent?: number;
    readonly rationale: string;
    readonly limitations?: string;
  },
): Promise<ShisoObservation> {
  const failAdjust = (code: ShisoObservationFailureCode, message: string): ShisoObservation =>
    fail('set_cooking_adjustment', code, message);
  if (ctx.nutrition === null || ctx.nutrition === undefined || ctx.recipe === null || ctx.recipe === undefined || ctx.applyNutritionCookingAdjustment === undefined) {
    return failAdjust('no_nutrition_review', 'The authenticated nutrition review is not available for a cooking adjustment.');
  }
  if (!nutritionMatchesActiveRecipe(ctx)) {
    return failAdjust('stale_recipe', 'This nutrition review no longer matches the open recipe. Re-analyse the current recipe before adjusting cooking retention.');
  }
  const lineRef = input.line_ref.trim();
  if (lineRef.length === 0 || lineRef.length > SHISO_LIMITS.maxSelectionLineRefChars) {
    return failAdjust('invalid_request', 'That ingredient line reference is invalid.');
  }
  const ingredient = ctx.recipe.ingredients.find((candidate) => candidate.line_ref === lineRef);
  const row = ctx.nutrition.rows.find((candidate) => candidate.line_ref === lineRef);
  if (!ingredient || !row) {
    return failAdjust('stale_recipe', 'That ingredient line is not part of the current authenticated nutrition review.');
  }
  const rationale = typeof input.rationale === 'string' ? input.rationale.trim() : '';
  if (rationale.length === 0 || rationale.length > 240) {
    return failAdjust('invalid_request', 'A concise culinary rationale is required (240 characters or fewer).');
  }
  const limitations = typeof input.limitations === 'string' ? input.limitations.trim() : undefined;
  if (limitations !== undefined && (limitations.length === 0 || limitations.length > 240)) {
    return failAdjust('invalid_request', 'Cooking limitations must be concise (240 characters or fewer).');
  }
  if (input.decision === 'retained_percent') {
    if (
      typeof input.retention_percent !== 'number' ||
      !Number.isFinite(input.retention_percent) ||
      input.retention_percent <= 0 ||
      input.retention_percent > 100
    ) {
      return failAdjust('invalid_request', 'A retained percentage greater than 0 and at most 100 is required.');
    }
  } else if (input.decision === 'discarded') {
    if (input.retention_percent !== undefined && input.retention_percent !== 0) {
      return failAdjust('invalid_request', 'A discarded component cannot carry a non-zero retained percentage.');
    }
  } else if (input.decision === 'unresolved') {
    if (input.retention_percent !== undefined) {
      return failAdjust('invalid_request', 'An unresolved retention decision cannot carry a retained percentage.');
    }
  } else {
    return failAdjust('invalid_request', 'That cooking-adjustment decision is not supported.');
  }
  const expectedEvidenceBinding = ctx.trustedCookingEvidenceBinding;
  if (expectedEvidenceBinding !== undefined) {
    const currentBinding = captureCookingEvidenceFromToolContext(ctx, [lineRef]);
    if (
      currentBinding === null ||
      !cookingEvidenceBindingMatchesForTarget(expectedEvidenceBinding, currentBinding, lineRef, { includeVault: true })
    ) {
      return failAdjust(
        'stale_recipe',
        'The nutrition evidence changed while the culinary estimate was running; the obsolete cooking-retention decision was discarded and nothing was applied or saved.',
      );
    }
  }
  let outcome: ShisoCookingAdjustmentOutcome;
  try {
    outcome = await ctx.applyNutritionCookingAdjustment({
      lineRef,
      decision: input.decision,
      ...(input.decision === 'retained_percent' && input.retention_percent !== undefined
        ? { retentionPercent: input.retention_percent }
        : {}),
      rationale,
      ...(limitations !== undefined ? { limitations } : {}),
      ...(expectedEvidenceBinding !== undefined ? { expectedEvidenceBinding } : {}),
    });
  } catch {
    return failAdjust('selection_rejected', 'The cooking adjustment could not be applied.');
  }
  if (!outcome.ok) {
    return failAdjust(
      outcome.code === 'stale_recipe' || outcome.code === 'no_nutrition_review' || outcome.code === 'invalid_request'
        ? outcome.code
        : 'selection_rejected',
      outcome.summary,
    );
  }
  return ok('set_cooking_adjustment', outcome.summary, {
    line_ref: outcome.line_ref,
    decision: outcome.decision,
    ...(outcome.source_grams !== undefined ? { source_grams: outcome.source_grams } : {}),
    ...(outcome.retention_percent !== undefined ? { retention_percent: outcome.retention_percent } : null),
    ...(outcome.consumed_grams !== undefined ? { consumed_grams: outcome.consumed_grams } : null),
    ...(outcome.basis !== undefined ? { basis: outcome.basis } : {}),
    ...(outcome.rationale !== undefined ? { rationale: outcome.rationale } : {}),
    ...(outcome.limitations !== undefined ? { limitations: outcome.limitations } : {}),
    recalculation: outcome.recalculation,
    working_unsaved: outcome.working_unsaved,
  });
}

/**
 * F3. Applies the complete general-chat nutrition review through the shell's
 * existing Phase 5B owner. The capability never persists a Vault write.
 */
async function applyNutritionReview(ctx: ShisoToolContext): Promise<ShisoObservation> {
  if (ctx.recipe === null) {
    return fail('apply_nutrition_review', 'no_active_recipe', 'No selected recipe is available for nutrition Apply.');
  }
  if (ctx.applyNutritionReview === undefined) {
    return fail(
      'apply_nutrition_review',
      'no_analysis_owner',
      'The application-owned nutrition review is not available for this recipe.',
    );
  }
  let outcome: { readonly ok: boolean; readonly applied: boolean; readonly message: string };
  try {
    outcome = await ctx.applyNutritionReview();
  } catch {
    return fail('apply_nutrition_review', 'analysis_unavailable', 'The nutrition review could not be applied.');
  }
  if (!outcome.ok || !outcome.applied) {
    return fail('apply_nutrition_review', 'analysis_unavailable', outcome.message);
  }
  const appliedLineRefs = (ctx.nutrition?.rows ?? [])
    .filter((row) => row.resolved_grams !== undefined)
    .map((row) => row.line_ref);
  return ok('apply_nutrition_review', outcome.message, {
    applied: true,
    applied_line_refs: appliedLineRefs,
    working_unsaved: true,
    honesty_note: 'The nutrition review is applied to the UNSAVED working recipe. Nothing is persisted until a separate authorized save succeeds.',
  });
}

/** Legacy unbound boolean contexts are also single-use at the executor boundary. */
const LEGACY_CONSUMED_CREATION_SAVE_CONTEXTS = new WeakSet<ShisoToolContext>();

async function createRecipeDraft(
  ctx: ShisoToolContext,
  rawDraft: unknown,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (ctx.createRecipeDraft === undefined) {
    return fail(
      'create_recipe_draft',
      'no_edit_owner',
      'This SHISO surface does not own the recipe creation draft editor, so the discussed recipe was not converted or saved. The recipe remains in the conversation.',
    );
  }
  if (rawDraft === undefined || rawDraft === null) {
    return fail(
      'create_recipe_draft',
      'invalid_arguments',
      'A complete recipe draft is required. Nothing was created or saved; the recipe remains in the conversation.',
    );
  }
  let draft: GeneratedRecipeDraft;
  try {
    draft = normalizeGeneratedRecipeDraft(rawDraft);
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'The recipe draft was invalid.';
    return fail(
      'create_recipe_draft',
      'invalid_arguments',
      `${detail} Nothing was created or saved; the existing draft or conversation recipe was kept.`,
    );
  }
  const restrictionsAllow = ctx.turnRestrictions?.prohibitSave !== true;
  let saveAuthorized = false;
  if (restrictionsAllow && !LEGACY_CONSUMED_CREATION_SAVE_CONTEXTS.has(ctx)) {
    if (ctx.consumeCreationSaveAuthorization !== undefined) {
      LEGACY_CONSUMED_CREATION_SAVE_CONTEXTS.add(ctx);
      try {
        saveAuthorized = ctx.consumeCreationSaveAuthorization(draft) === true;
      } catch {
        saveAuthorized = false;
      }
    } else if (ctx.turnSaveAuthorized === true) {
      LEGACY_CONSUMED_CREATION_SAVE_CONTEXTS.add(ctx);
      saveAuthorized = true;
    }
  }
  let outcome: ShisoRecipeDraftOutcome;
  try {
    outcome = await ctx.createRecipeDraft({
      draft,
      provider: ctx.turnProvider ?? null,
      imageRequested: ctx.turnImageRequested === true,
      saveAuthorized,
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch {
    return fail(
      'create_recipe_draft',
      'unsupported',
      'The recipe draft capability could not be completed. Nothing was saved; the recipe remains in the conversation.',
    );
  }
  if (!outcome.ok) {
    const code: ShisoObservationFailureCode =
      outcome.code === 'invalid_draft'
        ? 'invalid_arguments'
        : outcome.code === 'stale_context'
          ? 'vault_changed'
          : outcome.code === 'identity_conflict' || outcome.code === 'identity_unverified' || outcome.code === 'content_conflict'
            ? 'edit_rejected'
            : 'no_edit_owner';
    return fail('create_recipe_draft', code, outcome.message);
  }
  return ok('create_recipe_draft', outcome.message, {
    created: outcome.created,
    updated: outcome.updated,
    saved: outcome.saved,
    title: outcome.title,
    servings: outcome.servings,
    ingredient_count: outcome.ingredient_count,
    step_count: outcome.step_count,
    image_requested: outcome.image_requested,
    ...(outcome.saved_recipe_id !== undefined ? { saved_recipe_id: outcome.saved_recipe_id } : {}),
    ...(outcome.image_workflow_message !== undefined ? { image_workflow_message: outcome.image_workflow_message } : {}),
  });
}

/**
 * H-2. Saves the UNSAVED working recipe through the EXISTING application save
 * path. This capability never writes anything itself: the application shell
 * owns persistence, and it fails closed when there is nothing unsaved. It is
 * only ever called after the user has explicitly authorized saving.
 */
async function saveWorkingRecipe(ctx: ShisoToolContext): Promise<ShisoObservation> {
  if (ctx.recipe === null) {
    return fail('save_working_recipe', 'no_active_recipe', 'No recipe is currently open.');
  }
  if (ctx.saveWorkingRecipe === undefined) {
    return fail(
      'save_working_recipe',
      'no_save_owner',
      'The recipe save path is not available right now.',
    );
  }
  let outcome: ShisoRecipeSaveOutcome;
  try {
    outcome = await ctx.saveWorkingRecipe();
  } catch {
    return fail('save_working_recipe', 'save_unavailable', 'The recipe could not be saved.');
  }
  if (!outcome.ok) {
    // H-2 SECURITY: preserve the OWNER's bounded reason instead of collapsing
    // every failure to "unavailable". The model must see whether the save was
    // unauthorized, mixed with unrelated edits, stale, or a write failure.
    const code: ShisoObservationFailureCode =
      outcome.reason_code === 'not_authorized' || outcome.reason_code === 'stale_recipe' || outcome.reason_code === 'stale_vault'
        ? 'save_not_authorized'
        : outcome.reason_code === 'import_review_required' || outcome.reason_code === 'choice_required'
          ? 'import_review_required'
          : outcome.reason_code === 'recipe_author_mismatch' || outcome.reason_code === 'recipe_author_unverified'
            ? outcome.reason_code
            : outcome.reason_code === 'mixed_working_copy' || outcome.reason_code === 'stale_nutrition_operation'
              ? 'mixed_working_copy'
              : outcome.reason_code === 'correction_requires_apply'
                ? 'correction_requires_apply'
                : 'save_unavailable';
    return fail('save_working_recipe', code, outcome.message);
  }
  if (!outcome.saved) {
    // Honest non-error: there was nothing to save.
    return ok('save_working_recipe', outcome.message, {
      saved: false,
      message: outcome.message,
    });
  }
  // NUT-INTEL-01-LA1: read the canonical saved block through the LIVE owner
  // immediately after the successful write. The app commits this recipe to its
  // canonical collection synchronously, so a same-turn question must not fall
  // back to the pre-Apply snapshot captured at turn start.
  const savedNutrition = savedNutritionForContext(ctx);
  const resolvedLineRefs = (ctx.nutrition?.rows ?? [])
    .filter((row) => row.resolved_grams !== undefined)
    .map((row) => row.line_ref);
  return ok('save_working_recipe', outcome.message, {
    saved: true,
    resolved_line_refs: resolvedLineRefs,
    message: outcome.message,
    ...(savedNutrition !== null
      ? {
          saved_nutrition: savedNutrition,
          canonical_totals: savedNutrition.totals,
        }
      : {}),
  });
}

/**
 * H-1F. Answers "what is actually missing, and what is the one thing I should
 * press?" in a SINGLE call.
 *
 * This exists because the human test burned ~30 seconds and the whole reasoning
 * budget rediscovering one fact — that the USDA bundle had never been loaded,
 * because the application deliberately never loads it at startup. Three
 * separate nutrition capabilities each reported the same prerequisite failure
 * and the user was left with no idea what to do.
 */
function getCapabilityStatus(ctx: ShisoToolContext): ShisoObservation {
  const vaultAccessAllowed = ctx.turnRestrictions?.prohibitVaultAccess !== true;
  const recipeOpen = ctx.recipe !== null || (vaultAccessAllowed && ctx.vault?.getSelectedRecipe() !== null);
  const bundleLoaded = ctx.session !== null;
  const reviewOpen = ctx.nutrition !== null;
  const analysisAvailable = ctx.runAnalysis !== undefined;
  const vaultStatus = vaultAccessAllowed ? ctx.vault?.getStatus() ?? null : null;

  const blocked: string[] = [];
  if (!recipeOpen) blocked.push('no_recipe_open');
  if (!bundleLoaded) blocked.push('catalogue_not_loaded');
  if (bundleLoaded && !reviewOpen) blocked.push('review_not_initialized');

  if (blocked.length === 0) {
    return ok(
      'get_capability_status',
      'Everything Shiso needs is available: a recipe is open, the USDA bundle is loaded, and the nutrition review is live.',
      {
        ready: true,
        recipe_open: true,
        catalogue_loaded: true,
        catalogue_status: 'ready',
        review_open: true,
        analysis_available: analysisAvailable,
        vault_available: vaultStatus !== null,
        vault_source: vaultStatus?.source ?? null,
        vault_recipe_count: vaultStatus?.recipe_count ?? null,
        blocked: [],
        recovery: null,
      },
    );
  }

  // Exactly ONE recovery step, ordered by dependency, so the user is never told
  // to do three things when one unlocks the rest.
  const canLoadItself = !bundleLoaded && ctx.loadBundle !== undefined;
  const recipeRecovery = vaultAccessAllowed && ctx.vault !== undefined
    ? 'search the active Vault and select the intended recipe with me; I do not need you to navigate to its recipe screen.'
    : 'open a recipe first, then ask me again.';
  const recovery =
    !recipeOpen
      ? recipeRecovery
      : !bundleLoaded
        ? canLoadItself
          ? 'say "generate nutrition" again and I will load the catalogue for you, then open Advanced Nutrition so the review initializes.'
          : 'Open Advanced Nutrition for this recipe and choose "Load USDA data" (it is not loaded automatically), then ask me again.'
        : 'Open Advanced Nutrition for this recipe so its review is initialized, then ask me again.';

  return ok(
    'get_capability_status',
    blocked.includes('catalogue_not_loaded')
      ? `BLOCKED: the USDA food catalogue is not loaded, so no food lookup or nutrition calculation can run. To fix it, ${recovery}`
      : blocked.includes('no_recipe_open')
        ? `BLOCKED: ${recovery}`
        : `BLOCKED: the nutrition review is not initialized. To fix it, ${recovery}`,
    {
      ready: false,
      recipe_open: recipeOpen,
      catalogue_loaded: bundleLoaded,
      catalogue_status: ctx.catalogueStatus ?? (bundleLoaded ? 'ready' : 'idle'),
      review_open: reviewOpen,
      analysis_available: analysisAvailable,
      vault_available: vaultStatus !== null,
      vault_source: vaultStatus?.source ?? null,
      vault_recipe_count: vaultStatus?.recipe_count ?? null,
      shiso_can_load_bundle: canLoadItself,
      blocked,
      recovery,
      // The single instruction to give the user, verbatim.
      instruction:
        'Tell the user this ONE action and stop. Do not call another nutrition capability ' +
        'until it is done — they will all report the same missing prerequisite.',
    },
  );
}

/**
 * The single capability dispatcher. Args are already structurally validated by
 * the server's closed schema, but they are RE-VALIDATED here: the browser is the
 * authority boundary and never trusts that the check happened upstream.
 */
async function inventoryVaultImages(
  ctx: ShisoToolContext,
  status: 'all' | 'missing' | 'broken' | 'valid' | 'external' | 'unknown',
  offset: number,
  limit: number,
  signal?: AbortSignal,
): Promise<ShisoObservation> {
  if (!ctx.vault?.inventoryImages) {
    return fail(
      'inventory_vault_images',
      'vault_unavailable',
      'The live Vault image inventory is not available on this surface. No image status was inferred.',
    );
  }
  const result = await ctx.vault.inventoryImages({ status, offset, limit }, signal);
  if (result.cancelled) {
    return fail('inventory_vault_images', 'unsupported', 'The Vault image inventory was cancelled.');
  }
  const scanned = result.scanned_recipes ?? result.total_recipes;
  const coverageComplete = result.coverage_complete ?? !result.truncated;
  ctx.onImageInventory?.({
    entries: result.entries,
    status_filter: status,
    counts: result.counts,
    total_matches: result.total_matches,
    total_recipes: result.total_recipes,
    scanned_recipes: scanned,
    coverage_complete: coverageComplete,
    has_more: result.has_more,
    truncated: result.truncated,
  });
  const counts = result.counts;
  const filterLabel = status === 'all' ? 'all image states' : `${status} images`;
  const coverageNote = coverageComplete
    ? ''
    : ` Coverage is INCOMPLETE: ${scanned} of ${result.total_recipes} recipes were scanned.`;
  return ok(
    'inventory_vault_images',
    `${counts.missing} missing, ${counts.broken} broken, ${counts.valid} valid, ${counts.external} external, ${counts.unknown} unknown across ${result.total_recipes} Vault recipe(s).${coverageNote} Showing ${result.entries.length} ${filterLabel} result(s) from offset ${result.offset}.`,
    {
      entries: result.entries,
      counts,
      total_recipes: result.total_recipes,
      scanned_recipes: scanned,
      coverage_complete: coverageComplete,
      total_matches: result.total_matches,
      offset: result.offset,
      limit: result.limit,
      has_more: result.has_more,
      truncated: result.truncated,
      status_filter: status,
    },
  );
}

async function generateRecipeImage(
  ctx: ShisoToolContext,
  args: {
    readonly recipe_ids?: readonly string[];
    readonly operation?: 'generate' | 'replace';
    readonly visual_direction?: string;
  },
): Promise<ShisoObservation> {
  // Re-validate the closed args at the browser authority boundary.
  const recipeIds = Array.isArray(args.recipe_ids)
    ? args.recipe_ids
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim().slice(0, 240))
        .filter(Boolean)
        .slice(0, SHISO_LIMITS.maxImageTaskTargets)
    : undefined;
  if (args.recipe_ids !== undefined && (!Array.isArray(args.recipe_ids) || recipeIds === undefined || recipeIds.length === 0)) {
    return fail('generate_recipe_image', 'invalid_arguments', 'The image target list is invalid. Nothing was generated.');
  }
  const operation = args.operation === 'replace' ? 'replace' : args.operation === 'generate' || args.operation === undefined ? 'generate' : null;
  if (operation === null) {
    return fail('generate_recipe_image', 'invalid_arguments', 'The image operation is invalid. Nothing was generated.');
  }
  const visualDirection = typeof args.visual_direction === 'string'
    ? args.visual_direction.trim().slice(0, SHISO_LIMITS.maxImageVisualDirectionChars)
    : '';
  // The application-owned port performs target + grant verification. A global
  // conversation may legitimately have no ambient recipe context while an exact
  // authoritative image target set is bound for this turn.
  if (!ctx.generateRecipeImage) {
    return fail(
      'generate_recipe_image',
      'unsupported',
      ctx.imageGenerationUnavailableReason
        ? `Image generation is not available: ${ctx.imageGenerationUnavailableReason} Nothing was generated.`
        : 'Image generation is not available on this SHISO surface. Open a connected, writable Vault recipe.',
    );
  }
  const result = await ctx.generateRecipeImage({
    ...(recipeIds !== undefined ? { recipe_ids: recipeIds } : {}),
    operation,
    ...(visualDirection ? { visual_direction: visualDirection } : {}),
  });
  if (!result.ok) {
    return fail('generate_recipe_image', 'image_task_rejected', result.message);
  }
  return ok('generate_recipe_image', result.message, {
    status: result.status,
    ...(result.operation !== undefined ? { operation: result.operation } : {}),
    ...(result.targetCount !== undefined ? { target_count: result.targetCount } : {}),
    ...(result.targets !== undefined ? { targets: result.targets } : {}),
    ...(result.provider !== undefined ? { provider: result.provider } : {}),
    ...(result.model !== undefined ? { model: result.model } : {}),
    ...(result.costLabel !== undefined ? { cost_label: result.costLabel } : {}),
    ...(result.requiresConfirmation !== undefined ? { requires_confirmation: result.requiresConfirmation } : {}),
  });
}

async function localizeRecipeImages(
  ctx: ShisoToolContext,
  args: { readonly recipe_ids?: readonly string[] },
): Promise<ShisoObservation> {
  const recipeIds = Array.isArray(args.recipe_ids)
    ? args.recipe_ids
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim().slice(0, 240))
        .filter(Boolean)
        .slice(0, SHISO_LIMITS.maxImageTaskTargets)
    : undefined;
  if (args.recipe_ids !== undefined && (recipeIds === undefined || recipeIds.length === 0)) {
    return fail('localize_recipe_images', 'invalid_arguments', 'The localization target list is invalid. Nothing was downloaded.');
  }
  if (!ctx.localizeRecipeImages) {
    return fail(
      'localize_recipe_images',
      'image_localization_unavailable',
      ctx.imageLocalizationUnavailableReason
        ? `Image localization is not available: ${ctx.imageLocalizationUnavailableReason} Nothing was downloaded or changed.`
        : 'Image localization is not available on this SHISO surface. Nothing was downloaded or changed.',
    );
  }
  const result = await ctx.localizeRecipeImages({
    ...(recipeIds !== undefined ? { recipe_ids: recipeIds } : {}),
  });
  if (!result.ok) {
    return fail(
      'localize_recipe_images',
      result.code ?? 'image_task_rejected',
      result.message,
    );
  }
  return ok('localize_recipe_images', result.message, {
    status: result.status,
    ...(result.results !== undefined ? { results: result.results } : {}),
  });
}

function executeShisoToolInner(
  args: ShisoToolArgs,
  ctx: ShisoToolContext,
  signal?: AbortSignal,
  currentInstruction?: string,
): ShisoObservation | Promise<ShisoObservation> {
  try {
    const prohibited = prohibitedTurnOperation(args.tool, ctx.turnRestrictions);
    if (prohibited !== null) {
      const message = prohibited === 'save'
        ? 'The current instruction prohibits saving in this turn. Nothing was saved.'
        : prohibited === 'apply'
          ? 'The current instruction prohibits applying changes in this turn; nothing was applied or saved.'
          : prohibited === 'recipe'
            ? 'The current instruction prohibits changing the recipe in this turn; nothing was changed.'
            : prohibited === 'vault'
              ? 'The current instruction prohibits accessing the Vault in this turn. Nothing was read or changed.'
              : 'The current instruction prohibits changing the nutrition review in this turn; nothing was changed.';
      return fail(args.tool, 'operation_prohibited', message);
    }
    switch (args.tool) {
      case 'get_current_recipe':
        return getCurrentRecipe(ctx, args.instruction_offset ?? 0, args.instruction_limit ?? 12);
      case 'get_vault_status':
        return getVaultStatus(ctx);
      case 'get_vault_index':
        return getVaultIndex(ctx, args.offset ?? 0, args.limit ?? 120, signal);
      case 'search_vault_recipes':
        return searchVaultRecipes(ctx, args.query, args.field ?? 'all', args.limit ?? SHISO_LIMITS.maxVaultSearchResults, signal);
      case 'get_vault_recipe':
        return getVaultRecipe(ctx, args.recipe_id, args.instruction_offset, args.instruction_limit);
      case 'select_vault_recipe':
        return selectVaultRecipe(ctx, args.recipe_id);
      case 'investigate_vault_recipes':
        return investigateVaultRecipes(ctx, args, signal);
      case 'inventory_vault_images':
        return inventoryVaultImages(
          ctx,
          (args.status === 'missing' || args.status === 'broken' || args.status === 'valid' || args.status === 'external' || args.status === 'unknown')
            ? args.status
            : 'all',
          args.offset ?? 0,
          args.limit ?? 20,
          signal,
        );
      case 'generate_recipe_image':
        return generateRecipeImage(ctx, {
          ...(Array.isArray(args.recipe_ids) ? { recipe_ids: args.recipe_ids } : {}),
          ...(args.operation !== undefined ? { operation: args.operation } : {}),
          ...(typeof args.visual_direction === 'string' ? { visual_direction: args.visual_direction } : {}),
        });
      case 'localize_recipe_images':
        return localizeRecipeImages(ctx, {
          ...(Array.isArray(args.recipe_ids) ? { recipe_ids: args.recipe_ids } : {}),
        });
      case 'load_usda_catalog':
        return loadUsdaCatalog(ctx, signal);
      case 'get_nutrition_review':
        return getNutritionReview(ctx, args.include_ingredients === true);
      case 'get_branded_evidence':
        return getBrandedEvidence(ctx);
      case 'search_usda_foods':
        return searchUsdaFoods(ctx, args.query, args.limit ?? SHISO_LIMITS.maxSearchResults);
      case 'inspect_usda_food':
        return inspectUsdaFood(ctx, args.fdc_id);
      case 'select_usda_nutrition_source':
        return selectUsdaNutritionSource(ctx, args.line_ref, args.fdc_id, args.portion_index, args.edible_yield_percent, args.edible_yield_rationale);
      case 'set_cooking_adjustment':
        return setCookingAdjustment(ctx, {
          line_ref: args.line_ref,
          decision: args.decision,
          ...(args.retention_percent !== undefined ? { retention_percent: args.retention_percent } : {}),
          rationale: args.rationale,
          ...(args.limitations !== undefined ? { limitations: args.limitations } : {}),
        });
      case 'investigate_ingredient_amount':
        return investigateIngredientAmount(ctx, args.line_ref);
      case 'investigate_unresolved_ingredients':
        return investigateUnresolvedIngredients(
          ctx,
          args.cursor,
          args.statuses as readonly ('needs_amount' | 'needs_match')[] | undefined,
        );
      case 'run_nutrition_analysis':
        return runNutritionAnalysis(ctx, signal);
      case 'complete_nutrition':
        return completeNutrition(ctx, signal).then((completed) => {
          if (!completed.ok) return completed;
          const alternativeScenarios = authenticatedAlternativeScenarios(ctx);
          if (alternativeScenarios.length === 0) return completed;
          return ok(
            'complete_nutrition',
            `${completed.summary} ${alternativeScenarios.length} mutually exclusive ingredient comparison(s) were calculated separately; alternatives were not combined.`,
            { ...completed.data, alternative_scenarios: alternativeScenarios },
          );
        });
      case 'get_capability_status':
        return getCapabilityStatus(ctx);
      case 'get_kitchen_context':
        return getKitchenContext(ctx);
      case 'propose_kitchen_task':
        return proposeKitchenTask(ctx, args, currentInstruction);
      case 'update_meal_plan':
        return fail('update_meal_plan', 'kitchen_approval_required', 'Material kitchen changes require one owner-approved task. Call propose_kitchen_task with the exact intended operations; nothing was changed.');
      case 'prepare_shopping_list':
        return fail('prepare_shopping_list', 'kitchen_approval_required', 'Material kitchen changes require one owner-approved task. Call propose_kitchen_task with the exact intended operations; nothing was changed.');
      case 'start_cooking_mode':
        return fail('start_cooking_mode', 'kitchen_approval_required', 'Opening Cooking Mode requires one owner-approved task. Call propose_kitchen_task with the exact intended recipe; nothing was opened.');
      case 'manage_timer':
        if (args.action === 'list') return manageTimer(ctx, { action: 'list' }, signal);
        return fail('manage_timer', 'kitchen_approval_required', 'Timer changes require one owner-approved task. Call propose_kitchen_task with the exact intended timer operation; nothing was changed.');
      case 'research_culinary':
        return researchCulinary(ctx, args.question, args.aspects, args.context, signal);
      case 'discover_recipes':
        return discoverRecipes(ctx, args.query, args.max_results, signal);
      case 'import_recipe':
        return importRecipe(
          ctx,
          'candidate_id' in args ? args.candidate_id : undefined,
          'url' in args ? args.url : undefined,
          signal,
        );
      case 'apply_ingredient_edits':
        return applyIngredientEdits(ctx, args.edits);
      case 'scale_recipe':
        return scaleRecipe(ctx, args.target_servings, args.adjustments ?? [], args.instruction_edits ?? []);
      case 'correct_nutrition_ingredient':
        return correctNutritionIngredient(ctx, args.line_ref, args.corrected_text);
      case 'apply_nutrition_corrections':
        return applyNutritionCorrections(ctx, args.line_refs);
      case 'apply_nutrition_review':
        return applyNutritionReview(ctx);
      case 'save_working_recipe':
        return saveWorkingRecipe(ctx);
      case 'create_recipe_draft':
        return createRecipeDraft(ctx, args.draft, signal);
      default:
        return fail(
          (args as { tool: ShisoObservation['tool'] }).tool,
          'unsupported',
          'That capability is not available.',
        );
    }
  } catch {
    return fail(
      (args as { tool: ShisoObservation['tool'] }).tool,
      'unsupported',
      'That capability could not be completed.',
    );
  }
}

/**
 * TKC-NSR-01-F3: single execution-boundary authorization check for every
 * nutrition entry point inside a SHISO turn. Missing authority, stale identity
 * or an out-of-scope operation fails closed with operation_prohibited.
 */
export function checkNutritionExecutionAuthority(
  tool: string,
  ctx: ShisoToolContext,
): { readonly ok: boolean; readonly message?: string } {
  if (ctx.nutritionExecutionBoundary !== true) return { ok: true };
  const required = requiredNutritionExecutionScopes(tool, ctx);
  if (required === null) return { ok: true };
  const verify = ctx.verifyNutritionExecution;
  if (verify === undefined) {
    return {
      ok: false,
      message: 'This nutrition operation requires application-owned current-turn authority. Nothing was changed or saved.',
    };
  }
  const checked = verify(tool);
  return checked.ok
    ? { ok: true }
    : { ok: false, message: checked.message ?? 'This nutrition operation is outside the current authorized nutrition task. Nothing was changed or saved.' };
}

export function executeShisoTool(
  args: ShisoToolArgs,
  ctx: ShisoToolContext,
  signal?: AbortSignal,
  currentInstruction?: string,
): ShisoObservation | Promise<ShisoObservation> {
  const authorized = checkNutritionExecutionAuthority(args.tool, ctx);
  if (!authorized.ok) {
    return fail(
      args.tool,
      'operation_prohibited',
      authorized.message ?? 'This nutrition operation is not authorized in the current turn. Nothing was changed or saved.',
    );
  }
  const result = executeShisoToolInner(args, ctx, signal, currentInstruction);
  const note = (observation: ShisoObservation): ShisoObservation => {
    if (ctx.nutritionExecutionBoundary === true) {
      try {
        ctx.noteNutritionExecution?.(args.tool, observation);
      } catch {
        // Observers must never alter a real tool result.
      }
    }
    return observation;
  };
  if (result !== null && typeof (result as Promise<ShisoObservation>).then === 'function') {
    return Promise.resolve(result as Promise<ShisoObservation>).then(note);
  }
  return note(result as ShisoObservation);
}
