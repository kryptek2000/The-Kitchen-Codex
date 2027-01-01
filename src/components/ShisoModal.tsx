import { shisoNutritionFailureMessage } from '../application/shisoNutritionResponse';

/** Neutral capability names. Outcome claims belong only to verified receipts. */
const SHISO_TOOL_LABELS: Readonly<Record<string, string>> = Object.freeze({
  get_kitchen_context: 'Kitchen context',
  propose_kitchen_task: 'Kitchen task',
  update_meal_plan: 'Meal plan',
  prepare_shopping_list: 'Shopping list',
  start_cooking_mode: 'Cooking Mode',
  manage_timer: 'Timer',
  get_current_recipe: 'Recipe',
  get_vault_status: 'Vault status',
  search_vault_recipes: 'Vault search',
  get_vault_recipe: 'Recipe',
  select_vault_recipe: 'Recipe selection',
  investigate_vault_recipes: 'Vault investigation',
  inventory_vault_images: 'Image inventory',
  generate_recipe_image: 'Recipe image',
  localize_recipe_images: 'Image localization',
  research_culinary: 'Culinary research',
  discover_recipes: 'Recipe discovery',
  import_recipe: 'Recipe import',
  get_nutrition_review: 'Nutrition review',
  load_usda_catalog: 'Nutrition catalog',
  get_branded_evidence: 'Nutrition evidence',
  search_usda_foods: 'Food search',
  inspect_usda_food: 'Food record',
  investigate_ingredient_amount: 'Ingredient investigation',
  investigate_unresolved_ingredients: 'Ingredient investigation',
  run_nutrition_analysis: 'Nutrition analysis',
  complete_nutrition: 'Nutrition completion',
  apply_ingredient_edits: 'Recipe edit',
  scale_recipe: 'Recipe scaling',
  correct_nutrition_ingredient: 'Ingredient correction',
  apply_nutrition_corrections: 'Nutrition correction',
  select_usda_nutrition_source: 'Nutrition source',
  set_cooking_adjustment: 'Cooking adjustment',
  apply_nutrition_review: 'Nutrition apply',
  save_working_recipe: 'Recipe save',
  create_recipe_draft: 'Recipe draft',
});

/** User-facing present-tense activity for real progress events. */
const SHISO_PROGRESS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  provider: 'Working on your request',
  get_kitchen_context: 'Checking the kitchen',
  propose_kitchen_task: 'Preparing your kitchen changes',
  update_meal_plan: 'Updating the meal plan',
  prepare_shopping_list: 'Preparing the shopping list',
  start_cooking_mode: 'Opening Cooking Mode',
  manage_timer: 'Updating the timer',
  get_current_recipe: 'Reading your recipe',
  get_vault_status: 'Checking your recipe Vault',
  search_vault_recipes: 'Searching your recipe Vault',
  get_vault_recipe: 'Reading a saved recipe',
  select_vault_recipe: 'Selecting the recipe',
  investigate_vault_recipes: 'Investigating Vault recipes',
  inventory_vault_images: 'Checking recipe images',
  generate_recipe_image: 'Preparing a recipe image',
  localize_recipe_images: 'Preparing image localization',
  research_culinary: 'Checking culinary sources',
  discover_recipes: 'Searching the web for recipes',
  import_recipe: 'Importing the recipe',
  get_nutrition_review: 'Reading the nutrition review',
  load_usda_catalog: 'Loading the nutrition catalog',
  get_branded_evidence: 'Reading nutrition evidence',
  search_usda_foods: 'Searching foods',
  inspect_usda_food: 'Reading a food record',
  investigate_ingredient_amount: 'Checking an ingredient',
  investigate_unresolved_ingredients: 'Checking the unresolved ingredients',
  run_nutrition_analysis: 'Analyzing the recipe nutrition',
  complete_nutrition: 'Completing the nutrition review',
  apply_ingredient_edits: 'Updating the recipe',
  scale_recipe: 'Scaling the recipe',
  correct_nutrition_ingredient: 'Correcting the ingredient',
  apply_nutrition_corrections: 'Correcting the nutrition',
  select_usda_nutrition_source: 'Selecting a nutrition source',
  set_cooking_adjustment: 'Updating cooking retention',
  apply_nutrition_review: 'Applying the nutrition review',
  save_working_recipe: 'Saving the recipe',
  create_recipe_draft: 'Preparing the recipe draft',
});

function shisoToolLabel(name: string): string {
  const known = SHISO_TOOL_LABELS[name];
  if (known !== undefined) return known;
  return name
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function shisoProgressLabel(name: string): string {
  return SHISO_PROGRESS_LABELS[name] ?? `Working with ${shisoToolLabel(name).toLowerCase()}`;
}

/** Collapse repeated tool activity into one understandable chip per tool. */
function groupedToolUsage(tools: readonly string[]): ReadonlyArray<{ readonly tool: string; readonly count: number }> {
  const counts = new Map<string, number>();
  for (const tool of tools) counts.set(tool, (counts.get(tool) ?? 0) + 1);
  return [...counts.entries()].map(([tool, count]) => ({ tool, count }));
}

const KITCHEN_OPERATION_LABELS: Readonly<Record<string, string>> = Object.freeze({
  meal_plan: 'Meal plan',
  shopping: 'Shopping list',
  cooking: 'Cooking Mode',
  timer: 'Timer',
  other: 'Kitchen',
});
/**
 * The Kitchen Codex — CHAT WITH SHISO.
 *
 * One surface, three entry points (global, recipe detail, Advanced Nutrition).
 * Every entry point supplies a CONTEXT to the same conversation; none of them
 * starts a different assistant.
 *
 * The UI is intentionally thin. It renders a transcript, sends a bounded turn to
 * the conversation orchestrator, and shows whatever capabilities Shiso actually
 * used. It never invents a reply and never displays a fabricated nutrition
 * value.
 *
 * H-2: Shiso may now EXECUTE authorized edits — ingredient changes, nutrition
 * corrections, and an explicit save. Everything it executes goes through the
 * application ports registered by the owners of that state; this component
 * itself writes nothing. Recipe changes live in an UNSAVED working copy and are
 * shown in one visible banner with an explicit Save and an undo (Discard).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowLeft,
  Send,
  X,
  Wrench,
  CircleAlert,
  Undo2,
  Maximize2,
  Minimize2,
  Square,
  ShieldCheck,
  Check,
  Mic,
  Volume2,
  VolumeX,
} from 'lucide-react';

import {
  initialShisoConversation,
  runShisoConversationTurn,
  type ShisoConversationState,
  type ShisoTurnProgress,
} from '../application/shisoConversation';
import { nutritionContinuationPending, type ShisoToolContext } from '../application/shisoTools';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import type { ShisoDictationAdapter } from '../application/adapters/ShisoDictationAdapter';
import type { SettingsAdapter } from '../application/adapters/SettingsAdapter';
import {
  createShisoConversationOwner,
  flushShisoConversation,
  loadShisoConversation,
  saveShisoConversation,
  type ShisoConversationOwner,
} from '../application/shisoConversationPersistence';
import { cookingReviewSourceRevision } from '../core/shiso/cookingEvidenceBinding';
import { nutritionFingerprint } from '../core/shiso/nutritionWriteAuthority';
import {
  createNutritionTaskBinding,
  isNutritionTaskTool,
  nutritionTaskPendingSummary,
  sameNutritionTaskBinding,
  type ShisoNutritionTaskBinding,
  type ShisoNutritionTaskLiveContext,
} from '../core/shiso/nutritionTaskContinuity';
import {
  clearShisoCreationDraft,
  loadShisoCreationDraft,
  saveShisoCreationDraft,
  type ShisoStoredCreationDraft,
} from '../application/shisoCreationDraftPersistence';
import { shisoConversationContextKeyFor } from '../application/shisoConversationIdentity';
import type { AdvancedNutritionSession, Phase4State } from '../core/nutritionV2/phase4';
import type { LiveRowState } from '../core/nutritionV2/phase4/liveRow';
import type { Phase4Row } from '../core/nutritionV2/phase4';
import { validateAiNutrientContributions, sumAiNutrientContributions } from '../core/nutritionV2/aiContribution';
import { deriveNutritionCoverage, nutritionCoverageSummary } from '../core/shiso/nutritionCoverage';
import type { AiNutrientContribution, AiNutrientSupplement } from '../core/nutritionV2/aiContribution';
import { buildAiSelectionRequestOptions } from '../application/aiSelection';
import { canonicalHttpUrl } from '../utils/recipeImageSafety';
import { requestUsdaBrandedFoodLookup } from '../application/nutritionBrandedFoods';
import { requestNutritionWebResearch } from '../application/nutritionWebResearch';
import { requestCulinaryResearch } from '../application/culinaryResearch';
import { requestRecipeDiscovery } from '../application/recipeDiscovery';
import {
  createImportedWorkingState,
  extractOwnerRecipeUrls,
  importRecipeFromUrl,
  markImportedRecipeReviewAcknowledged,
  rebuildImportedStateWithDraft,
  resolveImportedRecipeForSave,
  selectImportedIngredientChoice,
  type ShisoImportedRecipeOrigin,
  type ShisoImportedRecipeState,
} from '../application/recipeImport';
import {
  classifyRecipeDiscoveryIntent,
  createRecipeDiscoveryObjective,
  createRecipeDiscoveryObjectiveFromIntent,
  isRecipeDiscoveryConfirmation,
  type ShisoRecipeDiscoveryObjective,
} from '../core/shiso/recipeDiscoveryIntent';
import { mergeTurnRestrictions } from '../core/shiso/turnRestrictions';
import type { ShisoRecipeDiscoveryProgress } from '../core/shiso/recipeDiscoveryWorkflow';
import {
  classifyAuthorMismatchAcceptance,
  evaluateRequestedAuthorIdentity,
  parseRequestedRecipeAuthor,
  type ShisoAuthorMismatchAcceptance,
  type ShisoAuthorMismatchOffer,
} from '../core/shiso/recipeAuthorIdentity';
import type { ShisoKitchenCapability } from '../application/shisoKitchen';

import { describeImageWorkflowStatus } from '../core/shiso/imageWorkflowStatus';
import { useShisoRecipeContext } from '../application-ui/useShisoRecipeContext';
import { useShisoDraftCapabilities } from '../application-ui/useShisoDraftCapabilities';
import { useShisoDictation, useShisoHeartVoice } from '../application-ui/useShisoVoice';
import { useShiso, type ShisoNutritionAnalysisOutcome, type ShisoNutritionSnapshot, type ShisoNutritionReviewApplyResult } from '../application-ui/shisoEntryPoints';
import type { ShisoBoundProposal, ShisoKitchenTask, ShisoRecipeDraftOutcome, ShisoRecipeDiscoveryCandidate, ShisoRecipeDiscoveryResult, ShisoRecipeImportOutcome, ShisoTaskIntent } from '../core/shiso/protocol';
import type { ShisoKitchenTaskReceipt } from '../application/shisoKitchenTask';
import {
  KITCHEN_AUTHORITY_SCOPE_COPY,
  KITCHEN_AUTHORITY_SCOPE_KEYS,
  autonomousScopesForTask,
  classifyKitchenTurnAuthority,
  turnAuthorizesKitchenTask,
  describeKitchenAuthorityPersistenceFailure,
  describeKitchenAuthorityScopes,
  kitchenScopesCoverTask,
  mergeKitchenAuthorityScopes,
  type ShisoKitchenAuthorityScopeKey,
  type ShisoKitchenAuthorityScopes,
} from '../core/shiso/kitchenAuthority';
import {
  classifyImageFollowUpRequest,
  classifyImageFollowUpScope,
  classifyImageGenerationIntent,
  classifyImageOperationRequest,
  referencesImageFollowUpTarget,
} from '../core/shiso/imageGenerationAuthorization';
import { ImageInventoryEvidenceStore, type ImageInventoryTurn } from '../core/shiso/imageInventoryEvidence';
import { ImageInventorySurveyStore, type ImageInventorySurveyTurn } from '../core/shiso/imageInventorySurvey';
import { attachImageTaskProvider, imageStatusEligibleForOperation, type ShisoImageOperation, type ShisoImageStatus, type ShisoImageTask, type ShisoImageTaskTarget } from '../core/shiso/imageTask';
import { resolveShisoImageTask } from '../application/shisoImageTaskResolution';
import { RecipeImageBatchController } from '../application/recipeImageBatch';
import { RecipeImageSaveConflictError } from '../application/recipeImageSave';
import { RecipeImageLocalizationConflictError } from '../application/recipeImageLocalization';
import { answerCreationConversation, answerCreationQuestion, classifyCreationMessage, isImageRetryRequest, isNutritionOperationRequest } from '../core/shiso/creationIntent';
import {
  CreationTaskMismatchError,
  CreationTaskRequirementError,
  applyDietaryChange,
  applyRequirementChange,
  classifyDraftAgainstTask,
  createTaskIdentity,
  createTaskIdentityFromDish,
  extractReplacementDish,
  extractRequirementChange,
  type CreationTaskIdentity,
} from '../core/shiso/creationTaskIdentity';
import { buildIdentityDisclosure } from '../core/shiso/disclosure';
import {
  classifyCreationSaveConfirmation,
  classifyCreationSaveOffer,
  classifySaveIntent,
  recipeIdentityOf,
} from '../core/shiso/saveAuthorization';
import {
  draftMatchesProposal,
  findLatestConversationalRecipeProposal,
  reconcileProviderDraftWithProposal,
  summarizeConversationalConversionReview,
  type ConversationalRecipeProposal,
} from '../application/shisoConversationalProposal';
import { classifyTurnRestrictions, type ShisoTurnRestrictions } from '../core/shiso/turnRestrictions';
import { requestGeneratedRecipe, parseEditedDraftLines, CreateRecipeClientError } from '../utils/createForMe';
import {
  normalizeMeasurementPreference,
  parseExplicitMeasurementPreference,
  resolveGenerationMeasurementPreference,
  type MeasurementPreference,
} from '../core/measurementPreference';
import { loadMeasurementPreference } from '../application/measurementPreference';
import { normalizeGeneratedRecipeDraft, type GeneratedRecipeDraft, type GeneratedRecipeProvenance } from '../schema/generatedRecipe';
import { GeneratedRecipePathCollisionError, GENERATED_RECIPE_COLLISION_MESSAGE, generatedDraftToObsidianRecipe } from '../application/createForMe';
import { ShisoHistoryRail, type ShisoHistoryRailProps } from './ShisoHistoryRail';
import { ShisoAvatar, type ShisoAvatarState } from './ShisoAvatar';
import { resolveShisoAvatarState, resolveShisoAvatarVariant } from './shisoAnimation';
import { ShisoMarkdown } from './ShisoMarkdown';
import { SignatureRecipeCard } from './SignatureRecipeCard';
import { KitchenCodexMark } from './BrandMark';
import type { ShisoVaultCapability, ShisoVaultRecipeDetail } from '../application/shisoVaultCapabilities';
import {
  RecipeImageRecoveryController,
  fetchGeneratedPreviewBytes,
  mapRecipeImageRecoveryError,
  recipeImagePreviewPath,
  type RecipeImageRecoveryState,
  type RecipeImageRecoverySupport,
} from '../application/recipeImageRecovery';
import {
  WorkingRecipeImageController,
  type WorkingRecipeImageTarget,
} from '../application/shisoWorkingRecipeImage';
import {
  createWorkingRecipeRecord,
  draftEditorFields,
  hashWorkingRecipeDraft,
  reviseWorkingRecipeRecord,
  stagedImageIsCurrent,
  undoWorkingRecipeRefinement,
  withStagedImage,
  withWorkingRecipeSaveFailed,
  withWorkingRecipeSaved,
  withWorkingRecipeSaving,
  workingDraftFingerprint,
  type ReviseWorkingRecipeInput,
  type ShisoConversionReview,
  type ShisoStagedRecipeImageSavePayload,
  type ShisoWorkingRecipeImageState,
  type ShisoWorkingRecipeRecord,
  type ShisoWorkingRecipeSaveRequest,
  type ShisoWorkingRecipeSaveResult,
} from '../application/shisoWorkingRecipe';
import { ShisoWorkingRecipeWorkspace } from './ShisoWorkingRecipeWorkspace';
import { createTemporaryPreviewUrl, releaseTemporaryPreviewUrl } from '../utils/assetProvenance';
import type { ObsidianRecipe } from '../types';

export interface ShisoKitchenAuthorityControl {
  readonly active: boolean;
  readonly scopes: ShisoKitchenAuthorityScopes;
  readonly available: boolean;
  /** Synchronous current authority for an in-flight turn, when supplied. */
  readonly read?: () => { readonly active: boolean; readonly scopes: ShisoKitchenAuthorityScopes };
  readonly onChange: (scopes: ShisoKitchenAuthorityScopes) => Promise<void>;
  readonly onRevoke: () => Promise<void>;
}

export interface ShisoModalProps {
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly network: NetworkAdapter;
  /** Browser dictation adapter supplied by the composition root. */
  readonly dictationAdapter?: ShisoDictationAdapter;
  /** Shared application-owned Vault capability boundary. */
  readonly vaultCapabilities?: ShisoVaultCapability;
  /** ACI-05 application-owned Meal Planner, Shopping List, Cooking Mode and timer owners. */
  readonly kitchen?: ShisoKitchenCapability;
  /**
   * Stable, opaque application-owned Vault scope for device-local draft
   * continuity. Drafts never cross this boundary. Optional for isolated
   * component tests that have no Vault.
   */
  readonly vaultScope?: string;
  /** Binds capability selection to the App's normal recipe/review owner. */
  readonly onVaultRecipeSelected?: (recipeId: string) => void;
  /**
   * The CURRENT display recipe (the UNSAVED working copy when Shiso edits
   * exist). Only bounded fields are read; the raw vault note never reaches the
   * model.
   */
  readonly recipe: {
    readonly title: string;
    readonly filePath?: string;
    readonly id?: string;
    readonly fileName?: string;
    readonly servings?: number | string;
    readonly ingredients?: ReadonlyArray<{
      readonly name: string;
      readonly original?: string;
      readonly quantity?: number;
      readonly amount?: number | null;
      readonly unit?: string;
    }>;
    readonly instructions?: ReadonlyArray<{ readonly text: string }>;
  } | null;
  /**
   * The live application-owned recipe identity used for assistant Save grants.
   * General SHISO may intentionally render with `recipe={null}` while a Vault
   * recipe is selected by the capability layer, so the conversation surface
   * cannot use its display prop as the authorization identity.
   */
  readonly getSaveAuthorizationRecipe?: () => {
    readonly filePath?: unknown;
    readonly id?: unknown;
    readonly fileName?: unknown;
    readonly title?: unknown;
  } | null;
  /** R2: the existing application image-recovery support, or undefined. */
  readonly imageRecovery?: RecipeImageRecoverySupport;
  readonly imageRecoveryUnavailableReason?: string;
  /** R2: the active canonical recipe for image generation (never an invented draft). */
  readonly getImageRecipe?: () => ObsidianRecipe | null;
  /** R2: resolve an authoritative Vault image-inventory target by id. */
  readonly getImageRecipeById?: (recipeId: string) => ObsidianRecipe | null;
  /** R2: immediate refresh after the existing canonical image save. */
  readonly onRecipeImageSaved?: (recipeId: string, imagePath: string) => void;
  /** F2-A: application-owned image-mutation revision (any surface). */
  readonly imageMutationRevision?: number;
  /** F2-A: synchronous reader for the same revision. */
  readonly getImageMutationRevision?: () => number;
  /** Persistent, user-controlled nutrition-only authority for the active Vault. */
  readonly nutritionAuthority?: {
    readonly enabled: boolean;
    readonly vaultScope: string;
  };
  /** Persistent, revocable kitchen autonomy for the active Vault. */
  readonly kitchenAuthority?: ShisoKitchenAuthorityControl;
  readonly nutritionSession: AdvancedNutritionSession | null;
  readonly nutritionBundleStatus?: 'idle' | 'loading' | 'ready' | 'failed' | 'unsupported';
  /**
   * H-1F. Loads the authenticated USDA bundle through the application's OWN
   * controller. The catalogue is never loaded at startup, so without this a
   * recipe-page nutrition request could only fail.
   */
  readonly loadNutritionBundle?: (() => Promise<AdvancedNutritionSession | null>) | undefined;
  /**
   * Runs the existing Phase 4 analyzer/calculator through the application shell
   * when SHISO is opened from a context that does not mount the nutrition card.
   * This is a read-only owner handoff; it never replaces the card's reducer.
   */
  readonly runIndependentNutritionAnalysis?: (
    recipe: NonNullable<ShisoToolContext['recipe']>,
    session: AdvancedNutritionSession,
    signal?: AbortSignal,
    seed?: {
      readonly recipe: import('../types').ObsidianRecipe;
      readonly state: Phase4State;
    },
  ) => Promise<import('../core/shiso/protocol').ShisoAnalysisOutcome>;
  /** F3. General-chat review owner, backed by the same Phase 4 state as the card. */
  readonly getIndependentNutritionSnapshot?: () => ShisoNutritionSnapshot | null;
  /**
   * NUT-INTEL-01-LA1-F1. Live canonical COMMITTED recipe owner for SHISO saved
   * nutrition reads. It must read the current committed state at call time so a
   * save completed earlier in the same conversation turn is visible, and it must
   * never return the applied working draft.
   */
  readonly getSavedNutritionRecipe?: (() => unknown | null) | undefined;
  /** Canonical identity of the committed recipe owner above, when available. */
  readonly getSavedNutritionRecipeIdentity?: (() => string | null) | undefined;
  /** Live truth: the unsaved working copy currently carries applied nutrition. */
  readonly isNutritionWorkingCopyApplied?: (() => boolean) | undefined;
  readonly acceptIndependentNutrition?: (
    contributions: readonly AiNutrientContribution[],
    supplements?: readonly AiNutrientSupplement[],
  ) => boolean;
  readonly applyIndependentNutritionReview?: () => Promise<{
    readonly ok: boolean;
    readonly applied: boolean;
    readonly message: string;
  }>;
  /**
   * NUT-INTEL-01-F1. Trusted nutrition-specific ingredient correction, owned by
   * the App. It captures the exact old line, creates the immutable pre-Apply
   * snapshot, updates only the working copy and recalculates the review.
   */
  readonly correctIndependentNutritionIngredient?: (input: {
    readonly line_ref: string;
    readonly corrected_text: string;
    readonly authorization_id?: string;
  }) => Promise<import('../core/shiso/protocol').ShisoNutritionIngredientCorrectionOutcome>;
  readonly issueCorrectionAuthorization?: (
    intent: import('../core/shiso/protocol').ShisoNutritionCorrectionIntent,
  ) => string | null;
  /** F2-F: a pending correction must use its own recalculated review owner. */
  readonly hasPendingNutritionCorrection?: () => boolean;
  readonly applyIndependentNutritionSourceSelection?: (input: {
    readonly lineRef: string;
    readonly fdcId: number;
    readonly portionIndex?: number;
    readonly selectionOrigin?: 'shiso_user_directed' | 'shiso_delegated';
  }) => import('../core/shiso/protocol').ShisoNutritionSourceSelectionOutcome;
  readonly applyIndependentNutritionCookingAdjustment?: (input: {
    readonly lineRef: string;
    readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
    readonly retentionPercent?: number;
    readonly rationale: string;
    readonly limitations?: string;
    readonly expectedEvidenceBinding?: import('../core/shiso/cookingEvidenceBinding').ShisoCookingEvidenceBinding;
  }) => import('../core/shiso/protocol').ShisoCookingAdjustmentOutcome;
  readonly requestIndependentNutritionCookingProposals?: (input: {
    readonly signal?: AbortSignal;
    readonly targetLineRefs?: readonly string[];
  }) => Promise<import('../core/shiso/protocol').ShisoCookingRetentionProposalOutcome>;
  readonly applyIndependentNutritionCookingBatch?: (input: {
    readonly proposals: readonly import('../core/shiso/protocol').ShisoCookingBatchProposal[];
    readonly expectedTargetRefs: readonly string[];
    readonly expectedEvidenceBinding?: import('../core/shiso/cookingEvidenceBinding').ShisoCookingEvidenceBinding;
  }) => Promise<import('../core/shiso/protocol').ShisoCookingBatchOutcome>;
  readonly nutritionRows: readonly LiveRowState[];
  readonly nutritionAiContributions?: readonly AiNutrientContribution[];
  /** The AUTHORITATIVE review rows. Proposals are disclosed from these, never from prose. */
  readonly nutritionReviewRows: readonly Phase4Row[];
  readonly nutritionSummary: string | null;
  readonly nutritionUnsaved: boolean;
  /** Local, device-scoped conversation persistence. Optional for isolated tests. */
  readonly settings?: SettingsAdapter;
  /** UI-04-F1: persisted Measurement Preferences setting for newly generated recipes. */
  readonly measurementPreference?: MeasurementPreference;
  /** Save adapter for a newly generated draft; the application owns persistence. */
  readonly onSaveCreatedDraft?: (
    draft: GeneratedRecipeDraft,
    provenance: GeneratedRecipeProvenance,
    preparedRecipe?: ObsidianRecipe,
  ) => Promise<ObsidianRecipe | void>;
  /**
   * UI-04: canonical save of the authoritative working recipe, committing its
   * staged pre-save image in the same transaction when one is present.
   */
  readonly onSaveWorkingRecipe?: (
    input: ShisoWorkingRecipeSaveRequest,
  ) => Promise<ShisoWorkingRecipeSaveResult>;
  /**
   * C1.7 S2: presentation only. Both presentations render THIS SAME component —
   * one engine, one conversation state, one save-authority lifecycle.
   */
  readonly presentation?: 'modal' | 'fullpage';
  /** Shown in compact mode; moves the same engine into the full-page workspace. */
  readonly onExpandToWorkspace?: () => void;
  /** Shown in full-page mode; returns the same engine to the compact overlay. */
  readonly onReturnToCompact?: () => void;
  /** Full-page navigation back to the owning Recipe Vault surface. */
  readonly onBackToVault?: () => void;
  /**
   * C1.7 S3: resume a different stored conversation in this same engine. The
   * application shell is the authority for this pointer and validates that it
   * belongs to the current surface context before passing it.
   */
  readonly activeConversationKeyOverride?: string | null;
  /** H-3A: selecting an already-active history item must rehydrate it again. */
  readonly conversationReloadToken?: number;
  /** C1.7 S3: refresh metadata after a local conversation write. */
  readonly onConversationsChanged?: () => void;
  /** C1.7 S3: history rail state and actions; full-page presentation only. */
  readonly conversationHistory?: ShisoHistoryRailProps;
}

function selectedVaultRecipeContext(capability: ShisoVaultCapability | undefined) {
  const recipe: ShisoVaultRecipeDetail | null = capability?.getSelectedRecipe() ?? null;
  if (recipe === null) return null;
  return {
    identity: recipe.id,
    title: recipe.title,
    servings: recipe.servings,
    ingredients: recipe.ingredients.map((ingredient) => ({
      text: ingredient.text,
      name: ingredient.name,
      ...(ingredient.amount !== undefined ? { amount: ingredient.amount } : {}),
      ...(ingredient.unit !== undefined ? { unit: ingredient.unit } : {}),
      ...(ingredient.preparation !== undefined ? { preparation: ingredient.preparation } : {}),
      line_ref: ingredient.line_ref ?? null,
    })),
    instructions: recipe.instructions.map((step) => ({ text: step.text })),
  };
}

interface TranscriptEntry {
  readonly key: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly tools: readonly string[];
}

/**
 * One in-memory image workflow per conversation. The controller is retained
 * (not recreated) across transcript switches so a valid quote/preview can be
 * resumed without invalidating its server-side token. Controllers are closed
 * on Vault-support changes and unmount.
 */
type ImageSessionController = RecipeImageRecoveryController | RecipeImageBatchController;

interface ImageWorkflowSession {
  readonly key: string;
  readonly recipe: ObsidianRecipe;
  readonly kind: 'single' | 'batch';
  controller: ImageSessionController;
  state: RecipeImageRecoveryState;
  /** Exact application-resolved task bound to this workflow, when started by SHISO. */
  task?: ShisoImageTask | null;
}

interface PendingImageLocalizationTarget {
  readonly recipeId: string;
  readonly title: string;
  readonly imageRef: string;
}

interface PendingImageLocalizationApproval {
  readonly id: string;
  readonly turnId: string;
  readonly targets: readonly PendingImageLocalizationTarget[];
  readonly resolve: (approved: boolean) => void;
}

const CREATED_SAVE_SEPARATE_NOTICE = 'Your earlier recipe was saved to My Recipe Vault. Your newer edits are still unsaved. Saving this draft will create a separate recipe. To update the original, open it from your Recipe Vault and use Edit.';

/** The prepared nutrition-bearing recipe is usable only for the exact visible draft. */
function preparedDraftMatchesVisibleDraft(
  prepared: ObsidianRecipe,
  draft: GeneratedRecipeDraft,
  provenance: GeneratedRecipeProvenance,
): boolean {
  try {
    const fresh = generatedDraftToObsidianRecipe({ draft, provenance });
    return fresh.title === prepared.title
      && fresh.servings === prepared.servings
      && JSON.stringify(fresh.ingredients.map((entry) => entry.original)) === JSON.stringify(prepared.ingredients.map((entry) => entry.original))
      && JSON.stringify(fresh.instructions.map((entry) => entry.text)) === JSON.stringify(prepared.instructions.map((entry) => entry.text));
  } catch {
    return false;
  }
}

interface CreatedSaveOutcome {
  readonly saved: boolean;
  readonly recipe: ObsidianRecipe | null;
  readonly report: string | null;
  /** A newer task/draft or conversation superseded this completion's UI work. */
  readonly superseded?: boolean;
  /** The captured snapshot saved, but newer form edits remain unsaved. */
  readonly newerEditsPreserved?: boolean;
  /** Bounded failure reason for honest tool/reporting output. */
  readonly errorMessage?: string;
  /** Bounded failure code when a specific review/choice gate blocked saving. */
  readonly errorCode?: 'import_review_required' | 'choice_required' | string;
}

class ImportedRecipeSaveBlockedError extends Error {
  readonly reasonCode: 'import_review_required' | 'choice_required' | 'recipe_author_mismatch' | 'recipe_author_unverified';
  constructor(reasonCode: 'import_review_required' | 'choice_required' | 'recipe_author_mismatch' | 'recipe_author_unverified', message: string) {
    super(message);
    this.name = 'ImportedRecipeSaveBlockedError';
    this.reasonCode = reasonCode;
  }
}

interface CreatedSaveSnapshot {
  readonly draft: GeneratedRecipeDraft;
  readonly provenance: GeneratedRecipeProvenance;
  readonly task: CreationTaskIdentity | null;
  readonly imageRequested: boolean;
  readonly saveWithoutImage?: boolean;
}

/** Stable content binding for an application-owned save confirmation/grant. */
function creationDraftFingerprint(draft: GeneratedRecipeDraft): string {
  return JSON.stringify({
    title: draft.title,
    description: draft.description ?? null,
    servings: draft.servings ?? null,
    prepTime: draft.prepTime ?? null,
    cookTime: draft.cookTime ?? null,
    totalTime: draft.totalTime ?? null,
    ingredients: draft.ingredients.map((ingredient) => [
      ingredient.amount ?? null,
      ingredient.unit ?? null,
      ingredient.name,
      ingredient.preparation ?? null,
      ingredient.optional === true,
    ]),
    steps: draft.steps.map((step) => [step.text, step.timerMinutes ?? null]),
    tags: draft.tags ?? [],
    cuisine: draft.cuisine ?? null,
    course: draft.course ?? null,
    difficulty: draft.difficulty ?? null,
    notes: draft.notes ?? null,
  });
}

/**
 * SCR-01-F1: application-owned, save-specific offer bound to one conversation
 * generation, Vault lifecycle and draft revision. Never restored from disk and
 * consumed by the next user message.
 */
interface PendingCreationSaveOffer {
  readonly offerId: number;
  readonly conversationKey: string;
  readonly conversationGeneration: number;
  readonly vaultScope: string;
  readonly vaultLifecycle: string;
  readonly draftRevision: number;
  readonly draftFingerprint: string;
  readonly assistantEntryKey: string;
}

/**
 * SCR-01-F1: one-turn single-use creation save authorization. It is bound to
 * the exact approved conversational proposal (when no draft exists yet) or the
 * exact current draft revision/content (when a draft already exists), and to
 * the current conversation and Vault. The first claim consumes it.
 */
interface CreationSaveGrant {
  readonly grantId: number;
  readonly conversationKey: string;
  readonly conversationGeneration: number;
  readonly vaultScope: string;
  readonly vaultLifecycle: string;
  readonly turnSeq: number;
  readonly proposal: ConversationalRecipeProposal | null;
  readonly proposalFingerprint: string | null;
  readonly draftRevision: number | null;
  readonly draftFingerprint: string | null;
  /** True only for an explicit import-to-Vault authorization not yet bound to the imported draft. */
  readonly pendingImport?: boolean;
  consumed: boolean;
}

interface DiscoveryCandidateRegistryEntry {
  readonly candidate: ShisoRecipeDiscoveryCandidate;
  readonly conversationKey: string;
  readonly vaultScope: string;
  readonly vaultLifecycle: string;
  readonly query: string;
  readonly discoveryRoute: { readonly provider: string; readonly model: string };
  /** Owner-derived author constraint preserved from the originating request. */
  readonly requestedAuthor: string | null;
  /** Last verified mismatch for this candidate, if any (bounded recovery). */
  authorMismatch?: ShisoAuthorMismatchOffer;
}

interface PendingAuthorMismatch extends ShisoAuthorMismatchOffer {
  readonly conversationKey: string;
  readonly generation: number;
  readonly vaultScope: string;
  readonly lifecycle: string;
}

interface PendingRecipeDiscoveryObjective {
  readonly objective: ShisoRecipeDiscoveryObjective;
  readonly conversationKey: string;
  readonly generation: number;
  readonly vaultScope: string;
  readonly lifecycle: string;
  /** Application-owned workflow progress retained across recoverable failures. */
  readonly progress?: ShisoRecipeDiscoveryProgress;
}

const SERVING_WORDS: Readonly<Record<string, number>> = Object.freeze({
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20,
});

/** Extract only plainly stated serving counts; ambiguous quantities stay in the prompt. */
export function explicitServingCount(message: string): number | undefined {
  const source = message.toLowerCase();
  const match = /\b(?:for|serves?|servings?)\s+(?:about\s+)?(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b|\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:people|persons|servings|portions)\b/.exec(source);
  const raw = match?.[1] ?? match?.[2];
  if (!raw) return undefined;
  const count = /^\d+$/.test(raw) ? Number(raw) : SERVING_WORDS[raw];
  return Number.isInteger(count) && count >= 1 && count <= 100 ? count : undefined;
}

function latestUserMessageText(
  entries: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[],
): string {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entry.role === 'user' && entry.text.trim().length > 0) return entry.text.trim();
  }
  return '';
}

function sameTaskRequestedDish(left: CreationTaskIdentity, right: CreationTaskIdentity): boolean {
  return left.requestedDish.trim().toLowerCase() === right.requestedDish.trim().toLowerCase();
}

/** A compact, inspectable grant surface. It never grants anything by itself. */
function ShisoKitchenAutonomyPanel({
  authority,
  compact = false,
}: {
  readonly authority: ShisoKitchenAuthorityControl;
  readonly compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const enabledCount = KITCHEN_AUTHORITY_SCOPE_KEYS.filter((key) => authority.scopes[key]).length;
  const anyScope = enabledCount > 0;

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const apply = async (next: ShisoKitchenAuthorityScopes) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await authority.onChange(next);
    } catch {
      setError(describeKitchenAuthorityPersistenceFailure(authority.scopes, next));
    } finally {
      setSaving(false);
    }
  };

  const toggle = (key: ShisoKitchenAuthorityScopeKey) => {
    void apply({ ...authority.scopes, [key]: !authority.scopes[key] });
  };

  const revoke = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await authority.onRevoke();
    } catch {
      setError('Kitchen autonomy is now off for this application session, but the revocation could not be saved. Previously persisted permissions may return after restarting if the storage failure remains unresolved.');
    } finally {
      setSaving(false);
    }
  };


  return (
    <div className="kc-shiso-autonomy" ref={rootRef}>
      <button
        type="button"
        data-testid="shiso-kitchen-autonomy-toggle"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={authority.active ? `Kitchen autonomy on, ${enabledCount} scope${enabledCount === 1 ? '' : 's'}` : 'Kitchen autonomy'}
        title="Kitchen autonomy"
        onClick={() => setOpen((value) => !value)}
        className={`kc-shiso-autonomy-trigger${authority.active ? ' is-active' : ''}${compact ? ' is-compact' : ''}`}
      >
        <ShieldCheck className="w-4 h-4" aria-hidden="true" />
        <span className="kc-shiso-autonomy-trigger-label">
          {authority.active ? 'Autonomy on' : 'Autonomy'}
        </span>
        {authority.active && <span className="kc-shiso-autonomy-dot" aria-hidden="true" />}
      </button>
      {open && (
        <section
          role="dialog"
          aria-label="Kitchen autonomy"
          data-testid="shiso-kitchen-autonomy-panel"
          className={`kc-shiso-autonomy-panel${compact ? ' is-compact' : ''}`}
        >
          <header className="kc-shiso-autonomy-head">
            <div>
              <p className="kc-shiso-autonomy-kicker">Delegated kitchen actions</p>
              <h3 className="kc-shiso-autonomy-title">Kitchen autonomy</h3>
            </div>
            <span className={`kc-shiso-autonomy-status${authority.active ? ' is-on' : ''}`}>
              {authority.active ? 'ON' : 'OFF'}
            </span>
          </header>
          <p className="kc-shiso-autonomy-copy">
            SHISO may perform only the delegated classes in this Vault without asking each time,
            except meal-plan changes, which currently always require your approval.
            Everything else, including meal removals, still requires your approval.
          </p>
          {!authority.available && (
            <p className="kc-shiso-autonomy-note" data-testid="shiso-kitchen-autonomy-unavailable">
              Connect a writable Recipe Vault to delegate kitchen actions.
            </p>
          )}
          <div className="kc-shiso-autonomy-scopes">
            {KITCHEN_AUTHORITY_SCOPE_KEYS.map((key) => {
              const copy = KITCHEN_AUTHORITY_SCOPE_COPY[key];
              return (
                <button
                  key={key}
                  type="button"
                  role="switch"
                  aria-checked={authority.scopes[key]}
                  data-testid={`shiso-kitchen-autonomy-${key}`}
                  disabled={!authority.available || saving}
                  onClick={() => toggle(key)}
                  className={`kc-shiso-autonomy-scope${authority.scopes[key] ? ' is-on' : ''}`}
                >
                  <span className="kc-shiso-autonomy-check" aria-hidden="true">
                    {authority.scopes[key] ? <Check className="w-3 h-3" /> : null}
                  </span>
                  <span className="min-w-0">
                    <span className="kc-shiso-autonomy-scope-label">{copy.label}</span>
                    <span className="kc-shiso-autonomy-scope-copy">{copy.description}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {error !== null && <p role="alert" className="kc-shiso-autonomy-error">{error}</p>}
          <footer className="kc-shiso-autonomy-foot">
            <p className="kc-shiso-autonomy-footnote">
              {anyScope
                ? `Granted: ${describeKitchenAuthorityScopes(authority.scopes)}.`
                : 'No kitchen actions are delegated.'}
            </p>
            <button
              type="button"
              data-testid="shiso-kitchen-autonomy-revoke"
              disabled={!anyScope || saving}
              onClick={() => void revoke()}
              className="kc-shiso-autonomy-revoke"
            >
              Revoke all
            </button>
          </footer>
          {saving && <p role="status" className="kc-shiso-autonomy-note">Saving this Vault-bound setting…</p>}
        </section>
      )}
    </div>
  );
}

/** Human-readable secondary path only when it distinguishes the recipe. */
export function recipeDisplayPath(recipeId: string, title: string): string | null {
  const normalized = recipeId.trim().replace(/^Recipes\//i, '');
  if (normalized.length === 0) return null;
  const leaf = (normalized.split('/').pop() ?? normalized).replace(/\.md$/i, '');
  if (!normalized.includes('/') && leaf.toLowerCase() === title.trim().toLowerCase()) return null;
  return normalized;
}

function approvalSlot(day: string, meal: string): string {
  const mealLabel = meal.length > 0 ? `${meal.charAt(0).toUpperCase()}${meal.slice(1)}` : meal;
  return `${day} · ${mealLabel}`;
}

export function approvalTitle(task: ShisoKitchenTask): string {
  const hasRemoval = task.plan_edits.some((edit) => edit.remove === true);
  if (hasRemoval) return 'This removes a planned meal.';
  const hasPlan = task.plan_edits.length > 0;
  const hasShopping = task.shopping !== undefined;
  const hasCooking = task.cooking !== undefined;
  const hasTimers = task.timers.length > 0;
  if (hasCooking && !hasPlan && !hasShopping && !hasTimers) return 'Ready to cook?';
  if (hasTimers && !hasPlan && !hasShopping && !hasCooking) return 'Review the timer changes.';
  if (hasShopping && !hasPlan && !hasCooking && !hasTimers) return 'Review the shopping changes.';
  if (hasPlan && !hasShopping && !hasCooking && !hasTimers) return 'Review the meal plan.';
  return 'Ready to make these changes?';
}

/**
 * One meaningful approval for a cohesive, exact kitchen task. It replaces the
 * generic browser confirm and never renders model prose: every line comes from
 * the application-normalized task.
 */
function ShisoKitchenApprovalCard({
  approvalId,
  task,
  requiredScopes,
  authority,
  onDecision,
}: {
  readonly approvalId: string;
  readonly task: ShisoKitchenTask;
  readonly requiredScopes: ShisoKitchenAuthorityScopes | null;
  readonly authority: ShisoKitchenAuthorityControl;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
}) {
  const [remember, setRemember] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canRemember = requiredScopes !== null && authority.available;
  const scopeLabel = requiredScopes === null ? '' : describeKitchenAuthorityScopes(requiredScopes);
  const shoppingExtras = task.shopping?.extra_items ?? [];
  const alreadyHave = task.shopping?.already_have ?? [];

  const approve = async () => {
    if (saving) return;
    if (remember && requiredScopes !== null) {
      setSaving(true);
      setError(null);
      try {
        await authority.onChange(mergeKitchenAuthorityScopes(authority.scopes, requiredScopes));
      } catch {
        setError('The standing permission could not be saved, so it is not active. Nothing was executed. You can approve this one task instead.');
        setSaving(false);
        return;
      }
      setSaving(false);
    }
    onDecision(approvalId, true);
  };

  return (
    <section
      data-testid="shiso-kitchen-approval"
      aria-label="Approve kitchen task"
      className="kc-shiso-task-approval"
    >
      <header className="kc-shiso-task-approval-head">
        <span className="kc-shiso-task-approval-mark" aria-hidden="true"><ShieldCheck className="w-4 h-4" /></span>
        <div className="min-w-0">
          <p className="kc-shiso-task-approval-kicker">SHISO · Kitchen task</p>
          <h3 className="kc-shiso-task-approval-title">{approvalTitle(task)}</h3>
        </div>
      </header>

      <div data-testid="shiso-kitchen-approval-summary" className="kc-shiso-task-approval-body">
        {task.plan_edits.length > 0 && (
          <section className="kc-shiso-approval-section" aria-label="Meal plan changes">
            <div className="kc-shiso-approval-section-head">
              <h4>Meal plan</h4>
              <span>{task.plan_edits.length} {task.plan_edits.length === 1 ? 'change' : 'changes'}</span>
            </div>
            <ul>
              {task.plan_edits.map((edit, index) => {
                const path = edit.remove ? null : recipeDisplayPath(edit.recipe_id ?? '', edit.recipe_title ?? '');
                return (
                  <li key={`plan-${index}`} className={edit.remove ? 'is-removal' : ''}>
                    <div className="kc-shiso-approval-main">
                      <span className="kc-shiso-approval-name">
                        {edit.remove ? 'Remove planned meal' : edit.recipe_title}
                      </span>
                      {path !== null && <span className="kc-shiso-approval-path">{path}</span>}
                    </div>
                    <span className="kc-shiso-approval-meta">
                      {approvalSlot(edit.day, edit.meal)}
                      {!edit.remove && edit.servings !== undefined ? ` · ${edit.servings} servings` : ''}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {task.shopping !== undefined && (
          <section className="kc-shiso-approval-section" aria-label="Shopping list changes">
            <div className="kc-shiso-approval-section-head">
              <h4>Shopping list</h4>
              <span>{shoppingExtras.length > 0 ? 'refresh + extras' : 'refresh'}</span>
            </div>
            <p className="kc-shiso-approval-line">Rebuild from this meal plan and keep unrelated items.</p>
            {shoppingExtras.length > 0 && (
              <ul className="kc-shiso-approval-extras">
                {shoppingExtras.map((item, index) => (
                  <li key={`extra-${index}`}>
                    <span>{item.text}</span>
                    {item.category !== undefined && <span className="kc-shiso-approval-meta">{item.category}</span>}
                  </li>
                ))}
              </ul>
            )}
            {alreadyHave.length > 0 && (
              <p className="kc-shiso-approval-muted">Already have: {alreadyHave.join(', ')}</p>
            )}
          </section>
        )}

        {task.cooking !== undefined && (
          <section className="kc-shiso-approval-section" aria-label="Cooking Mode">
            <div className="kc-shiso-approval-section-head">
              <h4>Cooking Mode</h4>
              <span>open</span>
            </div>
            <div className="kc-shiso-approval-row">
              <div className="kc-shiso-approval-main">
                <span className="kc-shiso-approval-name">{task.cooking.recipe_title}</span>
                {(() => {
                  const path = recipeDisplayPath(task.cooking.recipe_id, task.cooking.recipe_title);
                  return path === null ? null : <span className="kc-shiso-approval-path">{path}</span>;
                })()}
              </div>
              <span className="kc-shiso-approval-meta">{task.cooking.servings} servings</span>
            </div>
          </section>
        )}

        {task.timers.length > 0 && (
          <section className="kc-shiso-approval-section" aria-label="Timer changes">
            <div className="kc-shiso-approval-section-head">
              <h4>Timers</h4>
              <span>{task.timers.length} {task.timers.length === 1 ? 'change' : 'changes'}</span>
            </div>
            <ul>
              {task.timers.map((timer, index) => {
                const label = timer.action === 'start' ? timer.label : timer.timer_label;
                const recipe = timer.action === 'start' ? timer.recipe_title : timer.timer_recipe_title;
                const action = timer.action === 'start'
                  ? `Start ${timer.minutes}-minute timer`
                  : timer.action === 'pause'
                    ? 'Pause timer'
                    : timer.action === 'resume'
                      ? 'Resume timer'
                      : 'Cancel timer';
                return (
                  <li key={`timer-${index}`}>
                    <div className="kc-shiso-approval-main">
                      <span className="kc-shiso-approval-name">{action}</span>
                      {label !== undefined && <span className="kc-shiso-approval-meta">{label}</span>}
                      {recipe !== undefined && <span className="kc-shiso-approval-muted">for {recipe}</span>}
                    </div>
                    {timer.action === 'start'
                      ? <span className="kc-shiso-approval-meta">{timer.minutes} minutes</span>
                      : timer.timer_id !== undefined && <span className="kc-shiso-approval-id">Timer ID {timer.timer_id}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      <p className="kc-shiso-task-approval-note">
        SHISO will use your existing Meal Planner, Shopping List, Cooking Mode and timers.
        Only the changes listed here will run.
      </p>
      {requiredScopes === null ? (
        <p className="kc-shiso-task-approval-limit">
          Removing a planned meal always needs your explicit approval.
        </p>
      ) : canRemember ? (
        <label className="kc-shiso-task-approval-remember">
          <input
            type="checkbox"
            checked={remember}
            disabled={saving}
            onChange={(event) => setRemember(event.target.checked)}
          />
          <span>
            Allow <strong>{scopeLabel}</strong> in this Vault from now on. You can revoke this in Kitchen autonomy.
            {requiredScopes.plan && ' Meal-plan changes currently still require your approval.'}
          </span>
        </label>
      ) : (
        <p className="kc-shiso-task-approval-limit">
          Connect a writable Vault if you want to delegate these kitchen actions later.
        </p>
      )}
      {error !== null && <p role="alert" className="kc-shiso-task-approval-error">{error}</p>}
      <div className="kc-shiso-task-approval-actions">
        <button
          type="button"
          data-testid="shiso-kitchen-approval-approve"
          disabled={saving}
          onClick={() => void approve()}
          className="kc-shiso-task-approval-approve"
        >
          {saving ? 'Saving permission…' : remember ? 'Make changes and remember' : 'Make these changes'}
        </button>
        <button
          type="button"
          data-testid="shiso-kitchen-approval-cancel"
          disabled={saving}
          onClick={() => onDecision(approvalId, false)}
          className="kc-shiso-task-approval-cancel"
        >
          Not now
        </button>
      </div>
    </section>
  );
}

export function kitchenReceiptTitle(receipt: ShisoKitchenTaskReceipt): string {
  if (!receipt.ok || receipt.receipts.some((entry) => entry.partial === true)) {
    return 'Your kitchen task is partially complete.';
  }
  const persistenceUncertain = receipt.receipts.some((entry) =>
    (entry.operation === 'meal_plan' || entry.operation === 'shopping') && entry.persisted !== true
  );
  if (persistenceUncertain) return 'Your kitchen task ran. Check the save status below.';
  const operations = new Set(receipt.receipts.map((entry) => entry.operation));
  if (operations.size === 1) {
    if (operations.has('meal_plan')) return 'Your meal plan is ready.';
    if (operations.has('shopping')) return 'Shopping list updated.';
    if (operations.has('cooking')) return 'Cooking Mode is ready.';
    if (operations.has('timer')) {
      return receipt.receipts.filter((entry) => entry.operation === 'timer').length > 1
        ? 'Your timers are set.'
        : 'Your timer is set.';
    }
  }
  if (operations.size === 2 && operations.has('meal_plan') && operations.has('shopping')) {
    return 'Your plan and shopping list are ready.';
  }
  return 'Your kitchen task is complete.';
}

/** A real receipt card. It never substitutes for the assistant's account. */
function ShisoKitchenReceiptCard({ receipt }: { readonly receipt: ShisoKitchenTaskReceipt }) {
  return (
    <section
      data-testid="shiso-kitchen-receipt"
      aria-label="Kitchen execution receipt"
      className="kc-shiso-kitchen-receipt"
    >
      <header className="kc-shiso-kitchen-receipt-head">
        <span className="kc-shiso-kitchen-receipt-mark" aria-hidden="true"><Check className="w-3.5 h-3.5" /></span>
        <div className="min-w-0">
          <p className="kc-shiso-kitchen-receipt-kicker">SHISO · Kitchen receipt</p>
          <h3 className="kc-shiso-kitchen-receipt-title">{kitchenReceiptTitle(receipt)}</h3>
        </div>
        <span className="kc-shiso-kitchen-receipt-source">
          {receipt.authorization === 'standing_kitchen_authority' ? 'Under your Vault grant' : 'You approved this'}
        </span>
      </header>
      <ul className="kc-shiso-kitchen-receipt-list">
        {receipt.receipts.map((entry, index) => (
          <li key={`${entry.tool}-${index}`}>
            <span className="kc-shiso-kitchen-receipt-tool">{KITCHEN_OPERATION_LABELS[entry.operation] ?? 'Kitchen'}</span>
            <span>{entry.summary}</span>
          </li>
        ))}
      </ul>
      {!receipt.ok && (
        <p role="alert" className="kc-shiso-kitchen-receipt-partial">{receipt.summary}</p>
      )}
      <p className="kc-shiso-kitchen-receipt-note">
        These results come from the kitchen features that performed them.
      </p>
    </section>
  );
}

/** A receipt restored from saved conversation evidence, not a new claim. */
function ShisoRestoredKitchenReceipt({ summary }: { readonly summary: string }) {
  return (
    <section
      data-testid="shiso-kitchen-receipt-restored"
      aria-label="Saved kitchen execution receipt"
      className="kc-shiso-kitchen-receipt is-restored"
    >
      <header className="kc-shiso-kitchen-receipt-head">
        <span className="kc-shiso-kitchen-receipt-mark" aria-hidden="true"><Check className="w-3.5 h-3.5" /></span>
        <div className="min-w-0">
          <p className="kc-shiso-kitchen-receipt-kicker">Saved kitchen evidence</p>
          <h3 className="kc-shiso-kitchen-receipt-title">Last kitchen receipt</h3>
        </div>
      </header>
      <pre className="kc-shiso-kitchen-receipt-restored-summary">{summary}</pre>
      <p className="kc-shiso-kitchen-receipt-note">
        Restored from this conversation's saved receipt. It is not a new action.
      </p>
    </section>
  );
}

function ShisoImageLocalizationApprovalCard({
  approvalId,
  targets,
  onDecision,
}: {
  readonly approvalId: string;
  readonly targets: readonly PendingImageLocalizationTarget[];
  readonly onDecision: (approvalId: string, approved: boolean) => void;
}) {
  return (
    <section
      data-testid="shiso-image-localization-approval"
      aria-label="Approve image localization"
      className="kc-shiso-task-approval"
    >
      <header className="kc-shiso-task-approval-head">
        <span className="kc-shiso-task-approval-mark" aria-hidden="true"><ShieldCheck className="w-4 h-4" /></span>
        <div className="min-w-0">
          <p className="kc-shiso-task-approval-kicker">SHISO · Image localization</p>
          <h3 className="kc-shiso-task-approval-title">
            Download and save {targets.length} external {targets.length === 1 ? 'image' : 'images'}?
          </h3>
        </div>
      </header>
      <div data-testid="shiso-image-localization-summary" className="kc-shiso-task-approval-body">
        <section className="kc-shiso-approval-section" aria-label="Resolved image targets">
          <div className="kc-shiso-approval-section-head">
            <h4>Resolved recipes</h4>
            <span>{targets.length} {targets.length === 1 ? 'recipe' : 'recipes'}</span>
          </div>
          <ul>
            {targets.map((target) => (
              <li key={target.recipeId}>
                <div className="kc-shiso-approval-main">
                  <span className="kc-shiso-approval-name">{target.title}</span>
                  <span className="kc-shiso-approval-path" style={{ wordBreak: 'break-all' }}>{target.imageRef}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <p className="kc-shiso-task-approval-note">
        Nothing has been downloaded yet. Approving contacts only these exact external hosts through the existing
        SSRF-protected proxy. No credentials or cookies are forwarded, and no generated replacement is ever used.
      </p>
      <div className="kc-shiso-task-approval-actions">
        <button
          type="button"
          data-testid="shiso-image-localization-approve"
          onClick={() => onDecision(approvalId, true)}
          className="kc-shiso-task-approval-approve"
        >
          Download and save images
        </button>
        <button
          type="button"
          data-testid="shiso-image-localization-cancel"
          onClick={() => onDecision(approvalId, false)}
          className="kc-shiso-task-approval-cancel"
        >
          Not now
        </button>
      </div>
    </section>
  );
}

function ShisoBatchPreviewImage({
  network,
  token,
  title,
}: {
  readonly network: NetworkAdapter;
  readonly token: string;
  readonly title: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      const bytes = await fetchGeneratedPreviewBytes(network, token);
      if (cancelled || !bytes) return;
      objectUrl = createTemporaryPreviewUrl(
        new Blob([bytes.bytes.slice()], { type: bytes.contentType }),
        'shiso-image-preview',
      );
      if (cancelled) {
        releaseTemporaryPreviewUrl(objectUrl);
        return;
      }
      setUrl(objectUrl);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      if (objectUrl) releaseTemporaryPreviewUrl(objectUrl);
    };
  }, [network, token]);
  if (url === null) {
    return <p className="text-[11px] text-gray-500">Loading the authenticated preview…</p>;
  }
  return (
    <img
      data-testid="shiso-image-batch-preview"
      src={url}
      alt={`Generated image preview for ${title}`}
      className="mt-1 block h-auto w-auto max-w-full max-h-32 rounded-lg border border-white/10 bg-black/20 object-contain"
    />
  );
}

interface PendingKitchenApproval {
  readonly id: string;
  readonly turnId: string;
  readonly task: ShisoKitchenTask;
  readonly requiredScopes: ShisoKitchenAuthorityScopes | null;
  readonly resolve: (approved: boolean) => void;
}

export function ShisoModal({
  isOpen,
  onClose,
  network,
  dictationAdapter,
  vaultCapabilities,
  kitchen,
  vaultScope,
  onVaultRecipeSelected,
  recipe,
  getSaveAuthorizationRecipe,
  imageRecovery,
  imageRecoveryUnavailableReason,
  getImageRecipe,
  getImageRecipeById,
  onRecipeImageSaved,
  imageMutationRevision,
  getImageMutationRevision,
  nutritionAuthority = { enabled: false, vaultScope: '' },
  kitchenAuthority = {
    active: false,
    scopes: { plan: false, shopping: false, cooking: false, timers: false },
    available: false,
    read: () => ({ active: false, scopes: { plan: false, shopping: false, cooking: false, timers: false } }),
    onChange: async () => {},
    onRevoke: async () => {},
  },
  nutritionSession,
  nutritionBundleStatus,
  loadNutritionBundle,
  runIndependentNutritionAnalysis,
  getIndependentNutritionSnapshot,
  getSavedNutritionRecipe,
  getSavedNutritionRecipeIdentity,
  isNutritionWorkingCopyApplied,
  acceptIndependentNutrition,
  applyIndependentNutritionReview,
  applyIndependentNutritionSourceSelection,
  applyIndependentNutritionCookingAdjustment,
  applyIndependentNutritionCookingBatch,
  requestIndependentNutritionCookingProposals,
  correctIndependentNutritionIngredient,
  issueCorrectionAuthorization,
  hasPendingNutritionCorrection,
  nutritionRows,
  nutritionAiContributions = [],
  nutritionReviewRows,
  nutritionSummary,
  nutritionUnsaved,
  settings,
  measurementPreference,
  onSaveCreatedDraft,
  onSaveWorkingRecipe,
  presentation = 'modal',
  onExpandToWorkspace,
  onReturnToCompact,
  onBackToVault,
  activeConversationKeyOverride = null,
  conversationReloadToken = 0,
  onConversationsChanged,
  conversationHistory,
}: ShisoModalProps) {
  const [conversation, setConversation] = useState<ShisoConversationState>(initialShisoConversation);
  const [entries, setEntries] = useState<readonly TranscriptEntry[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingKitchenApproval, setPendingKitchenApproval] = useState<PendingKitchenApproval | null>(null);
  const pendingKitchenApprovalRef = useRef<PendingKitchenApproval | null>(null);
  const kitchenApprovalSequenceRef = useRef(0);
  const [pendingImageLocalization, setPendingImageLocalization] = useState<PendingImageLocalizationApproval | null>(null);
  const pendingImageLocalizationRef = useRef<PendingImageLocalizationApproval | null>(null);
  const imageLocalizationSequenceRef = useRef(0);
  // ACI-06-F1: the turn reads live authority at each decision, never the props
  // captured when the provider request began.
  const kitchenAuthorityRef = useRef<ShisoKitchenAuthorityControl>(kitchenAuthority);
  kitchenAuthorityRef.current = kitchenAuthority;
  const [kitchenReceipts, setKitchenReceipts] = useState<readonly ShisoKitchenTaskReceipt[]>([]);
  /**
   * Resolve the exact approval the user acted on. A late callback from an old
   * task is inert once a newer task (or a cancellation) owns the card.
   */
  const settleKitchenApproval = useCallback((approvalId: string, approved: boolean) => {
    const current = pendingKitchenApprovalRef.current;
    if (current === null || current.id !== approvalId) return;
    pendingKitchenApprovalRef.current = null;
    setPendingKitchenApproval(null);
    current.resolve(approved);
  }, []);

  /**
   * Refuse the current approval. User actions (Stop, close, conversation
   * replacement) pass no turn id and cancel whatever is on screen. Turn
   * completion passes its originating turn id so an older turn can never
   * dismiss a newer turn's card.
   */
  const cancelPendingKitchenApproval = useCallback((expectedTurnId?: string) => {
    const current = pendingKitchenApprovalRef.current;
    if (current === null) return;
    if (expectedTurnId !== undefined && current.turnId !== expectedTurnId) return;
    pendingKitchenApprovalRef.current = null;
    setPendingKitchenApproval(null);
    current.resolve(false);
  }, []);

  const requestKitchenApproval = useCallback((task: ShisoKitchenTask, turnId: string) => (
    new Promise<boolean>((resolve) => {
      const previous = pendingKitchenApprovalRef.current;
      if (previous !== null) {
        pendingKitchenApprovalRef.current = null;
        previous.resolve(false);
      }
      const id = `${turnId}:${++kitchenApprovalSequenceRef.current}`;
      const entry: PendingKitchenApproval = {
        id,
        turnId,
        task,
        requiredScopes: autonomousScopesForTask(task),
        resolve,
      };
      pendingKitchenApprovalRef.current = entry;
      setPendingKitchenApproval(entry);
    })
  ), []);

  const settleImageLocalizationApproval = useCallback((approvalId: string, approved: boolean) => {
    const current = pendingImageLocalizationRef.current;
    if (current === null || current.id !== approvalId) return;
    pendingImageLocalizationRef.current = null;
    setPendingImageLocalization(null);
    current.resolve(approved);
  }, []);

  const cancelPendingImageLocalizationApproval = useCallback((expectedTurnId?: string) => {
    const current = pendingImageLocalizationRef.current;
    if (current === null) return;
    if (expectedTurnId !== undefined && current.turnId !== expectedTurnId) return;
    pendingImageLocalizationRef.current = null;
    setPendingImageLocalization(null);
    current.resolve(false);
  }, []);

  const requestImageLocalizationApproval = useCallback((
    targets: readonly PendingImageLocalizationTarget[],
    turnId: string,
  ) => new Promise<boolean>((resolve) => {
    const previous = pendingImageLocalizationRef.current;
    if (previous !== null) {
      pendingImageLocalizationRef.current = null;
      previous.resolve(false);
    }
    const id = `${turnId}:loc:${++imageLocalizationSequenceRef.current}`;
    const entry: PendingImageLocalizationApproval = {
      id,
      turnId,
      targets: Object.freeze(targets.map((target) => ({ ...target }))),
      resolve,
    };
    pendingImageLocalizationRef.current = entry;
    setPendingImageLocalization(entry);
  }), []);
  const [completionPulse, setCompletionPulse] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  // C1.7 S5: actual engine steps only. Never a token/speculative stream.
  const [progressSteps, setProgressSteps] = useState<readonly ShisoTurnProgress[]>([]);
  const [retryMessage, setRetryMessage] = useState<string | null>(null);
  // TKC-NSR-01-F2: the pending task binding is application-owned and ephemeral.
  // The React state mirrors the ref so the explicit Resume Nutrition action is
  // offered only while the exact binding still matches live context.
  const activeNutritionTaskRef = useRef<ShisoNutritionTaskBinding | null>(null);
  const [pendingNutritionTaskBinding, setPendingNutritionTaskBinding] = useState<ShisoNutritionTaskBinding | null>(null);
  const [nutritionStartActionAvailable, setNutritionStartActionAvailable] = useState(false);
  const turnNutritionTaskIntentRef = useRef<ShisoTaskIntent | undefined>(undefined);
  const [conversationLoading, setConversationLoading] = useState(settings !== undefined);
  const [appliedIds, setAppliedIds] = useState<ReadonlyArray<string>>([]);
  const [rejectedIds, setRejectedIds] = useState<ReadonlyArray<string>>([]);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyReport, setApplyReport] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveReport, setSaveReport] = useState<string | null>(null);
  const saveReportChangeCountRef = useRef<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [imageState, setImageState] = useState<RecipeImageRecoveryState>({ phase: 'idle' });
  const [activeImageRecipe, setActiveImageRecipe] = useState<ObsidianRecipe | null>(null);
  const imageControllerRef = useRef<ImageSessionController | null>(null);
  const imageSessionsRef = useRef<Map<string, ImageWorkflowSession>>(new Map());
  const activeImageSessionRef = useRef<ImageWorkflowSession | null>(null);
  const pinnedImageTargetsRef = useRef<Map<string, ObsidianRecipe>>(new Map());
  const imageInvalidationMessagesRef = useRef<Map<string, string>>(new Map());
  const imageSupportIdRef = useRef<string | null>(null);
  const imageInventoryEvidenceRef = useRef(new ImageInventoryEvidenceStore());
  const imageInventoryTurnRef = useRef<ImageInventoryTurn | null>(null);
  const imageSurveyStoreRef = useRef(new ImageInventorySurveyStore());
  const imageSurveyTurnRef = useRef<ImageInventorySurveyTurn | null>(null);
  const imageTaskSequenceRef = useRef(0);
  const currentImageVaultSessionId = imageRecovery?.vaultSessionId || vaultCapabilities?.getStatus().vault_id || '';
  const currentImageVaultSessionIdRef = useRef(currentImageVaultSessionId);
  currentImageVaultSessionIdRef.current = currentImageVaultSessionId;
  const currentImageMutationRevision = getImageMutationRevision?.() ?? imageMutationRevision ?? 0;
  const currentImageMutationRevisionRef = useRef(currentImageMutationRevision);
  currentImageMutationRevisionRef.current = currentImageMutationRevision;
  const getImageMutationRevisionRef = useRef(getImageMutationRevision);
  getImageMutationRevisionRef.current = getImageMutationRevision;
  const getImageRecipeByIdRef = useRef(getImageRecipeById);
  getImageRecipeByIdRef.current = getImageRecipeById;
  const readCurrentImageRevision = useCallback(
    () => getImageMutationRevisionRef.current?.() ?? currentImageMutationRevisionRef.current,
    [],
  );
  const imageGenerationGrantRef = useRef<{
    authorized: boolean;
    reason: string;
    operations: readonly ShisoImageOperation[];
    scope: 'single' | 'set' | 'unspecified';
    recipeIdentity: string;
    targetRecipe: ObsidianRecipe | null;
    turn: number;
    consumed: boolean;
  }>({
    authorized: false,
    reason: 'no_explicit_request',
    operations: [],
    scope: 'unspecified',
    recipeIdentity: '',
    targetRecipe: null,
    turn: 0,
    consumed: true,
  });
  // UI-04: ONE authoritative application-owned working recipe per active
  // conversation + Vault. Creation, refinement, staged image and explicit save
  // all bind to this record identity/revision instead of separate draft/image
  // state owners.
  const [workingRecipe, setWorkingRecipe] = useState<ShisoWorkingRecipeRecord | null>(null);
  const workingRecipeRef = useRef<ShisoWorkingRecipeRecord | null>(null);
  const workingRecipeSequenceRef = useRef(0);
  const workingSaveInFlightRef = useRef(false);
  const workingSaveOperationRef = useRef(0);
  const saveCreatedDraftNowRef = useRef<((canPublish?: () => boolean, snapshot?: CreatedSaveSnapshot) => Promise<CreatedSaveOutcome>) | null>(null);
  /** Ambient recipe that owned the surface when the creation task began. */
  const creationOriginRecipeIdRef = useRef<string | null>(null);
  const currentTurnImageRequestedRef = useRef(false);
  const pendingCreationSaveOfferRef = useRef<PendingCreationSaveOffer | null>(null);
  const creationSaveGrantRef = useRef<CreationSaveGrant | null>(null);
  const creationSaveSequenceRef = useRef(0);
  const consumeCreationSaveAuthorizationRef = useRef<(draft?: GeneratedRecipeDraft) => boolean>(() => false);
  const createRecipeDraftPortRef = useRef<ShisoToolContext['createRecipeDraft']>(undefined);
  const discoverRecipesPortRef = useRef<ShisoToolContext['discoverRecipes']>(undefined);
  const importRecipePortRef = useRef<ShisoToolContext['importRecipe']>(undefined);
  const discoveryCandidatesRef = useRef<Map<string, DiscoveryCandidateRegistryEntry>>(new Map());
  const pendingAuthorMismatchRef = useRef<PendingAuthorMismatch | null>(null);
  const turnAuthorMismatchAcceptanceRef = useRef<ShisoAuthorMismatchAcceptance | null>(null);
  const pendingRecipeDiscoveryObjectiveRef = useRef<PendingRecipeDiscoveryObjective | null>(null);
  const activeRecipeDiscoveryObjectiveRef = useRef<ShisoRecipeDiscoveryObjective | null>(null);
  const activeTurnUserMessageRef = useRef('');
  const flushCreationDraftRef = useRef<() => void>(() => {});
  const networkRef = useRef(network);
  networkRef.current = network;
  const imageSupportRef = useRef(imageRecovery);
  imageSupportRef.current = imageRecovery;
  const imageUnavailableReasonRef = useRef(imageRecoveryUnavailableReason);
  imageUnavailableReasonRef.current = imageRecoveryUnavailableReason;
  const liveVaultLifecycleGetterRef = useRef<() => string>(() => '');
  const workingImageTargetGetterRef = useRef<() => WorkingRecipeImageTarget | null>(() => null);
  const workingImageStateSinkRef = useRef<(state: ShisoWorkingRecipeImageState | null) => void>(() => {});
  const workingImageControllerRef = useRef<WorkingRecipeImageController | null>(null);

  const setWorkingRecipeState = useCallback((next: ShisoWorkingRecipeRecord | null) => {
    workingRecipeRef.current = next;
    setWorkingRecipe(next);
  }, []);

  const updateWorkingRecipeState = useCallback((
    updater: (current: ShisoWorkingRecipeRecord | null) => ShisoWorkingRecipeRecord | null,
  ) => {
    const next = updater(workingRecipeRef.current);
    workingRecipeRef.current = next;
    setWorkingRecipe(next);
  }, []);

  const invalidateDraftPreviewToken = useCallback((token: string | null | undefined) => {
    if (!token) return;
    void networkRef.current.request({ method: 'DELETE', path: recipeImagePreviewPath(token) }).catch(() => undefined);
  }, []);

  const reviseWorkingRecipe = useCallback((input: ReviseWorkingRecipeInput) => {
    let invalidated: string | null = null;
    updateWorkingRecipeState((previous) => {
      if (previous === null || previous.savedRecipe !== null || previous.saveStatus === 'saved') return previous;
      const effectiveInput: ReviseWorkingRecipeInput =
        input.imported === undefined && previous.imported !== undefined
          ? { ...input, imported: rebuildImportedStateWithDraft(previous.imported, input.draft) }
          : input;
      const revised = reviseWorkingRecipeRecord(previous, effectiveInput);
      invalidated = revised.invalidatedPreviewToken;
      return revised.record;
    });
    if (invalidated) invalidateDraftPreviewToken(invalidated);
  }, [updateWorkingRecipeState, invalidateDraftPreviewToken]);

  const onRecipeImageSavedPropRef = useRef(onRecipeImageSaved);
  onRecipeImageSavedPropRef.current = onRecipeImageSaved;
  const notifyRecipeImageSaved = useCallback((recipeId: string, imagePath: string) => {
    onRecipeImageSavedPropRef.current?.(recipeId, imagePath);
    updateWorkingRecipeState((prev) => {
      if (prev === null || prev.savedRecipe === null || prev.savedRecipe.id !== recipeId) return prev;
      return {
        ...prev,
        savedRecipe: { ...prev.savedRecipe, image: imagePath },
        savedImageNote: null,
      };
    });
  }, [updateWorkingRecipeState]);

  const applyStagedImageState = useCallback((state: ShisoWorkingRecipeImageState | null) => {
    updateWorkingRecipeState((record) => {
      if (record === null || record.saveStatus === 'saved' || record.savedRecipe !== null) return record;
      if (state === null) {
        return record.stagedImage === null ? record : withStagedImage(record, null);
      }
      if (
        state.recipeId !== record.id
        || state.recipeRevision !== record.revision
        || state.recipeFingerprint !== workingDraftFingerprint(record.draft)
      ) {
        return record;
      }
      return withStagedImage(record, state);
    });
  }, [updateWorkingRecipeState]);

  const getWorkingImageTarget = useCallback((): WorkingRecipeImageTarget | null => {
    const record = workingRecipeRef.current;
    if (record === null || record.saveStatus === 'saved' || record.savedRecipe !== null) return null;
    const support = imageSupportRef.current;
    const vaultSessionId = support?.vaultSessionId ?? '';
    if (!vaultSessionId) return null;
    return {
      recipeId: record.id,
      revision: record.revision,
      draft: record.draft,
      vaultSessionId,
      vaultLifecycle: liveVaultLifecycleGetterRef.current(),
    };
  }, []);
  workingImageTargetGetterRef.current = getWorkingImageTarget;
  workingImageStateSinkRef.current = applyStagedImageState;
  if (workingImageControllerRef.current === null) {
    workingImageControllerRef.current = new WorkingRecipeImageController({
      getNetwork: () => networkRef.current,
      getSupport: () => imageSupportRef.current,
      getImageUnavailableReason: () => imageUnavailableReasonRef.current,
      getTarget: () => workingImageTargetGetterRef.current(),
      onState: (state) => workingImageStateSinkRef.current(state),
    });
  }

  const workingUnsaved = workingRecipe !== null
    && workingRecipe.savedRecipe === null
    && workingRecipe.saveStatus !== 'saved'
    ? workingRecipe
    : null;
  const createdDraft = workingUnsaved?.draft ?? null;
  const createdProvenance = workingUnsaved?.provenance ?? null;
  const createdSavedRecipe = workingRecipe?.savedRecipe ?? null;
  const createdImageRequested = workingUnsaved?.imageRequested ?? false;
  const creationTaskName = workingUnsaved?.taskRequestedDish ?? '';
  const createdSaveBusy = workingRecipe?.saveStatus === 'saving' || workingSaveInFlightRef.current;
  const createdSaveMessage = workingRecipe?.saveMessage ?? null;
  const createdSaveError = workingRecipe?.saveError ?? null;
  const creationTaskRef = useRef<CreationTaskIdentity | null>(null);
  const createdDraftRef = useRef<GeneratedRecipeDraft | null>(null);
  createdDraftRef.current = createdDraft;
  const createdProvenanceRef = useRef<GeneratedRecipeProvenance | null>(null);
  createdProvenanceRef.current = createdProvenance;
  const createdEditGenerationRef = useRef(0);
  if (workingRecipe !== null) createdEditGenerationRef.current = workingRecipe.revision;

  const shiso = useShiso();
  const heartVoice = useShisoHeartVoice(network, isOpen);
  const dictation = useShisoDictation(dictationAdapter, (text) => {
    setDraft((previous) => previous.trim().length > 0 ? `${previous.trim()} ${text}` : text);
  });
  const creationMode = shiso.source === 'create';
  const seqRef = useRef(0);
  const nutritionSavePolicyRef = useRef({
    turn: 0,
    allowed: false,
    applied: false,
    recipeIdentity: '',
    vaultScope: '',
    restrictions: null as ShisoTurnRestrictions | null,
  });
  const prohibitVaultAccessRef = useRef(false);
  const activeTurnControllerRef = useRef<AbortController | null>(null);
  // One non-revivable transcript owner per mounted surface. Compact/full
  // presentation changes reuse this owner. A replacement application instance
  // creates a newer owner and takes over the conversation; the old instance may
  // no longer publish stale teardown/close snapshots.
  const conversationOwnerRef = useRef<ShisoConversationOwner | null>(null);
  if (conversationOwnerRef.current === null) {
    conversationOwnerRef.current = createShisoConversationOwner();
  }
  const conversationOwner = conversationOwnerRef.current;
  // A turn belongs to the exact conversation generation that started it. A
  // stale load, a key switch, or a history resume advances this generation so a
  // late provider completion can never paint into the next transcript.
  const conversationGenerationRef = useRef(0);
  // The active turn's live Vault binding. It is marked only when a tool
  // actually invokes the Vault capability, so a purely conversational turn is
  // not cancelled by an unrelated Vault transition.
  const activeTurnVaultRef = useRef<{ lifecycle: string; used: boolean; stale: boolean } | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const conversationRef = useRef(conversation);
  conversationRef.current = conversation;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const loadedConversationKeyRef = useRef<string | null>(null);
  // Only the current trusted user turn may authorize choosing one branch of an
  // equal authored alternative. Model tool arguments never set this value.
  const trustedNutritionSelectionMessageRef = useRef('');
  // H-2: the LATEST Shiso port surface. The conversation turn can outlive a
  // render (it awaits tool executions), so tools must never read a stale
  // closure of the ports — an edit applied mid-turn changes the recipe, and the
  // next tool in the SAME turn must see the new state.
  const shisoRef = useRef(shiso);

  useEffect(() => {
    if (!completionPulse) return;
    const timeout = window.setTimeout(() => setCompletionPulse(false), 1050);
    return () => window.clearTimeout(timeout);
  }, [completionPulse]);
  shisoRef.current = shiso;
  // I-1: the identity is whatever the Advanced Nutrition OWNER published. It is
  // never defaulted or invented here — with no genuine session identity no
  // proposal can bind, which is the correct fail-closed behaviour.
  const recipeKey = shiso.snapshot?.recipeKey ?? null;
  const sessionIdentity = shiso.snapshot?.sessionIdentity ?? null;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const imagePanelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setStatus(null);
    } else {
      // Closing invalidates any unconsumed creation save confirmation/grant.
      pendingCreationSaveOfferRef.current = null;
      creationSaveGrantRef.current = null;
      // Closing is also a durability boundary for the bounded local creation
      // draft: switching conversation/Vault after close must not lose it.
      flushCreationDraftRef.current();
      // Closing the surface is a cancellation, not an approval. A card that is
      // no longer visible can never execute a task later, and the in-flight
      // provider/tool turn must not continue hidden.
      cancelPendingKitchenApproval();
      cancelPendingImageLocalizationApproval();
      if (activeTurnControllerRef.current !== null) {
        activeTurnControllerRef.current.abort();
        activeTurnControllerRef.current = null;
        activeTurnVaultRef.current = null;
        seqRef.current += 1;
        setBusy(false);
        setProgressSteps([]);
      }
    }
  }, [isOpen, cancelPendingKitchenApproval, cancelPendingImageLocalizationApproval]);

  useEffect(() => () => {
    const current = pendingKitchenApprovalRef.current;
    if (current !== null) {
      pendingKitchenApprovalRef.current = null;
      current.resolve(false);
    }
    const localization = pendingImageLocalizationRef.current;
    if (localization !== null) {
      pendingImageLocalizationRef.current = null;
      localization.resolve(false);
    }
  }, []);

  useEffect(() => {
    const node = scrollRef.current;
    if (node && isOpen) node.scrollTop = node.scrollHeight;
  }, [entries, isOpen]);

  // SHISO-C1 — conversations are durable and scoped to the stable recipe
  // identity (or the global/create surface). Changing recipes switches the
  // ACTIVE transcript without erasing the previous one. Live authority still
  // comes from the current recipe/context on every turn.
  // The SAME context mapping the application shell uses. The shell is the
  // owner of the override: it resolves and validates the key against the live
  // surface before passing `activeConversationKeyOverride`. The surface derives
  // only the canonical fallback here and never invents a recipe key of its own.
  const conversationContextKey = shisoConversationContextKeyFor(
    shiso.source,
    recipeIdentityOf(recipe),
  );
  const conversationKey = activeConversationKeyOverride ?? conversationContextKey;

  const restoreWorkingRecipeFromStored = useCallback((
    creation: ShisoStoredCreationDraft,
    scope: string,
  ): ShisoWorkingRecipeRecord => {
    let draft = creation.draft;
    if (creation.imported === undefined) {
      try {
        const fields = draftEditorFields(creation.draft);
        const parsed = parseEditedDraftLines(
          creation.draft,
          creation.ingredients || fields.ingredients,
          creation.steps || fields.steps,
        );
        const servings = creation.servings.trim() ? Number(creation.servings) : creation.draft.servings;
        draft = normalizeGeneratedRecipeDraft({
          ...parsed,
          title: creation.title.trim() || creation.draft.title,
          ...(creation.description.trim()
            ? { description: creation.description.trim() }
            : { description: undefined }),
          ...(servings !== undefined ? { servings } : {}),
        });
      } catch {
        draft = creation.draft;
      }
    }
    const task = creation.imported === undefined && creation.taskRequestedDish !== null
      ? createTaskIdentityFromDish(creation.taskRequestedDish)
      : null;
    creationTaskRef.current = task;
    const record = createWorkingRecipeRecord({
      id: `wr-${++workingRecipeSequenceRef.current}`,
      conversationKey,
      vaultScope: scope,
      draft,
      provenance: creation.provenance,
      task,
      taskRequestedDish: task?.requestedDish ?? creation.taskRequestedDish,
      imageRequested: creation.imageRequested,
      prior: null,
      ...(creation.imported !== undefined ? { imported: creation.imported } : {}),
    });
    return { ...record, saveMessage: creation.saveMessage };
  }, [conversationKey]);
  // A new conversation starts with no inherited creation/image target. The
  // working-recipe/transcript effect below flushes the leaving record before
  // resetting its owner, so it remains the single reset point.
  useEffect(() => {
    pendingCreationSaveOfferRef.current = null;
    creationSaveGrantRef.current = null;
    creationOriginRecipeIdRef.current = null;
  }, [conversationKey]);
  const ambientRecipeId = recipe?.id ?? null;
  const createdTargetActive = createdSavedRecipe !== null && (
    ambientRecipeId === null
    || ambientRecipeId === createdSavedRecipe.id
    || ambientRecipeId === creationOriginRecipeIdRef.current
  );
  const activeRecipeForContext = createdTargetActive ? createdSavedRecipe : recipe;
  // A transcript switch invalidates the previous pending approval. The exact
  // task is never persisted as an actionable proposal.
  useEffect(() => {
    cancelPendingKitchenApproval();
    cancelPendingImageLocalizationApproval();
    setKitchenReceipts([]);
    activeNutritionTaskRef.current = null;
    setPendingNutritionTaskBinding(null);
    setNutritionStartActionAvailable(false);
    turnNutritionTaskIntentRef.current = undefined;
  }, [conversationKey, conversationReloadToken, cancelPendingKitchenApproval, cancelPendingImageLocalizationApproval]);
  const liveVaultLifecycle = useCallback((): string => {
    if (vaultCapabilities === undefined) return '';
    try {
      const status = vaultCapabilities.getStatus();
      return status.lifecycle_id ?? status.vault_id;
    } catch {
      return '';
    }
  }, [vaultCapabilities]);
  const liveVaultLifecycleRef = useRef(liveVaultLifecycle);
  liveVaultLifecycleRef.current = liveVaultLifecycle;
  liveVaultLifecycleGetterRef.current = liveVaultLifecycle;
  const draftVaultScope = vaultScope ?? '';
  const draftLifecycleId = liveVaultLifecycle();
  const draftVaultScopeRef = useRef(draftVaultScope);
  draftVaultScopeRef.current = draftVaultScope;
  const boundImageRecipe = getImageRecipe?.() ?? null;
  const boundImageRecipeIdentity = recipeIdentityOf(boundImageRecipe);
  const boundImageRecipeRef = useRef<ObsidianRecipe | null>(boundImageRecipe);
  boundImageRecipeRef.current = boundImageRecipe;

  /**
   * SCR-01-F1: claim and consume the current turn's single creation-save
   * authorization. Every binding is checked at claim time; any mismatch fails
   * closed and still consumes the attempt so it cannot be replayed.
   */
  const consumeCreationSaveAuthorization = useCallback((draft?: GeneratedRecipeDraft): boolean => {
    const grant = creationSaveGrantRef.current;
    if (grant === null || grant.consumed) return false;
    if (
      loadedConversationKeyRef.current !== grant.conversationKey
      || conversationGenerationRef.current !== grant.conversationGeneration
      || draftVaultScopeRef.current !== grant.vaultScope
      || liveVaultLifecycleRef.current() !== grant.vaultLifecycle
      || seqRef.current !== grant.turnSeq
    ) {
      return false;
    }
    // Single use: even a rejected/mismatched claim spends the authorization so
    // repeated or distinct tool calls cannot reuse it for another write.
    grant.consumed = true;
    if (grant.proposal !== null) {
      if (draft === undefined || grant.proposalFingerprint === null) return false;
      const latest = findLatestConversationalRecipeProposal(entriesRef.current);
      if (latest === null || latest.fingerprint !== grant.proposalFingerprint) return false;
      return draftMatchesProposal(grant.proposal, draft).ok;
    }
    const existing = createdDraftRef.current;
    if (
      existing === null
      || grant.draftFingerprint === null
      || createdEditGenerationRef.current !== grant.draftRevision
      || creationDraftFingerprint(existing) !== grant.draftFingerprint
    ) {
      return false;
    }
    if (draft !== undefined) {
      return creationDraftFingerprint(draft) === grant.draftFingerprint;
    }
    return true;
  }, []);
  consumeCreationSaveAuthorizationRef.current = consumeCreationSaveAuthorization;

  /**
   * KCI-01: bind an explicit import-to-Vault/save authorization to the exact
   * unsaved imported working record that was just created. Only the trusted
   * current turn/conversation/Vault/lifecycle grant can be bound; a model has
   * no path to call this or to create the grant.
   */
  const bindCreationSaveGrantToImportedRecord = useCallback((
    record: ShisoWorkingRecipeRecord,
    draft: GeneratedRecipeDraft,
  ): void => {
    const grant = creationSaveGrantRef.current;
    if (grant === null || grant.consumed || grant.pendingImport !== true) return;
    if (
      grant.conversationKey !== conversationKey
      || grant.conversationGeneration !== conversationGenerationRef.current
      || grant.vaultScope !== draftVaultScopeRef.current
      || grant.vaultLifecycle !== liveVaultLifecycle()
      || grant.turnSeq !== seqRef.current
      || record.conversationKey !== conversationKey
      || record.vaultScope !== draftVaultScopeRef.current
    ) return;
    creationSaveGrantRef.current = {
      ...grant,
      proposal: null,
      proposalFingerprint: null,
      draftRevision: record.revision,
      draftFingerprint: creationDraftFingerprint(draft),
      pendingImport: false,
    };
  }, [conversationKey]);

  /** Expiry is checked when a stored confirmation is about to be displayed. */
  const imageStateForDisplay = useCallback((state: RecipeImageRecoveryState): RecipeImageRecoveryState => {
    const now = Date.now();
    if (
      state.phase === 'confirming' &&
      state.quote?.confirmationExpiresAt !== undefined &&
      state.quote.confirmationExpiresAt <= now
    ) {
      return {
        phase: 'idle',
        message: 'The image provider confirmation expired before it was used. Nothing was generated. Ask me to start the image request again.',
        messageKind: 'error',
      };
    }
    const previewExpiresAt = (state.preview as { expiresAt?: unknown } | undefined)?.expiresAt;
    if (state.phase === 'preview' && typeof previewExpiresAt === 'number' && previewExpiresAt <= now) {
      return {
        phase: 'idle',
        message: 'The image preview expired before it was approved. Nothing was saved. Ask me to generate the image again.',
        messageKind: 'error',
      };
    }
    return state;
  }, []);

  const deactivateImageSession = useCallback(() => {
    activeImageSessionRef.current = null;
    imageControllerRef.current = null;
    setImageState({ phase: 'idle' });
    setActiveImageRecipe(null);
  }, []);

  const closeImageSession = useCallback((key: string) => {
    const session = imageSessionsRef.current.get(key);
    if (!session) return;
    if (activeImageSessionRef.current === session) {
      activeImageSessionRef.current = null;
      imageControllerRef.current = null;
      setImageState({ phase: 'idle' });
      setActiveImageRecipe(null);
    }
    session.controller.close();
    imageSessionsRef.current.delete(key);
  }, []);

  const closeAllImageSessions = useCallback(() => {
    for (const key of [...imageSessionsRef.current.keys()]) closeImageSession(key);
  }, [closeImageSession]);

  const activateImageSession = useCallback((session: ImageWorkflowSession) => {
    activeImageSessionRef.current = session;
    imageControllerRef.current = session.controller;
    setActiveImageRecipe(session.recipe);
    const invalidation = imageInvalidationMessagesRef.current.get(session.key);
    const state = imageStateForDisplay(session.state);
    if (state.phase === 'idle' && state.message === undefined && invalidation !== undefined) {
      setImageState({ phase: 'idle', message: invalidation, messageKind: 'error' });
    } else {
      setImageState(state);
    }
  }, [imageStateForDisplay]);

  const withLiveImageAuthority = useCallback((support: RecipeImageRecoverySupport): RecipeImageRecoverySupport => (
    new Proxy(support, {
      get(target, property) {
        if (property === 'resolveCurrentRecipe') {
          if (typeof target.resolveCurrentRecipe === 'function') {
            return target.resolveCurrentRecipe.bind(target);
          }
          return (recipe: ObsidianRecipe) => {
            const lookup = getImageRecipeByIdRef.current;
            if (typeof lookup !== 'function') return recipe;
            return lookup(recipe.id) ?? null;
          };
        }
        if (property === 'getVaultLifecycle') {
          return () => liveVaultLifecycleRef.current();
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    })
  ), []);

  const createImageSession = useCallback((key: string, target: ObsidianRecipe): ImageWorkflowSession | null => {
    if (imageRecovery === undefined) return null;
    const existing = imageSessionsRef.current.get(key);
    if (existing && existing.kind === 'single' && recipeIdentityOf(existing.recipe) === recipeIdentityOf(target)) return existing;
    if (existing) closeImageSession(key);
    const session: ImageWorkflowSession = {
      key,
      recipe: target,
      kind: 'single',
      controller: null as unknown as RecipeImageRecoveryController,
      state: { phase: 'idle' } as RecipeImageRecoveryState,
      task: null,
    };
    const controller = new RecipeImageRecoveryController({
      network,
      support: withLiveImageAuthority(imageRecovery),
      onState: (next) => {
        session.state = next;
        if (activeImageSessionRef.current === session) {
          setImageState(imageStateForDisplay(next));
          setActiveImageRecipe(session.recipe);
        }
      },
      onSaved: (result, savedRecipe) => {
        // The session owns the exact canonical target; a background save can
        // never be attributed to whichever recipe happens to be selected now.
        imageInventoryEvidenceRef.current.invalidateAll('image_saved');
        imageInventoryTurnRef.current = null;
        imageSurveyStoreRef.current.invalidateAll('image_saved');
        imageSurveyTurnRef.current = null;
        const targetRecipe = savedRecipe ?? session.recipe;
        notifyRecipeImageSaved(targetRecipe.id, result.imagePath);
      },
    });
    session.controller = controller;
    imageSessionsRef.current.set(key, session);
    return session;
  }, [closeImageSession, imageRecovery, imageStateForDisplay, network, notifyRecipeImageSaved, withLiveImageAuthority]);

  const createBatchImageSession = useCallback((
    key: string,
    task: ShisoImageTask,
    recipes: readonly ObsidianRecipe[],
  ): ImageWorkflowSession | null => {
    if (imageRecovery === undefined || recipes.length === 0) return null;
    const existing = imageSessionsRef.current.get(key);
    if (existing) closeImageSession(key);
    const first = recipes[0];
    const session: ImageWorkflowSession = {
      key,
      recipe: first,
      kind: 'batch',
      controller: null as unknown as RecipeImageBatchController,
      state: { phase: 'idle' },
      task,
    };
    const controller = new RecipeImageBatchController({
      network,
      support: withLiveImageAuthority(imageRecovery),
      onState: (next) => {
        session.state = next;
        if (activeImageSessionRef.current === session) {
          setImageState(imageStateForDisplay(next));
          setActiveImageRecipe(session.recipe);
        }
      },
      onSaved: (result, savedRecipe) => {
        imageInventoryEvidenceRef.current.invalidateAll('image_saved');
        imageInventoryTurnRef.current = null;
        imageSurveyStoreRef.current.invalidateAll('image_saved');
        imageSurveyTurnRef.current = null;
        notifyRecipeImageSaved(savedRecipe.id, result.imagePath);
      },
    });
    session.controller = controller;
    imageSessionsRef.current.set(key, session);
    return session;
  }, [closeImageSession, imageRecovery, imageStateForDisplay, network, notifyRecipeImageSaved, withLiveImageAuthority]);

  const ensureImageSessionForTarget = useCallback((target: ObsidianRecipe, key = conversationKey): ImageWorkflowSession | null => {
    imageInvalidationMessagesRef.current.delete(key);
    pinnedImageTargetsRef.current.set(key, target);
    const session = createImageSession(key, target);
    if (session === null) return null;
    activateImageSession(session);
    return session;
  }, [activateImageSession, conversationKey, createImageSession]);

  // Stable refs for tool ports. Provider-level registration must not churn when
  // the parent supplies fresh inline callbacks; the live workflow callbacks are
  // still read at execution time.
  const imageWorkflowRuntimeRef = useRef({
    imageRecovery,
    onRecipeImageSaved: notifyRecipeImageSaved,
    ensureImageSessionForTarget,
    activateImageSession,
    createBatchImageSession,
    liveVaultLifecycle,
  });
  imageWorkflowRuntimeRef.current = {
    imageRecovery,
    onRecipeImageSaved: notifyRecipeImageSaved,
    ensureImageSessionForTarget,
    activateImageSession,
    createBatchImageSession,
    liveVaultLifecycle,
  };

  /** Current canonical image value, or null when the recipe no longer exists. */
  const currentImageRefFor = useCallback((recipeId: string): string | null => {
    const recipe = getImageRecipeByIdRef.current?.(recipeId);
    return recipe ? String(recipe.image ?? '') : null;
  }, []);

  // Inventory evidence follows the SAME authoritative Vault session. A
  // transition invalidates actionable evidence but never the transcript.
  useEffect(() => {
    imageInventoryEvidenceRef.current.noteSession(currentImageVaultSessionId);
    imageSurveyStoreRef.current.noteSession(currentImageVaultSessionId);
  }, [currentImageVaultSessionId]);

  // F2-A: any canonical image mutation from any application surface advances
  // this revision. Do not rely on SHISO having initiated the save.
  useEffect(() => {
    const revision = readCurrentImageRevision();
    imageInventoryEvidenceRef.current.noteImageRevision(revision);
    imageSurveyStoreRef.current.noteImageRevision(revision);
  }, [imageMutationRevision, readCurrentImageRevision]);

  // A Vault session change invalidates every outstanding quote/preview. Keep
  // the target identity for a safe restart, but never resurrect a token issued
  // against a different Vault session.
  useEffect(() => {
    if (!imageRecovery) {
      closeAllImageSessions();
      pinnedImageTargetsRef.current.clear();
      imageInvalidationMessagesRef.current.clear();
      imageSupportIdRef.current = null;
      deactivateImageSession();
      return;
    }
    const supportId = imageRecovery.vaultSessionId;
    if (imageSupportIdRef.current !== null && imageSupportIdRef.current !== supportId) {
      for (const session of imageSessionsRef.current.values()) {
        if (session.state.phase !== 'idle') {
          imageInvalidationMessagesRef.current.set(
            session.key,
            'The Vault session changed, so the previous image quote or preview was cleared. Nothing was saved. Ask me to start the image request again.',
          );
        }
      }
      closeAllImageSessions();
    }
    imageSupportIdRef.current = supportId;
  }, [closeAllImageSessions, deactivateImageSession, imageRecovery]);

  // Activate the image workflow that belongs to the ACTIVE conversation. Other
  // conversations keep their own controllers/state, so switching transcripts
  // cannot inherit or destroy another recipe's confirmation.
  useEffect(() => {
    if (!isOpen) {
      closeAllImageSessions();
      pinnedImageTargetsRef.current.clear();
      imageInvalidationMessagesRef.current.clear();
      deactivateImageSession();
      return;
    }
    if (!imageRecovery) return;
    const selected = boundImageRecipeRef.current;
    const pinned = pinnedImageTargetsRef.current.get(conversationKey) ?? null;
    const target = selected ?? pinned;
    if (target === null) {
      deactivateImageSession();
      return;
    }
    if (selected !== null && pinned !== null && recipeIdentityOf(selected) !== recipeIdentityOf(pinned)) {
      // Switching recipes inside one conversation invalidates its old target.
      pinnedImageTargetsRef.current.set(conversationKey, selected);
    } else if (pinned === null) {
      pinnedImageTargetsRef.current.set(conversationKey, selected ?? target);
    }
    const existing = imageSessionsRef.current.get(conversationKey);
    if (existing && recipeIdentityOf(existing.recipe) === recipeIdentityOf(target)) {
      activateImageSession(existing);
      return;
    }
    if (existing) closeImageSession(conversationKey);
    const session = createImageSession(conversationKey, target);
    if (session !== null) activateImageSession(session);
  }, [
    activateImageSession,
    boundImageRecipeIdentity,
    closeAllImageSessions,
    closeImageSession,
    conversationKey,
    createImageSession,
    deactivateImageSession,
    imageRecovery,
    isOpen,
  ]);

  // Closing SHISO (or unmounting it) still invalidates every retained image
  // token through the existing controller.close() path.
  useEffect(() => () => {
    closeAllImageSessions();
    pinnedImageTargetsRef.current.clear();
    imageInvalidationMessagesRef.current.clear();
  }, [closeAllImageSessions]);

  // A success report belongs to the exact working revision it saved. Once a
  // NEW unsaved revision appears (or the recipe changes), the old success text
  // must not sit above a different unsaved banner.
  useEffect(() => {
    if (saveReport === null) return;
    const working = shiso.workingRecipe;
    if (working === null || !working.unsaved) return;
    if (saveReportChangeCountRef.current === null || working.change_count !== saveReportChangeCountRef.current) {
      setSaveReport(null);
      saveReportChangeCountRef.current = null;
    }
  }, [shiso.workingRecipe, saveReport]);
  useEffect(() => {
    setSaveReport(null);
    saveReportChangeCountRef.current = null;
  }, [recipe?.id]);

  useEffect(() => {
    // A recipe/context switch supersedes the turn in flight and invalidates any
    // outstanding save authorization. The previous transcript is flushed before
    // the new one is loaded; the generation invalidates every late async result.
    const generation = conversationGenerationRef.current + 1;
    conversationGenerationRef.current = generation;
    pendingCreationSaveOfferRef.current = null;
    creationSaveGrantRef.current = null;
    activeTurnControllerRef.current?.abort();
    activeTurnControllerRef.current = null;
    activeTurnVaultRef.current = null;
    setBusy(false);
    setStatus(null);
    setProgressSteps([]);
    setRetryMessage(null);
    setAppliedIds([]);
    setRejectedIds([]);
    setApplyReport(null);
    setApplyError(null);
    setSaveReport(null);
    saveReportChangeCountRef.current = null;
    shisoRef.current.clearSaveAuthorization();

    const previousKey = loadedConversationKeyRef.current;
    if (settings !== undefined && previousKey !== null && previousKey !== conversationKey) {
      const leaving = workingRecipeRef.current;
      if (leaving !== null && leaving.saveStatus !== 'saved') {
        const fields = draftEditorFields(leaving.draft);
        void saveShisoCreationDraft(settings, previousKey, draftVaultScopeRef.current, {
          draft: leaving.draft,
          provenance: leaving.provenance,
          taskRequestedDish: leaving.task?.requestedDish ?? leaving.taskRequestedDish,
          imageRequested: leaving.imageRequested,
          ...fields,
          saveMessage: leaving.saveMessage,
          lifecycleId: liveVaultLifecycle(),
          ...(leaving.imported !== undefined ? { imported: leaving.imported } : {}),
        });
      }
      void flushShisoConversation(settings, previousKey, {
        messages: conversationRef.current.messages,
        entries: entriesRef.current,
        findings: conversationRef.current.findings,
        nextSeq: seqRef.current,
      }, conversationOwner);
    }
    loadedConversationKeyRef.current = null;
    discoveryCandidatesRef.current.clear();
    pendingAuthorMismatchRef.current = null;
    turnAuthorMismatchAcceptanceRef.current = null;
    pendingRecipeDiscoveryObjectiveRef.current = null;
    activeRecipeDiscoveryObjectiveRef.current = null;
    activeTurnUserMessageRef.current = '';
    setConversation(initialShisoConversation());
    setEntries([]);
    seqRef.current = 0;
    // UI-04: the working recipe belongs to the exact conversation + Vault. A
    // key switch closes its staged image and clears it before loading the next.
    workingImageControllerRef.current?.close();
    setWorkingRecipeState(null);

    if (settings === undefined) {
      setConversationLoading(false);
      loadedConversationKeyRef.current = conversationKey;
      return;
    }

    let cancelled = false;
    setConversationLoading(true);
    void loadShisoConversation(settings, conversationKey, conversationOwner).then((stored) => {
      if (cancelled || conversationGenerationRef.current !== generation) return;
      if (stored !== null) {
        setConversation({
          messages: stored.messages,
          // Proposals are deliberately not restored: an old proposal must never
          // become actionable merely because a transcript was restored.
          proposals: Object.freeze([]),
          findings: stored.findings,
        });
        setEntries(stored.entries.length > 0
          ? stored.entries
          : stored.messages.map((message, index) => ({
              key: `restored-${index}`,
              role: message.role,
              text: message.text,
              tools: [],
            })));
        seqRef.current = stored.nextSeq;
        const last = stored.messages[stored.messages.length - 1];
        if (last?.role === 'user') {
          setRetryMessage(last.text);
          setStatus('This message did not finish. Your conversation and verified results are preserved. You can retry it.');
        }
      }
      loadedConversationKeyRef.current = conversationKey;
      setConversationLoading(false);
      const scopeAtLoad = draftVaultScope;
      void loadShisoCreationDraft(settings, conversationKey, scopeAtLoad).then((creation) => {
        if (cancelled || conversationGenerationRef.current !== generation) return;
        if (draftVaultScopeRef.current !== scopeAtLoad) return;
        if (creation === null) return;
        setWorkingRecipeState(restoreWorkingRecipeFromStored(creation, scopeAtLoad));
      });
    }).catch(() => {
      if (cancelled || conversationGenerationRef.current !== generation) return;
      loadedConversationKeyRef.current = conversationKey;
      setConversationLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [conversationKey, conversationReloadToken, settings]);

  // A Vault-scope change must reset and reload ONLY the draft. Re-running the
  // transcript loader here would erase the live "Vault changed" status and
  // other in-flight turn state that the shell is still presenting.
  const previousDraftVaultScopeRef = useRef(draftVaultScope);
  const previousDraftLifecycleRef = useRef(draftLifecycleId);
  useEffect(() => {
    if (previousDraftVaultScopeRef.current === draftVaultScope) return;
    pendingCreationSaveOfferRef.current = null;
    creationSaveGrantRef.current = null;
    const oldScope = previousDraftVaultScopeRef.current;
    const oldLifecycle = previousDraftLifecycleRef.current;
    const leaving = workingRecipeRef.current;
    // Switching Vaults must not discard a valid unsaved draft for the Vault
    // being left. Flush it under the old stable scope before resetting. This is
    // a deliberate leave-transition write, not a stale live-session write.
    discoveryCandidatesRef.current.clear();
    pendingAuthorMismatchRef.current = null;
    turnAuthorMismatchAcceptanceRef.current = null;
    pendingRecipeDiscoveryObjectiveRef.current = null;
    activeRecipeDiscoveryObjectiveRef.current = null;
    if (settings !== undefined && leaving !== null && leaving.saveStatus !== 'saved') {
      const fields = draftEditorFields(leaving.draft);
      void saveShisoCreationDraft(settings, conversationKey, oldScope, {
        draft: leaving.draft,
        provenance: leaving.provenance,
        taskRequestedDish: leaving.task?.requestedDish ?? leaving.taskRequestedDish,
        imageRequested: leaving.imageRequested,
        ...fields,
        saveMessage: leaving.saveMessage,
        lifecycleId: oldLifecycle,
        ...(leaving.imported !== undefined ? { imported: leaving.imported } : {}),
      });
    }
    previousDraftVaultScopeRef.current = draftVaultScope;
    previousDraftLifecycleRef.current = draftLifecycleId;
    let cancelled = false;
    // Staged image/quote identity is Vault-scoped; never carry it across.
    workingImageControllerRef.current?.close();
    creationTaskRef.current = null;
    setWorkingRecipeState(null);
    if (settings === undefined || conversationKey.length === 0) return () => { cancelled = true; };
    void loadShisoCreationDraft(settings, conversationKey, draftVaultScope).then((creation) => {
      if (cancelled || creation === null) return;
      setWorkingRecipeState(restoreWorkingRecipeFromStored(creation, draftVaultScope));
    });
    return () => { cancelled = true; };
  }, [draftVaultScope, conversationKey, settings, restoreWorkingRecipeFromStored, setWorkingRecipeState]);

  const liveVaultLifecycleId = liveVaultLifecycle();
  useEffect(() => {
    pendingCreationSaveOfferRef.current = null;
    creationSaveGrantRef.current = null;
    discoveryCandidatesRef.current.clear();
    pendingAuthorMismatchRef.current = null;
    turnAuthorMismatchAcceptanceRef.current = null;
    pendingRecipeDiscoveryObjectiveRef.current = null;
    activeRecipeDiscoveryObjectiveRef.current = null;
    activeNutritionTaskRef.current = null;
    setPendingNutritionTaskBinding(null);
    setNutritionStartActionAvailable(false);
    turnNutritionTaskIntentRef.current = undefined;
  }, [liveVaultLifecycleId, draftVaultScope]);
  useEffect(() => {
    if (!busyRef.current) return;
    const active = activeTurnVaultRef.current;
    if (active === null || (!active.used && !active.stale)) return;
    if (!active.stale && active.lifecycle === liveVaultLifecycleId) return;
    // A Vault-dependent turn belongs to the exact live Vault lifecycle that its
    // first Vault operation observed. A transition (initiation or completion)
    // supersedes it; its late reply, progress, error or proposal is never
    // published into the new context.
    cancelPendingKitchenApproval();
    cancelPendingImageLocalizationApproval();
    activeTurnControllerRef.current?.abort();
    activeTurnControllerRef.current = null;
    activeTurnVaultRef.current = null;
    seqRef.current += 1;
    setBusy(false);
    setCompletionPulse(false);
    setProgressSteps([]);
    setRetryMessage(null);
    setStatus('The live Vault changed before this reply completed. The previous result was not used. You can retry in the current Vault.');
    shisoRef.current.clearSaveAuthorization();
  }, [liveVaultLifecycleId, cancelPendingKitchenApproval, cancelPendingImageLocalizationApproval]);

  // Persist the visible transcript and model memory locally after each change.
  // This is a best-effort device-local save; it confers no authority and stores
  // no credentials, save grants, or proposal capabilities.
  useEffect(() => {
    if (settings === undefined || conversationLoading || loadedConversationKeyRef.current !== conversationKey) return;
    void saveShisoConversation(settings, conversationKey, {
      messages: conversation.messages,
      entries,
      findings: conversation.findings,
      nextSeq: seqRef.current,
    }, conversationOwner).then((result) => {
      // A failed physical write is not durable and must not advertise a new
      // history row as if it had been successfully persisted.
      if (result.ok) onConversationsChanged?.();
    });
  }, [conversation, entries, conversationLoading, settings, conversationKey, onConversationsChanged]);

  // UI-04: persist ONLY the bounded unsaved working recipe. It is local,
  // scoped to the conversation key + Vault, and never canonical save authority.
  useEffect(() => {
    if (settings === undefined || conversationLoading || loadedConversationKeyRef.current !== conversationKey) return;
    const record = workingRecipe;
    if (record === null || record.saveStatus === 'saved' || record.savedRecipe !== null) {
      void clearShisoCreationDraft(settings, conversationKey, draftVaultScope);
      return;
    }
    // Local draft editing can fire on every keystroke. Debounce the bounded
    // settings write; it is continuity, not a capability transaction.
    const fields = draftEditorFields(record.draft);
    const timer = setTimeout(() => {
      void saveShisoCreationDraft(settings, conversationKey, draftVaultScope, {
        draft: record.draft,
        provenance: record.provenance,
        taskRequestedDish: record.task?.requestedDish ?? record.taskRequestedDish,
        imageRequested: record.imageRequested,
        ...fields,
        saveMessage: record.saveMessage,
        lifecycleId: draftLifecycleId,
        isLifecycleCurrent: () => liveVaultLifecycle() === draftLifecycleId,
        ...(record.imported !== undefined ? { imported: record.imported } : {}),
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [
    workingRecipe,
    settings,
    conversationKey,
    conversationLoading,
    draftVaultScope,
    draftLifecycleId,
    liveVaultLifecycle,
  ]);

  // Keep the latest draft snapshot flushable without waiting for the debounce.
  // A close/unmount or conversation teardown must not lose a just-generated
  // draft merely because the user acted within the debounce window.
  flushCreationDraftRef.current = () => {
    if (settings === undefined || loadedConversationKeyRef.current !== conversationKey) return;
    const record = workingRecipeRef.current;
    if (record === null || record.saveStatus === 'saved' || record.savedRecipe !== null) {
      void clearShisoCreationDraft(settings, conversationKey, draftVaultScope);
      return;
    }
    const fields = draftEditorFields(record.draft);
    void saveShisoCreationDraft(settings, conversationKey, draftVaultScope, {
      draft: record.draft,
      provenance: record.provenance,
      taskRequestedDish: record.task?.requestedDish ?? record.taskRequestedDish,
      imageRequested: record.imageRequested,
      ...fields,
      saveMessage: record.saveMessage,
      lifecycleId: draftLifecycleId,
      isLifecycleCurrent: () => liveVaultLifecycle() === draftLifecycleId,
      ...(record.imported !== undefined ? { imported: record.imported } : {}),
    });
  };
  useEffect(() => {
    return () => {
      pendingCreationSaveOfferRef.current = null;
      creationSaveGrantRef.current = null;
      flushCreationDraftRef.current();
    };
  }, []);

  // Teardown/key-switch durability barrier: the transcript that is on screen is
  // committed through the adapter immediately, so a new application mount (or
  // the next conversation) cannot load an older queued snapshot. A synchronous
  // adapter persists it before this cleanup returns.
  useEffect(() => () => {
    if (settings !== undefined && loadedConversationKeyRef.current === conversationKey) {
      void flushShisoConversation(settings, conversationKey, {
        messages: conversationRef.current.messages,
        entries: entriesRef.current,
        findings: conversationRef.current.findings,
        nextSeq: seqRef.current,
      }, conversationOwner);
    }
  }, [settings, conversationKey]);

  // H-2 SECURITY: closing the surface also invalidates any outstanding save
  // authorization, so a later reopen can never inherit one.
  useEffect(() => {
    if (!isOpen) {
      activeTurnControllerRef.current?.abort();
      activeTurnControllerRef.current = null;
      activeTurnVaultRef.current = null;
      seqRef.current += 1;
      setBusy(false);
      setStatus(null);
      setProgressSteps([]);
      setSaveReport(null);
      saveReportChangeCountRef.current = null;
      shisoRef.current.clearSaveAuthorization();
      if (settings !== undefined && loadedConversationKeyRef.current === conversationKey) {
        void flushShisoConversation(settings, conversationKey, {
          messages: conversationRef.current.messages,
          entries: entriesRef.current,
          findings: conversationRef.current.findings,
          nextSeq: seqRef.current,
        }, conversationOwner);
      }
    }
  }, [isOpen, settings, conversationKey]);

  useEffect(() => () => {
    activeTurnControllerRef.current?.abort();
    activeTurnControllerRef.current = null;
    // A remounted surface must never inherit authorization from a cancelled
    // turn, even if the owning provider outlives this modal component.
    shisoRef.current.clearSaveAuthorization();
  }, []);

  const previewToken = imageState.preview?.token;
  const [securePreviewUrl, setSecurePreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setSecurePreviewUrl(null);
    if (!isOpen || previewToken === undefined) return;
    (async () => {
      const viaAdapter = await fetchGeneratedPreviewBytes(network, previewToken);
      if (cancelled || !viaAdapter) return;
      url = createTemporaryPreviewUrl(new Blob([viaAdapter.bytes.slice()], { type: viaAdapter.contentType }), 'shiso-image-preview');
      if (cancelled) {
        releaseTemporaryPreviewUrl(url);
        return;
      }
      setSecurePreviewUrl(url);
    })().catch(() => {
      /* bounded placeholder remains */
    });
    return () => {
      cancelled = true;
      if (url) releaseTemporaryPreviewUrl(url);
    };
  }, [isOpen, network, previewToken]);

  // UI-04: authenticated transient preview URL for the staged (pre-save)
  // working-recipe image. Only validated preview bytes become a temporary URL.
  const workingPreviewToken = workingRecipe?.stagedImage?.phase === 'preview'
    ? workingRecipe.stagedImage.preview?.token
    : undefined;
  const [draftSecurePreviewUrl, setDraftSecurePreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let url: string | null = null;
    setDraftSecurePreviewUrl(null);
    if (!isOpen || workingPreviewToken === undefined) return;
    (async () => {
      const viaAdapter = await fetchGeneratedPreviewBytes(network, workingPreviewToken);
      if (cancelled || !viaAdapter) return;
      url = createTemporaryPreviewUrl(new Blob([viaAdapter.bytes.slice()], { type: viaAdapter.contentType }), 'shiso-working-image-preview');
      if (cancelled) {
        releaseTemporaryPreviewUrl(url);
        return;
      }
      setDraftSecurePreviewUrl(url);
    })().catch(() => {
      /* bounded placeholder remains */
    });
    return () => {
      cancelled = true;
      if (url) releaseTemporaryPreviewUrl(url);
    };
  }, [isOpen, network, workingPreviewToken]);

  const stagedImageForDisplay = useMemo((): ShisoWorkingRecipeImageState | null => {
    const state = workingRecipe?.stagedImage ?? null;
    if (state === null) return null;
    const now = Date.now();
    if (
      state.phase === 'confirming'
      && state.quote?.confirmationExpiresAt !== undefined
      && state.quote.confirmationExpiresAt <= now
    ) {
      return {
        ...state,
        phase: 'idle',
        quote: undefined,
        message: 'The image confirmation expired before it was used. Nothing was generated. Try the image again for a fresh quote.',
        messageKind: 'error',
        conflict: 'PREVIEW_EXPIRED',
      };
    }
    const previewExpiresAt = (state.preview as { expiresAt?: unknown } | undefined)?.expiresAt;
    if (state.phase === 'preview' && typeof previewExpiresAt === 'number' && previewExpiresAt <= now) {
      return {
        ...state,
        phase: 'idle',
        preview: undefined,
        message: 'The image preview expired before it was saved. Nothing was saved. Try the image again for a fresh preview.',
        messageKind: 'error',
        conflict: 'PREVIEW_EXPIRED',
      };
    }
    return state;
  }, [workingRecipe?.stagedImage]);

  // R2-V1: when a confirmation or preview appears, bring the WHOLE approval
  // panel into view so the fixed composer can never hide Save / Regenerate /
  // Cancel. This only scrolls the conversation thread, never the page.
  useEffect(() => {
    if (!isOpen || imageState.phase === 'idle') return;
    const panel = imagePanelRef.current;
    if (!panel || typeof panel.scrollIntoView !== 'function') return;
    panel.scrollIntoView({ block: 'end', inline: 'nearest' });
  }, [isOpen, imageState.phase, securePreviewUrl]);

  const recipeContext = useShisoRecipeContext(activeRecipeForContext);
  const nutritionRowsMatchRecipe = recipeContext !== null &&
    recipeContext.ingredients.length === nutritionRows.length &&
    recipeContext.ingredients.every((ingredient, index) => ingredient.line_ref === nutritionRows[index]?.line_ref);
  const nutritionAvailable = nutritionSession !== null && nutritionRows.length > 0 && nutritionRowsMatchRecipe;
  // The authenticated loader returns its exact session before React necessarily
  // commits the corresponding prop update. Keep that same-turn handoff live;
  // every committed render still replaces it with the application state.
  const liveNutritionSessionRef = useRef<AdvancedNutritionSession | null>(nutritionSession);
  liveNutritionSessionRef.current = nutritionSession;
  // The same-turn bundle handoff intentionally initializes the independent
  // Chat review before React commits the card's session prop. That review is
  // the authoritative Chat review for this recipe until the card itself runs
  // an analysis. Keeping the owner explicit prevents a later card snapshot from
  // silently replacing the review that already holds the verified selections.
  const independentReviewActiveRef = useRef(false);
  const [independentReviewActive, setIndependentReviewActive] = useState(false);
  const activateIndependentReview = useCallback((active: boolean) => {
    independentReviewActiveRef.current = active;
    setIndependentReviewActive(active);
  }, []);
  useEffect(() => {
    activateIndependentReview(false);
  }, [activateIndependentReview, recipe?.id]);
  const independentSnapshot = independentReviewActive ? getIndependentNutritionSnapshot?.() ?? null : null;
  const effectiveNutritionRows = independentSnapshot?.rows ?? nutritionRows;
  const effectiveNutritionContributions = independentSnapshot?.aiContributions ?? nutritionAiContributions;
  const effectiveNutritionAvailable = independentSnapshot !== null || nutritionAvailable;
  const nutritionCoverage = useMemo(
    () => effectiveNutritionAvailable
      ? deriveNutritionCoverage(effectiveNutritionRows, effectiveNutritionContributions)
      : deriveNutritionCoverage([]),
    [effectiveNutritionAvailable, effectiveNutritionRows, effectiveNutritionContributions]
  );
  const effectiveNutritionSummary = effectiveNutritionAvailable ? nutritionCoverageSummary(nutritionCoverage) : null;
  const workingStateNote = useMemo(() => {
    const parts: string[] = [];
    if (shiso.workingRecipe !== null && shiso.workingRecipe.unsaved) {
      const changes = shiso.workingRecipe.changes.slice(-3).join('; ');
      parts.push(
        `Unsaved working recipe: ${shiso.workingRecipe.change_count} change` +
          `${shiso.workingRecipe.change_count === 1 ? '' : 's'}` +
          `${changes ? ` (${changes})` : ''}.`,
      );
    }
    if (nutritionUnsaved) parts.push('The Advanced Nutrition working review is unsaved.');
    return parts.join(' ').slice(0, 400);
  }, [shiso.workingRecipe, nutritionUnsaved]);

  // ACI-03: the current editable draft is the single working-recipe record's
  // draft. It stays in memory until an explicit save.
  const draftForTools = createdDraft;
  // H-2: the tool context exposes LIVE getters. The turn loop executes tools
  // between awaits, and an authorized edit applied mid-turn changes the recipe
  // and the nutrition review; the NEXT tool in the same turn must observe the
  // updated state rather than a stale snapshot captured at send time.
  const latest = useRef({
    catalogueStatus: nutritionBundleStatus,
    session: liveNutritionSessionRef.current,
    recipeContext,
    nutritionAvailable,
    nutritionRows,
    nutritionReviewRows,
    nutritionAiContributions,
    nutritionSummary,
    nutritionUnsaved,
    nutritionPreview: shiso.snapshot?.preview ?? null,
    nutritionWorkingApplied: shiso.workingRecipe?.nutrition_unsaved === true,
    recipeDigest: shiso.snapshot?.recipeDigest ?? null,
    recipeKey: shiso.snapshot?.recipeKey ?? null,
    sessionIdentity: shiso.snapshot?.sessionIdentity ?? null,
    reviewIdentity: shiso.snapshot?.reviewIdentity,
    reviewRevision: shiso.snapshot?.reviewRevision ?? null,
    researchEligibleRefs: shiso.snapshot?.researchEligibleRefs ?? [],
    brandedEligibleRefs: shiso.snapshot?.brandedEligibleRefs ?? [],
    nutrientCoverage: shiso.snapshot?.nutrientCoverage ?? [],
    nutrientSupplements: shiso.snapshot?.nutrientSupplements ?? [],
    canEdit: shiso.canApplyIngredientEdits,
    canCorrect: shiso.canApplyNutritionCorrections,
    canSave: shiso.canSaveWorkingRecipe,
    loadNutritionBundle,
  });
  latest.current = {
    catalogueStatus: nutritionBundleStatus,
    session: liveNutritionSessionRef.current,
    recipeContext,
    nutritionAvailable,
    nutritionRows,
    nutritionReviewRows,
    nutritionAiContributions,
    nutritionSummary,
    nutritionUnsaved,
    nutritionPreview: shiso.snapshot?.preview ?? null,
    nutritionWorkingApplied: shiso.workingRecipe?.nutrition_unsaved === true,
    recipeDigest: shiso.snapshot?.recipeDigest ?? null,
    recipeKey: shiso.snapshot?.recipeKey ?? null,
    sessionIdentity: shiso.snapshot?.sessionIdentity ?? null,
    reviewIdentity: shiso.snapshot?.reviewIdentity,
    reviewRevision: shiso.snapshot?.reviewRevision ?? null,
    researchEligibleRefs: shiso.snapshot?.researchEligibleRefs ?? [],
    brandedEligibleRefs: shiso.snapshot?.brandedEligibleRefs ?? [],
    nutrientCoverage: shiso.snapshot?.nutrientCoverage ?? [],
    nutrientSupplements: shiso.snapshot?.nutrientSupplements ?? [],
    canEdit: shiso.canApplyIngredientEdits,
    canCorrect: shiso.canApplyNutritionCorrections,
    canSave: shiso.canSaveWorkingRecipe,
    loadNutritionBundle,
  };

  /**
   * TKC-NSR-01-F1: application-owned active nutrition task continuity.
   * The stored binding is ephemeral (never restored from conversation findings)
   * and is compared byte-for-byte with this LIVE context before any automatic
   * follow-up can execute.
   */
  const currentNutritionTaskLive = (): ShisoNutritionTaskLiveContext | null => {
    const status = vaultCapabilities?.getStatus();
    const independent = getIndependentNutritionSnapshot?.() ?? null;
    const published = shisoRef.current.snapshot;
    const cardReview = shisoRef.current.getNutritionReviewState?.() ?? null;
    const cardState = cardReview?.state ?? null;
    const recipeKeyNow = independent?.recipeKey
      ?? published?.recipeKey
      ?? cardState?.recipeKey
      ?? '';
    const sessionIdentityNow = independent?.sessionIdentity
      ?? published?.sessionIdentity
      ?? cardState?.sessionIdentity
      ?? '';
    const cardReviewRevision = cardState
      ? cookingReviewSourceRevision(cardState, recipeKeyNow)
      : '';
    const reviewRevision = independent?.reviewRevision
      ?? published?.reviewRevision
      ?? (cardReviewRevision.length > 0 ? `card:${cardReviewRevision}` : '');
    const reviewIdentity = independent?.reviewIdentity
      ?? published?.reviewIdentity
      ?? '';
    const recipeDigest = independent?.recipeDigest
      ?? published?.recipeDigest
      ?? cardState?.preview?.ingredient_digest
      ?? '';
    const workingRecord = workingRecipeRef.current;
    const workingRecipeRevision = workingRecord === null
      ? 'none'
      : `${workingRecord.id}:${workingRecord.revision}:${workingRecord.saveStatus}:${workingRecord.savedRecipe === null ? 'unsaved' : 'saved'}`;
    return {
      conversationKey,
      conversationGeneration: conversationGenerationRef.current,
      vaultId: status?.vault_id ?? '',
      vaultScope: draftVaultScopeRef.current,
      vaultLifecycle: liveVaultLifecycle(),
      recipeIdentity: recipeContext?.identity
        ?? latest.current.recipeContext?.identity
        ?? recipeIdentityOf(recipe),
      recipeKey: recipeKeyNow,
      sessionIdentity: sessionIdentityNow,
      reviewIdentity,
      reviewRevision,
      cardReviewRevision,
      recipeDigest,
      savedNutritionFingerprint: recipe ? nutritionFingerprint(recipe as unknown as ObsidianRecipe) : '',
      workingRecipeRevision,
    };
  };
  const currentNutritionTaskLiveRef = useRef(currentNutritionTaskLive);
  currentNutritionTaskLiveRef.current = currentNutritionTaskLive;

  // ACI-03: one draft-bound capability owner. It remains UNSAVED and only
  // becomes a Vault record when the user explicitly saves the draft.
  const draftCapabilities = useShisoDraftCapabilities({
    draft: draftForTools,
    provenance: createdProvenance,
    session: nutritionSession,
    loadBundle: async () => {
      if (liveNutritionSessionRef.current !== null) return liveNutritionSessionRef.current;
      const loader = latest.current.loadNutritionBundle;
      return loader === undefined ? null : loader();
    },
    onDraftChanged: (next) => {
      reviseWorkingRecipe({
        draft: next,
        prior: workingRecipeRef.current?.prior ?? null,
      });
    },
  });

  const discoveryScopeStillCurrent = useCallback((input: {
    readonly conversationKey: string;
    readonly generation: number;
    readonly vaultScope: string;
    readonly lifecycle: string;
  }): boolean => (
    (loadedConversationKeyRef.current === null || loadedConversationKeyRef.current === input.conversationKey)
    && conversationGenerationRef.current === input.generation
    && draftVaultScopeRef.current === input.vaultScope
    && liveVaultLifecycleRef.current() === input.lifecycle
  ), []);

  /**
   * KCI-01 recipe discovery port. Calls the provider-backed discovery transport,
   * then registers the provider-cited candidates ONLY when the originating
   * conversation/Vault/lifecycle/turn is still current and not cancelled.
   */
  const discoverRecipesPort = useCallback<NonNullable<ShisoToolContext['discoverRecipes']>>(async ({
    query,
    maxResults,
    signal,
  }) => {
    const scope = {
      conversationKey,
      generation: conversationGenerationRef.current,
      vaultScope: draftVaultScopeRef.current,
      lifecycle: liveVaultLifecycleRef.current(),
    };
    const requestedAuthor = turnAuthorMismatchAcceptanceRef.current?.accepted
      ? undefined
      : activeRecipeDiscoveryObjectiveRef.current?.requested_author
        ?? parseRequestedRecipeAuthor(activeTurnUserMessageRef.current)?.display_name;
    const result = await requestRecipeDiscovery({
      network,
      query,
      ...(maxResults !== undefined ? { maxResults } : {}),
      ...(requestedAuthor ? { requestedAuthor } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
    if (signal?.aborted) {
      return { ok: false, code: 'cancelled', message: 'Recipe discovery was cancelled. No candidate was accepted.', query };
    }
    if (!discoveryScopeStillCurrent(scope)) {
      return {
        ok: false,
        code: 'cancelled',
        message: 'The conversation or Vault changed before discovery completed. No candidate was accepted or imported.',
        query,
      };
    }
    if (result.ok === true) {
      pendingAuthorMismatchRef.current = null;
      turnAuthorMismatchAcceptanceRef.current = null;
      for (const candidate of result.candidates) {
        discoveryCandidatesRef.current.set(candidate.candidate_id, {
          candidate,
          conversationKey: scope.conversationKey,
          vaultScope: scope.vaultScope,
          vaultLifecycle: scope.lifecycle,
          query: result.query,
          discoveryRoute: result.discovery_route,
          requestedAuthor: result.requested_author ?? requestedAuthor ?? null,
        });
      }
      // Bounded conversation-local registry; evict oldest entries beyond 30.
      while (discoveryCandidatesRef.current.size > 30) {
        const oldest = discoveryCandidatesRef.current.keys().next().value;
        if (typeof oldest !== 'string') break;
        discoveryCandidatesRef.current.delete(oldest);
      }
    }
    return result;
  }, [conversationKey, discoveryScopeStillCurrent, network]);
  discoverRecipesPortRef.current = discoverRecipesPort;

  /**
   * KCI-01 recipe import port. Resolves an application-discovered candidate_id
   * or validates a direct owner-supplied URL, then runs the EXISTING Recipe
   * Grabber extraction route and installs an UNSAVED imported working recipe.
   * It never overwrites an existing unsaved working draft and never persists.
   */
  const importRecipePort = useCallback<NonNullable<ShisoToolContext['importRecipe']>>(async ({
    candidateId,
    url,
    signal,
    requireComplete,
  }) => {
    const scope = {
      conversationKey,
      generation: conversationGenerationRef.current,
      vaultScope: draftVaultScopeRef.current,
      lifecycle: liveVaultLifecycleRef.current(),
    };
    const reject = (
      code: string,
      message: string,
      status: 'rejected' | 'failed' | 'cancelled' = 'rejected',
    ): ShisoRecipeImportOutcome => ({ ok: false, status, code, message, saved: false });
    const replacement = activeRecipeDiscoveryObjectiveRef.current?.replacement;
    const replacing = workingRecipeRef.current;
    const mayReplace = () => Boolean(replacement?.authorized && replacing?.imported
      && replacing.id === replacement.id && replacing.revision === replacement.revision
      && replacing.saveStatus === 'unsaved' && workingRecipeRef.current === replacing && candidateId);
    const hasUnsavedWorking = (): boolean => {
      const record = workingRecipeRef.current;
      return record !== null && record.savedRecipe === null;
    };
    if (hasUnsavedWorking() && !mayReplace()) {
      return reject(
        'existing_working_recipe',
        'An unsaved working recipe already exists. Save or discard it before importing another recipe; nothing was overwritten.',
      );
    }
    const pendingMismatch = pendingAuthorMismatchRef.current;
    const pendingMismatchCurrent = pendingMismatch !== null
      && pendingMismatch.conversationKey === scope.conversationKey
      && pendingMismatch.generation === scope.generation
      && pendingMismatch.vaultScope === scope.vaultScope
      && pendingMismatch.lifecycle === scope.lifecycle;
    const turnAcceptance = pendingMismatchCurrent ? turnAuthorMismatchAcceptanceRef.current : null;
    const acceptance = pendingMismatchCurrent && turnAcceptance?.accepted ? turnAcceptance : null;
    // A named author in the CURRENT owner message is also a live constraint
    // (for example selecting a candidate on a later turn). Explicit mismatch
    // acceptance is excluded so it cannot rewrite the originating constraint.
    const turnRequestedAuthor = turnAuthorMismatchAcceptanceRef.current?.accepted
      ? null
      : activeRecipeDiscoveryObjectiveRef.current?.requested_author
        ?? parseRequestedRecipeAuthor(activeTurnUserMessageRef.current)?.display_name
        ?? null;

    let targetUrl: string | null = null;
    let originCandidate: DiscoveryCandidateRegistryEntry | undefined;
    let requestedAuthor: string | null = null;
    if (candidateId !== undefined) {
      const entry = discoveryCandidatesRef.current.get(candidateId);
      if (
        entry === undefined
        || entry.conversationKey !== scope.conversationKey
        || entry.vaultScope !== scope.vaultScope
        || entry.vaultLifecycle !== scope.lifecycle
      ) {
        return reject(
          'candidate_not_found',
          'That result is unavailable in this conversation and Vault. Nothing was imported.',
        );
      }
      originCandidate = entry;
      targetUrl = entry.candidate.url;
      requestedAuthor = turnRequestedAuthor ?? entry.requestedAuthor ?? null;
    } else if (url !== undefined) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return reject('recipe_import_rejected', 'A valid recipe http(s) URL is required. Nothing was imported.');
      }
      if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        || !parsed.hostname
        || parsed.username
        || parsed.password
        || url.length > 2048
      ) {
        return reject('recipe_import_rejected', 'A valid http(s) recipe URL without credentials is required. Nothing was imported.');
      }
      const canonical = canonicalHttpUrl(url);
      if (!canonical) {
        return reject('recipe_import_rejected', 'The recipe URL is not valid. Nothing was imported.');
      }
      const matchingCandidate = [...discoveryCandidatesRef.current.values()].find((entry) =>
        entry.conversationKey === scope.conversationKey
        && entry.vaultScope === scope.vaultScope
        && entry.vaultLifecycle === scope.lifecycle
        && entry.candidate.url === canonical
      );
      if (matchingCandidate !== undefined) {
        originCandidate = matchingCandidate;
        targetUrl = matchingCandidate.candidate.url;
        requestedAuthor = turnRequestedAuthor ?? matchingCandidate.requestedAuthor ?? null;
      } else {
        const ownerMessages: string[] = [
          ...entriesRef.current
            .filter((entry) => entry.role === 'user')
            .map((entry) => entry.text),
          activeTurnUserMessageRef.current,
        ];
        const authorized = ownerMessages.some((text) =>
          extractOwnerRecipeUrls(text).some((ownerUrl) => ownerUrl === canonical),
        );
        if (!authorized) {
          return reject(
            'recipe_url_not_authorized',
            'That URL was not supplied by the owner in this conversation and is not an application-validated discovery candidate. Nothing was imported.',
          );
        }
        targetUrl = canonical;
        const pendingDirectMismatch = pendingMismatchCurrent && pendingMismatch.url === targetUrl;
        requestedAuthor = turnRequestedAuthor
          ?? (pendingDirectMismatch ? pendingMismatch.requested_author : null);
      }
    }
    if (targetUrl === null) {
      return reject('recipe_import_rejected', 'A candidate or direct recipe URL is required. Nothing was imported.');
    }
    if (activeRecipeDiscoveryObjectiveRef.current?.intent.requiresImport === false) {
      return reject('recipe_import_rejected', 'Choose a recipe to import first. Nothing was imported.');
    }
    const matchedCandidateId = originCandidate?.candidate.candidate_id;
    const acceptanceMatchesTarget = acceptance !== null
      && pendingMismatchCurrent
      && (
        (matchedCandidateId !== undefined && pendingMismatch.candidate_id === matchedCandidateId)
        || pendingMismatch.url === targetUrl
      );
    const fetched = await importRecipeFromUrl({
      network,
      url: targetUrl,
      ...(signal !== undefined ? { signal } : {}),
    });
    if (signal?.aborted) {
      return reject('cancelled', 'Recipe import was cancelled. Nothing was imported.', 'cancelled');
    }
    if (!discoveryScopeStillCurrent(scope)) {
      return reject(
        'recipe_import_rejected',
        'The conversation or Vault changed before the import completed. The late result was not used and nothing was imported.',
      );
    }
    if (fetched.ok !== true) {
      const failure = fetched as Extract<typeof fetched, { readonly ok: false }>;
      const failureCode = failure.code === 'WAF_PROTECTION_BLOCKED'
        ? 'recipe_source_blocked'
        : failure.code === 'NETWORK_ERROR' || failure.code === 'FETCH_TIMEOUT'
          ? 'recipe_source_unavailable'
          : failure.code === 'EXTRACTION_FAILED'
            || failure.code === 'INVALID_RESPONSE'
            || failure.code === 'SOURCE_TOO_LARGE'
            ? 'recipe_source_unsupported'
            : failure.code === 'PROVIDER_FAILURE'
              ? 'recipe_provider_failure'
              : 'recipe_import_rejected';
      return reject(
        failure.status === 'cancelled' ? 'cancelled' : failureCode,
        failure.message,
        failure.status,
      );
    }
    // Re-check at the mutation boundary: a concurrent draft must not be overwritten.
    if (hasUnsavedWorking() && !mayReplace()) {
      return reject(
        'existing_working_recipe',
        'An unsaved working recipe already exists. Save or discard it before importing another recipe; nothing was overwritten.',
      );
    }

    // KCI-01-F1: verify requested author against reliable extracted source
    // authorship evidence BEFORE presenting the recipe or binding any save grant.
    const evaluatedIdentity = evaluateRequestedAuthorIdentity(
      requestedAuthor,
      fetched.imported.authorEvidence,
    );
    let finalIdentity = evaluatedIdentity;
    const needsDifferentAuthorAcceptance = evaluatedIdentity.requested_author !== undefined
      && (evaluatedIdentity.status === 'missing'
        || evaluatedIdentity.status === 'ambiguous'
        || evaluatedIdentity.status === 'mismatch');
    if (needsDifferentAuthorAcceptance) {
      if (!acceptanceMatchesTarget) {
        const offer: ShisoAuthorMismatchOffer = {
          ...(originCandidate !== undefined
            ? { candidate_id: originCandidate.candidate.candidate_id }
            : { url: targetUrl }),
          requested_author: evaluatedIdentity.requested_author ?? requestedAuthor ?? '',
          extracted_authors: [...evaluatedIdentity.extracted_authors],
          ...(originCandidate !== undefined ? { source_name: originCandidate.candidate.source_name } : {}),
          status: evaluatedIdentity.status as 'missing' | 'ambiguous' | 'mismatch',
        };
        if (originCandidate !== undefined && candidateId !== undefined) {
          discoveryCandidatesRef.current.set(candidateId, { ...originCandidate, authorMismatch: offer });
        }
        pendingAuthorMismatchRef.current = {
          ...offer,
          conversationKey: scope.conversationKey,
          generation: scope.generation,
          vaultScope: scope.vaultScope,
          lifecycle: scope.lifecycle,
        };
        const extractedLabel = evaluatedIdentity.extracted_authors.length > 0
          ? evaluatedIdentity.extracted_authors.join(', ')
          : 'no reliable source author';
        const message = evaluatedIdentity.status === 'mismatch'
          ? `The extracted page is attributed to ${extractedLabel}, not the requested author ${evaluatedIdentity.requested_author}. Nothing was imported or saved, and it was not presented as the requested recipe. You can choose another result or explicitly accept this different recipe.`
          : evaluatedIdentity.status === 'ambiguous'
            ? `Reliable source authorship for ${evaluatedIdentity.requested_author} is ambiguous or inconsistent (source evidence: ${extractedLabel}). Nothing was imported or saved. You can choose another result or explicitly accept a different recipe.`
            : `Reliable source authorship could not be established for the requested author ${evaluatedIdentity.requested_author}. Nothing was imported or saved. You can choose another result or explicitly accept a different recipe.`;
        return reject(
          evaluatedIdentity.status === 'mismatch' ? 'recipe_author_mismatch' : 'recipe_author_unverified',
          message,
        );
      }
      finalIdentity = {
        ...evaluatedIdentity,
        status: 'accepted_different',
        accepted_different: true,
      };
      if (originCandidate !== undefined && candidateId !== undefined) {
        const { authorMismatch: _mismatch, ...rest } = originCandidate;
        discoveryCandidatesRef.current.set(candidateId, rest);
      }
      pendingAuthorMismatchRef.current = null;
      turnAuthorMismatchAcceptanceRef.current = null;
    } else if (evaluatedIdentity.status === 'verified_match' || evaluatedIdentity.status === 'not_constrained') {
      if (originCandidate !== undefined && candidateId !== undefined && originCandidate.authorMismatch !== undefined) {
        const { authorMismatch: _mismatch, ...rest } = originCandidate;
        discoveryCandidatesRef.current.set(candidateId, rest);
      }
      if (pendingMismatchCurrent && (
        (matchedCandidateId !== undefined && pendingMismatch.candidate_id === matchedCandidateId)
        || pendingMismatch.url === targetUrl
      )) {
        pendingAuthorMismatchRef.current = null;
      }
      if (acceptanceMatchesTarget) turnAuthorMismatchAcceptanceRef.current = null;
    }

    if (replacement?.authorized && (!mayReplace() || fetched.imported.sourceUrl === replacing?.imported?.origin.sourceUrl
      || fetched.imported.recipe.title.trim().toLowerCase() === replacing?.draft.title.trim().toLowerCase())) {
      return reject('existing_working_recipe', 'I could not verify a different recipe for this draft. Your draft is unchanged.');
    }
    if ((requireComplete === true || replacement?.authorized) && fetched.imported.extractionStatus === 'incomplete') {
      const issues = fetched.imported.extractionIssues.length > 0
        ? fetched.imported.extractionIssues.join('; ')
        : 'missing ingredients or cooking instructions';
      return reject(
        'incomplete_extraction',
        `"${fetched.imported.recipe.title}" did not extract as a complete recipe (${issues}). This automatic discovery candidate was not imported or saved.`,
      );
    }

    const origin: ShisoImportedRecipeOrigin = {
      kind: originCandidate !== undefined ? 'discovery_candidate' : 'direct_url',
      requestedUrl: targetUrl,
      sourceUrl: fetched.imported.sourceUrl,
      ...(originCandidate !== undefined
        ? {
            candidateId: originCandidate.candidate.candidate_id,
            candidateTitle: originCandidate.candidate.title,
            candidateSourceName: originCandidate.candidate.source_name,
            ...(originCandidate.candidate.selection_note
              ? { selectionNote: originCandidate.candidate.selection_note }
              : {}),
            discoveryRoute: originCandidate.discoveryRoute,
          }
        : {}),
    };
    const { imported, draft } = createImportedWorkingState({
      imported: fetched.imported,
      origin,
      authorIdentity: finalIdentity,
    });
    creationTaskRef.current = null;
    pendingCreationSaveOfferRef.current = null;
    creationOriginRecipeIdRef.current = recipe?.id ?? null;
    workingImageControllerRef.current?.close();
    const record = createWorkingRecipeRecord({
      id: `wr-${++workingRecipeSequenceRef.current}`,
      conversationKey,
      vaultScope: scope.vaultScope,
      draft,
      provenance: {
        generated: true,
        providerId: 'recipe-grabber',
        model: fetched.imported.extractionMethod ?? 'source-extraction',
      },
      task: null,
      taskRequestedDish: null,
      imageRequested: false,
      prior: null,
      imported,
    });
    setWorkingRecipeState(record);
    // Keep the live render refs authoritative for the rest of this same turn
    // (for example a deterministic save_working_recipe completion immediately
    // after an authorized import), before React commits the next render.
    createdDraftRef.current = draft;
    createdProvenanceRef.current = record.provenance;
    createdEditGenerationRef.current = record.revision;
    bindCreationSaveGrantToImportedRecord(record, draft);
    const choices = imported.ingredientChoices.map((choice) => ({
      label: choice.label,
      options: choice.options.map((option) => ({
        label: option.label,
        ingredient_count: option.ingredients.length,
      })),
    }));
    return {
      ok: true,
      status: imported.extractionStatus === 'incomplete' ? 'incomplete' : 'imported',
      message: imported.extractionStatus === 'incomplete'
        ? `Imported "${imported.recipe.title}" as an incomplete UNSAVED working recipe requiring review.`
        : `Imported "${imported.recipe.title}" into an UNSAVED working recipe.`,
      working_recipe_id: record.id,
      ...(originCandidate !== undefined ? { candidate_id: originCandidate.candidate.candidate_id } : {}),
      source_url: origin.sourceUrl,
      ...(imported.sourceAttribution ? { source_attribution: imported.sourceAttribution } : {}),
      title: imported.recipe.title,
      ...(imported.recipe.yieldLabel ? { yield_label: imported.recipe.yieldLabel } : {}),
      servings: imported.recipe.servings ?? null,
      ingredient_count: imported.recipe.ingredients.length,
      step_count: imported.recipe.instructions.length,
      extraction_status: imported.extractionStatus,
      extraction_issues: imported.extractionIssues,
      ingredient_choices: choices,
      requires_review: imported.extractionStatus === 'incomplete',
      requires_choices: imported.ingredientChoices.length > 0,
      ...(finalIdentity.requested_author ? { requested_author: finalIdentity.requested_author } : {}),
      ...(finalIdentity.extracted_authors[0] ? { extracted_author: finalIdentity.extracted_authors[0] } : {}),
      author_verification: finalIdentity.status,
      saved: false,
    };
  }, [bindCreationSaveGrantToImportedRecord, conversationKey, discoveryScopeStillCurrent, network, recipe?.id, setWorkingRecipeState]);
  importRecipePortRef.current = importRecipePort;

  // A select_vault_recipe tool can run immediately before React commits the
  // selected recipe prop. Read the capability's bounded, application-derived
  // selection for that short handoff window; the normal prop remains the UI
  // authority after the render completes.
  const currentToolRecipe = () => latest.current.recipeContext
    ?? (prohibitVaultAccessRef.current ? null : selectedVaultRecipeContext(vaultCapabilities));

  /** Same-turn imported working recipe fallback before React commits a render. */
  const liveImportedRecipeToolView = () => {
    const record = workingRecipeRef.current;
    if (record === null || record.imported === undefined) return null;
    const recipe = record.imported.recipe;
    return {
      identity: record.id,
      title: recipe.title,
      ...(recipe.description ? { description: recipe.description } : {}),
      servings: recipe.servings ?? null,
      category: recipe.category,
      cuisine: recipe.cuisine,
      difficulty: recipe.difficulty,
      tags: recipe.tags,
      ...(recipe.prepTime ? { prepTime: recipe.prepTime } : {}),
      ...(recipe.cookTime ? { cookTime: recipe.cookTime } : {}),
      ...(recipe.totalTime ? { totalTime: recipe.totalTime } : {}),
      ingredients: recipe.ingredients.map((ingredient) => ({
        text: ingredient.original,
        name: ingredient.name,
        amount: ingredient.amount ?? null,
        ...(ingredient.unit ? { unit: ingredient.unit } : {}),
        ...(ingredient.note ? { preparation: ingredient.note } : {}),
        line_ref: null,
      })),
      instructions: recipe.instructions.map((step) => ({ text: step.text })),
    };
  };

  const describeNutritionContributions = useCallback((additions: readonly AiNutrientContribution[]) => {
    const current = latest.current;
    const addedRefs = new Set(additions.map((line) => line.line_ref));
    const all = [
      ...additions,
      ...current.nutritionAiContributions.filter((line) => !addedRefs.has(line.line_ref)),
    ];
    const coverage = current.nutritionAvailable
      ? deriveNutritionCoverage(current.nutritionRows, all)
      : deriveNutritionCoverage([]);
    const usableAdded = coverage.lines.filter((line) => addedRefs.has(line.line_ref) && line.contribution).length;
    const detail = usableAdded > 0
      ? `${usableAdded} new usable contribution(s) are included.`
      : 'No new contribution supplied usable known nutrients; remaining gaps stay unresolved.';
    return { coverage, usableAdded, message: `${nutritionCoverageSummary(coverage)} ${detail}` };
  }, []);

  // The mounted card owns the unsaved working revision; the independent review
  // owns the canonical revision. Choosing by revision, not by whichever
  // snapshot happened to publish last, removes the parallel-load race.
  const workingCopyUnsaved = shiso.workingRecipe !== null && shiso.workingRecipe.unsaved;
  const toolContext = useMemo<ShisoToolContext>(
    () => ({
      preferIndependentNutritionOwner: runIndependentNutritionAnalysis !== undefined,
      vault: vaultCapabilities,
      kitchen,
      onVaultRecipeSelected,
      get catalogueStatus() {
        return latest.current.catalogueStatus;
      },
      get session() {
        return liveNutritionSessionRef.current;
      },
      get recipe() {
        const draftRecipe = draftCapabilities.getRecipeContext();
        if (draftRecipe !== null) return draftRecipe;
        const importedView = liveImportedRecipeToolView();
        if (importedView !== null) return importedView;
        return currentToolRecipe();
      },
      get nutrition() {
        if (draftForTools !== null) return draftCapabilities.getNutritionContext();
        const current = latest.current;
        const independent = getIndependentNutritionSnapshot?.();
        const workingApplied =
          isNutritionWorkingCopyApplied?.() ?? current.nutritionWorkingApplied;
        const independentWithApplyState = independent !== null && independent !== undefined
          ? { ...independent, workingCopyApplied: workingApplied }
          : null;
        // The applied working draft is the authority while it exists. The
        // independent review owner is the live projection of that draft; a
        // card snapshot can still describe the pre-correction revision, or it
        // can have matching rows without the calculated preview. Either way it
        // must not shadow the independent review's working nutrition.
        if (
          independentWithApplyState !== null &&
          (
            workingApplied ||
            independentReviewActiveRef.current ||
            !current.nutritionAvailable ||
            current.nutritionPreview == null
          )
        ) {
          return independentWithApplyState;
        }
        return current.nutritionAvailable
          ? {
              rows: current.nutritionRows,
              reviewRows: current.nutritionReviewRows,
              aiContributions: current.nutritionAiContributions,
              summary: current.nutritionAvailable
                ? nutritionCoverageSummary(deriveNutritionCoverage(current.nutritionRows, current.nutritionAiContributions))
                : null,
              unsaved: current.nutritionUnsaved,
              workingCopyApplied: workingApplied,
              recipeDigest: current.recipeDigest,
              recipeKey: current.recipeKey,
              sessionIdentity: current.sessionIdentity,
              reviewIdentity: current.reviewIdentity,
              reviewRevision: current.reviewRevision,
              nutrientCoverage: current.nutrientCoverage,
              nutrientSupplements: current.nutrientSupplements,
              preview: current.nutritionPreview,
            }
          : null;
      },
      // NUT-INTEL-01-LA1-F1: the live canonical COMMITTED recipe. The applied
      // working draft is projected separately by the working-review path; the
      // application still owns every write. The port is
      // absent — not a null-returning stub — on surfaces that do not own it, so
      // the legacy no-review behavior remains intact there.
      ...(getSavedNutritionRecipe !== undefined
        ? {
            getSavedNutritionRecipe() {
              return getSavedNutritionRecipe();
            },
          }
        : {}),
      ...(getSavedNutritionRecipeIdentity !== undefined
        ? {
            getSavedNutritionRecipeIdentity() {
              return getSavedNutritionRecipeIdentity();
            },
          }
        : {}),
      // Lets Shiso run the REAL Advanced Nutrition analysis through its owner.
      // Recipe-detail/nutrition surfaces register the card owner. Global SHISO
      // has no mounted card, so the application shell supplies the same Phase 4
      // analyzer/calculator through a read-only handoff instead of requiring a
      // manual modal open.
      runAnalysis: async (signal) => {
        if (draftForTools !== null) return draftCapabilities.analyze(signal);
        const currentRecipe = currentToolRecipe();
        // NSR-01: one synchronous application-owned nutrition review is the
        // authority for every SHISO turn, including when the visible card is
        // open. The mounted card's reducer state can lag behind an accepted
        // contribution within the same turn; driving Apply from that stale
        // React snapshot produced a verified save of the pre-completion
        // (5/15) block while the reply reported 15/15. Seed the synchronous
        // owner from the card's current state so reviewed selections survive.
        if (
          runIndependentNutritionAnalysis !== undefined &&
          currentRecipe !== null &&
          liveNutritionSessionRef.current !== null
        ) {
          activateIndependentReview(true);
          const cardReview = shiso.getNutritionReviewState?.() ?? null;
          return runIndependentNutritionAnalysis(
            currentRecipe,
            liveNutritionSessionRef.current,
            signal,
            cardReview ?? undefined,
          );
        }
        activateIndependentReview(false);
        return shisoRef.current.runAnalysis();
      },
      runAiNutrition: async (signal, options) => {
        const currentRecipe = draftCapabilities.getRecipeContext() ?? currentToolRecipe();
        if (!currentRecipe || currentRecipe.servings === null || currentRecipe.ingredients.length === 0) return { ok: false, message: 'Recipe ingredients or servings are unavailable.' };
        const requestSnapshot = JSON.stringify({ title: currentRecipe.title, servings: currentRecipe.servings, ingredients: currentRecipe.ingredients, instructions: currentRecipe.instructions });
        const response = await network.post<{ ok?: boolean; code?: string; reason?: string; recipe_digest?: string; contributions?: unknown }>(
          '/api/shiso/nutrition',
          {
            recipe: { title: currentRecipe.title, servings: currentRecipe.servings, ingredients: currentRecipe.ingredients.map((i) => ({ line_ref: i.line_ref, text: i.text })), instructions: currentRecipe.instructions.map((i) => i.text) },
            ...(options?.targetLineRefs && options.targetLineRefs.length > 0
              ? { target_line_refs: options.targetLineRefs }
              : {}),
            ...(options?.nutrientGapFocus && options.nutrientGapFocus.length > 0
              ? { nutrient_gap_focus: options.nutrientGapFocus }
              : {}),
          },
          { ...(await buildAiSelectionRequestOptions()), ...(signal ? { signal } : {}) },
        );
        if (signal?.aborted) return { ok: false, message: 'Nutrition estimation was cancelled.' };
        const stillCurrent = draftCapabilities.getRecipeContext() ?? currentToolRecipe();
        if (!stillCurrent || JSON.stringify({ title: stillCurrent.title, servings: stillCurrent.servings, ingredients: stillCurrent.ingredients, instructions: stillCurrent.instructions }) !== requestSnapshot) return { ok: false, message: 'The recipe changed while SHISO was calculating; no stale estimate was used.' };
        if (!response.ok || response.data?.ok !== true || !response.data.recipe_digest) return { ok: false, message: shisoNutritionFailureMessage(response.data?.code, response.data?.reason) };
        const checked = validateAiNutrientContributions(response.data.contributions, {
          recipe_digest: response.data.recipe_digest,
          line_refs: currentRecipe.ingredients.map((i) => i.line_ref ?? '').filter(Boolean),
          line_text_by_ref: Object.fromEntries(currentRecipe.ingredients.filter((i) => i.line_ref).map((i) => [i.line_ref!, i.text])),
          instructions: currentRecipe.instructions.map((step) => step.text),
          requireExclusionContext: true,
        });
        if (!checked.ok) return { ok: false, message: 'The AI nutrition response did not match the current recipe.' };
        if (options?.apply !== false) {
          const correctionOwnsReview = hasPendingNutritionCorrection?.() === true;
          const independentReview = getIndependentNutritionSnapshot?.();
          const independentReviewAvailable = independentReview !== null && independentReview !== undefined;
          let accepted = false;
          if (draftForTools !== null) {
            accepted = draftCapabilities.accept(checked.contributions);
          } else if (correctionOwnsReview) {
            accepted = independentReviewAvailable
              ? acceptIndependentNutrition?.(checked.contributions) ?? false
              : false;
          } else {
            // The owner that the current turn actually initialized decides.
            // Otherwise try the registered card, then the independent review.
            if (independentReviewActiveRef.current && independentReviewAvailable) {
              accepted = acceptIndependentNutrition?.(checked.contributions) ?? false;
            } else {
              accepted = shisoRef.current.canAcceptAiNutrition
                ? shisoRef.current.acceptAiNutrition(checked.contributions)
                : false;
              if (!accepted && independentReviewAvailable) {
                accepted = acceptIndependentNutrition?.(checked.contributions) ?? false;
              }
            }
          }
          if (!accepted) return { ok: false, message: 'The application-owned nutrition review is not available for this recipe; the estimate was not applied.' };
        }
        return { ok: true, contributions: checked.contributions, totals: sumAiNutrientContributions(checked.contributions) };
      },
      // SINC-3: the EXISTING bounded source ports. These are the same transports
      // the Advanced Nutrition UI calls; Shiso only orchestrates them over the
      // explicit unresolved lines. No new provider, endpoint, or scoring path.
      searchBrandedFoods: async ({ lineRef, query, signal }) => {
        const result = await requestUsdaBrandedFoodLookup({
          network,
          lineRef,
          query,
          ...(signal !== undefined ? { signal } : {}),
        });
        if (result.ok === true) {
          return { ok: true, candidates: result.candidates, message: result.message };
        }
        return { ok: false, code: (result as { code?: string }).code, message: result.message };
      },
      researchNutrition: async ({ targets, lineRefs, lineTextByRef, signal }) => {
        const result = await requestNutritionWebResearch({
          network,
          targets,
          lineRefs,
          lineTextByRef,
          ...(signal !== undefined ? { signal } : {}),
        });
        if (result.ok === true) {
          return { ok: true, contributions: result.contributions, sources: result.sources, skipped: result.skipped, message: result.message };
        }
        return { ok: false, code: (result as { code?: string }).code, message: result.message, skipped: result.skipped };
      },
      researchCulinary: async ({ question, aspects, context, signal }) => requestCulinaryResearch({
        network,
        question,
        ...(aspects !== undefined ? { aspects } : {}),
        ...(context !== undefined ? { context } : {}),
        ...(signal !== undefined ? { signal } : {}),
      }),
      acceptNutritionContributions: (contributions, supplements) => {
        if (draftForTools !== null) return draftCapabilities.accept(contributions, supplements);
        const correctionOwnsReview = hasPendingNutritionCorrection?.() === true;
        const independentReview = getIndependentNutritionSnapshot?.();
        // The ACTIVE review owner decides. A mounted card is not necessarily the
        // open review: global chat can initialize the independent review while
        // the card remains registered. Prefer the independent owner when it is
        // active, or when a pending correction already owns the revision.
        if (independentReviewActiveRef.current || correctionOwnsReview) {
          // Once the synchronous owner is active for this turn, a rejection is
          // authoritative. Falling through to the mounted card here would split
          // one nutrition revision across two owners again.
          return independentReview !== null && independentReview !== undefined
            ? acceptIndependentNutrition?.(contributions, supplements) ?? false
            : false;
        }
        // Try the active card review first; an applier whose dialog has closed
        // may return false without mutating anything. The independent review
        // created by this conversation is the fallback.
        const cardAccepted = shisoRef.current.canAcceptAiNutrition
          ? shisoRef.current.acceptAiNutrition(contributions, supplements)
          : false;
        if (cardAccepted) return true;
        return independentReview !== null && independentReview !== undefined
          ? acceptIndependentNutrition?.(contributions, supplements) ?? false
          : false;
      },
      get researchEligibleRefs() {
        return latest.current.researchEligibleRefs;
      },
      get brandedEligibleRefs() {
        return latest.current.brandedEligibleRefs;
      },
      // H-2: the ACTUAL edit/save/correction ports, resolved at call time. When
      // the owning surface is not mounted the ports are ABSENT, and the
      // capability reports that honestly instead of pretending.
      get applyIngredientEdits() {
        if (draftForTools !== null) {
          return draftCapabilities.canEdit()
            ? (edits: Parameters<NonNullable<ShisoToolContext['applyIngredientEdits']>>[0]) =>
                draftCapabilities.applyEdits(edits)
            : undefined;
        }
        return latest.current.canEdit
          ? (edits: Parameters<NonNullable<ShisoToolContext['applyIngredientEdits']>>[0]) =>
              shisoRef.current.applyIngredientEdits(edits)
          : undefined;
      },
      get scaleRecipe() {
        if (draftForTools !== null) return undefined;
        if (!shisoRef.current.canScaleRecipe) return undefined;
        return (input: Parameters<NonNullable<ShisoToolContext['scaleRecipe']>>[0]) =>
          shisoRef.current.scaleRecipe(input);
      },
      get applyNutritionCorrections() {
        return shisoRef.current.canApplyNutritionCorrections
          ? (lineRefs: Parameters<NonNullable<ShisoToolContext['applyNutritionCorrections']>>[0]) =>
              shisoRef.current.applyNutritionCorrections(lineRefs)
          : undefined;
      },
      get applyNutritionSourceSelection() {
        const cardOwnerAvailable = shisoRef.current.canApplyNutritionSourceSelection;
        const independent = getIndependentNutritionSnapshot?.() ?? null;
        // A recipe card can register its selection capability before its own
        // review exists. The published `nutritionAvailable` snapshot is the
        // authority that says the card review is the active one. When the review
        // was initialized through the independent Chat owner, that owner must
        // also receive every selection; otherwise the next turn reads a review
        // that never saw them and coverage silently regresses.
        // The Advanced Nutrition surface is the only entry point whose visible
        // owner is the mounted card. Recipe/global/create chat must use the
        // independent review, whose state is synchronous within the turn, so a
        // later tool in the SAME turn never reads a stale published snapshot.
        const preferIndependent = independent !== null
          && (
            independentReviewActiveRef.current
            || (!workingCopyUnsaved && shiso.source !== 'nutrition')
          );
        if (!cardOwnerAvailable && !preferIndependent && applyIndependentNutritionSourceSelection === undefined) return undefined;
        return async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionSourceSelection']>>[0]) => {
          let result;
          if (preferIndependent && applyIndependentNutritionSourceSelection !== undefined) {
            result = await applyIndependentNutritionSourceSelection(input);
            // A real independent rejection is authoritative. Only an ownership
            // failure may fall back to the card owner.
            if (
              !result.ok &&
              cardOwnerAvailable &&
              (result.code === 'no_active_review' || result.code === 'no_nutrition_review' || result.code === 'stale_recipe')
            ) {
              result = await shisoRef.current.applyNutritionSourceSelection(input);
            }
            return result;
          }
          const correctionOwnsReview = hasPendingNutritionCorrection?.() === true;
          result = cardOwnerAvailable && !correctionOwnsReview
            ? await shisoRef.current.applyNutritionSourceSelection(input)
            : await applyIndependentNutritionSourceSelection!(input);
          // A mounted recipe card can be registered while its own review has
          // never been initialized (for example, a Chat-driven self-init). Its
          // ownership failure must not hide the independent review the current
          // turn just created. Real selection rejections are not retried.
          if (
            cardOwnerAvailable &&
            applyIndependentNutritionSourceSelection !== undefined &&
            !result.ok &&
            (result.code === 'no_active_review' || result.code === 'no_nutrition_review' || result.code === 'stale_recipe')
          ) {
            result = await applyIndependentNutritionSourceSelection(input);
          }
          return result;
        };
      },
      get applyNutritionCookingAdjustment() {
        const cardOwnerAvailable = shisoRef.current.canApplyNutritionCookingAdjustment;
        const independent = getIndependentNutritionSnapshot?.() ?? null;
        const preferIndependent = independent !== null
          && (
            independentReviewActiveRef.current
            || hasPendingNutritionCorrection?.() === true
            || (!workingCopyUnsaved && shiso.source !== 'nutrition')
          );
        if (!cardOwnerAvailable && !preferIndependent && applyIndependentNutritionCookingAdjustment === undefined) {
          return undefined;
        }
        return async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionCookingAdjustment']>>[0]) => {
          const restrictions = nutritionSavePolicyRef.current.restrictions;
          if (
            restrictions !== null &&
            (restrictions.readOnly || restrictions.prohibitWorkingReviewMutation)
          ) {
            return {
              ok: false,
              line_ref: input.lineRef,
              summary: 'The current instruction is read-only or prohibits changing the nutrition review; nothing was changed, applied, or saved.',
              recalculation: 'absent' as const,
              working_unsaved: false,
              code: 'operation_prohibited',
            };
          }
          if (preferIndependent && applyIndependentNutritionCookingAdjustment !== undefined) {
            const result = await applyIndependentNutritionCookingAdjustment(input);
            if (
              !result.ok &&
              cardOwnerAvailable &&
              (result.code === 'no_active_review' || result.code === 'no_nutrition_review' || result.code === 'stale_recipe')
            ) {
              return shisoRef.current.applyNutritionCookingAdjustment(input);
            }
            return result;
          }
          if (cardOwnerAvailable && hasPendingNutritionCorrection?.() !== true) {
            return shisoRef.current.applyNutritionCookingAdjustment(input);
          }
          if (applyIndependentNutritionCookingAdjustment !== undefined) {
            return applyIndependentNutritionCookingAdjustment(input);
          }
          return {
            ok: false,
            line_ref: input.lineRef,
            summary: 'The nutrition review is not open for this recipe.',
            recalculation: 'absent' as const,
            working_unsaved: false,
            code: 'no_active_review',
          };
        };
      },
      get applyNutritionCookingBatch() {
        const cardOwnerAvailable = shisoRef.current.canApplyNutritionCookingBatch;
        const independent = getIndependentNutritionSnapshot?.() ?? null;
        const preferIndependent = independent !== null
          && (
            independentReviewActiveRef.current
            || hasPendingNutritionCorrection?.() === true
            || (!workingCopyUnsaved && shiso.source !== 'nutrition')
          );
        if (!cardOwnerAvailable && !preferIndependent && applyIndependentNutritionCookingBatch === undefined) {
          return undefined;
        }
        return async (input: Parameters<NonNullable<ShisoToolContext['applyNutritionCookingBatch']>>[0]) => {
          const restrictions = nutritionSavePolicyRef.current.restrictions;
          if (
            restrictions !== null &&
            (restrictions.readOnly || restrictions.prohibitWorkingReviewMutation)
          ) {
            return {
              ok: false,
              applied: [] as const,
              summary: 'The current instruction is read-only or prohibits changing the nutrition review; nothing was changed, applied, or saved.',
              recalculation: 'absent' as const,
              working_unsaved: false,
              code: 'operation_prohibited',
            };
          }
          if (preferIndependent && applyIndependentNutritionCookingBatch !== undefined) {
            const result = await applyIndependentNutritionCookingBatch(input);
            if (
              !result.ok &&
              cardOwnerAvailable &&
              (result.code === 'no_active_review' || result.code === 'no_nutrition_review' || result.code === 'stale_recipe')
            ) {
              return shisoRef.current.applyNutritionCookingBatch(input);
            }
            return result;
          }
          if (cardOwnerAvailable && hasPendingNutritionCorrection?.() !== true) {
            return shisoRef.current.applyNutritionCookingBatch(input);
          }
          if (applyIndependentNutritionCookingBatch !== undefined) {
            return applyIndependentNutritionCookingBatch(input);
          }
          return {
            ok: false,
            applied: [] as const,
            summary: 'The nutrition review is not open for this recipe.',
            recalculation: 'absent' as const,
            working_unsaved: false,
            code: 'no_active_review',
          };
        };
      },
      get proposeNutritionCookingRetention() {
        const cardOwnerAvailable = shisoRef.current.canRequestNutritionCookingProposals;
        const independent = getIndependentNutritionSnapshot?.() ?? null;
        const preferIndependent = independent !== null
          && (
            independentReviewActiveRef.current
            || hasPendingNutritionCorrection?.() === true
            || (!workingCopyUnsaved && shiso.source !== 'nutrition')
          );
        if (!cardOwnerAvailable && !preferIndependent && requestIndependentNutritionCookingProposals === undefined) {
          return undefined;
        }
        return async (input: Parameters<NonNullable<ShisoToolContext['proposeNutritionCookingRetention']>>[0]) => {
          const requestInput = {
            ...(input.signal !== undefined ? { signal: input.signal } : {}),
            ...(input.targetLineRefs !== undefined ? { targetLineRefs: input.targetLineRefs } : {}),
          };
          if (preferIndependent && requestIndependentNutritionCookingProposals !== undefined) {
            const result = await requestIndependentNutritionCookingProposals(requestInput);
            if (
              !result.ok &&
              cardOwnerAvailable &&
              (result.code === 'no_active_review' || result.code === 'no_nutrition_review' || result.code === 'stale_recipe')
            ) {
              return shisoRef.current.requestNutritionCookingProposals(requestInput);
            }
            return result;
          }
          if (cardOwnerAvailable && hasPendingNutritionCorrection?.() !== true) {
            return shisoRef.current.requestNutritionCookingProposals(requestInput);
          }
          if (requestIndependentNutritionCookingProposals !== undefined) {
            return requestIndependentNutritionCookingProposals(requestInput);
          }
          return {
            ok: false,
            message: 'The nutrition review is not open for this recipe.',
            aiAttempted: false,
            code: 'no_active_review',
          };
        };
      },
      isTrustedNutritionSourceSelection: (lineRef, description) => {
        const message = trustedNutritionSelectionMessageRef.current.toLocaleLowerCase();
        if (!/\b(?:pick|choose|select|use)\b/.test(message)) return false;
        const terms = description
          .toLocaleLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .split(/\s+/)
          .filter((term) => term.length >= 3 && !['food', 'raw', 'fresh', 'with', 'and', 'from'].includes(term));
        return terms.some((term) => message.includes(term)) && lineRef.length > 0;
      },
      standingNutritionAuthority: nutritionAuthority.enabled && nutritionAuthority.vaultScope.length > 0,
      get applyNutritionReview() {
        if (draftForTools !== null) return () => draftCapabilities.applyReview();
        const cardOwnerAvailable = shisoRef.current.canApplyNutritionReview;
        if (!cardOwnerAvailable && applyIndependentNutritionReview === undefined) return undefined;
        return async (): Promise<ShisoNutritionReviewApplyResult> => {
          const restrictions = nutritionSavePolicyRef.current.restrictions;
          if (
            restrictions !== null &&
            (
              restrictions.readOnly ||
              restrictions.prohibitWorkingReviewMutation ||
              restrictions.prohibitApply ||
              restrictions.prohibitRecipeMutation
            )
          ) {
            return {
              ok: false,
              applied: false,
              message: 'The current instruction prohibits applying changes to the recipe in this turn. Nothing was applied or saved.',
            };
          }
          // A correction owns a freshly recalculated independent review. The
          // mounted card may still hold the pre-correction saved review; using it
          // here was the stale-review registration failure. The same owner rule
          // applies to recipe/global chat, where the Advanced Nutrition dialog
          // is not the visible review even though its card remains mounted.
          const correctionOwnsReview = hasPendingNutritionCorrection?.() === true
            && applyIndependentNutritionReview !== undefined;
          const independentReview = getIndependentNutritionSnapshot?.() ?? null;
          const preferIndependent = independentReview !== null
            && applyIndependentNutritionReview !== undefined
            && (independentReviewActiveRef.current || !workingCopyUnsaved);
          let result: ShisoNutritionReviewApplyResult = correctionOwnsReview || preferIndependent
            ? await applyIndependentNutritionReview!()
            : cardOwnerAvailable
              ? await shisoRef.current.applyNutritionReview()
              : await applyIndependentNutritionReview!();
          // The card is mounted for the recipe detail, but its review may not be
          // the review that this global-chat turn prepared. A card owner that has
          // no current eligible review must not shadow an eligible independent
          // owner. Only the explicit ownership signal is retried; a real Apply
          // failure (stale/versioned/authorization) is never substituted.
          if (
            cardOwnerAvailable &&
            result.code === 'not_eligible' &&
            applyIndependentNutritionReview !== undefined
          ) {
            result = await applyIndependentNutritionReview();
          }
          if (result.ok && result.applied) {
            const policy = nutritionSavePolicyRef.current;
            nutritionSavePolicyRef.current = { ...policy, applied: true };
          }
          return result;
        };
      },
      get correctNutritionIngredient() {
        if (correctIndependentNutritionIngredient === undefined) return undefined;
        return async (input: {
          readonly line_ref: string;
          readonly corrected_text: string;
          readonly authorization_id?: string;
        }) => {
          const outcome = await correctIndependentNutritionIngredient(input);
          if (outcome.ok) {
            // The corrected recipe revision is authoritative immediately, even
            // before React commits the next render. Update the same-turn tool
            // context so the NEXT tool can use the new line reference without a
            // stale recipe/review check.
            activateIndependentReview(true);
            const currentRecipe = latest.current.recipeContext;
            if (currentRecipe !== null) {
              latest.current.recipeContext = {
                ...currentRecipe,
                ingredients: currentRecipe.ingredients.map((ingredient) =>
                  ingredient.line_ref === input.line_ref
                    ? {
                        ...ingredient,
                        line_ref: outcome.line_ref,
                        text: outcome.after_text,
                        name: outcome.after_text,
                      }
                    : ingredient
                ),
              };
            }
            const snapshot = getIndependentNutritionSnapshot?.();
            if (snapshot !== null && snapshot !== undefined) {
              latest.current.nutritionRows = snapshot.rows;
              latest.current.nutritionReviewRows = snapshot.reviewRows;
              latest.current.nutritionAiContributions = snapshot.aiContributions ?? [];
              latest.current.nutritionSummary = snapshot.summary;
              latest.current.nutritionUnsaved = snapshot.unsaved;
              latest.current.nutritionPreview = snapshot.preview ?? null;
              latest.current.recipeDigest = snapshot.recipeDigest ?? null;
              latest.current.reviewIdentity = snapshot.reviewIdentity;
            }
          }
          return outcome;
        };
      },
      get issueCorrectionAuthorization() {
        if (issueCorrectionAuthorization === undefined) return undefined;
        return (intent: import('../core/shiso/protocol').ShisoNutritionCorrectionIntent) =>
          issueCorrectionAuthorization(intent);
      },
      // ASA-04: remember the authoritative inventory result for this
      // conversation. A later contextual request follows these exact live
      // records, never model prose. Unknown is never classified as missing.
      onImageInventory: (result) => {
        const surveyTurn = imageSurveyTurnRef.current;
        const imageRevision = readCurrentImageRevision();
        if (surveyTurn) {
          imageSurveyStoreRef.current.noteImageRevision(imageRevision);
          const surveyEntries: Array<{ recipeId: string; title: string; status: ShisoImageStatus; imageRef: string }> = [];
          let refsComplete = true;
          for (const entry of result.entries) {
            const imageRef = currentImageRefFor(entry.recipe_id);
            if (imageRef === null) {
              refsComplete = false;
              break;
            }
            surveyEntries.push({
              recipeId: entry.recipe_id,
              title: entry.title,
              status: entry.status,
              imageRef,
            });
          }
          if (refsComplete) {
            const recorded = imageSurveyStoreRef.current.recordPage(conversationKey, surveyTurn, {
              statusFilter: result.status_filter,
              entries: surveyEntries,
              totalMatches: result.total_matches,
              hasMore: result.has_more,
              truncated: result.truncated,
              scannedRecipes: result.scanned_recipes ?? result.total_recipes,
              totalRecipes: result.total_recipes,
              coverageComplete: result.coverage_complete ?? !result.truncated,
            }, imageRevision);
            if (!recorded) imageSurveyStoreRef.current.invalidateAll('image_changed');
          } else {
            imageSurveyStoreRef.current.invalidateAll('image_changed');
          }
        }
        // Backwards-compatible authoritative missing-image evidence for the
        // singular "generate one for it" flow.
        if (result.status_filter !== 'missing' && result.status_filter !== 'all') return;
        const turn = imageInventoryTurnRef.current;
        if (!turn) return;
        const missing = result.entries.filter((entry) => entry.status === 'missing');
        const ids = result.status_filter === 'missing' && result.total_matches === 1 && missing.length === 1 && !result.has_more && !result.truncated
          ? [missing[0].recipe_id]
          : missing.map((entry) => entry.recipe_id);
        const titles = result.status_filter === 'missing' && result.total_matches === 1 && missing.length === 1 && !result.has_more && !result.truncated
          ? [missing[0].title]
          : missing.map((entry) => entry.title);
        const imageRefs: Record<string, string> = {};
        for (const id of ids) {
          const imageRef = currentImageRefFor(id);
          if (imageRef === null) {
            imageInventoryEvidenceRef.current.invalidateAll('image_changed');
            return;
          }
          imageRefs[id] = imageRef;
        }
        // The store refuses a delayed result whose Vault session, image
        // revision, or turn epoch no longer matches the current authority.
        imageInventoryEvidenceRef.current.record(conversationKey, turn, ids, titles, imageRefs, imageRevision);
      },
      // R2: starts the EXISTING image-recovery controller (single or batch). It
      // never saves and never exposes the preview token or Vault path to the
      // model. Paid models stop at the controller's explicit confirmation state.
      get imageGenerationUnavailableReason() {
        return imageRecoveryUnavailableReason;
      },
      get imageLocalizationUnavailableReason() {
        return imageRecoveryUnavailableReason;
      },
      get generateRecipeImage() {
        const recovery = imageWorkflowRuntimeRef.current.imageRecovery;
        if (recovery === undefined || recovery.supportsAuthoritativeImagePersistence === false) return undefined;
        return async (rawArgs) => {
          const grant = imageGenerationGrantRef.current;
          const operation: 'generate' | 'replace' = rawArgs.operation === 'replace' ? 'replace' : 'generate';
          const refusalMessage = grant.reason === 'no_selected_recipe'
            ? 'Select or open one canonical recipe before asking SHISO to generate its image.'
            : operation === 'replace'
              ? 'An explicit user request to replace an existing image for the resolved recipe target is required. I did not start image generation.'
              : 'An explicit user request to generate an image for this selected recipe is required. I did not start image generation.';
          if (!grant.authorized || grant.consumed || grant.turn !== seqRef.current) {
            return { ok: false as const, status: 'error' as const, message: refusalMessage };
          }
          if (!grant.operations.includes(operation)) {
            return {
              ok: false as const,
              status: 'error' as const,
              message: `The current user request does not authorize an image ${operation} operation. Nothing was generated.`,
            };
          }
          const support = imageWorkflowRuntimeRef.current.imageRecovery;
          if (support === undefined) {
            return { ok: false as const, status: 'error' as const, message: 'Image generation is not available on this surface. Nothing was generated.' };
          }
          const visualDirection = typeof rawArgs.visual_direction === 'string'
            ? rawArgs.visual_direction.trim().slice(0, 500)
            : '';
          const recipeIds = Array.isArray(rawArgs.recipe_ids) ? rawArgs.recipe_ids : undefined;
          const revision = readCurrentImageRevision();
          imageSurveyStoreRef.current.noteImageRevision(revision);
          const surveyRecord = imageSurveyStoreRef.current.resolve(conversationKey, revision, currentImageRefFor);
          const surveyInvalidationMessage = imageSurveyStoreRef.current.invalidationMessage(conversationKey);
          const recipeForId = (id: string): ObsidianRecipe | null => {
            const direct = getImageRecipeByIdRef.current?.(id) ?? null;
            if (direct !== null) return direct;
            const target = grant.targetRecipe;
            if (target === null) return null;
            return target.id === id || target.filePath === id || target.fileName === id || recipeIdentityOf(target) === id
              ? target
              : null;
          };
          const fallbackTarget = recipeIds === undefined && grant.targetRecipe !== null && grant.scope !== 'set'
            ? grant.targetRecipe
            : null;
          const surveyUsed = recipeIds === undefined && fallbackTarget === null ? surveyRecord : null;
          const resolution = await resolveShisoImageTask({
            taskId: `${conversationKey}:image:${seqRef.current}:${++imageTaskSequenceRef.current}`,
            conversationKey,
            vaultId: currentImageVaultSessionIdRef.current || vaultCapabilities?.getStatus().vault_id || '',
            vaultLifecycle: imageWorkflowRuntimeRef.current.liveVaultLifecycle() || currentImageVaultSessionIdRef.current || '',
            operation,
            ...(recipeIds !== undefined ? { recipeIds } : {}),
            ...(surveyUsed !== null ? { survey: surveyUsed } : {}),
            ...(recipeIds === undefined && surveyUsed === null && surveyInvalidationMessage !== null
              ? { surveyInvalidation: surveyInvalidationMessage }
              : {}),
            ...(fallbackTarget !== null ? { fallbackRecipe: fallbackTarget } : {}),
            getRecipeById: recipeForId,
            asset: support.asset,
            computeContentHash: support.computeContentHash,
            ...(visualDirection ? { visualDirection } : {}),
          });
          if (!('task' in resolution)) {
            return { ok: false as const, status: 'error' as const, message: resolution.message };
          }
          const task = resolution.task;
          const recipes: ObsidianRecipe[] = [];
          for (const target of task.targets) {
            const recipe = recipeForId(target.recipeId);
            if (recipe === null) {
              return {
                ok: false as const,
                status: 'error' as const,
                message: 'One or more image targets are no longer available in the active Vault. Nothing was generated.',
              };
            }
            recipes.push(recipe);
          }
          grant.consumed = true;
          if (task.targets.length >= 2) {
            const session = imageWorkflowRuntimeRef.current.createBatchImageSession(conversationKey, task, recipes);
            if (session === null) {
              return {
                ok: false as const,
                status: 'error' as const,
                message: 'The image batch workflow could not be prepared on this surface. Nothing was generated.',
              };
            }
            imageWorkflowRuntimeRef.current.activateImageSession(session);
            const batchController = session.controller as RecipeImageBatchController;
            await batchController.start(task, recipes);
            const state = batchController.getState();
            const batch = state.batch;
            if (batch?.provider !== undefined && batch.model !== undefined) {
              session.task = attachImageTaskProvider(task, {
                mode: 'server_default',
                providerId: batch.provider.id,
                modelId: batch.model,
                ...(batch.credentialSource ? { credentialSource: batch.credentialSource } : {}),
              });
            }
            const targets = batch?.items.map((item) => item.title) ?? task.targets.map((target) => target.title);
            const described = describeImageWorkflowStatus({
              phase: state.phase,
              ...(state.message !== undefined ? { message: state.message } : {}),
              ...(batch?.costLabel !== undefined ? { costLabel: batch.costLabel } : {}),
              ...(batch?.provider ? { provider: batch.provider.id } : {}),
              ...(batch?.model ? { model: batch.model } : {}),
            });
            const message = state.phase === 'confirming' && batch !== undefined
              ? `Awaiting one consolidated approval for ${batch.targetCount} recipes: ${targets.join(', ')}. ${batch.provider?.name ?? ''}${batch.model ? ` · ${batch.model}` : ''}${batch.costLabel ? ` · ${batch.costLabel}` : ''}. No provider call has been made yet.`
              : state.phase === 'preview' && batch !== undefined
                ? (state.message ?? `Generated previews for ${batch.items.filter((item) => item.phase === 'preview').length} of ${batch.targetCount} recipes. Nothing is saved until you approve each image.`)
                : (state.message ?? described.message);
            return {
              ...described,
              message,
              ...(batch?.provider ? { provider: batch.provider.id } : {}),
              ...(batch?.model ? { model: batch.model } : {}),
              ...(batch?.costLabel !== undefined ? { costLabel: batch.costLabel } : {}),
              operation,
              targetCount: task.targets.length,
              targets,
            };
          }
          const targetRecipe = recipes[0];
          const session = imageWorkflowRuntimeRef.current.ensureImageSessionForTarget(targetRecipe, conversationKey);
          if (session === null || session.kind !== 'single') {
            return {
              ok: false as const,
              status: 'error' as const,
              message: 'The image workflow could not be prepared on this surface. Nothing was generated.',
            };
          }
          session.task = task;
          const controller = session.controller as RecipeImageRecoveryController;
          await controller.generate(targetRecipe, {
            operation,
            ...(visualDirection ? { visualDirection } : {}),
          });
          const state = controller.getState();
          const providerId = state.preview?.provider ?? state.quote?.provider.id;
          const modelId = state.preview?.model ?? state.quote?.model;
          if (providerId !== undefined && modelId !== undefined) {
            session.task = attachImageTaskProvider(task, {
              mode: 'server_default',
              providerId,
              modelId,
              ...(state.quote?.credentialSource ? { credentialSource: state.quote.credentialSource } : {}),
            });
          }
          const described = describeImageWorkflowStatus({
            phase: state.phase,
            ...(state.message !== undefined ? { message: state.message } : {}),
            ...(state.quote?.costLabel !== undefined ? { costLabel: state.quote.costLabel } : {}),
            ...(state.preview?.provider ?? state.quote?.provider.id
              ? { provider: state.preview?.provider ?? state.quote?.provider.id }
              : {}),
            ...(state.preview?.model ?? state.quote?.model
              ? { model: state.preview?.model ?? state.quote?.model }
              : {}),
          });
          return {
            ...described,
            operation,
            targetCount: 1,
            targets: [targetRecipe.title],
          };
        };
      },
      // ASA-04B: resolve exact external-image targets, ask ONE explicit
      // application-owned approval, then localize through the shell's existing
      // SSRF-safe RemoteImageDownloader and conditional canonical writers.
      get localizeRecipeImages() {
        const currentRecovery = imageWorkflowRuntimeRef.current.imageRecovery;
        const localize = currentRecovery?.localizeImage;
        if (
          currentRecovery === undefined ||
          localize === undefined ||
          currentRecovery.supportsAuthoritativeImagePersistence === false
        ) return undefined;
        return async (rawArgs) => {
          const grant = imageGenerationGrantRef.current;
          if (
            !grant.authorized ||
            grant.consumed ||
            grant.turn !== seqRef.current ||
            !grant.operations.includes('localize')
          ) {
            return {
              ok: false as const,
              status: 'declined' as const,
              code: 'image_task_rejected' as const,
              message: 'An explicit user request to localize external recipe images is required. Nothing was downloaded or changed.',
            };
          }
          const recipeIds = Array.isArray(rawArgs.recipe_ids) ? rawArgs.recipe_ids : undefined;
          const revision = readCurrentImageRevision();
          imageSurveyStoreRef.current.noteImageRevision(revision);
          const surveyRecord = imageSurveyStoreRef.current.resolve(conversationKey, revision, currentImageRefFor);
          const surveyInvalidationMessage = imageSurveyStoreRef.current.invalidationMessage(conversationKey);
          const recipeForId = (id: string): ObsidianRecipe | null => {
            const direct = getImageRecipeByIdRef.current?.(id) ?? null;
            if (direct !== null) return direct;
            const target = grant.targetRecipe;
            if (target === null) return null;
            return target.id === id || target.filePath === id || target.fileName === id || recipeIdentityOf(target) === id
              ? target
              : null;
          };
          const fallbackTarget = recipeIds === undefined && grant.targetRecipe !== null && grant.scope !== 'set'
            ? grant.targetRecipe
            : null;
          const surveyUsed = recipeIds === undefined && fallbackTarget === null ? surveyRecord : null;
          const resolution = await resolveShisoImageTask({
            taskId: `${conversationKey}:localize:${seqRef.current}:${++imageTaskSequenceRef.current}`,
            conversationKey,
            vaultId: currentImageVaultSessionIdRef.current || '',
            vaultLifecycle: imageWorkflowRuntimeRef.current.liveVaultLifecycle() || currentImageVaultSessionIdRef.current || '',
            operation: 'localize',
            ...(recipeIds !== undefined ? { recipeIds } : {}),
            ...(surveyUsed !== null ? { survey: surveyUsed } : {}),
            ...(recipeIds === undefined && surveyUsed === null && surveyInvalidationMessage !== null
              ? { surveyInvalidation: surveyInvalidationMessage }
              : {}),
            ...(fallbackTarget !== null ? { fallbackRecipe: fallbackTarget } : {}),
            getRecipeById: recipeForId,
            asset: currentRecovery.asset,
            computeContentHash: currentRecovery.computeContentHash,
          });
          if (!('task' in resolution)) {
            return {
              ok: false as const,
              status: 'error' as const,
              ...(resolution.reason === 'stale_recipe' ? { code: 'stale_recipe' as const } : { code: 'image_task_rejected' as const }),
              message: resolution.message,
            };
          }
          const task = resolution.task;
          for (const target of task.targets) {
            if (recipeForId(target.recipeId) === null) {
              return {
                ok: false as const,
                status: 'error' as const,
                code: 'image_task_rejected' as const,
                message: 'One or more localization targets are no longer available in the active Vault. Nothing was downloaded or changed.',
              };
            }
          }
          grant.consumed = true;
          const turnId = `turn-${seqRef.current}`;
          const approved = await requestImageLocalizationApproval(
            task.targets.map((target) => ({
              recipeId: target.recipeId,
              title: target.title,
              imageRef: target.imageRef,
            })),
            turnId,
          );
          if (!approved) {
            return {
              ok: false as const,
              status: 'declined' as const,
              code: 'image_localization_declined' as const,
              message: 'Image localization was not approved. Nothing was downloaded or changed.',
            };
          }
          if (
            grant.turn !== seqRef.current ||
            currentImageVaultSessionIdRef.current !== task.vaultId ||
            imageWorkflowRuntimeRef.current.liveVaultLifecycle() !== task.vaultLifecycle
          ) {
            return {
              ok: false as const,
              status: 'error' as const,
              code: 'stale_recipe' as const,
              message: 'The active Vault changed before localization started. Nothing was downloaded or changed.',
            };
          }
          const results: Array<{
            recipe_id: string;
            title: string;
            status: 'localized' | 'failed';
            reason?: string;
          }> = [];
          let localizedCount = 0;
          for (const target of task.targets) {
            if (
              currentImageVaultSessionIdRef.current !== task.vaultId ||
              imageWorkflowRuntimeRef.current.liveVaultLifecycle() !== task.vaultLifecycle
            ) {
              results.push({
                recipe_id: target.recipeId,
                title: target.title,
                status: 'failed',
                reason: 'The active Vault changed before this image was localized.',
              });
              continue;
            }
            try {
              const localized = await localize({
                recipeId: target.recipeId,
                recipePath: target.filePath,
                recipeTitle: target.title,
                expectedImageRef: target.imageRef,
                expectedRecipeContentHash: target.recipeRevision,
                activeVaultSessionId: currentRecovery.vaultSessionId,
                approved: true,
              });
              localizedCount += 1;
              results.push({ recipe_id: target.recipeId, title: target.title, status: 'localized' });
              imageInventoryEvidenceRef.current.invalidateAll('image_saved');
              imageInventoryTurnRef.current = null;
              imageSurveyStoreRef.current.invalidateAll('image_saved');
              imageSurveyTurnRef.current = null;
              imageWorkflowRuntimeRef.current.onRecipeImageSaved?.(target.recipeId, localized.imagePath);
            } catch (error) {
              const reason = error instanceof RecipeImageLocalizationConflictError
                ? error.message
                : 'The external image could not be localized. The original image reference was kept.';
              results.push({
                recipe_id: target.recipeId,
                title: target.title,
                status: 'failed',
                reason,
              });
            }
          }
          const failedCount = results.length - localizedCount;
          const failedDetails = results
            .filter((entry) => entry.status === 'failed')
            .map((entry) => `${entry.title}: ${entry.reason ?? 'localization failed'}`)
            .join('; ');
          const detailSuffix = failedDetails ? ` Details: ${failedDetails}` : '';
          const summary = localizedCount === results.length
            ? `Localized ${localizedCount} of ${results.length} external recipe ${results.length === 1 ? 'image' : 'images'} into the Vault. The canonical recipe was verified after writing.`
            : localizedCount > 0
              ? `Localized ${localizedCount} of ${results.length} external recipe images; ${failedCount} failed and kept the original external reference.${detailSuffix}`
              : `No external recipe image could be localized; ${failedCount} failed and every original external reference was kept.${detailSuffix}`;
          if (localizedCount === 0) {
            return {
              ok: false as const,
              status: 'error' as const,
              code: 'image_task_rejected' as const,
              message: summary,
              results,
            };
          }
          return {
            ok: true as const,
            status: failedCount > 0 ? 'partial' as const : 'localized' as const,
            message: summary,
            results,
          };
        };
      },
      get createRecipeDraft() {
        return createRecipeDraftPortRef.current;
      },
      get discoverRecipes() {
        return discoverRecipesPortRef.current;
      },
      get importRecipe() {
        return importRecipePortRef.current;
      },
      get turnImageRequested() {
        return currentTurnImageRequestedRef.current;
      },
      get consumeCreationSaveAuthorization() {
        return consumeCreationSaveAuthorizationRef.current;
      },
      get saveWorkingRecipe() {
        const liveWorkingRecord = workingRecipeRef.current;
        if (
          liveWorkingRecord !== null
          && liveWorkingRecord.savedRecipe === null
          && liveWorkingRecord.saveStatus !== 'saved'
        ) {
          return async (): Promise<import('../core/shiso/protocol').ShisoRecipeSaveOutcome> => {
            const policy = nutritionSavePolicyRef.current;
            const restrictions = policy.restrictions;
            if (
              restrictions !== null &&
              (
                restrictions.readOnly ||
                restrictions.prohibitSave ||
                restrictions.prohibitApply ||
                restrictions.prohibitRecipeMutation
              )
            ) {
              return {
                ok: false,
                saved: false,
                reason_code: 'not_authorized' as const,
                message: 'The current instruction prohibits saving in this turn. Nothing was saved.',
              };
            }
            const current = workingRecipeRef.current;
            if (current === null || current.savedRecipe !== null || current.saveStatus === 'saved') {
              return { ok: false, saved: false, reason_code: 'nothing_unsaved' as const, message: 'There is no unsaved working recipe to save.' };
            }
            if (!consumeCreationSaveAuthorizationRef.current(current.draft)) {
              return {
                ok: false,
                saved: false,
                reason_code: 'not_authorized' as const,
                message: 'Saving needs your explicit instruction in this turn or the Save button. Nothing was saved.',
              };
            }
            const saver = saveCreatedDraftNowRef.current;
            if (saver === null) {
              return { ok: false, saved: false, reason_code: 'no_owner' as const, message: 'The recipe save owner is not mounted. Nothing was saved.' };
            }
            const keyAtStart = loadedConversationKeyRef.current;
            const scopeAtStart = draftVaultScopeRef.current;
            const lifecycleAtStart = liveVaultLifecycleRef.current();
            const outcome = await saver(() =>
              (loadedConversationKeyRef.current === null || loadedConversationKeyRef.current === keyAtStart)
              && draftVaultScopeRef.current === scopeAtStart
              && liveVaultLifecycleRef.current() === lifecycleAtStart,
            );
            if (outcome.saved) {
              return { ok: true, saved: true, message: outcome.report ?? 'Recipe saved successfully to the Vault.' };
            }
            return {
              ok: false,
              saved: false,
              ...(outcome.errorCode === 'import_review_required'
                || outcome.errorCode === 'choice_required'
                || outcome.errorCode === 'recipe_author_mismatch'
                || outcome.errorCode === 'recipe_author_unverified'
                ? {
                    reason_code: outcome.errorCode as
                      | 'import_review_required'
                      | 'choice_required'
                      | 'recipe_author_mismatch'
                      | 'recipe_author_unverified',
                  }
                : {}),
              message: outcome.errorMessage ?? 'The recipe was not saved.',
            };
          };
        }
        if (draftForTools !== null) return undefined;
        if (!shisoRef.current.canSaveWorkingRecipe) return undefined;
        return () => {
          const policy = nutritionSavePolicyRef.current;
          const restrictions = policy.restrictions;
          if (
            restrictions !== null &&
            (
              restrictions.readOnly ||
              restrictions.prohibitSave ||
              restrictions.prohibitApply ||
              restrictions.prohibitRecipeMutation
            )
          ) {
            return Promise.resolve({
              ok: false,
              saved: false,
              reason_code: 'not_authorized' as const,
              message: 'The current instruction prohibits saving in this turn. Nothing was saved.',
            });
          }
          if (policy.allowed && policy.applied) {
            return shisoRef.current.saveWorkingRecipe({
              via: 'standing_nutrition',
              recipe_identity: policy.recipeIdentity,
              vault_scope: policy.vaultScope,
              turn: policy.turn,
              nutrition_applied: true,
            });
          }
          return shisoRef.current.saveWorkingRecipe({ via: 'assistant' });
        };
      },
      // Lets Shiso clear the one genuine prerequisite itself, using the same
      // controller the user's own Load USDA data button calls.
      get loadBundle() {
        const loader = latest.current.loadNutritionBundle;
        return loader !== undefined
          ? async () => {
              const session = await loader();
              if (session !== null) liveNutritionSessionRef.current = session;
              return session;
            }
          : undefined;
      },
    }),
    [acceptIndependentNutrition, applyIndependentNutritionReview, applyIndependentNutritionSourceSelection, applyIndependentNutritionCookingAdjustment, applyIndependentNutritionCookingBatch, requestIndependentNutritionCookingProposals, correctIndependentNutritionIngredient, issueCorrectionAuthorization, hasPendingNutritionCorrection, conversationKey, currentImageRefFor, draftForTools, getIndependentNutritionSnapshot, getSavedNutritionRecipe, getSavedNutritionRecipeIdentity, isNutritionWorkingCopyApplied, imageRecoveryUnavailableReason, kitchen, network, onVaultRecipeSelected, readCurrentImageRevision, requestImageLocalizationApproval, runIndependentNutritionAnalysis, vaultCapabilities, workingCopyUnsaved],
  );

  // Advanced Nutrition can invoke the very same recipe-bound, validated AI
  // contribution path without opening the conversation overlay. The UI owner
  // renders progress and the resulting review in its own surface.
  const runNutritionAnalysis = useCallback(async (): Promise<ShisoNutritionAnalysisOutcome> => {
    if (toolContext.runAiNutrition === undefined) {
      return { ok: false, contributionCount: 0, message: 'SHISO cannot read this recipe for nutrition analysis. Calculate without AI or check the recipe ingredients.' };
    }
    const result = await toolContext.runAiNutrition();
    if (!result.ok) return { ok: false, contributionCount: 0, message: result.message ?? 'SHISO could not validate a nutrition result. Your existing review is unchanged.' };
    const described = describeNutritionContributions(result.contributions ?? []);
    return { ok: true, contributionCount: described.usableAdded, message: described.message };
  }, [describeNutritionContributions, toolContext]);
  useEffect(
    () => shiso.registerNutritionAnalysisRunner(runNutritionAnalysis),
    [shiso.registerNutritionAnalysisRunner, runNutritionAnalysis],
  );

  const editableCreatedDraft = useCallback((): GeneratedRecipeDraft => {
    const record = workingRecipeRef.current;
    if (record === null || record.savedRecipe !== null) {
      throw new Error('Create a recipe draft before saving or refining it.');
    }
    return normalizeGeneratedRecipeDraft(record.draft);
  }, []);

  /**
   * UI-04 pre-save image workflow for the unsaved working recipe. Quote is
   * always zero-inference; paid/variable providers stop for explicit
   * confirmation; zero-price providers may generate one preview. Nothing is
   * written to the Vault here.
   */
  const beginWorkingRecipeImage = useCallback(async (): Promise<string> => {
    const record = workingRecipeRef.current;
    if (record === null || record.savedRecipe !== null || record.saveStatus === 'saved') {
      return 'There is no unsaved working recipe for an image.';
    }
    if (imageRecovery === undefined || !imageRecovery.vaultSessionId) {
      const reason = imageRecoveryUnavailableReason
        ? `Image generation is unavailable: ${imageRecoveryUnavailableReason}`
        : 'Image generation is available with a writable connected Vault.';
      return `${reason} No image was generated. The working recipe is unchanged and can still be saved without an image.`;
    }
    const controller = workingImageControllerRef.current;
    if (controller === null) {
      return 'The image workflow could not be prepared. No image was generated; the working recipe is unchanged.';
    }
    await controller.generate();
    const state = workingRecipeRef.current?.stagedImage ?? controller.getState();
    if (state?.phase === 'confirming') {
      return 'The requested image is awaiting your provider confirmation in the working recipe panel; no provider call has been made yet.';
    }
    if (state?.phase === 'preview') {
      return 'The requested image preview is ready in the working recipe panel; nothing is saved until you choose Save to Vault.';
    }
    if (state?.phase === 'idle' && state.message) {
      return `The image was not generated: ${state.message} The working recipe is unchanged and can still be saved without an image.`;
    }
    return 'The requested image workflow is in progress in the working recipe panel. Nothing is saved until you choose Save to Vault.';
  }, [imageRecovery, imageRecoveryUnavailableReason]);

  /**
   * Already-saved working recipe: image retry/generation targets the EXACT
   * canonical saved recipe (no duplicate recipe) through the existing saved
   * recipe image controller and quote/confirmation/preview/save boundary.
   */
  const beginSavedWorkingRecipeImage = useCallback(async (): Promise<string> => {
    const saved = workingRecipeRef.current?.savedRecipe ?? null;
    if (saved === null) return 'There is no saved working recipe to image.';
    if (imageRecovery === undefined) {
      return `Image generation is unavailable${imageRecoveryUnavailableReason ? `: ${imageRecoveryUnavailableReason}` : ''}. No image was generated; the saved recipe is complete without one.`;
    }
    const session = ensureImageSessionForTarget(saved, conversationKey);
    if (session === null || session.kind !== 'single') {
      return 'The saved recipe image workflow could not be prepared on this surface; no image was generated. The saved recipe is complete without one.';
    }
    const controller = session.controller as RecipeImageRecoveryController;
    await controller.generate(saved);
    const state = controller.getState();
    if (state.phase === 'confirming') {
      return 'The requested image is awaiting your provider confirmation in the image panel; no provider call has been made yet.';
    }
    if (state.phase === 'preview') {
      return 'The requested image preview is ready in the image panel; nothing is saved until you approve it with Save Image.';
    }
    if (state.phase === 'saved') return 'The image is saved to the Vault.';
    if (state.phase === 'idle' && state.message) {
      return `The image was not generated: ${state.message} The saved recipe remains complete without an image.`;
    }
    return 'The requested image workflow is in progress; its result will appear in the image panel.';
  }, [conversationKey, ensureImageSessionForTarget, imageRecovery, imageRecoveryUnavailableReason]);

  /** Explicit chat command "save it" for an EXISTING saved-recipe image preview. */
  const saveActiveImagePreview = useCallback(async (): Promise<string> => {
    const session = activeImageSessionRef.current;
    if (!session) return 'There is no active image preview to save.';
    if (session.state.phase !== 'preview') {
      if (session.state.phase === 'confirming') {
        return 'The requested image is still awaiting your explicit provider confirmation. Use Confirm generation in the image panel; nothing is saved until then.';
      }
      return 'There is no unsaved image preview ready to save.';
    }
    if (session.kind === 'batch') {
      const batchController = session.controller as RecipeImageBatchController;
      await batchController.saveAll();
      const batchState = batchController.getState();
      const saved = batchState.batch?.items.filter((item) => item.phase === 'saved').length ?? 0;
      const failed = batchState.batch?.items.filter((item) => item.phase === 'failed').length ?? 0;
      return batchState.message ?? `${saved} images saved${failed > 0 ? `; ${failed} failed` : ''}.`;
    }
    const controller = session.controller as RecipeImageRecoveryController;
    await controller.save(session.recipe);
    const state = controller.getState();
    if (state.phase === 'saved') return state.message ?? 'Image saved to the Vault.';
    return state.message
      ? `The image was not saved: ${state.message}`
      : 'The image save did not complete. Nothing was reported as saved.';
  }, []);

  /**
   * Explicit canonical save of the authoritative working recipe. When a staged
   * image preview exists for the exact current revision it is committed in the
   * same documented transaction; otherwise the complete recipe is saved without
   * an image. Success is only reported after the shell returns verified readback,
   * and the staged image is never written merely because it was generated.
   */
  const saveCreatedDraftNow = useCallback(async (
    canPublish?: () => boolean,
    snapshot?: CreatedSaveSnapshot,
  ): Promise<CreatedSaveOutcome> => {
    const recordAtStart = workingRecipeRef.current;
    if (recordAtStart === null) {
      return { saved: false, recipe: null, report: null };
    }
    if (onSaveWorkingRecipe === undefined && onSaveCreatedDraft === undefined) {
      return { saved: false, recipe: null, report: null, errorMessage: 'Saving is unavailable on this surface.' };
    }
    if (workingSaveInFlightRef.current) return { saved: false, recipe: null, report: null };
    pendingCreationSaveOfferRef.current = null;
    const provenanceAtStart = snapshot?.provenance ?? recordAtStart.provenance;
    const draftAtStart = snapshot?.draft ?? recordAtStart.draft;
    const taskAtStart = snapshot?.task ?? recordAtStart.task;
    const imageRequested = snapshot?.imageRequested ?? recordAtStart.imageRequested;
    const saveWithoutImage = snapshot?.saveWithoutImage === true;
    const revisionAtStart = recordAtStart.revision;
    const workingSaveInFlightRefLocal = true;
    workingSaveInFlightRef.current = workingSaveInFlightRefLocal;
    const operation = workingSaveOperationRef.current + 1;
    workingSaveOperationRef.current = operation;
    const mayPublish = () => canPublish === undefined || canPublish();
    updateWorkingRecipeState((current) => (
      current !== null && current.id === recordAtStart.id ? withWorkingRecipeSaving(current) : current
    ));

    const stagedForSave = !saveWithoutImage
      && recordAtStart.stagedImage !== null
      && recordAtStart.stagedImage.phase === 'preview'
      && recordAtStart.stagedImage.preview !== undefined
      && stagedImageIsCurrent(recordAtStart)
      ? recordAtStart.stagedImage
      : null;
    const previewTokenToInvalidate = recordAtStart.stagedImage?.preview?.token ?? null;
    // Saving without including the staged preview explicitly discards that
    // preview (and its transient token) before the canonical write.
    if (stagedForSave === null && recordAtStart.stagedImage !== null) {
      workingImageControllerRef.current?.close();
      if (previewTokenToInvalidate) invalidateDraftPreviewToken(previewTokenToInvalidate);
    }

    try {
      const draft = draftAtStart;
      const taskMatch = classifyDraftAgainstTask(taskAtStart, draft);
      if (taskMatch.decision === 'reject') {
        throw taskMatch.constraint
          ? new CreationTaskRequirementError(taskAtStart, taskMatch)
          : new CreationTaskMismatchError(
            taskAtStart?.requestedDish ?? 'requested dish',
            draft.title,
          );
      }
      let importedPrepared: ObsidianRecipe | null = null;
      if (recordAtStart.imported !== undefined) {
        const readiness = resolveImportedRecipeForSave(recordAtStart.imported);
        if (readiness.ok !== true) {
          const blocked = readiness as Extract<typeof readiness, { readonly ok: false }>;
          throw new ImportedRecipeSaveBlockedError(blocked.reason_code, blocked.message);
        }
        importedPrepared = readiness.recipe;
        if (recordAtStart.revision > 1 && recordAtStart.provenance.providerId !== 'recipe-grabber') {
          importedPrepared = {
            ...importedPrepared,
            notes: [importedPrepared.notes, 'Adapted by SHISO. Source and author credits refer to the original recipe.']
              .filter(Boolean).join('\n\n'),
          };
        }
      }
      const preparedDraftRecipe = importedPrepared === null ? draftCapabilities.getPreparedRecipe() : null;
      const preparedForSave = importedPrepared ?? (stagedForSave === null
        && preparedDraftRecipe !== null
        && preparedDraftMatchesVisibleDraft(preparedDraftRecipe, draft, provenanceAtStart)
        ? preparedDraftRecipe
        : null);

      let savedRecipe: ObsidianRecipe | null = null;
      let savedImagePath: string | null = null;
      const revisionHash = await hashWorkingRecipeDraft(draft);
      if (stagedForSave !== null) {
        const stagedHash = stagedForSave.revisionHash
          ?? stagedForSave.preview?.recipeContentHash
          ?? '';
        if (stagedHash.toLowerCase() !== revisionHash.toLowerCase()) {
          throw new RecipeImageSaveConflictError(
            'RECIPE_CHANGED',
            'The working recipe changed after this image was generated. Please generate the image again or save without it.',
          );
        }
      }
      const stagedPayload: ShisoStagedRecipeImageSavePayload | undefined = stagedForSave !== null && stagedForSave.preview
        ? {
            token: stagedForSave.preview.token,
            contentType: stagedForSave.preview.contentType,
            provider: stagedForSave.preview.provider,
            model: stagedForSave.preview.model,
            recipeContentHash: stagedForSave.revisionHash ?? stagedForSave.preview.recipeContentHash ?? revisionHash,
            ...(stagedForSave.preview.vaultSessionId ? { vaultSessionId: stagedForSave.preview.vaultSessionId } : {}),
          }
        : undefined;
      let report: string | null = null;
      if (onSaveWorkingRecipe !== undefined) {
        const result = await onSaveWorkingRecipe({
          draft,
          provenance: provenanceAtStart,
          revisionHash,
          ...(stagedPayload !== undefined ? { stagedImage: stagedPayload } : {}),
          ...(preparedForSave !== null ? { preparedRecipe: preparedForSave } : {}),
        });
        savedRecipe = result.recipe;
        savedImagePath = result.image?.imagePath ?? null;
      } else if (stagedPayload !== undefined) {
        throw new Error('This surface cannot commit a staged image with the recipe. The generated image was not saved; the working recipe is unchanged.');
      } else if (onSaveCreatedDraft !== undefined) {
        const savedResult = preparedForSave === null
          ? await onSaveCreatedDraft(draft, provenanceAtStart)
          : await onSaveCreatedDraft(draft, provenanceAtStart, preparedForSave);
        savedRecipe = (savedResult as ObsidianRecipe | undefined) ?? preparedForSave
          ?? generatedDraftToObsidianRecipe({ draft, provenance: provenanceAtStart });
      }
      if (savedRecipe === null) {
        savedRecipe = preparedForSave ?? generatedDraftToObsidianRecipe({ draft, provenance: provenanceAtStart });
      }

      const current = workingRecipeRef.current;
      const sameRecord = current !== null && current.id === recordAtStart.id;
      const newerRevision = sameRecord && current.revision !== revisionAtStart;
      if (!sameRecord) {
        // The save crossed its canonical persistence boundary. It is real, but
        // its completion must not repaint a newer conversation/working recipe.
        return { saved: true, recipe: savedRecipe, report: null, superseded: true };
      }
      if (newerRevision) {
        updateWorkingRecipeState((prev) => (
          prev !== null && prev.id === recordAtStart.id
            ? { ...prev, saveStatus: 'unsaved', saveMessage: CREATED_SAVE_SEPARATE_NOTICE, saveError: null }
            : prev
        ));
        return { saved: true, recipe: savedRecipe, report: null, newerEditsPreserved: true };
      }
      if (!mayPublish()) {
        workingImageControllerRef.current?.close();
        setWorkingRecipeState(null);
        return { saved: true, recipe: savedRecipe, report: null, superseded: true };
      }
      if (stagedForSave !== null && savedImagePath === null) {
        throw new Error('The Vault save did not confirm the staged image. Nothing was reported as saved.');
      }
      workingImageControllerRef.current?.close();
      if (stagedForSave === null && previewTokenToInvalidate) {
        invalidateDraftPreviewToken(previewTokenToInvalidate);
      }
      const savedWithoutImage = savedImagePath === null
        && (imageRequested || recordAtStart.stagedImage !== null);
      report = savedImagePath !== null
        ? `Recipe saved successfully to the Vault. Image saved to ${savedImagePath}.`
        : savedWithoutImage
          ? 'Recipe saved successfully to the Vault without an image. You can try the image again for this saved recipe.'
          : 'Recipe saved successfully to the Vault.';
      creationTaskRef.current = null;
      const savedImageNote = savedImagePath === null
        && recordAtStart.stagedImage?.messageKind === 'error'
        ? recordAtStart.stagedImage.message ?? null
        : null;
      updateWorkingRecipeState((prev) => (
        prev !== null && prev.id === recordAtStart.id && prev.revision === revisionAtStart
          ? withWorkingRecipeSaved(prev, savedRecipe!, report!, savedImageNote)
          : prev
      ));
      return { saved: true, recipe: savedRecipe, report };
    } catch (error) {
      const isImageConflict = error instanceof RecipeImageSaveConflictError;
      const importBlocked = error instanceof ImportedRecipeSaveBlockedError ? error : null;
      const mapped = isImageConflict ? mapRecipeImageRecoveryError(error) : null;
      const errorMessage = error instanceof GeneratedRecipePathCollisionError
        ? GENERATED_RECIPE_COLLISION_MESSAGE
        : importBlocked?.message
          ?? mapped?.message
          ?? (error instanceof Error && error.message
            ? error.message
            : 'The recipe could not be saved. Your unsaved draft is still available.');
      if (mayPublish()) {
        updateWorkingRecipeState((prev) => {
          if (prev === null || prev.id !== recordAtStart.id || prev.revision !== revisionAtStart) return prev;
          let next = withWorkingRecipeSaveFailed(prev, errorMessage);
          if (isImageConflict && prev.stagedImage !== null) {
            const conflict = mapped?.conflict;
            const clearPreview = conflict === 'PREVIEW_EXPIRED' || conflict === 'RECIPE_CHANGED';
            if (clearPreview && prev.stagedImage.preview?.token) {
              invalidateDraftPreviewToken(prev.stagedImage.preview.token);
            }
            next = {
              ...next,
              stagedImage: {
                ...prev.stagedImage,
                phase: clearPreview ? 'idle' : prev.stagedImage.phase,
                ...(clearPreview ? { preview: undefined, quote: undefined } : {}),
                message: errorMessage,
                messageKind: 'error',
                ...(conflict ? { conflict } : {}),
              },
            };
          }
          return next;
        });
      }
      return {
        saved: false,
        recipe: null,
        report: null,
        errorMessage,
        ...(importBlocked !== null ? { errorCode: importBlocked.reasonCode } : {}),
      };
    } finally {
      if (workingSaveOperationRef.current === operation) {
        workingSaveInFlightRef.current = false;
        if (mayPublish()) setStatus(null);
      }
    }
  }, [draftCapabilities, invalidateDraftPreviewToken, onSaveCreatedDraft, onSaveWorkingRecipe, setWorkingRecipeState, updateWorkingRecipeState]);
  saveCreatedDraftNowRef.current = saveCreatedDraftNow;

  /** Explicit "Save without image" from the working-recipe workspace. */
  const saveCreatedDraftWithoutImage = useCallback(async (
    canPublish?: () => boolean,
  ): Promise<CreatedSaveOutcome> => {
    const record = workingRecipeRef.current;
    if (record === null) return { saved: false, recipe: null, report: null };
    const token = record.stagedImage?.preview?.token ?? null;
    workingImageControllerRef.current?.close();
    if (token) invalidateDraftPreviewToken(token);
    updateWorkingRecipeState((prev) => (prev !== null ? withStagedImage(prev, null) : prev));
    return saveCreatedDraftNow(canPublish, {
      draft: record.draft,
      provenance: record.provenance,
      task: record.task,
      imageRequested: record.imageRequested,
      saveWithoutImage: true,
    });
  }, [invalidateDraftPreviewToken, saveCreatedDraftNow, updateWorkingRecipeState]);

  /**
   * SCR-01: model-led handoff of the exact recipe agreed in ordinary
   * conversation into the ONE validated working recipe owner. Never invents
   * recipe data here: the draft comes from the model's structured tool request,
   * is revalidated by the one existing schema, bound to this conversation/Vault
   * and wired to the existing canonical save + staged image owners.
   */
  const createConversationalRecipeDraft = useCallback(async (
    input: Parameters<NonNullable<ShisoToolContext['createRecipeDraft']>>[0],
  ): Promise<ShisoRecipeDraftOutcome> => {
    const emptyFailure = (
      code: NonNullable<ShisoRecipeDraftOutcome['code']>,
      message: string,
    ): ShisoRecipeDraftOutcome => ({
      ok: false,
      created: false,
      updated: false,
      saved: false,
      title: '',
      servings: null,
      ingredient_count: 0,
      step_count: 0,
      image_requested: false,
      code,
      message,
    });
    if (loadedConversationKeyRef.current !== conversationKey) {
      return emptyFailure('stale_context', 'The conversation changed before the recipe could be converted. Nothing was saved; the recipe remains in the previous conversation.');
    }
    const scopeAtStart = draftVaultScopeRef.current;
    const lifecycleAtStart = liveVaultLifecycle();
    let draft: GeneratedRecipeDraft;
    try {
      draft = normalizeGeneratedRecipeDraft(input.draft);
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'The recipe draft was invalid.';
      return emptyFailure('invalid_draft', `${detail} Nothing was created, changed or saved.`);
    }
    const previousRecord = workingRecipeRef.current;
    if (
      previousRecord !== null
      && previousRecord.imported !== undefined
      && previousRecord.savedRecipe === null
      && previousRecord.saveStatus !== 'saved'
    ) {
      return emptyFailure(
        'identity_conflict',
        'An imported recipe is currently open as an unsaved working draft. Save or discard it before creating or converting a different draft; nothing was overwritten.',
      );
    }
    const existing = previousRecord !== null
      && previousRecord.savedRecipe === null
      && previousRecord.saveStatus !== 'saved'
      ? previousRecord
      : null;
    const previousTask = existing?.task ?? null;
    const previousProvenance = existing?.provenance ?? null;
    const updated = existing !== null;
    const proposal = findLatestConversationalRecipeProposal(entriesRef.current);
    const latestUserMessage = latestUserMessageText(entriesRef.current);
    const authorizedServings = explicitServingCount(latestUserMessage) ?? null;
    // SCR-01-F1: trusted identity comes from the owner's explicit task or the
    // actual recipe proposal in this conversation — never from the provider's
    // draft title. If identity cannot be established reliably, fail closed
    // before mutating any draft state or writing the Vault. When a matching
    // proposal exists, the approved proposal (not the provider draft) is
    // materialized into the working recipe; provider differences are kept as a
    // transparent review finding.
    let trustedTask = previousTask;
    let effectiveDraft = draft;
    let conversionReview: ShisoConversionReview | null = null;
    const reviewFromDifferences = (
      proposalTitle: string,
      differences: ReturnType<typeof reconcileProviderDraftWithProposal>['differences'],
    ): ShisoConversionReview | null => differences.length === 0
      ? null
      : Object.freeze({
          summary: summarizeConversationalConversionReview(proposalTitle, differences),
          differences,
        });
    if (trustedTask !== null) {
      const match = classifyDraftAgainstTask(trustedTask, draft);
      if (match.decision === 'reject') {
        return emptyFailure(
          'identity_conflict',
          `This draft conflicts with the active ${trustedTask.requestedDish} creation task. The existing draft was kept unchanged; explicitly name a new recipe to start a separate task.`,
        );
      }
      const matchingProposal = proposal !== null && sameTaskRequestedDish(proposal.task, trustedTask)
        ? proposal
        : null;
      // An explicit owner refinement on an existing unsaved draft is an
      // intentional culinary change. Normal proposal conversion, approval or
      // save turns keep the agreed proposal as the source of truth.
      const intentionalRefinement = existing !== null
        && classifyCreationMessage(latestUserMessage, true).kind === 'refine';
      if (matchingProposal !== null && !intentionalRefinement) {
        const reconciled = reconcileProviderDraftWithProposal(matchingProposal, draft, {
          targetServings: authorizedServings,
        });
        if (reconciled.match.ok !== true) {
          const failed = reconciled.match as Extract<typeof reconciled.match, { readonly ok: false }>;
          return emptyFailure(failed.reason, failed.message);
        }
        if (reconciled.draft === null) {
          return emptyFailure('content_conflict', `This draft does not preserve the ${matchingProposal.title} recipe agreed in this conversation. The conversation and any existing draft were kept unchanged; nothing was created or saved.`);
        }
        effectiveDraft = reconciled.draft;
        conversionReview = reviewFromDifferences(matchingProposal.title, reconciled.differences);
      }
    } else {
      if (proposal === null) {
        return emptyFailure(
          'identity_unverified',
          updated
            ? 'I could not verify which recipe this draft belongs to from this conversation. The existing draft was kept unchanged; nothing was created or saved.'
            : 'I could not bind this draft to a complete recipe proposed in this conversation. The conversation was kept unchanged; nothing was created or saved.',
        );
      }
      const reconciled = reconcileProviderDraftWithProposal(proposal, draft, {
        targetServings: authorizedServings,
      });
      if (reconciled.match.ok !== true) {
        const failed = reconciled.match as Extract<typeof reconciled.match, { readonly ok: false }>;
        return emptyFailure(failed.reason, failed.message);
      }
      if (reconciled.draft === null) {
        return emptyFailure('content_conflict', `This draft does not preserve the ${proposal.title} recipe agreed in this conversation. The conversation and any existing draft were kept unchanged; nothing was created or saved.`);
      }
      effectiveDraft = reconciled.draft;
      conversionReview = reviewFromDifferences(proposal.title, reconciled.differences);
      trustedTask = proposal.task;
    }
    const task = trustedTask;
    const materializedDraft = effectiveDraft;
    creationTaskRef.current = task;
    const provenance: GeneratedRecipeProvenance = input.provider !== null
      ? { generated: true, providerId: input.provider.providerId, model: input.provider.model }
      : { generated: true, providerId: 'unrecorded', model: 'unrecorded' };
    const imageRequested = existing?.imageRequested === true
      || input.imageRequested
      || currentTurnImageRequestedRef.current;
    if (!updated) {
      creationOriginRecipeIdRef.current = recipe?.id ?? null;
      const oldToken = previousRecord?.stagedImage?.preview?.token ?? null;
      workingImageControllerRef.current?.close();
      if (oldToken) invalidateDraftPreviewToken(oldToken);
      const record = createWorkingRecipeRecord({
        id: `wr-${++workingRecipeSequenceRef.current}`,
        conversationKey,
        vaultScope: scopeAtStart,
        draft: materializedDraft,
        provenance,
        task,
        taskRequestedDish: task.requestedDish,
        imageRequested,
        prior: null,
        conversionReview,
      });
      setWorkingRecipeState(record);
    } else {
      const prior = {
        draft: existing.draft,
        provenance: existing.provenance,
        task: existing.task,
        taskRequestedDish: existing.taskRequestedDish,
        imageRequested: existing.imageRequested,
      };
      reviseWorkingRecipe({
        draft: materializedDraft,
        provenance,
        task,
        taskRequestedDish: task.requestedDish,
        imageRequested,
        prior,
        conversionReview,
      });
    }

    const stillCurrent = () => loadedConversationKeyRef.current === conversationKey
      && draftVaultScopeRef.current === scopeAtStart
      && liveVaultLifecycle() === lifecycleAtStart;
    let imageWorkflowMessage: string | null = null;
    if (imageRequested && stillCurrent() && !input.signal?.aborted) {
      imageWorkflowMessage = await beginWorkingRecipeImage();
    }
    let saved = false;
    let savedRecipe: ObsidianRecipe | null = null;
    let report: string | null = null;
    let saveError: string | null = null;
    // A combined "add a picture and save" request still stages the image first:
    // paid providers need explicit confirmation and the owner explicitly saves
    // the verified recipe/image pair through the working-recipe Save action.
    if (input.saveAuthorized && !imageRequested && !input.signal?.aborted && stillCurrent()) {
      const outcome = await saveCreatedDraftNow(stillCurrent, {
        draft: materializedDraft,
        provenance,
        task,
        imageRequested,
      });
      saved = outcome.saved;
      savedRecipe = outcome.recipe;
      report = outcome.report;
      saveError = outcome.errorMessage ?? null;
    } else if (input.saveAuthorized && input.signal?.aborted) {
      saveError = 'The request was cancelled before saving; the validated draft was kept unsaved.';
    }
    const countLabel = `${materializedDraft.ingredients.length} ingredient${materializedDraft.ingredients.length === 1 ? '' : 's'}, ${materializedDraft.steps.length} step${materializedDraft.steps.length === 1 ? '' : 's'}${materializedDraft.servings !== undefined ? `, serves ${materializedDraft.servings}` : ''}`;
    const imageNote = imageWorkflowMessage !== null
      ? ` ${imageWorkflowMessage}`
      : imageRequested && !saved
        ? ' No image has been generated or saved yet.'
        : '';
    const outcomeMessage = saved
      ? `${updated ? 'Updated' : 'Created'} the validated "${materializedDraft.title}" recipe draft and saved it to the Vault.${report ? ` ${report}` : ''}`
      : `${updated ? 'Updated' : 'Created'} the validated editable "${materializedDraft.title}" recipe draft (${countLabel}). It is UNSAVED.${imageNote}${saveError ? ` The save did not complete: ${saveError}` : ' Review or edit it, then save when ready.'}`;
    const message = conversionReview !== null ? `${conversionReview.summary} ${outcomeMessage}` : outcomeMessage;
    return {
      ok: true,
      created: !updated,
      updated,
      saved,
      title: materializedDraft.title,
      servings: materializedDraft.servings ?? null,
      ingredient_count: materializedDraft.ingredients.length,
      step_count: materializedDraft.steps.length,
      image_requested: imageRequested,
      ...(savedRecipe !== null ? { saved_recipe_id: savedRecipe.id } : {}),
      ...(imageWorkflowMessage !== null ? { image_workflow_message: imageWorkflowMessage } : {}),
      message,
    };
  }, [beginWorkingRecipeImage, conversationKey, invalidateDraftPreviewToken, liveVaultLifecycle, recipe?.id, reviseWorkingRecipe, saveCreatedDraftNow, setWorkingRecipeState]);
  createRecipeDraftPortRef.current = createConversationalRecipeDraft;

  const send = useCallback(async (requestedMessage?: string, options?: { readonly retry?: boolean; readonly resumeNutritionTask?: boolean; readonly startNutritionTask?: boolean }) => {
    const retry = options?.retry === true;
    const resumeNutritionTask = options?.resumeNutritionTask === true;
    const startNutritionTask = options?.startNutritionTask === true;
    const message = (requestedMessage ?? (resumeNutritionTask ? 'Resume Nutrition' : startNutritionTask ? 'Start Nutrition Task' : draft)).trim();
    if (message.length === 0 || conversationLoading) return;
    setNutritionStartActionAvailable(false);
    // Current-turn restrictions are derived from the raw owner message before
    // any model work. A no-Vault instruction also prevents the UI/tool context
    // from reading the selected Vault recipe as a fallback.
    activeTurnUserMessageRef.current = message;
    const pendingMismatchAtSend = pendingAuthorMismatchRef.current;
    const pendingMismatchScoped = pendingMismatchAtSend !== null
      && pendingMismatchAtSend.conversationKey === conversationKey
      && pendingMismatchAtSend.generation === conversationGenerationRef.current
      && pendingMismatchAtSend.vaultScope === draftVaultScopeRef.current
      && pendingMismatchAtSend.lifecycle === liveVaultLifecycle();
    const mismatchAcceptanceAtSend = pendingMismatchScoped
      ? classifyAuthorMismatchAcceptance(message, pendingMismatchAtSend)
      : null;
    turnAuthorMismatchAcceptanceRef.current = mismatchAcceptanceAtSend?.accepted
      ? mismatchAcceptanceAtSend
      : null;
    const baseRecipeDiscoveryIntent = classifyRecipeDiscoveryIntent(message);
    const mismatchAcceptanceIntent = mismatchAcceptanceAtSend?.accepted
      ? {
          ...baseRecipeDiscoveryIntent,
          requested: true,
          requiresDiscovery: false,
          requiresImport: true,
          reason: 'explicit_different_author_acceptance',
        }
      : null;
    const freshRecipeDiscoveryObjective = createRecipeDiscoveryObjective(message)
      ?? (mismatchAcceptanceIntent !== null
        ? createRecipeDiscoveryObjectiveFromIntent(
            message,
            mismatchAcceptanceIntent,
            pendingMismatchAtSend?.candidate_id
              ? { candidate_id: pendingMismatchAtSend.candidate_id }
              : pendingMismatchAtSend?.url
                ? { url: pendingMismatchAtSend.url }
                : undefined,
          )
        : null);
    const pendingObjectiveAtSend = pendingRecipeDiscoveryObjectiveRef.current;
    const pendingObjectiveScoped = pendingObjectiveAtSend !== null
      && pendingObjectiveAtSend.conversationKey === conversationKey
      && pendingObjectiveAtSend.generation === conversationGenerationRef.current
      && pendingObjectiveAtSend.vaultScope === draftVaultScopeRef.current
      && pendingObjectiveAtSend.lifecycle === liveVaultLifecycle();
    const followUp = message.trim().replace(/[.!]+$/, '');
    const replace = /^replace (?:it|the draft|my draft)(?: with #([1-9]))?$/i.exec(followUp);
    const selection = replace ?? /^import(?: one of those recipes(?: for review)?| it| #([1-9]))?(?: ((?:to )?(?:the )?vault|for review))?$/i.exec(followUp);
    const selectionSavesToVault = Boolean(selection?.[2] && /vault/i.test(selection[2]));
    const another = /^(?:find (?:a )?different recipe(?: (?:that|which) meets (?:the )?(?:original )?criteria)?|show me another one|find a different recipe that meets the original criteria)$/i.test(followUp);
    const continuing = Boolean(pendingObjectiveScoped && pendingObjectiveAtSend.progress?.discovered
      && (another || (selection && !pendingObjectiveAtSend.progress.imported
        && (!selection[1] || pendingObjectiveAtSend.progress.candidates[Number(selection[1]) - 1]))));
    const priorObjective = continuing ? pendingObjectiveAtSend?.objective : null;
    const chosen = continuing && selection?.[1]
      ? pendingObjectiveAtSend?.progress?.candidates[Number(selection[1]) - 1] : undefined;
    const openDraft = workingRecipeRef.current;
    const excluded = another && continuing
      ? [...(priorObjective?.excluded ?? []), ...(pendingObjectiveAtSend?.progress?.candidates.filter((candidate, index) =>
          pendingObjectiveAtSend.progress?.attempts.some(a => a.url === candidate.url) ||
          (!pendingObjectiveAtSend.progress?.attempts.length && index === 0)) ?? [])]
      : priorObjective?.excluded;
    const continuation: ShisoRecipeDiscoveryObjective | null = priorObjective ? {
      ...priorObjective,
      excluded,
      replacement: another && openDraft?.imported && openDraft.id === pendingObjectiveAtSend?.progress?.imported_working_recipe_id
        ? { id: openDraft.id, revision: openDraft.revision, authorized: false }
        : priorObjective.replacement && { ...priorObjective.replacement, authorized: Boolean(replace) },
      intent: { ...priorObjective.intent, requiresImport: !another, saveToVault: selectionSavesToVault },
      import_target: chosen ? { candidate_id: chosen.candidate_id } : undefined,
    } : null;
    const discoveryConfirmation = pendingObjectiveScoped
      && freshRecipeDiscoveryObjective === null
      && isRecipeDiscoveryConfirmation(message);
    const activeRecipeDiscoveryObjective = continuation ?? freshRecipeDiscoveryObjective
      ?? (discoveryConfirmation ? pendingObjectiveAtSend.objective : null);
    const remaining = pendingObjectiveAtSend?.progress?.candidates.filter(c =>
      !excluded?.some(e => e.url === c.url || e.title.toLowerCase() === c.title.toLowerCase())) ?? [];
    const pendingDiscoveryProgress = continuing && another && pendingObjectiveAtSend?.progress
      ? { ...pendingObjectiveAtSend.progress, imported: false, imported_working_recipe_id: undefined,
          candidates: remaining, discovered: remaining.length > 0,
          // An explicit owner request for different results authorizes one
          // fresh bounded discovery round; attempted candidates and rejected
          // publishers remain preserved for exclusion.
          discovery_queries: [], refinement_rounds: 0 }
      : activeRecipeDiscoveryObjective !== null && (discoveryConfirmation || continuing)
      ? pendingObjectiveAtSend?.progress
      : undefined;
    const resumeWorkingRecord = workingRecipeRef.current;
    const recipeDiscoveryResume = pendingDiscoveryProgress === undefined
      ? undefined
      : pendingDiscoveryProgress.imported
        && (
          resumeWorkingRecord === null
          || resumeWorkingRecord.id !== pendingDiscoveryProgress.imported_working_recipe_id
          || resumeWorkingRecord.savedRecipe !== null
          || resumeWorkingRecord.saveStatus === 'saved'
        )
        ? Object.freeze({
            ...pendingDiscoveryProgress,
            imported: false,
            imported_working_recipe_id: undefined,
          })
        : pendingDiscoveryProgress;
    const recipeDiscoveryIntent = activeRecipeDiscoveryObjective?.intent
      ?? mismatchAcceptanceIntent
      ?? baseRecipeDiscoveryIntent;
    const turnRestrictions = mergeTurnRestrictions(
      classifyTurnRestrictions(message),
      activeRecipeDiscoveryObjective?.turn_restrictions,
    );
    prohibitVaultAccessRef.current = turnRestrictions.prohibitVaultAccess;
    activeRecipeDiscoveryObjectiveRef.current = activeRecipeDiscoveryObjective;
    if (activeRecipeDiscoveryObjective !== null) {
      pendingRecipeDiscoveryObjectiveRef.current = {
        objective: activeRecipeDiscoveryObjective,
        conversationKey,
        generation: conversationGenerationRef.current,
        vaultScope: draftVaultScopeRef.current,
        lifecycle: liveVaultLifecycle(),
        ...(recipeDiscoveryResume !== undefined ? { progress: recipeDiscoveryResume } : {}),
      };
    } else if (pendingRecipeDiscoveryObjectiveRef.current !== null) {
      pendingRecipeDiscoveryObjectiveRef.current = null;
    }
    // Creation-specific image/save intent is derived from the raw user message
    // and any application-owned save-specific offer recorded for the immediately
    // preceding assistant reply. It is trusted application state, never model
    // output.
    const explicitImageRequest = classifyImageGenerationIntent(message).authorized;
    const directSaveIntent = classifySaveIntent(message);
    const saveCommandRejected = directSaveIntent.reason === 'conditional_or_withdrawn_save'
      || directSaveIntent.reason === 'ambiguous_save_intent'
      || directSaveIntent.reason === 'save_negated'
      || (directSaveIntent.reason === 'save_question' && /\bsav(?:e|ing)\b/i.test(message));

    // SCR-01-F1: consume any pending save-specific offer for this next user
    // message. The offer is valid only for the exact conversation generation,
    // Vault lifecycle, draft revision/content and assistant entry. Any edit,
    // switch, save, reload or unrelated intervening turn invalidates it.
    const pendingOffer = pendingCreationSaveOfferRef.current;
    pendingCreationSaveOfferRef.current = null;
    const lastEntry = entriesRef.current.length > 0
      ? entriesRef.current[entriesRef.current.length - 1]
      : null;
    const pendingOfferCurrent = pendingOffer !== null
      && loadedConversationKeyRef.current === pendingOffer.conversationKey
      && conversationKey === pendingOffer.conversationKey
      && conversationGenerationRef.current === pendingOffer.conversationGeneration
      && draftVaultScopeRef.current === pendingOffer.vaultScope
      && liveVaultLifecycle() === pendingOffer.vaultLifecycle
      && createdDraftRef.current !== null
      && createdProvenanceRef.current !== null
      && createdEditGenerationRef.current === pendingOffer.draftRevision
      && creationDraftFingerprint(createdDraftRef.current) === pendingOffer.draftFingerprint
      && lastEntry !== null
      && lastEntry.role === 'assistant'
      && lastEntry.key === pendingOffer.assistantEntryKey;
    const contextualCreationConfirmation = pendingOfferCurrent
      ? classifyCreationSaveConfirmation(message)
      : Object.freeze({ authorized: false, reason: 'no_current_save_offer' });
    const workingRecordAtStart = workingRecipeRef.current;
    const hasUnsavedWorkingAtStart = workingRecordAtStart !== null
      && workingRecordAtStart.savedRecipe === null
      && workingRecordAtStart.saveStatus !== 'saved';
    const saveIntentAuthorized = directSaveIntent.authorized || contextualCreationConfirmation.authorized;
    const creationSaveAuthorized = !recipeDiscoveryIntent.requested
      && !turnRestrictions.prohibitSave
      && !turnRestrictions.readOnly
      && saveIntentAuthorized;
    const importSaveAuthorized = recipeDiscoveryIntent.requested
      && !hasUnsavedWorkingAtStart
      && !turnRestrictions.prohibitSave
      && !turnRestrictions.readOnly
      && (recipeDiscoveryIntent.saveToVault || saveIntentAuthorized);
    const resumeImportedSaveAuthorized = activeRecipeDiscoveryObjective !== null
      && recipeDiscoveryResume?.imported === true
      && typeof recipeDiscoveryResume.imported_working_recipe_id === 'string'
      && workingRecordAtStart !== null
      && workingRecordAtStart.id === recipeDiscoveryResume.imported_working_recipe_id
      && workingRecordAtStart.savedRecipe === null
      && workingRecordAtStart.saveStatus !== 'saved'
      && workingRecordAtStart.imported?.extractionStatus === 'complete'
      && activeRecipeDiscoveryObjective.intent.saveToVault === true
      && !turnRestrictions.prohibitSave
      && !turnRestrictions.readOnly
      && !turnRestrictions.prohibitRecipeMutation
      && !turnRestrictions.prohibitApply;
    currentTurnImageRequestedRef.current = explicitImageRequest;
    // Every turn replaces the single-use creation save grant.
    creationSaveGrantRef.current = null;
    if (creationSaveAuthorized || importSaveAuthorized || resumeImportedSaveAuthorized) {
      const currentDraft = createdDraftRef.current;
      const baseGrant = {
        grantId: ++creationSaveSequenceRef.current,
        conversationKey,
        conversationGeneration: conversationGenerationRef.current,
        vaultScope: draftVaultScopeRef.current,
        vaultLifecycle: liveVaultLifecycle(),
        turnSeq: seqRef.current + 1,
        consumed: false,
      };
      if (importSaveAuthorized) {
        // An explicit import-to-Vault/save request binds to the exact imported
        // draft only after the extraction succeeds in this same turn.
        creationSaveGrantRef.current = {
          ...baseGrant,
          proposal: null,
          proposalFingerprint: null,
          draftRevision: null,
          draftFingerprint: null,
          pendingImport: true,
        };
      } else if (resumeImportedSaveAuthorized && workingRecordAtStart !== null) {
        // Retrying a save for the exact imported working recipe already
        // populated by this objective binds only to that revision; no new
        // import or model authority is created.
        creationSaveGrantRef.current = {
          ...baseGrant,
          proposal: null,
          proposalFingerprint: null,
          draftRevision: workingRecordAtStart.revision,
          draftFingerprint: creationDraftFingerprint(workingRecordAtStart.draft),
          pendingImport: false,
        };
      } else if (currentDraft !== null) {
        creationSaveGrantRef.current = {
          ...baseGrant,
          proposal: null,
          proposalFingerprint: null,
          draftRevision: createdEditGenerationRef.current,
          draftFingerprint: creationDraftFingerprint(currentDraft),
        };
      } else {
        const proposal = findLatestConversationalRecipeProposal(entriesRef.current);
        creationSaveGrantRef.current = {
          ...baseGrant,
          proposal,
          proposalFingerprint: proposal?.fingerprint ?? null,
          draftRevision: null,
          draftFingerprint: null,
        };
      }
    }
    // R1-2 defense in depth: the current objective's explicit restrictions
    // narrow standing kitchen authority at the UI grant lookup too. The core
    // conversation boundary independently enforces the same rule.
    const turnKitchenAuthority = classifyKitchenTurnAuthority(message);
    // ACI-02C — one conversation. Recipe creation/refinement reuses the
    // existing validated creation engine even when the user is in the ordinary
    // Chat surface. The legacy explicit create surface remains available for
    // historical entry points, but it is no longer required.
    const workingAtTurnStart = workingRecipeRef.current;
    const hasUnsavedWorking = workingAtTurnStart !== null
      && workingAtTurnStart.savedRecipe === null
      && workingAtTurnStart.saveStatus !== 'saved';
    const hasSavedWorking = workingAtTurnStart?.savedRecipe !== null && workingAtTurnStart?.savedRecipe !== undefined;
    const storedMeasurementPreference = measurementPreference !== undefined
      ? normalizeMeasurementPreference(measurementPreference)
      : settings !== undefined
        ? await loadMeasurementPreference(settings)
        : 'none';
    const explicitTurnMeasurementPreference = parseExplicitMeasurementPreference(message);
    // Stored preferences apply to newly generated recipes. An existing unsaved
    // or already-approved working recipe, or a conversation bound to an
    // existing Vault recipe, is never silently rewritten; an explicit request
    // wins.
    const contextMeasurementPreference = explicitTurnMeasurementPreference
      ?? (!hasUnsavedWorking && !hasSavedWorking && recipeContext === null && storedMeasurementPreference !== 'none'
        ? storedMeasurementPreference
        : undefined);
    const imageRetryRequest = isImageRetryRequest(message);
    const hasCreationContext =
      createdDraft !== null ||
      creationTaskRef.current !== null ||
      creationTaskName.length > 0;
    const creationClassification = classifyCreationMessage(message, hasCreationContext);
    const operationIntent = classifyImageOperationRequest(message);
    const followUpScope = classifyImageFollowUpScope(message);
    // A pronoun/contextual image operation ("generate one for it", "generate
    // them", "replace the image", "localize the external images") is an
    // inventory/image operation, not a new recipe request. The existing image
    // authorization and inventory-evidence path must see it before creation
    // routing.
    const imageFollowUpReference = !hasCreationContext &&
      (classifyImageFollowUpRequest(message) || referencesImageFollowUpTarget(message) || followUpScope !== null);
    const imageOperationReference = followUpScope !== null
      || referencesImageFollowUpTarget(message)
      || (operationIntent.authorized && (
        operationIntent.scope === 'set'
        || operationIntent.operations.includes('replace')
        || operationIntent.operations.includes('localize')
      ));
    const imageOperationOnly = creationClassification.kind === 'image_request' && (
      createdDraft === null || imageOperationReference
    );
    const creationAction =
      creationClassification.kind === 'create' ||
      creationClassification.kind === 'refine' ||
      creationClassification.kind === 'image_request' ||
      creationClassification.kind === 'resume';
    // A general "new recipe" mention is not a creation command. Only a clear
    // creation request that yields an actual dish identity enters the creation
    // engine without an existing draft. This reuses the existing task identity
    // extractor; it is not a new keyword gate.
    const clearNewCreation =
      creationClassification.kind === 'create' && createTaskIdentity(message) !== null;
    const nutritionOperation = isNutritionOperationRequest(message);
    const runCreationFlow = !recipeDiscoveryIntent.requested && !saveCommandRejected && !nutritionOperation && !imageFollowUpReference && !imageOperationOnly && (
      creationMode
      || (!hasCreationContext && clearNewCreation)
      || (hasCreationContext && (creationAction || creationSaveAuthorized))
      || (imageRetryRequest && (hasUnsavedWorking || hasSavedWorking))
    );
    // A new turn supersedes the old one. Abort is idempotent; the sequence guard
    // remains as defense against transports that resolve after abort.
    cancelPendingKitchenApproval();
    cancelPendingImageLocalizationApproval();
    setKitchenReceipts([]);
    activeTurnControllerRef.current?.abort();
    const controller = new AbortController();
    activeTurnControllerRef.current = controller;
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    const turnId = `turn-${seq}`;
    // Bind this turn to the exact conversation generation that started it. A
    // key switch, a reload, or a history resume advances the generation, so a
    // late provider completion can never be appended to the next transcript.
    const turnGeneration = conversationGenerationRef.current;
    const turnKey = conversationKey;
    const turnVaultState = {
      lifecycle: turnRestrictions.prohibitVaultAccess ? '' : liveVaultLifecycle(),
      used: false,
      stale: false,
    };
    activeTurnVaultRef.current = turnVaultState;
    const noteTurnVaultUse = (): boolean => {
      if (turnVaultState.stale) return false;
      const live = liveVaultLifecycle();
      if (live !== turnVaultState.lifecycle) {
        // The send-time lifecycle is immutable. A first Vault operation after
        // any transition (pending or committed) must not read either the old
        // or the replacement Vault under this turn.
        turnVaultState.stale = true;
        turnVaultState.used = true;
        controller.abort();
        return false;
      }
      // Bind at the FIRST Vault-dependent operation, before it reads live
      // state. An old tool that completes after a newer turn starts marks this
      // turn only, never the newer turn.
      turnVaultState.used = true;
      return true;
    };
    const isCurrentConversationTurn = () => seqRef.current === seq
      && conversationGenerationRef.current === turnGeneration
      && loadedConversationKeyRef.current === turnKey;
    const isCurrentVaultTurn = () => {
      const active = activeTurnVaultRef.current;
      return active === null
        || (!active.stale && (!active.used || active.lifecycle === liveVaultLifecycle()));
    };
    const isCurrentTurn = () => isCurrentConversationTurn() && isCurrentVaultTurn();
    if (requestedMessage === undefined) setDraft('');
    // Application-boundary image authorization: only the user's exact message
    // can create this turn's grant; the model never controls it.
    //
    // Target resolution is application-owned:
    //  - "this recipe" binds to the selected canonical recipe;
    //  - a pronoun follow-up ("generate one for it") binds ONLY to a unique
    //    authoritative inventory result stored from a previous observation;
    //  - ambiguous/absent targets grant nothing and the turn asks the owner.
    const imageIntent = classifyImageGenerationIntent(message);
    // Read-only/information questions remain a safety boundary. This is a
    // NEGATIVE gate on the existing explicit-intent classifier, not a retry
    // phrase list: ordinary continuation wording stays model-led.
    const readOnlyImageRequest = imageIntent.reason === 'inventory_or_information'
      || imageIntent.reason === 'how_to_question'
      || operationIntent.reason === 'inventory_or_information'
      || operationIntent.reason === 'how_to_question';
    const followUpRequest = classifyImageFollowUpRequest(message);
    const activeImageSession = activeImageSessionRef.current;
    // A continuation target is the exact active task for THIS conversation, or
    // the just-saved creation recipe while it remains the authoritative target.
    // The model interprets the owner's intent; this value only supplies trusted
    // task/recipe context. It is never spending authorization by itself.
    const activeTaskTarget = activeImageSession !== null && activeImageSession.key === conversationKey
      ? activeImageSession.recipe
      : null;
    const createdContinuationTarget = createdTargetActive && createdSavedRecipe !== null
      ? createdSavedRecipe
      : null;
    // The just-saved creation recipe outranks an ambient recipe session; a
    // deliberate recipe/conversation change clears createdTargetActive.
    const continuationTarget = createdContinuationTarget ?? activeTaskTarget;
    const selectedImageTarget = runCreationFlow ? null
      : createdContinuationTarget ?? (getImageRecipe?.() ?? null);
    const imageRevisionAtTurn = readCurrentImageRevision();
    imageInventoryEvidenceRef.current.noteImageRevision(imageRevisionAtTurn);
    imageSurveyStoreRef.current.noteImageRevision(imageRevisionAtTurn);
    // Resolve evidence BEFORE opening this turn's epoch. Opening the turn makes
    // every earlier in-flight inventory result non-actionable.
    const candidateState = imageInventoryEvidenceRef.current.resolve(
      conversationKey,
      imageRevisionAtTurn,
      currentImageRefFor,
    );
    const uniqueInventoryTarget = candidateState !== null && candidateState.ids.length === 1
      ? getImageRecipeById?.(candidateState.ids[0]) ?? null
      : null;
    const inventoryInvalidation = imageInventoryEvidenceRef.current.invalidationMessage(conversationKey);
    const surveyRecord = imageSurveyStoreRef.current.resolve(
      conversationKey,
      imageRevisionAtTurn,
      currentImageRefFor,
    );
    const surveyInvalidation = imageSurveyStoreRef.current.invalidationMessage(conversationKey);
    const inventoryTurn = imageInventoryEvidenceRef.current.beginTurn(
      currentImageVaultSessionIdRef.current,
      imageRevisionAtTurn,
    );
    imageInventoryTurnRef.current = inventoryTurn;
    const surveyTurn = imageSurveyStoreRef.current.beginTurn(
      currentImageVaultSessionIdRef.current,
      imageRevisionAtTurn,
    );
    imageSurveyTurnRef.current = surveyTurn;
    const requestedOperations: readonly ShisoImageOperation[] = operationIntent.authorized
      ? operationIntent.operations
      : imageIntent.authorized
        ? Object.freeze(['generate'] as const)
        : Object.freeze([] as const);
    const requestedOperation: ShisoImageOperation | null = requestedOperations.includes('localize')
      ? 'localize'
      : requestedOperations.includes('replace')
        ? 'replace'
        : requestedOperations.includes('generate')
          ? 'generate'
          : null;
    const failureVerb = requestedOperations.includes('localize')
      ? 'Nothing was downloaded or changed.'
      : 'Nothing was generated.';
    const surveyEligible = (record: typeof surveyRecord) => {
      if (record === null || requestedOperation === null) return [];
      return record.entries.filter((entry) => imageStatusEligibleForOperation(requestedOperation, entry.status));
    };
    let imageGrantTarget: ObsidianRecipe | null = null;
    let imageGrantAuthorized = false;
    let imageGrantReason: string = operationIntent.authorized ? operationIntent.reason : imageIntent.reason;
    let imageClarification: string | null = null;
    if (!runCreationFlow) {
      const referenceTarget = followUpRequest || referencesImageFollowUpTarget(message) || followUpScope !== null;
      const singularReference = referenceTarget && followUpScope !== 'set' && operationIntent.scope !== 'set';
      if (singularReference) {
        // Once an authoritative inventory has run in this conversation, a
        // pronoun must resolve through it. Never fall back to an ambient or
        // stale recipe when the inventory target is not unique.
        if (surveyRecord !== null || candidateState !== null) {
          const useSurvey = surveyRecord !== null;
          const eligibleEntries = surveyEligible(surveyRecord);
          const candidateIds = useSurvey ? eligibleEntries.map((entry) => entry.recipeId) : (candidateState?.ids ?? []);
          const candidateTitles = useSurvey ? eligibleEntries.map((entry) => entry.title) : (candidateState?.titles ?? []);
          const resolvedTarget = candidateIds.length === 1
            ? getImageRecipeById?.(candidateIds[0])
              ?? (selectedImageTarget && (
                selectedImageTarget.id === candidateIds[0]
                || selectedImageTarget.filePath === candidateIds[0]
                || selectedImageTarget.fileName === candidateIds[0]
                || recipeIdentityOf(selectedImageTarget) === candidateIds[0]
              ) ? selectedImageTarget : null)
            : null;
          if (resolvedTarget !== null) {
            imageGrantTarget = resolvedTarget;
            imageGrantAuthorized = true;
            imageGrantReason = 'follow_up_reference';
          } else if (candidateIds.length > 1) {
            imageClarification = `I can do that, but more than one recipe is a possible target: ${candidateTitles.slice(0, 6).join(', ')}. Which recipe should I use? ${failureVerb}`;
          } else {
            const invalidationForMessage = surveyInvalidation ?? inventoryInvalidation;
            if (invalidationForMessage !== null) {
              imageClarification = `${invalidationForMessage} ${failureVerb}`;
            } else {
              imageClarification = `I do not have one confirmed ${requestedOperations.includes('localize') ? 'external-image' : requestedOperations.includes('replace') ? 'existing-image' : 'missing-image'} recipe bound to this conversation. Tell me which recipe you mean; ${failureVerb}`;
            }
          }
        } else {
          const invalidationForMessage = surveyInvalidation ?? inventoryInvalidation;
          if (invalidationForMessage !== null) {
            imageClarification = `${invalidationForMessage} ${failureVerb}`;
          }
        }
      } else if (operationIntent.authorized && operationIntent.scope === 'set') {
        // Contextual target set ("generate them", "generate the missing
        // images", "localize the external images"). The application never
        // guesses identities: the tool resolver binds exact eligible targets
        // from the authoritative survey (or canonical recipe_ids the model
        // read from application tools) and enforces the batch/localization
        // approval before any provider/host contact.
        if (surveyRecord === null && surveyInvalidation !== null) {
          imageClarification = `${surveyInvalidation} ${failureVerb}`;
        } else {
          imageGrantAuthorized = true;
          imageGrantReason = operationIntent.reason;
        }
      } else if (operationIntent.authorized && operationIntent.scope !== 'set' && selectedImageTarget !== null) {
        imageGrantTarget = selectedImageTarget;
        imageGrantAuthorized = true;
        imageGrantReason = operationIntent.reason;
      } else if (operationIntent.authorized && operationIntent.scope !== 'set' && continuationTarget !== null) {
        imageGrantTarget = continuationTarget;
        imageGrantAuthorized = true;
        imageGrantReason = operationIntent.reason;
      } else if (imageIntent.authorized && selectedImageTarget !== null) {
        imageGrantTarget = selectedImageTarget;
        imageGrantAuthorized = true;
        imageGrantReason = imageIntent.reason;
      } else if (!readOnlyImageRequest && continuationTarget !== null) {
        // Model-led continuation. The exact active task/recipe identity is
        // supplied to the model; it decides whether the message continues the
        // task. The application still validates this target, turn ownership and
        // the active controller, and the controller still owns quote,
        // confirmation, preview and canonical save.
        imageGrantTarget = continuationTarget;
        imageGrantAuthorized = true;
        imageGrantReason = 'active_task_continuation';
      } else if (followUpRequest && uniqueInventoryTarget !== null) {
        imageGrantTarget = uniqueInventoryTarget;
        imageGrantAuthorized = true;
        imageGrantReason = 'follow_up_reference';
      } else if (imageIntent.authorized && uniqueInventoryTarget !== null && referenceTarget) {
        imageGrantTarget = uniqueInventoryTarget;
        imageGrantAuthorized = true;
      }
      // Keep the selected target visible to the refusal path so the model gets
      // a precise "no authorized target" result, but never authorize or open a
      // workflow from a read-only/informational message.
      if (!imageGrantAuthorized && selectedImageTarget !== null && imageClarification === null) {
        imageGrantTarget = selectedImageTarget;
      }
    }
    if (imageGrantTarget !== null && imageGrantAuthorized && !requestedOperations.includes('localize')) {
      // Bind the exact canonical target to this conversation before the model
      // can request the existing image controller.
      ensureImageSessionForTarget(imageGrantTarget, conversationKey);
    }
    const imageGrantIdentity = imageGrantTarget !== null ? recipeIdentityOf(imageGrantTarget) : '';
    const grantScope: 'single' | 'set' | 'unspecified' = operationIntent.authorized
      ? operationIntent.scope
      : imageGrantTarget !== null && imageGrantAuthorized
        ? 'single'
        : 'unspecified';
    const grantOperations: readonly ShisoImageOperation[] = requestedOperations.length > 0
      ? requestedOperations
      : imageGrantAuthorized && imageGrantReason === 'active_task_continuation'
        ? Object.freeze(['generate'] as const)
        : requestedOperations;
    imageGenerationGrantRef.current = {
      authorized: imageGrantAuthorized && (imageGrantIdentity.length > 0 || grantScope === 'set'),
      reason: imageGrantAuthorized && imageGrantIdentity.length === 0 && grantScope !== 'set' ? 'no_selected_recipe' : imageGrantReason,
      operations: grantOperations,
      scope: grantScope,
      recipeIdentity: imageGrantIdentity,
      targetRecipe: imageGrantTarget,
      turn: seq,
      consumed: false,
    };
    if (!retry) setRetryMessage(null);
    setCompletionPulse(false);
    setBusy(true);
    setStatus(null);
    // C1.7 S5: clear prior steps; only real engine events repopulate them.
    setProgressSteps([]);
    if (!retry) {
      setEntries((prev) => [
        ...prev,
        { key: `u${seq}`, role: 'user' as const, text: message, tools: [] },
      ]);
    }
    if (imageClarification !== null) {
      creationSaveGrantRef.current = null;
      setEntries((prev) => [
        ...prev,
        { key: `a${seq}`, role: 'assistant' as const, text: imageClarification!, tools: [] },
      ]);
      setBusy(false);
      setStatus(null);
      setRetryMessage(null);
      setCompletionPulse(false);
      return;
    }
    // The conversational creation task already persisted this exact recipe;
    // repeating "save it" is an honest no-op, not a second model call or write.
    if (
      !runCreationFlow
      && creationSaveAuthorized
      && createdDraft === null
      && createdSavedRecipe !== null
      && createdTargetActive
      && imageState.phase === 'idle'
    ) {
      creationSaveGrantRef.current = null;
      setEntries((prev) => [
        ...prev,
        {
          key: `a${seq}`,
          role: 'assistant' as const,
          text: `"${createdSavedRecipe.title}" is already saved in the Vault. No duplicate write was made.`,
          tools: [],
        },
      ]);
      setBusy(false);
      setStatus(null);
      setRetryMessage(null);
      setCompletionPulse(false);
      return;
    }

    if (runCreationFlow) {
      if (workingUnsaved === null && creationTaskRef.current === null && clearNewCreation) {
        creationOriginRecipeIdRef.current = recipe?.id ?? null;
      }
      const startingNewCreationTask = createdDraft !== null && creationClassification.kind === 'create';
      let requestImageForThisTask = explicitImageRequest || creationClassification.imageRequested;
      if (!startingNewCreationTask && workingUnsaved?.imageRequested === true) {
        requestImageForThisTask = true;
      }
      if (workingUnsaved?.imported && !startingNewCreationTask) requestImageForThisTask = explicitImageRequest;
      // The owner's requested dish is authoritative task evidence. A refinement
      // keeps it unless the owner explicitly replaces the dish. Explicit
      // ingredient replacements/removals update the SAME task requirements.
      const taskBeforeRefinement = creationTaskRef.current;
      const chooseTask = (task: CreationTaskIdentity | null) => {
        creationTaskRef.current = task;
        if (task === null) return;
        updateWorkingRecipeState((prev) => (
          prev !== null && prev.savedRecipe === null && prev.saveStatus !== 'saved'
            ? { ...prev, task, taskRequestedDish: task.requestedDish }
            : prev
        ));
      };
      const requirementChange = extractRequirementChange(message);
      const replacementDish = requirementChange === null ? extractReplacementDish(message) : '';
      if (replacementDish) {
        const replacement = createTaskIdentity(`Create a recipe for ${replacementDish}`);
        if (replacement) chooseTask(replacement);
      } else {
        if (requirementChange !== null && creationTaskRef.current !== null) {
          const updated = applyRequirementChange(creationTaskRef.current, requirementChange);
          if (updated) chooseTask(updated);
        } else if (creationClassification.kind === 'create') {
          const identity = createTaskIdentity(message);
          if (identity) chooseTask(identity);
        }
      }
      if (creationTaskRef.current !== null) {
        const withDiet = applyDietaryChange(creationTaskRef.current, message);
        if (withDiet !== creationTaskRef.current) chooseTask(withDiet);
      }
      const saveAuthorized = creationSaveAuthorized;
      if (saveAuthorized && !createdDraft && imageState.phase !== 'idle') {
        creationSaveGrantRef.current = null;
        const report = await saveActiveImagePreview();
        setEntries((prev) => [...prev, { key: `a${seq}`, role: 'assistant', text: report, tools: ['image workflow'] }]);
        setBusy(false);
        setStatus(null);
        setRetryMessage(null);
        return;
      }
      if (saveAuthorized && createdDraft && createdProvenance && (onSaveWorkingRecipe !== undefined || onSaveCreatedDraft !== undefined)) {
        setStatus('Saving the reviewed recipe through the normal Vault path…');
        try {
          if (!consumeCreationSaveAuthorizationRef.current()) {
            const message = 'The save confirmation is no longer valid for the current draft. Nothing was saved; review the draft and send a new save command.';
            updateWorkingRecipeState((prev) => (prev !== null ? withWorkingRecipeSaveFailed(prev, message) : prev));
            setEntries((prev) => [...prev, { key: `a${seq}`, role: 'assistant', text: `${message} Your draft remains unsaved.`, tools: [] }]);
            return;
          }
          const outcome = await saveCreatedDraftNow(isCurrentTurn);
          if (!isCurrentTurn() || outcome.superseded) return;
          if (outcome.saved) setCompletionPulse(true);
          const savedText = outcome.newerEditsPreserved
            ? CREATED_SAVE_SEPARATE_NOTICE
            : outcome.saved
              ? outcome.report ?? 'The reviewed recipe was saved successfully. You can create another recipe whenever you are ready.'
              : `The recipe was not saved.${outcome.errorMessage ? ` ${outcome.errorMessage}` : ' Your draft remains available for review.'}`;
          setEntries((prev) => [...prev, {
            key: `a${seq}`,
            role: 'assistant',
            text: savedText,
            tools: outcome.saved ? ['explicit recipe save', ...(outcome.report?.includes('image') ? ['image workflow'] : [])] : [],
          }]);
        } catch (error) {
          if (!isCurrentTurn()) return;
          const message = error instanceof GeneratedRecipePathCollisionError
            ? GENERATED_RECIPE_COLLISION_MESSAGE
            : error instanceof Error && error.message ? error.message : 'The recipe could not be saved. Your unsaved draft is still available.';
          updateWorkingRecipeState((prev) => (prev !== null ? withWorkingRecipeSaveFailed(prev, message) : prev));
          setEntries((prev) => [...prev, { key: `a${seq}`, role: 'assistant', text: `${message} Your draft remains unsaved.`, tools: [] }]);
        } finally {
          if (isCurrentTurn()) {
            setBusy(false);
            setStatus(null);
          }
        }
        return;
      }

      const answerQuestion = (text: string) => {
        setEntries((prev) => [...prev, { key: `a${seq}`, role: 'assistant', text, tools: ['draft context · no regeneration'] }]);
        setBusy(false);
        setStatus(null);
        setRetryMessage(null);
        setCompletionPulse(false);
      };

      if (imageRetryRequest) {
        if (createdDraft) {
          const report = await beginWorkingRecipeImage();
          answerQuestion(report);
          return;
        }
        if (hasSavedWorking) {
          const report = await beginSavedWorkingRecipeImage();
          answerQuestion(report);
          return;
        }
      }

      const creationAnswerContext = () => {
        const record = workingUnsaved;
        const answerDraft: GeneratedRecipeDraft | null = record?.draft ?? workingRecipe?.draft ?? null;
        const staged = record?.stagedImage ?? null;
        const savedRecord = workingRecipe?.savedRecipe !== null && workingRecipe?.savedRecipe !== undefined;
        return {
          title: record?.draft.title ?? workingRecipe?.draft.title ?? 'recipe',
          servings: answerDraft?.servings,
          ingredientNames: answerDraft?.ingredients.map((ingredient) => ingredient.name).filter(Boolean) ?? [],
          stepCount: answerDraft?.steps.length ?? 0,
          imageRequested: record?.imageRequested ?? workingRecipe?.imageRequested ?? false,
          draftSaved: savedRecord || (createdDraft === null && createdSaveMessage !== null && /saved/i.test(createdSaveMessage)),
          imagePendingConfirmation: staged?.phase === 'confirming' || imageState.phase === 'confirming',
          imagePreviewReady: staged?.phase === 'preview' || imageState.phase === 'preview',
          imageSaved: imageState.phase === 'saved' || savedRecord && Boolean(workingRecipe?.savedRecipe?.image),
        };
      };

      if (creationClassification.kind === 'conversation') {
        answerQuestion(answerCreationConversation(message, creationAnswerContext()));
        return;
      }

      if (creationClassification.kind === 'resume') {
        const task = creationTaskRef.current?.requestedDish || creationTaskName || createdDraft?.title || workingRecipe?.draft.title || 'the current recipe';
        if (!createdDraft && retryMessage !== null && /\b(?:try again|retry)\b/i.test(message)) {
          setBusy(false);
          setStatus(null);
          void send(retryMessage, { retry: true });
          return;
        }
        if (createdDraft) {
          const staged = workingUnsaved?.stagedImage;
          const imageStateText = staged?.phase === 'confirming'
            ? ' Its requested image is waiting for your explicit provider confirmation in the working recipe panel.'
            : staged?.phase === 'preview'
              ? ' Its requested image preview is staged in the working recipe panel and is not saved yet.'
              : workingUnsaved?.imageRequested
                ? ' Its requested image has not been generated or saved yet.'
                : ' No image was requested for this draft.';
          answerQuestion(`I resumed the existing ${task} task without changing it. The current draft is unsaved.${imageStateText} You can ask a question, refine it, or save it explicitly.`);
        } else if (createdSaveMessage) {
          const pendingImage = workingRecipe?.stagedImage;
          answerQuestion(`The last ${task} recipe was saved. ${pendingImage?.phase === 'confirming' ? 'Its image request is waiting in the working recipe panel for explicit confirmation.' : pendingImage?.phase === 'preview' ? 'Its image preview is staged in the working recipe panel and is not saved yet.' : imageState.phase === 'confirming' ? 'Its image request is waiting in the image panel for explicit confirmation.' : imageState.phase === 'preview' ? 'Its image preview is waiting for Save Image or Cancel.' : imageState.phase === 'saved' ? 'Its image is saved.' : 'No image workflow is currently active.'}`);
        } else {
          answerQuestion('There is no resumable recipe task in this conversation. Tell me which recipe you want to create; I will not generate or save anything until you do.');
        }
        return;
      }

      if (creationClassification.kind === 'question') {
        answerQuestion(answerCreationQuestion(message, creationAnswerContext()));
        return;
      }

      if (creationClassification.kind === 'image_request') {
        if (createdDraft) {
          const report = await beginWorkingRecipeImage();
          answerQuestion(report);
          return;
        }
        answerQuestion('There is no unsaved working recipe to attach an image to. Tell me which recipe you want to create, and include the image request so I can keep it with the working recipe.');
        return;
      }

      setStatus(createdDraft ? 'Shiso is refining the same recipe draft…' : 'Shiso is creating a structured recipe draft…');
      try {
        const refiningExistingDraft = createdDraft !== null && creationClassification.kind !== 'create';
        const previous = refiningExistingDraft && createdDraft ? editableCreatedDraft() : undefined;
        const requestedServings = explicitServingCount(message);
        const effectiveMeasurement = resolveGenerationMeasurementPreference({
          stored: storedMeasurementPreference,
          requestText: message,
          isRefinement: refiningExistingDraft,
        });
        const constraints = {
          ...(requestedServings !== undefined ? { servings: requestedServings } : {}),
          ...(effectiveMeasurement !== null ? { measurementPreference: effectiveMeasurement } : {}),
        };
        const result = await requestGeneratedRecipe(network, message, constraints, previous, controller.signal);
        const taskMatch = classifyDraftAgainstTask(creationTaskRef.current, result.draft);
        if (taskMatch.decision === 'reject') {
          throw taskMatch.constraint
            ? new CreationTaskRequirementError(creationTaskRef.current, taskMatch)
            : new CreationTaskMismatchError(
              creationTaskRef.current?.requestedDish ?? 'requested dish',
              result.draft.title,
            );
        }
        if (requestedServings !== undefined && result.draft.servings !== requestedServings) {
          throw new Error(`The selected model did not return a draft for ${requestedServings} servings. Your existing draft was kept unchanged; try stating the serving count again.`);
        }
        if (!isCurrentTurn()) return;
        if (refiningExistingDraft && workingUnsaved !== null) {
          const prior = {
            draft: workingUnsaved.draft,
            provenance: workingUnsaved.provenance,
            task: taskBeforeRefinement,
            taskRequestedDish: taskBeforeRefinement?.requestedDish ?? workingUnsaved.taskRequestedDish,
            imageRequested: workingUnsaved.imageRequested,
          };
          reviseWorkingRecipe({
            draft: result.draft,
            provenance: result.provenance,
            task: creationTaskRef.current,
            taskRequestedDish: creationTaskRef.current?.requestedDish ?? workingUnsaved.taskRequestedDish,
            imageRequested: requestImageForThisTask,
            prior,
          });
        } else {
          workingImageControllerRef.current?.close();
          const oldToken = workingRecipeRef.current?.stagedImage?.preview?.token ?? null;
          if (oldToken) invalidateDraftPreviewToken(oldToken);
          const record = createWorkingRecipeRecord({
            id: `wr-${++workingRecipeSequenceRef.current}`,
            conversationKey,
            vaultScope: draftVaultScope,
            draft: result.draft,
            provenance: result.provenance,
            task: creationTaskRef.current,
            taskRequestedDish: creationTaskRef.current?.requestedDish ?? null,
            imageRequested: requestImageForThisTask,
            prior: null,
          });
          setWorkingRecipeState(record);
        }
        let imageWorkflowMessage: string | null = null;
        if (requestImageForThisTask) {
          imageWorkflowMessage = await beginWorkingRecipeImage();
        }
        const imageNote = requestImageForThisTask
          ? ` I also kept your image request with this working recipe.${imageWorkflowMessage ? ` ${imageWorkflowMessage}` : ''}`
          : '';
        const variationNote = taskMatch.decision === 'review'
          ? ` I kept your ${creationTaskRef.current?.requestedDish ?? 'requested dish'} task, but this draft is a culinary variation rather than a literal title match. Review it before saving; the task identity remains yours, not the provider's.`
          : '';
        setEntries((prev) => [...prev, {
          key: `a${seq}`,
          role: 'assistant',
          text: (refiningExistingDraft
            ? `I updated the existing ${result.draft.title} draft using your request. Review or edit the ingredients and instructions in the working recipe; nothing has been saved.`
            : `I created a structured ${result.draft.title} draft. Review or edit it in the working recipe; nothing has been saved.`) + imageNote + variationNote,
          tools: [`${result.provenance.providerId} · ${result.provenance.model}`, 'validated recipe draft'],
        }]);
        setStatus(null);
        setRetryMessage(null);
        setCompletionPulse(true);
      } catch (error) {
        if (!isCurrentTurn()) return;
        setCompletionPulse(false);
        if (controller.signal.aborted) {
          setStatus('The recipe request was cancelled. Your draft is unchanged; send the instruction again when you are ready.');
          setRetryMessage(message);
          setBusy(false);
          return;
        }
        if (error instanceof CreationTaskRequirementError || error instanceof CreationTaskMismatchError) {
          const text = error instanceof CreationTaskRequirementError
            ? `${error.message} ${createdDraft && creationClassification.kind !== 'create' ? 'Your existing draft is unchanged.' : 'No draft was accepted.'} Nothing was saved and no image was generated.`
            : `The provider returned "${error.generatedTitle}" instead of the requested "${error.requestedDish}". ${createdDraft && creationClassification.kind !== 'create' ? 'Your existing draft is unchanged.' : 'No draft was accepted.'} Nothing was saved and no image was generated.`;
          setStatus(text);
          setRetryMessage(message);
          setEntries((prev) => [...prev, {
            key: `a${seq}`,
            role: 'assistant',
            text,
            tools: [error instanceof CreationTaskRequirementError ? 'recipe requirements · unmet' : 'recipe identity check · rejected'],
          }]);
          setBusy(false);
          return;
        }
        const failureMessage = error instanceof CreateRecipeClientError && error.code === 'RECIPE_GENERATION_NOT_VERIFIED'
          ? 'This selected model can return structured text but has not been verified for recipe creation. Verify recipe creation for this model in AI Settings or choose a verified text model. No fallback was used.'
          : error instanceof CreateRecipeClientError && error.code === 'UNSUPPORTED_CAPABILITY'
            ? 'The current AI selection is not enabled for structured recipe creation. Choose a compatible model or complete its recipe-generation verification in AI Settings. No fallback was used.'
            : error instanceof Error && error.message
              ? `${error.message} Your current draft was kept unchanged.`
              : 'Shiso could not create or refine the recipe draft. Your current draft was kept unchanged.';
        setStatus(failureMessage);
        setRetryMessage(message);
      } finally {
        if (isCurrentTurn()) setBusy(false);
      }
      return;
    }

    // H-2 SECURITY: classify THIS user message with the trusted, deterministic
    // classifier and (re)issue the single-slot save authorization for this turn,
    // bound to the ACTIVE recipe. Every message replaces the slot — including a
    // message that does not ask to save, which clears any previous turn's
    // authorization. The model never sees or influences this decision.
    const saveIntent = classifySaveIntent(message);
    if (saveIntent.authorized && imageState.phase !== 'idle') {
      const report = await saveActiveImagePreview();
      setEntries((prev) => [...prev, { key: `a${seq}`, role: 'assistant', text: report, tools: ['image workflow'] }]);
      setBusy(false);
      setStatus(null);
      setRetryMessage(null);
      return;
    }
    trustedNutritionSelectionMessageRef.current = message;
    const authorizationRecipe = getSaveAuthorizationRecipe?.()
      ?? recipe
      ?? (turnRestrictions.prohibitVaultAccess ? null : selectedVaultRecipeContext(vaultCapabilities));
    const authorizationRecipeIdentity = recipeIdentityOf(authorizationRecipe);
    nutritionSavePolicyRef.current = {
      turn: seq,
      allowed:
        nutritionAuthority.enabled &&
        nutritionAuthority.vaultScope.length > 0 &&
        saveIntent.reason !== 'save_negated' &&
        !turnRestrictions.restricted,
      applied: false,
      recipeIdentity: authorizationRecipeIdentity,
      vaultScope: nutritionAuthority.vaultScope,
      restrictions: turnRestrictions,
    };
    shisoRef.current.issueSaveAuthorization({
      authorized: saveIntent.authorized,
      recipe_identity: authorizationRecipeIdentity,
      turn: seq,
    });

    const turnWorkingStateNote = [
      activeRecipeDiscoveryObjective !== null && discoveryConfirmation
        ? `The owner's current message confirms the active recipe discovery objective from: "${activeRecipeDiscoveryObjective.original_message.slice(0, 160)}". Execute the mounted discovery/import capabilities now; do not ask permission, offer or merely promise.${turnRestrictions.prohibitSave ? ' Saving is not authorized; import only into an unsaved working recipe.' : ''}`
        : '',
      workingStateNote,
      imageGrantTarget !== null
        ? imageGrantAuthorized
          ? `Authorized image target for this user turn: ${imageGrantTarget.title}.`
          : `Current image target for context only: ${imageGrantTarget.title}. No image request is authorized for this message.`
        : imageGrantAuthorized && requestedOperations.length > 0
          ? `Authorized image operation for this user turn: ${requestedOperations.join('/')} over the application-resolved contextual target set.`
          : '',
      nutritionAuthority.enabled && nutritionAuthority.vaultScope.length > 0
        ? 'Standing nutrition authority is active for this Vault. For an equal authored alternative, select one reasonable branch, state the assumption, and complete the existing nutrition workflow; never combine alternatives.'
        : '',
      turnRestrictions.prohibitVaultAccess
        ? 'The current user instruction explicitly prohibits accessing the Vault in this turn. Do not call Vault read, search, selection, inventory, or investigation capabilities; answer from general culinary knowledge and state any limitation.'
        : '',
    ].filter(Boolean).join(' ');
    const turnVaultCapability = vaultCapabilities === undefined
      ? undefined
      : {
          getStatus: () => {
            if (!noteTurnVaultUse()) {
              return {
                vault_id: '',
                source: 'starter' as const,
                recipe_count: 0,
                note_count: 0,
                connected: false,
                lifecycle_id: turnVaultState.lifecycle,
              };
            }
            return vaultCapabilities.getStatus();
          },
          searchRecipes: (
            request: Parameters<ShisoVaultCapability['searchRecipes']>[0],
            signal?: AbortSignal,
          ) => {
            if (!noteTurnVaultUse()) {
              return {
                query: request.query,
                field: request.field ?? 'all',
                results: [],
                total_matches: 0,
                truncated: false,
              };
            }
            return vaultCapabilities.searchRecipes(request, signal);
          },
          ...(vaultCapabilities.indexRecipes !== undefined
            ? {
                indexRecipes: (
                  request: Parameters<NonNullable<ShisoVaultCapability['indexRecipes']>>[0],
                  signal?: AbortSignal,
                ) => {
                  if (!noteTurnVaultUse()) {
                    return {
                      total_recipes: 0,
                      offset: request?.offset ?? 0,
                      limit: request?.limit ?? 0,
                      entries: [],
                      has_more: false,
                      complete: false,
                      cuisines: [],
                      categories: [],
                      unknown_cuisine_count: 0,
                    };
                  }
                  return vaultCapabilities.indexRecipes!(request, signal);
                },
              }
            : {}),
          getRecipe: (recipeId: string) => {
            if (!noteTurnVaultUse()) return null;
            return vaultCapabilities.getRecipe(recipeId);
          },
          selectRecipe: (recipeId: string) => {
            if (!noteTurnVaultUse()) return null;
            return vaultCapabilities.selectRecipe(recipeId);
          },
          getSelectedRecipe: () => {
            if (!noteTurnVaultUse()) return null;
            return vaultCapabilities.getSelectedRecipe();
          },
          ...(vaultCapabilities.investigateRecipes !== undefined
            ? {
                investigateRecipes: (
                  request: Parameters<NonNullable<ShisoVaultCapability['investigateRecipes']>>[0],
                  signal?: AbortSignal,
                ) => {
                  if (!noteTurnVaultUse()) {
                    return {
                      mode: request.mode,
                      vault_scope: '',
                      total_recipes: 0,
                      scanned_recipes: 0,
                      scan_complete: false,
                      total_matches: 0,
                      included_recipes: 0,
                      omitted_matches: 0,
                      coverage_complete: false,
                      truncated: false,
                      termination: 'changed_source' as const,
                      changed_source: true as const,
                    };
                  }
                  return vaultCapabilities.investigateRecipes!(request, signal);
                },
              }
            : {}),
          ...(vaultCapabilities.inventoryImages !== undefined
            ? {
                inventoryImages: (
                  request: Parameters<NonNullable<ShisoVaultCapability['inventoryImages']>>[0],
                  signal?: AbortSignal,
                ) => {
                  if (!noteTurnVaultUse()) {
                    return Promise.resolve({
                      entries: [],
                      counts: { missing: 0, broken: 0, valid: 0, external: 0, unknown: 0 },
                      scanned_recipes: 0,
                      coverage_complete: false,
                      total_recipes: 0,
                      total_matches: 0,
                      offset: request.offset ?? 0,
                      limit: request.limit ?? 0,
                      has_more: false,
                      truncated: false,
                      cancelled: true as const,
                    });
                  }
                  return vaultCapabilities.inventoryImages!(request, signal);
                },
              }
            : {}),
        };
    // A Proxy preserves every live getter of the shared tool context (the
    // deterministic nutrition shortcuts spread it) while substituting a
    // per-turn Vault capability that records the exact live lifecycle at its
    // first Vault operation.
    const turnToolContext = new Proxy(toolContext, {
      get(target, property, receiver) {
        if (property === 'vault') return turnVaultCapability;
        return Reflect.get(target, property, receiver);
      },
      getOwnPropertyDescriptor(target, property) {
        if (property === 'vault') {
          return {
            value: turnVaultCapability,
            enumerable: true,
            configurable: true,
            writable: false,
          };
        }
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
    }) as ShisoToolContext;

    const liveNutritionTaskAtSend = currentNutritionTaskLiveRef.current();
    const storedNutritionTaskAtSend = activeNutritionTaskRef.current;
    if (
      storedNutritionTaskAtSend !== null
      && (liveNutritionTaskAtSend === null || !sameNutritionTaskBinding(storedNutritionTaskAtSend, liveNutritionTaskAtSend))
    ) {
      // Recipe/Vault/conversation/manual-review movement invalidates an old
      // continuation binding before the model is even consulted.
      activeNutritionTaskRef.current = null;
      setPendingNutritionTaskBinding(null);
    }
    turnNutritionTaskIntentRef.current = undefined;
    const findingsBeforeTurn = conversation.findings.length;

    const outcome = await runShisoConversationTurn(
      {
        network,
        context: {
          recipe:
            recipeContext === null
              ? null
              : {
                  title: recipeContext.title,
                  servings: recipeContext.servings,
                  ingredientCount: recipeContext.ingredients.length,
                  stepCount: recipeContext.instructions.length,
                },
          nutrition: {
            available: nutritionAvailable,
            summary: effectiveNutritionSummary,
            unresolvedCount: nutritionCoverage.unresolved,
            needsAmountCount: nutritionCoverage.needs_amount,
            needsMatchCount: nutritionCoverage.needs_match + nutritionCoverage.review_suggested,
            unsavedWorkingReview: nutritionUnsaved,
          },
          ...(createdDraft !== null
            ? {
                draft: {
                  title: createdDraft.title,
                  servings: createdDraft.servings ?? null,
                  ingredientCount: createdDraft.ingredients.length,
                  ingredients: createdDraft.ingredients.slice(0, 24).map((ingredient) =>
                    `${ingredient.amount ?? ''} ${ingredient.unit ?? ''} ${ingredient.name}`.trim()
                  ),
                  stepCount: createdDraft.steps.length,
                  unsaved: workingUnsaved !== null,
                  imageRequested: workingUnsaved?.imageRequested === true,
                },
              }
            : {}),
          ...(contextMeasurementPreference !== undefined ? { measurementPreference: contextMeasurementPreference } : {}),
          recipeKey,
          sessionIdentity,
        },
        toolContext: turnToolContext,
        signal: controller.signal,
        retry,
        authorizeKitchenTask: (task) => {
          if (!turnAuthorizesKitchenTask(turnKitchenAuthority, task)) return false;
          const control = kitchenAuthorityRef.current;
          const current = control.read?.() ?? { active: control.active, scopes: control.scopes };
          return kitchenScopesCoverTask(current.active, current.scopes, task);
        },
        confirmKitchenTask: async (task) => {
          if (!isCurrentTurn() || controller.signal.aborted) return false;
          return requestKitchenApproval(task, turnId);
        },
        ...(turnWorkingStateNote.length > 0 ? { workingStateNote: turnWorkingStateNote } : {}),
        ...(activeRecipeDiscoveryObjective !== null ? { recipeDiscoveryObjective: activeRecipeDiscoveryObjective } : {}),
        ...(recipeDiscoveryResume !== undefined ? { recipeDiscoveryResume } : {}),
        turnRestrictions,
        nutritionAuthority: { enabled: nutritionAuthority.enabled },
        nutritionTaskContinuity: {
          currentBinding: () => activeNutritionTaskRef.current,
          liveBinding: () => currentNutritionTaskLiveRef.current(),
          clear: () => {
            activeNutritionTaskRef.current = null;
            setPendingNutritionTaskBinding(null);
          },
          observeTaskIntent: (intent) => { turnNutritionTaskIntentRef.current = intent; },
        },
        resumeNutritionTask: resumeNutritionTask === true,
        startNutritionTask: startNutritionTask === true,
        // Read-only, real-step notifications. A superseded turn's steps are
        // ignored so a late callback cannot paint over the active turn.
        onProgress: (progress) => {
          if (isCurrentTurn()) {
            setProgressSteps((prev) => [...prev, progress].slice(-12));
          }
        },
        onKitchenTaskReceipt: (receipt) => {
          if (isCurrentTurn()) {
            setKitchenReceipts((prev) => [...prev, receipt].slice(-3));
          }
        },
      },
      conversation,
      message,
    );

    // A superseded turn can never paint over a newer one, and a turn can never
    // cross into another conversation generation or Vault lifecycle.
    if (!isCurrentTurn()) {
      cancelPendingKitchenApproval(turnId);
      cancelPendingImageLocalizationApproval(turnId);
      activeRecipeDiscoveryObjectiveRef.current = null;
      if (isCurrentConversationTurn() && activeTurnVaultRef.current === turnVaultState) {
        activeTurnVaultRef.current = null;
        setBusy(false);
        setCompletionPulse(false);
        setProgressSteps([]);
        setStatus('The live Vault changed before this reply completed. The previous result was not used. You can retry in the current Vault.');
        setRetryMessage(message);
        shisoRef.current.clearSaveAuthorization();
      }
      return;
    }
    if (outcome.cancelled) {
      cancelPendingKitchenApproval(turnId);
      cancelPendingImageLocalizationApproval(turnId);
      activeRecipeDiscoveryObjectiveRef.current = null;
      if (activeTurnVaultRef.current === turnVaultState) activeTurnVaultRef.current = null;
      setBusy(false);
      setCompletionPulse(false);
      // A cancelled tool step may already have changed the working copy. Do not
      // offer an automatic retry that could repeat it; the user can review the
      // working recipe and send a fresh instruction.
      setRetryMessage(null);
      setStatus('This turn was cancelled. Your conversation is preserved. Review the working recipe before sending another instruction.');
      return;
    }
    cancelPendingKitchenApproval(turnId);
    cancelPendingImageLocalizationApproval(turnId);
    if (activeRecipeDiscoveryObjective !== null) {
      const pendingObjective = pendingRecipeDiscoveryObjectiveRef.current;
      const samePendingObjective = pendingObjective !== null
        && pendingObjective.objective === activeRecipeDiscoveryObjective
        && pendingObjective.conversationKey === turnKey;
      if (outcome.recipeDiscoveryWorkflow?.completed && (!activeRecipeDiscoveryObjective.intent.requiresDiscovery || outcome.recipeDiscoveryWorkflow.progress.saved)) {
        if (samePendingObjective) pendingRecipeDiscoveryObjectiveRef.current = null;
      } else if (outcome.recipeDiscoveryWorkflow !== undefined && samePendingObjective) {
        // Preserve the objective and actual progress across recoverable
        // discovery/import/save failures so an explicit retry resumes without
        // repeating completed steps or losing restrictions/author identity.
        pendingRecipeDiscoveryObjectiveRef.current = {
          ...pendingObjective,
          progress: outcome.recipeDiscoveryWorkflow.progress,
        };
      }
    }
    activeRecipeDiscoveryObjectiveRef.current = null;
    // TKC-NSR-01-F1: update or invalidate the application-bound nutrition task
    // from this turn's real receipts and the CURRENT live context. A stored
    // binding is never inferred from assistant prose or restored findings.
    const newTurnFindings = outcome.state.findings.slice(findingsBeforeTurn);
    const nutritionAuthorityDeniedThisTurn = newTurnFindings.some((finding) =>
      finding.ok === false
      && finding.summary.includes('application-owned current-turn nutrition task')
    );
    {
      const turnTouchedNutrition = outcome.toolsUsed.some(isNutritionTaskTool)
        && newTurnFindings.some((finding) => isNutritionTaskTool(finding.tool) && finding.ok);
      const taskIntent = turnNutritionTaskIntentRef.current;
      const explicitNutritionRequest = isNutritionOperationRequest(message);
      const liveAfter = currentNutritionTaskLiveRef.current();
      const stillPending = liveAfter !== null && nutritionContinuationPending(turnToolContext).pending;
      const savedThisTurn = outcome.toolsUsed.includes('save_working_recipe')
        && [...outcome.state.findings].reverse().find((finding) => finding.tool === 'save_working_recipe')?.ok === true;
      const invalidated = outcome.cancelled
        || turnRestrictions.restricted
        || taskIntent === 'cancel_active_task'
        || taskIntent === 'new_task'
        || savedThisTurn
        || !stillPending
        || liveAfter === null;
      if (invalidated) {
        activeNutritionTaskRef.current = null;
        setPendingNutritionTaskBinding(null);
      } else if (
        turnTouchedNutrition
        || explicitNutritionRequest
        || outcome.nutritionTaskResumeAvailable === true
      ) {
        const previous = activeNutritionTaskRef.current;
        const sameTaskContext = previous !== null
          && previous.conversationKey === liveAfter.conversationKey
          && previous.conversationGeneration === liveAfter.conversationGeneration
          && previous.vaultId === liveAfter.vaultId
          && previous.vaultLifecycle === liveAfter.vaultLifecycle
          && previous.recipeIdentity === liveAfter.recipeIdentity
          && previous.recipeKey === liveAfter.recipeKey
          && previous.sessionIdentity === liveAfter.sessionIdentity;
        const next = createNutritionTaskBinding(
          liveAfter,
          sameTaskContext ? previous.taskId : `${turnKey}:${seq}`,
          sameTaskContext ? previous.createdTurn : seq,
        );
        activeNutritionTaskRef.current = next;
        setPendingNutritionTaskBinding(next);
      } else if (outcome.toolsUsed.length === 0) {
        // A passive conversational reply keeps a still-exact pending task
        // resumable through the explicit Resume Nutrition action. No mutation
        // occurred and a later unrelated request still cannot resume it.
        const previous = activeNutritionTaskRef.current;
        if (previous !== null && sameNutritionTaskBinding(previous, liveAfter)) {
          setPendingNutritionTaskBinding(previous);
        } else {
          activeNutritionTaskRef.current = null;
          setPendingNutritionTaskBinding(null);
        }
      } else {
        activeNutritionTaskRef.current = null;
        setPendingNutritionTaskBinding(null);
      }
    }
    setNutritionStartActionAvailable(
      (outcome.nutritionTaskStartAvailable === true || nutritionAuthorityDeniedThisTurn)
      && !turnRestrictions.restricted
      && !outcome.cancelled,
    );
    setConversation(outcome.state);
    setBusy(false);
    if (activeTurnVaultRef.current === turnVaultState) activeTurnVaultRef.current = null;
    if (outcome.ok && outcome.message !== null) {
      const launchedNutritionAnalysis = requestedMessage?.startsWith(
        'Analyze the complete nutrition for this recipe.',
      ) === true;
      const nutritionFinding = launchedNutritionAnalysis
        ? [...outcome.state.findings].reverse().find((finding) => finding.tool === 'run_nutrition_analysis')
        : undefined;
      // Do not let a provider's free-form reply claim that nutrition ran when
      // the application has no successful analysis observation to confirm it.
      const providerMessage = launchedNutritionAnalysis && nutritionFinding?.ok !== true
        ? `I could not confirm a completed nutrition analysis. ${nutritionFinding?.summary ?? 'SHISO did not run the recipe nutrition tool.'} No new nutrition totals are confirmed. You can retry or use the local source pass in Advanced Nutrition.`
        : outcome.message;
      const turnReview = workingRecipeRef.current?.conversionReview ?? null;
      const confirmedMessage = turnReview !== null
        && outcome.toolsUsed.includes('create_recipe_draft')
        && !providerMessage.includes(turnReview.summary)
        ? `${providerMessage}\n\nConversion review: ${turnReview.summary}`
        : providerMessage;
      const assistantEntryKey = `a${seq}`;
      setEntries((prev) => [
        ...prev,
        {
          key: assistantEntryKey,
          role: 'assistant' as const,
          text: confirmedMessage,
          tools: outcome.toolsUsed,
        },
      ]);
      // SCR-01-F1: only an unambiguous save-specific question about an existing
      // unsaved draft arms a one-shot application-owned offer. The offer is
      // bound to this exact conversation, Vault episode and draft revision.
      const offerRecord = workingRecipeRef.current;
      const draftForOffer = offerRecord !== null && offerRecord.savedRecipe === null && offerRecord.saveStatus !== 'saved'
        ? offerRecord.draft
        : null;
      const offerIntent = classifyCreationSaveOffer(providerMessage);
      if (
        offerIntent.offered
        && draftForOffer !== null
        && offerRecord !== null
        && loadedConversationKeyRef.current === turnKey
        && conversationGenerationRef.current === turnGeneration
      ) {
        pendingCreationSaveOfferRef.current = {
          offerId: ++creationSaveSequenceRef.current,
          conversationKey: turnKey,
          conversationGeneration: turnGeneration,
          vaultScope: draftVaultScopeRef.current,
          vaultLifecycle: liveVaultLifecycle(),
          draftRevision: offerRecord.revision,
          draftFingerprint: creationDraftFingerprint(draftForOffer),
          assistantEntryKey,
        };
      } else {
        pendingCreationSaveOfferRef.current = null;
      }
      setStatus(null);
      setRetryMessage(null);
      setCompletionPulse(true);
    } else {
      if (activeTurnVaultRef.current === turnVaultState) activeTurnVaultRef.current = null;
      setCompletionPulse(false);
      setStatus(outcome.status ?? 'Shiso could not complete that request.');
      // No successful mutation can be present on this failure path: a turn with
      // a successful capability returns a deterministic report (ok=true). Retry
      // therefore re-sends the user's retained message without repeating edits.
      setRetryMessage(message);
    }
  }, [
    busy, conversation, draft, network, nutritionAvailable, nutritionRows, nutritionSummary,
    nutritionUnsaved, recipeContext, recipeKey, sessionIdentity, toolContext, creationMode,
    workingRecipe, workingUnsaved, createdDraft, createdProvenance, onSaveCreatedDraft,
    onSaveWorkingRecipe, creationTaskName, createdImageRequested,
    createdSaveMessage, createdSavedRecipe, createdTargetActive, recipe,
    editableCreatedDraft, saveCreatedDraftNow, beginWorkingRecipeImage, beginSavedWorkingRecipeImage, ensureImageSessionForTarget,
    nutritionCoverage, effectiveNutritionSummary, workingStateNote, conversationLoading,
    getSaveAuthorizationRecipe, getImageRecipe, getImageRecipeById, conversationKey,
    ensureImageSessionForTarget, currentImageRefFor, readCurrentImageRevision, saveActiveImagePreview, imageState.phase,
    nutritionAuthority.enabled, nutritionAuthority.vaultScope, liveVaultLifecycle,
    requestKitchenApproval, cancelPendingKitchenApproval, cancelPendingImageLocalizationApproval,
    measurementPreference, settings,
  ]);

  /**
   * C1.7 S4: visible Stop reuses the SAME AbortController as the turn loop.
   * It never forks a second engine or provider path: aborting makes the in-flight
   * provider call/tool step report cancelled, which the turn loop already treats
   * as terminal. A cancelled turn may have applied a tool step, so no automatic
   * retry is offered; the user can resume or re-send deliberately.
   */
  const stop = useCallback(() => {
    cancelPendingKitchenApproval();
    cancelPendingImageLocalizationApproval();
    if (!activeTurnControllerRef.current) return;
    activeTurnControllerRef.current.abort();
    activeTurnControllerRef.current = null;
    activeTurnVaultRef.current = null;
    seqRef.current += 1;
    setBusy(false);
    setCompletionPulse(false);
    setProgressSteps([]);
    setStatus('This turn was stopped. Your conversation is preserved. Review the working recipe before sending another instruction.');
    setRetryMessage(null);
    activeNutritionTaskRef.current = null;
    setPendingNutritionTaskBinding(null);
    setNutritionStartActionAvailable(false);
    turnNutritionTaskIntentRef.current = undefined;
    shisoRef.current.clearSaveAuthorization();
  }, [cancelPendingKitchenApproval, cancelPendingImageLocalizationApproval]);

  // The Advanced Nutrition "Analyze with Shiso" action is a trusted, explicit
  // user request. Submit one whole-recipe task as soon as the shared SHISO
  // surface opens; ordinary openings never auto-send and every request id is
  // consumed once, even when the provider reports an actionable failure.
  const lastNutritionRequest = useRef(0);
  useEffect(() => {
    if (!isOpen || shiso.nutritionAnalysisRequest <= lastNutritionRequest.current) return;
    lastNutritionRequest.current = shiso.nutritionAnalysisRequest;
    // This explicit action is a single structured nutrition request. Sending it
    // through conversational Shiso first would make a second provider call
    // before the structured contribution request.
    const seq = ++seqRef.current;
    setBusy(true);
    setStatus('SHISO is analyzing the recipe and validating ingredient contributions…');
    setEntries((previous) => [
      ...previous,
      { key: `u${seq}`, role: 'user' as const, text: 'Analyze the complete nutrition for this recipe.', tools: [] },
    ]);
    void (async () => {
      let result: Awaited<ReturnType<NonNullable<ShisoToolContext['runAiNutrition']>>>;
      try {
        result = toolContext.runAiNutrition
          ? await toolContext.runAiNutrition()
          : { ok: false, message: 'The structured nutrition service is not available in this review.' };
      } catch {
        result = { ok: false, message: 'The structured nutrition request failed before a result was confirmed.' };
      }
      if (seqRef.current !== seq) return;
      const message = result.ok
        ? `${describeNutritionContributions(result.contributions ?? []).message} Inspect assumptions and unknown nutrients before Apply. Nothing has been saved.`
        : `SHISO could not complete the nutrition analysis. ${result.message ?? 'No new nutrition values were confirmed.'} No changes were saved.`;
      setEntries((previous) => [
        ...previous,
        { key: `a${seq}`, role: 'assistant' as const, text: message, tools: result.ok ? ['structured nutrition analysis'] : [] },
      ]);
      setStatus(null);
      setBusy(false);
      if (result.ok) setCompletionPulse(true);
    })();
  }, [describeNutritionContributions, isOpen, shiso.nutritionAnalysisRequest, toolContext]);

  /**
   * Explicit user confirmation. Natural language may lead here, but the change is
   * only ever made by pressing this control, and the authoritative transition is
   * performed by Advanced Nutrition — never by the model and never here.
   */
  const confirmProposal = async (bound: ShisoBoundProposal) => {
    if (applyBusy) return;
    setApplyBusy(true);
    setApplyError(null);
    setApplyReport(null);
    try {
      const result = await shiso.applyProposal(bound);
      if (result.ok) {
        setAppliedIds((prev) => [...prev, bound.proposal_id]);
        setRejectedIds((prev) => prev.filter((id) => id !== bound.proposal_id));
        setApplyReport(result.summary + ' ' + result.remaining);
      } else {
        setApplyError((result as { message: string }).message);
      }
    } catch {
      setApplyError('That suggestion could not be applied.');
    } finally {
      setApplyBusy(false);
    }
  };

  const dismissProposal = (bound: ShisoBoundProposal) => {
    setRejectedIds((prev) => [...prev, bound.proposal_id]);
    setAppliedIds((prev) => prev.filter((id) => id !== bound.proposal_id));
    setApplyReport(null);
    setApplyError(null);
  };

  /** Undo an ACCEPTED suggestion. This never reverts a decision the user made
   *  directly in Advanced Nutrition; it only clears the suggestion card, and it
   *  tells the user exactly how to undo the underlying selection. */
  const undoProposal = (bound: ShisoBoundProposal) => {
    setAppliedIds((prev) => prev.filter((id) => id !== bound.proposal_id));
    setRejectedIds((prev) => [...prev, bound.proposal_id]);
    setApplyReport(null);
    setApplyError('Suggestion withdrawn. The applied selection is still in your working review — use the existing controls in Advanced Nutrition to change or clear it.');
  };

  /**
   * H-2 explicit save authorization from the UI. This is the same port the
   * `save_working_recipe` capability uses; the application shell performs the
   * canonical write. Nothing here writes anything itself.
   */
  const saveWorking = async () => {
    if (saveBusy) return;
    setSaveBusy(true);
    setSaveError(null);
    setSaveReport(null);
    try {
      // H-2 SECURITY: this control is a genuine user Save action, so it is its
      // own authorization (`via: 'ui'`) — unlike the assistant tool path, which
      // requires the current turn's natural-language grant.
      const result = await shiso.saveWorkingRecipe({ via: 'ui' });
      if (result.saved) {
        setSaveReport(result.message);
        saveReportChangeCountRef.current = shiso.workingRecipe?.change_count ?? 0;
      } else {
        setSaveError(result.message);
      }
    } catch {
      setSaveError('The recipe could not be saved.');
    } finally {
      setSaveBusy(false);
    }
  };

  const imageTarget = () => activeImageSessionRef.current?.recipe ?? null;
  const confirmImageGeneration = () => {
    const session = activeImageSessionRef.current;
    if (session === null) return;
    if (session.kind === 'batch') {
      void (session.controller as RecipeImageBatchController).confirm();
      return;
    }
    void (session.controller as RecipeImageRecoveryController).confirm(session.recipe);
  };
  const saveGeneratedImage = () => {
    const session = activeImageSessionRef.current;
    if (session === null) return;
    if (session.kind === 'batch') {
      void (session.controller as RecipeImageBatchController).saveAll();
      return;
    }
    void (session.controller as RecipeImageRecoveryController).save(session.recipe);
  };
  const saveBatchGeneratedImage = (recipeId: string) => {
    const session = activeImageSessionRef.current;
    if (session === null || session.kind !== 'batch') return;
    void (session.controller as RecipeImageBatchController).saveItem(recipeId);
  };
  const regenerateImage = () => {
    const session = activeImageSessionRef.current;
    if (session === null) return;
    if (session.kind === 'batch') {
      void (session.controller as RecipeImageBatchController).regenerate();
      return;
    }
    void (session.controller as RecipeImageRecoveryController).regenerate(session.recipe);
  };
  const cancelImage = () => {
    imageInvalidationMessagesRef.current.delete(conversationKey);
    const session = activeImageSessionRef.current;
    if (session === null) return;
    if (session.kind === 'batch') {
      void (session.controller as RecipeImageBatchController).cancel();
      return;
    }
    void (session.controller as RecipeImageRecoveryController).cancel();
  };
  const imageBusy =
    imageState.phase === 'quoting' ||
    imageState.phase === 'generating' ||
    imageState.phase === 'saving';
  const imageBatch = imageState.batch;

  // UI-04 working-recipe handlers: all image operations bind to the exact
  // working record identity/revision; saves only route through the shell.
  const confirmWorkingImage = () => {
    void workingImageControllerRef.current?.confirm();
  };
  const generateWorkingImage = () => {
    const record = workingRecipeRef.current;
    if (record === null || record.savedRecipe !== null) return;
    if (!record.imageRequested) {
      updateWorkingRecipeState((prev) => (prev !== null ? { ...prev, imageRequested: true } : prev));
    }
    void workingImageControllerRef.current?.generate();
  };
  const retryWorkingImage = () => {
    void workingImageControllerRef.current?.regenerate();
  };
  const cancelWorkingImage = () => {
    void workingImageControllerRef.current?.cancel();
  };
  const saveWorkingRecipe = () => {
    if (busy || createdSaveBusy) return;
    void saveCreatedDraftNow();
  };
  const saveWorkingRecipeWithoutImage = () => {
    if (busy || createdSaveBusy) return;
    void saveCreatedDraftWithoutImage();
  };
  const discardWorkingRecipe = () => {
    workingImageControllerRef.current?.close();
    pendingCreationSaveOfferRef.current = null;
    creationSaveGrantRef.current = null;
    creationTaskRef.current = null;
    setWorkingRecipeState(null);
    if (settings !== undefined) void clearShisoCreationDraft(settings, conversationKey, draftVaultScope);
  };
  const handleUndoWorkingRecipe = () => {
    const current = workingRecipeRef.current;
    if (current === null) return;
    const undone = undoWorkingRecipeRefinement(current);
    if (undone === null) return;
    if (undone.invalidatedPreviewToken) invalidateDraftPreviewToken(undone.invalidatedPreviewToken);
    workingImageControllerRef.current?.close();
    creationTaskRef.current = undone.record.task;
    setWorkingRecipeState(undone.record);
  };
  const editWorkingRecipe = (nextDraft: GeneratedRecipeDraft) => {
    const current = workingRecipeRef.current;
    if (current === null || current.savedRecipe !== null) return;
    reviseWorkingRecipe({ draft: nextDraft, prior: null });
  };
  const selectWorkingIngredientChoice = (choiceIndex: number, optionIndex: number) => {
    const current = workingRecipeRef.current;
    if (current === null || current.savedRecipe !== null || current.imported === undefined) return;
    const nextImported = selectImportedIngredientChoice(current.imported, choiceIndex, optionIndex);
    if (nextImported === null || nextImported === current.imported) return;
    const token = current.stagedImage?.preview?.token ?? null;
    if (token) invalidateDraftPreviewToken(token);
    workingImageControllerRef.current?.close();
    updateWorkingRecipeState((prev) => {
      if (prev === null || prev.id !== current.id || prev.revision !== current.revision) return prev;
      return {
        ...prev,
        revision: prev.revision + 1,
        imported: nextImported,
        stagedImage: null,
        saveStatus: 'unsaved',
        savedRecipe: null,
        saveMessage: null,
        saveError: null,
      };
    });
  };
  const acknowledgeImportedReview = () => {
    const current = workingRecipeRef.current;
    if (current === null || current.savedRecipe !== null || current.imported === undefined) return;
    const nextImported = markImportedRecipeReviewAcknowledged(current.imported);
    if (nextImported === current.imported) return;
    updateWorkingRecipeState((prev) => (
      prev !== null && prev.id === current.id && prev.revision === current.revision
        ? { ...prev, imported: nextImported }
        : prev
    ));
  };
  const generateSavedWorkingImage = () => {
    const saved = workingRecipeRef.current?.savedRecipe ?? null;
    if (saved === null || imageRecovery === undefined) return;
    const session = ensureImageSessionForTarget(saved, conversationKey);
    if (session === null || session.kind !== 'single') return;
    void (session.controller as RecipeImageRecoveryController).generate(saved);
  };

  if (!isOpen) return null;

  const isFullPage = presentation === 'fullpage';
  const recentProposals = conversation.proposals.slice(-12).reverse();
  // S7: the avatar reflects only REAL engine state — a running turn, an actual
  // tool step, or a reported failure. It never claims an invented activity.
  const avatarState: ShisoAvatarState = resolveShisoAvatarState({
    busy,
    hasToolStep: progressSteps.some((step) => step.kind === 'tool'),
    hasError: status !== null,
    completed: completionPulse,
  });
  const avatarVariant = resolveShisoAvatarVariant(avatarState, busy);
  // S6: the card is fed the CURRENT edited draft, so it never disagrees with
  // the review fields or the explicit save path.
  const recipeResultDraft = creationMode && createdDraft ? editableCreatedDraft() : null;
  const backToVault = onBackToVault ?? onClose;

  /**
   * I-2: what the user is actually approving. Built ONLY from the authenticated
   * review row, so a model can never describe the replacement record for us.
   */
  const disclosureFor = (bound: ShisoBoundProposal) => {
    const proposal = bound.proposal;
    if (proposal.outcome !== 'verified_alternative_match') return null;
    const lineRef = proposal.line_ref;
    const row = nutritionReviewRows.find((r) => r.line_ref === lineRef);
    if (row === undefined) return null;
    const authored = row.original_text;
    const live = nutritionRows.find((r) => r.line_ref === proposal.line_ref);
    return buildIdentityDisclosure(row, authored, proposal.fdc_id, {
      fdc_id: live?.selected_fdc_id,
      description: live?.selected_description,
    });
  };

  /**
   * C1.7 S3: the full-page presentation gains a history rail beside the SAME
   * chat engine. The compact presentation keeps its original single-column DOM
   * exactly; only the full-page shell adds the rail + main column.
   */
  const lastAssistantText = (() => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (entries[index]!.role === 'assistant') return entries[index]!.text;
    }
    return null;
  })();
  const restoredKitchenFinding = kitchenReceipts.length === 0
    ? [...conversation.findings].reverse().find((finding) => finding.tool === 'propose_kitchen_task' && finding.ok)
    : undefined;
  const heartVoiceBusy = heartVoice.state === 'preparing' || heartVoice.state === 'speaking';
  const workingImageBusy = workingRecipe?.stagedImage?.phase === 'quoting'
    || workingRecipe?.stagedImage?.phase === 'generating'
    || workingRecipe?.stagedImage?.phase === 'saving';
  const workingImageUnavailableReason = imageRecovery === undefined
    ? (imageRecoveryUnavailableReason ?? 'Image generation is available with a writable connected Vault.')
    : undefined;
  const workingStudioNode = workingRecipe !== null ? (
    <ShisoWorkingRecipeWorkspace
      record={workingRecipe}
      stagedImageState={stagedImageForDisplay}
      previewUrl={draftSecurePreviewUrl}
      imageBusy={workingImageBusy}
      imageUnavailableReason={workingImageUnavailableReason}
      savedImageUnavailableReason={imageRecoveryUnavailableReason}
      onConfirmImage={confirmWorkingImage}
      onGenerateImage={generateWorkingImage}
      onRetryImage={retryWorkingImage}
      onCancelImage={cancelWorkingImage}
      onSave={saveWorkingRecipe}
      onSaveWithoutImage={saveWorkingRecipeWithoutImage}
      onUndoRefinement={handleUndoWorkingRecipe}
      onDiscard={discardWorkingRecipe}
      onDraftEdited={editWorkingRecipe}
      onSelectIngredientChoice={selectWorkingIngredientChoice}
      onAcknowledgeImportReview={acknowledgeImportedReview}
      onGenerateSavedImage={generateSavedWorkingImage}
      saveAsNewRecipe={workingRecipe.saveMessage === CREATED_SAVE_SEPARATE_NOTICE}
      busy={busy}
    />
  ) : null;

  const workspaceFrame = (children: ReactNode) => isFullPage ? (
    <div className={`kc-shiso-workspace-shell${workingStudioNode !== null ? ' has-working-recipe' : ''}`}>
      <aside className="kc-shiso-rail-shell">
        <header className="kc-shiso-global-head">
          <div className="kc-shiso-brand-lockup" aria-label="The Kitchen Codex">
            <KitchenCodexMark size={34} variant="compact" decorative />
            <span className="kc-shiso-brand-name">THE KITCHEN CODEX<sup>®</sup></span>
          </div>
        </header>
        {conversationHistory !== undefined && <ShisoHistoryRail {...conversationHistory} />}
      </aside>
      <div className="kc-shiso-workspace-main">{children}</div>
      {workingStudioNode}
    </div>
  ) : (
    <div className="w-full max-w-3xl h-[85vh] bg-[#0C0C0C] border border-white/10 rounded-2xl flex flex-col overflow-hidden">{children}</div>
  );

  const pendingNutritionLive = pendingNutritionTaskBinding !== null && (() => {
    const live = currentNutritionTaskLiveRef.current();
    return live !== null
      && sameNutritionTaskBinding(pendingNutritionTaskBinding, live)
      && nutritionContinuationPending(toolContext).pending;
  })();
  const liveNutritionPendingSummary = nutritionTaskPendingSummary({
    available: nutritionAvailable,
    summary: effectiveNutritionSummary,
    unresolvedCount: nutritionCoverage.unresolved,
    needsAmountCount: nutritionCoverage.needs_amount,
    needsMatchCount: nutritionCoverage.needs_match + nutritionCoverage.review_suggested,
    unsavedWorkingReview: nutritionUnsaved,
  });
  const pendingNutritionStatusSummary = pendingNutritionTaskBinding !== null
    ? liveNutritionPendingSummary
    : null;
  const resumePendingNutritionTask = () => {
    void send(undefined, { resumeNutritionTask: true });
  };
  const startNutritionTaskFromAction = () => {
    void send(undefined, { startNutritionTask: true });
  };
  return (
    <div className={isFullPage
      ? 'kc-shiso-workspace fixed inset-0 z-[60] bg-[var(--bg-root,#0C0C0C)]'
      : 'fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4'}>
      {workspaceFrame(<>
        {isFullPage ? (
          <header className="kc-shiso-conversation-head">
            <span className="kc-shiso-conversation-avatar kc-shiso-workspace-mark"><ShisoAvatar form="full" state={avatarState} variant={avatarVariant} /></span>
            <div className="kc-shiso-workspace-titles">
              <p className="kc-shiso-eyebrow">The Kitchen Codex · Companion</p>
              <h1 className="kc-shiso-workspace-title font-serif">Chat with SHISO</h1>
              <p className="kc-shiso-workspace-context">
                {recipeContext === null
                  ? 'Advice · recipes · drafts · nutrition'
                  : `Context: ${recipeContext.title}`}
                {settings !== undefined ? ' · kept on this device' : ''}
              </p>
            </div>
            <div className="kc-shiso-workspace-actions">
              <ShisoKitchenAutonomyPanel authority={kitchenAuthority} />
              <button
                type="button"
                className="kc-shiso-back-to-vault"
                onClick={backToVault}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    backToVault();
                  }
                }}
                aria-label="Back to My Recipe Vault"
                title="Back to My Recipe Vault"
                data-testid="shiso-back-to-vault"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Back to My Recipe Vault</span>
              </button>
              {onReturnToCompact !== undefined && (
                <button
                  type="button"
                  onClick={onReturnToCompact}
                  aria-label="Return to compact chat"
                  title="Compact chat"
                  className="kc-shiso-ws-btn"
                >
                  <Minimize2 className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close SHISO workspace"
                title="Close workspace"
                className="kc-shiso-ws-btn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </header>
        ) : (
        <header className="kc-shiso-compact-head flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ShisoAvatar form="compact" state={avatarState} className="kc-shiso-compact-avatar shrink-0" />
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-gray-100">Chat with Shiso</h2>
              <p className="truncate text-[11px] text-gray-500">
                {recipeContext === null
                  ? 'Advice · recipes · drafts · nutrition'
                  : `Context: ${recipeContext.title}`}
                {settings !== undefined ? ' · kept on this device' : ''}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <ShisoKitchenAutonomyPanel authority={kitchenAuthority} compact />
            {onExpandToWorkspace !== undefined && (
              <button
                type="button"
                onClick={onExpandToWorkspace}
                aria-label="Open full SHISO workspace"
                title="Open full workspace"
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-100 hover:bg-white/5"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Shiso"
              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-100 hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>
        )}

        <div ref={scrollRef} className={isFullPage
          ? 'kc-shiso-workspace-thread flex-1 overflow-y-auto'
          : 'flex-1 overflow-y-auto px-5 py-4 space-y-4'}>
          {entries.length === 0 && (
            <div data-shiso-empty="true" className="text-center py-10">
              <div className="kc-shiso-empty-avatar"><ShisoAvatar form="full" state="idle" variant="gesture" /></div>
              <p className="text-sm text-gray-300">Ask Shiso about cooking, create a recipe draft, or investigate nutrition.</p>
              <p className="text-xs text-gray-500 mt-2">
                Advice, recipe development, drafts and nutrition in one conversation. Nothing is saved without your say.
              </p>
            </div>
          )}

          {entries.map((entry) => (
            <div key={entry.key} className={entry.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div
                data-shiso-bubble={entry.role}
                className={
                  entry.role === 'user'
                    ? 'max-w-[85%] px-3.5 py-2.5 rounded-2xl rounded-br-md bg-amber-500 text-black text-sm whitespace-pre-wrap'
                    : 'max-w-[90%] px-3.5 py-2.5 rounded-2xl rounded-bl-md bg-[#141414] border border-white/10 text-gray-200 text-sm whitespace-pre-wrap'
                }
              >
                {entry.role === 'assistant' ? <ShisoMarkdown text={entry.text} /> : entry.text}
                {entry.tools.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-white/10 flex flex-wrap gap-1.5">
                    {groupedToolUsage(entry.tools).map(({ tool, count }) => (
                      <span
                        key={tool}
                        className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-white/5 text-gray-400"
                      >
                        <Wrench className="w-2.5 h-2.5" />
                        {shisoToolLabel(tool)}{count > 1 ? ` ×${count}` : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}

          {kitchenReceipts.map((receipt, index) => (
            <ShisoKitchenReceiptCard key={`kitchen-receipt-${index}-${receipt.receipts.length}`} receipt={receipt} />
          ))}
          {restoredKitchenFinding !== undefined && (
            <ShisoRestoredKitchenReceipt summary={restoredKitchenFinding.summary} />
          )}

          {!isFullPage && workingStudioNode !== null && (
            <div className="kc-studio-compact-slot">{workingStudioNode}</div>
          )}

          {/* S6: rich recipe results reuse the approved Signature Recipe Card
              as-is. It is display-only; editing and save stay on the existing
              review controls and explicit Vault path below. */}
          {recipeResultDraft !== null && createdProvenance && (
            <section data-testid="shiso-recipe-result" aria-label="Recipe result" className="kc-shiso-recipe-result">
              <div className="kc-shiso-recipe-result-head">
                <ShisoAvatar form="compact" state="success" className="shrink-0" />
                <div className="min-w-0">
                  <p className="kc-shiso-recipe-result-kicker">Recipe result · reviewed draft</p>
                  <p className="kc-shiso-recipe-result-note">Read-only Signature Recipe Card. Nothing is saved until you choose Save to Vault.</p>
                </div>
              </div>
              <SignatureRecipeCard draft={recipeResultDraft} provenance={createdProvenance} />
            </section>
          )}

          {busy && (
            <div className="flex justify-start">
              <div role="status" aria-live="polite" data-testid="shiso-progress" data-shiso-bubble="progress" className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-2xl rounded-bl-md bg-[#141414] border border-amber-500/20 text-gray-300 text-sm">
                <ShisoAvatar form="compact" state={avatarState} className="kc-shiso-progress-avatar shrink-0" />
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-amber-200">{status ?? 'Shiso is thinking…'}</span>
                  {progressSteps.length > 0 && (
                    <ol data-testid="shiso-progress-steps" className="kc-shiso-progress-steps">
                      {progressSteps.map((step, index) => (
                        <li key={`${step.kind}-${step.step}-${index}`}>
                          <span className="kc-shiso-progress-index" aria-hidden="true">{index + 1}</span>
                          <span>
                            {step.kind === 'provider'
                              ? 'Working on your request'
                              : `${shisoProgressLabel(step.tool ?? 'tool')}${step.ok === true ? ' · done' : step.ok === false ? ' · needs attention' : ''}`}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                  {!creationMode && <span className="block text-[11px] text-gray-400 mt-0.5">SHISO is using the context this request needs.</span>}
                </div>
              </div>
            </div>
          )}

          {conversationLoading && (
            <p data-testid="shiso-conversation-restoring" role="status" className="text-xs text-gray-400">
              Restoring this conversation…
            </p>
          )}

          {status !== null && !busy && (
            <div className="flex flex-wrap items-start gap-2 text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
              <CircleAlert className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1">{status}</span>
              {retryMessage !== null && (
                <button
                  type="button"
                  data-testid="shiso-retry"
                  onClick={() => void send(retryMessage, { retry: true })}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25"
                >
                  Retry message
                </button>
              )}
            </div>
          )}

          {status === null && !busy && retryMessage !== null && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200/90">
              <span>Your previous message did not finish. It is still here.</span>
              <button
                type="button"
                data-testid="shiso-retry"
                onClick={() => void send(retryMessage, { retry: true })}
                className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25"
              >
                Retry message
              </button>
            </div>
          )}

          {pendingNutritionLive && pendingNutritionStatusSummary !== null && !busy && (
            <div
              data-testid="shiso-nutrition-resume"
              className="text-xs bg-[#141414] border border-amber-500/30 rounded-lg px-3 py-2.5 space-y-2"
            >
              <div>
                <p className="font-semibold text-amber-200">Nutrition task pending</p>
                <p className="text-gray-300 mt-0.5">{pendingNutritionStatusSummary}</p>
                <p className="text-gray-500 mt-0.5">No changes are applied or saved until you choose Resume Nutrition.</p>
              </div>
              <button
                type="button"
                data-testid="shiso-resume-nutrition"
                onClick={resumePendingNutritionTask}
                className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25"
              >
                Resume Nutrition
              </button>
            </div>
          )}

          {nutritionStartActionAvailable && !pendingNutritionLive && !busy && (
            <div
              data-testid="shiso-nutrition-start-action"
              className="text-xs bg-[#141414] border border-amber-500/30 rounded-lg px-3 py-2.5 space-y-2"
            >
              <div>
                <p className="font-semibold text-amber-200">Nutrition task action required</p>
                <p className="text-gray-300 mt-0.5">{liveNutritionPendingSummary}</p>
                <p className="text-gray-500 mt-0.5">Nothing was applied or saved automatically. Choose Start Nutrition Task to run a bounded application-owned nutrition task for this recipe.</p>
              </div>
              <button
                type="button"
                data-testid="shiso-start-nutrition"
                onClick={startNutritionTaskFromAction}
                className="rounded-lg border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/25"
              >
                Start Nutrition Task
              </button>
            </div>
          )}

          {/* H-2: the ONE visible account of Shiso's unauthorized-not-yet-saved
              recipe changes, with the explicit Save and the undo (Discard)
              path. Nothing is written to the vault until Save is pressed here
              (or the user asks Shiso to save). */}
          {shiso.workingRecipe !== null && shiso.workingRecipe.unsaved && (
            <div
              data-testid="shiso-working-recipe"
              className="text-xs bg-[#141414] border border-teal-500/30 rounded-lg px-3 py-2.5 space-y-2"
            >
              <p className="font-semibold text-teal-200">
                Recipe changes are not saved yet
                <span className="ml-1.5 font-normal text-gray-400">
                  ({shiso.workingRecipe.change_count} change{shiso.workingRecipe.change_count === 1 ? '' : 's'} in the working copy)
                </span>
              </p>
              <ul className="space-y-1">
                {shiso.workingRecipe.changes.slice(-6).map((change, index) => (
                  <li key={`${index}-${change}`} className="text-gray-300 leading-relaxed">• {change}</li>
                ))}
              </ul>
              <p className="text-[10px] text-gray-500">
                Saving writes the complete working recipe, including every change listed above. Your saved recipe is untouched until then.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="shiso-working-save"
                  disabled={saveBusy || !shiso.canSaveWorkingRecipe}
                  onClick={() => void saveWorking()}
                  className="text-[11px] px-2 py-1 rounded-lg bg-teal-500/20 text-teal-200 border border-teal-500/40 hover:bg-teal-500/30 disabled:opacity-40"
                >
                  {saveBusy ? 'Saving…' : 'Save all recipe changes'}
                </button>
                <button
                  type="button"
                  data-testid="shiso-working-discard"
                  onClick={() => {
                    shiso.discardWorkingRecipe();
                    setSaveReport(null);
                    setSaveError(null);
                  }}
                  className="text-[11px] px-2 py-1 rounded-lg border border-white/15 text-gray-300 hover:bg-white/5"
                >
                  Discard changes
                </button>
              </div>
              {saveReport !== null && (
                <p data-testid="shiso-working-report" className="text-[11px] text-emerald-300/90 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-2 py-1.5">
                  {saveReport}
                </p>
              )}
              {saveError !== null && (
                <p data-testid="shiso-working-error" className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-2 py-1.5">
                  {saveError}
                </p>
              )}
            </div>
          )}

          {(imageState.phase !== 'idle' || imageState.message !== undefined || imageBatch !== undefined) && (
            <section
              ref={imagePanelRef}
              data-testid="shiso-image-panel"
              className="w-full max-w-[900px] rounded-2xl border border-amber-500/20 bg-[#101010] px-4 py-3.5 space-y-3 shadow-[0_20px_50px_-32px_rgba(0,0,0,0.95)]"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-[13px] font-semibold text-amber-100">
                  {imageBatch !== undefined ? 'Recipe images' : 'Recipe image'}
                </p>
                <span className="text-[10px] uppercase tracking-[0.14em] text-amber-200/60">
                  {imageState.phase === 'confirming' ? 'Awaiting confirmation'
                    : imageState.phase === 'saved' ? 'Saved'
                      : imageState.phase === 'preview' ? 'Preview — not saved'
                        : imageState.phase === 'saving' ? 'Saving'
                          : imageState.phase === 'idle' && imageState.messageKind === 'error' ? 'Failed'
                            : imageState.phase === 'idle' ? 'Idle'
                              : 'Generating'}
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-gray-400">
                {imageBatch !== undefined
                  ? `${imageBatch.targetCount} recipes · ${imageBatch.operation === 'replace' ? 'Replacement' : 'Generation'} · ${imageState.phase === 'saved' ? 'The approved images are saved in the Vault.' : imageState.phase === 'idle' && imageState.messageKind === 'error' ? 'The image request did not complete.' : 'Nothing is saved until you approve each image.'}`
                  : `${activeImageRecipe?.title ?? 'Current recipe'} · ${imageState.phase === 'saved' ? 'The approved image is saved in the Vault.' : imageState.phase === 'idle' && imageState.messageKind === 'error' ? 'The image request did not complete.' : 'Nothing is saved until you press Save Image.'}`}
              </p>

              {imageBatch === undefined && imageState.phase === 'confirming' && imageState.quote && (
                <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-[11px] text-gray-300 space-y-1">
                  <p><span className="text-gray-500">Provider:</span> {imageState.quote.provider.name} · {imageState.quote.model}</p>
                  <p><span className="text-gray-500">Cost:</span> {imageState.quote.costLabel}</p>
                  <p className="text-amber-200">This paid/variable generation needs your explicit confirmation. One confirmation permits one provider call.</p>
                </div>
              )}

              {imageBatch !== undefined && imageBatch.requiresConsolidatedApproval && imageState.phase === 'confirming' && (
                <div
                  data-testid="shiso-image-batch-approval"
                  className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-2.5 py-2 text-[11px] text-gray-300 space-y-1"
                >
                  <p data-testid="shiso-image-batch-count">
                    <span className="text-gray-500">Targets:</span> {imageBatch.targetCount} recipes — {imageBatch.items.map((item) => item.title).join(', ')}
                  </p>
                  <p><span className="text-gray-500">Provider:</span> {imageBatch.provider?.name ?? 'Unknown'} · {imageBatch.model ?? 'Unknown'}</p>
                  <p><span className="text-gray-500">Cost:</span> {imageBatch.costLabel ?? 'Variable pricing'}</p>
                  <p className="text-amber-200">
                    One consolidated approval authorizes at most one provider call per recipe. Nothing is saved automatically.
                  </p>
                </div>
              )}

              {imageBatch !== undefined && (
                <ul data-testid="shiso-image-batch-targets" className="space-y-2">
                  {imageBatch.items.map((item) => (
                    <li
                      key={item.recipeId}
                      data-testid={`shiso-image-batch-item-${item.recipeId}`}
                      className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 text-[11px] space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-gray-200">{item.title}</span>
                        <span className="text-[10px] uppercase tracking-[0.12em] text-amber-200/60">
                          {item.phase === 'pending' || item.phase === 'quoting' ? 'Preparing quote'
                            : item.phase === 'queued' ? 'Awaiting approval'
                              : item.phase === 'generating' ? 'Generating'
                                : item.phase === 'preview' ? 'Preview — not saved'
                                  : item.phase === 'saving' ? 'Saving'
                                    : item.phase === 'saved' ? 'Saved'
                                      : item.phase === 'failed' ? 'Failed'
                                        : item.phase === 'skipped' ? 'Not attempted'
                                          : 'Idle'}
                        </span>
                      </div>
                      {item.quote !== undefined && imageState.phase === 'confirming' && (
                        <p className="text-gray-400">
                          {item.quote.provider.name} · {item.quote.model} · {item.quote.costLabel}
                        </p>
                      )}
                      {item.preview !== undefined && <ShisoBatchPreviewImage network={network} token={item.preview.token} title={item.title} />}
                      {item.message !== undefined && (
                        <p
                          role="status"
                          className={`rounded px-2 py-1 ${
                            item.messageKind === 'error'
                              ? 'bg-rose-500/10 text-rose-200 border border-rose-500/20'
                              : item.messageKind === 'success'
                                ? 'bg-emerald-500/10 text-emerald-200 border border-emerald-500/20'
                                : 'bg-white/5 text-gray-300 border border-white/10'
                          }`}
                        >
                          {item.message}
                        </p>
                      )}
                      {item.savedImagePath !== undefined && (
                        <p className="text-emerald-300/90">Saved to {item.savedImagePath}</p>
                      )}
                      {item.phase === 'preview' && item.preview !== undefined && (
                        <button
                          type="button"
                          data-testid="shiso-image-save"
                          data-recipe-id={item.recipeId}
                          disabled={imageBusy}
                          onClick={() => saveBatchGeneratedImage(item.recipeId)}
                          className="rounded-lg bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-black hover:bg-amber-400 disabled:opacity-40"
                        >
                          Save Image
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {imageBatch === undefined && securePreviewUrl !== null && (
                <img
                  data-testid="shiso-image-preview"
                  src={securePreviewUrl}
                  alt={`Generated image preview for ${activeImageRecipe?.title ?? 'the current recipe'}`}
                  className="mx-auto block h-auto w-auto max-w-full max-h-[clamp(280px,38vh,340px)] rounded-xl border border-white/10 bg-black/20 object-contain"
                  onLoad={(event) => {
                    if (typeof event.currentTarget.scrollIntoView !== 'function') return;
                    event.currentTarget
                      .closest('[data-testid="shiso-image-panel"]')
                      ?.scrollIntoView({ block: 'end', inline: 'nearest' });
                  }}
                />
              )}
              {imageBatch === undefined && imageState.preview !== undefined && securePreviewUrl === null && imageState.phase !== 'saving' && (
                <p className="text-[11px] text-gray-400">Loading the authenticated preview…</p>
              )}

              {imageState.message !== undefined && (
                <p
                  role="status"
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] ${
                    imageState.messageKind === 'error'
                      ? 'bg-rose-500/10 text-rose-200 border border-rose-500/20'
                      : imageState.messageKind === 'success'
                        ? 'bg-emerald-500/10 text-emerald-200 border border-emerald-500/20'
                        : 'bg-white/5 text-gray-300 border border-white/10'
                  }`}
                >
                  {imageState.message}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {imageState.phase === 'confirming' && (
                  <button
                    type="button"
                    data-testid="shiso-image-confirm"
                    disabled={imageBusy}
                    onClick={confirmImageGeneration}
                    className="rounded-lg bg-amber-500/15 px-3 py-1.5 text-[11px] font-semibold text-amber-100 border border-amber-500/40 hover:bg-amber-500/25 disabled:opacity-40"
                  >
                    {imageBatch !== undefined ? `Confirm generation for ${imageBatch.targetCount} recipes` : 'Confirm generation'}
                  </button>
                )}
                {imageState.phase === 'preview' && imageBatch === undefined && (
                  <button
                    type="button"
                    data-testid="shiso-image-save"
                    disabled={imageBusy}
                    onClick={saveGeneratedImage}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-black hover:bg-amber-400 disabled:opacity-40"
                  >
                    Save Image
                  </button>
                )}
                {imageState.phase === 'preview' && imageBatch !== undefined && imageBatch.items.some((item) => item.phase === 'preview' && item.preview !== undefined) && (
                  <button
                    type="button"
                    data-testid="shiso-image-save-all"
                    disabled={imageBusy}
                    onClick={saveGeneratedImage}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-[11px] font-semibold text-black hover:bg-amber-400 disabled:opacity-40"
                  >
                    Save all previews
                  </button>
                )}
                {(imageState.phase === 'preview' || imageState.phase === 'saved') && (
                  <button
                    type="button"
                    data-testid="shiso-image-regenerate"
                    disabled={imageBusy}
                    onClick={regenerateImage}
                    className="rounded-lg border border-white/15 px-3 py-1.5 text-[11px] text-gray-200 hover:bg-white/5 disabled:opacity-40"
                  >
                    Regenerate
                  </button>
                )}
                {imageState.phase !== 'saved' && imageState.phase !== 'saving' && imageState.phase !== 'preview' && (
                  <button
                    type="button"
                    data-testid="shiso-image-cancel"
                    disabled={false}
                    onClick={cancelImage}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-[11px] text-gray-400 hover:bg-white/5 hover:text-gray-200"
                  >
                    Cancel
                  </button>
                )}
                {imageState.phase === 'preview' && (
                  <button
                    type="button"
                    data-testid="shiso-image-cancel"
                    disabled={false}
                    onClick={cancelImage}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-[11px] text-gray-400 hover:bg-white/5 hover:text-gray-200"
                  >
                    Cancel
                  </button>
                )}
                {imageState.phase === 'saved' && (
                  <button
                    type="button"
                    data-testid="shiso-image-done"
                    onClick={cancelImage}
                    className="rounded-lg border border-white/10 px-3 py-1.5 text-[11px] text-gray-400 hover:bg-white/5 hover:text-gray-200"
                  >
                    Done
                  </button>
                )}
              </div>
            </section>
          )}

          {recentProposals.length > 0 && (
            <div className="border-t border-white/10 pt-3 space-y-2">
              <p className="text-[11px] font-semibold text-gray-400">
                Shiso's suggestions — review these in Advanced Nutrition. Shiso never changes your data by itself.
              </p>
              {recentProposals.map((bound) => (
                <div key={bound.proposal_id} className="text-xs bg-[#141414] border border-white/10 rounded-lg px-3 py-2">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="font-semibold text-gray-200">{bound.proposal.ingredient_label}</span>
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-gray-400">
                      {bound.proposal.outcome.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-gray-400 leading-relaxed">{bound.proposal.explanation}</p>
                  {bound.proposal.question !== null && (
                    <p className="text-amber-300/90 mt-1">{bound.proposal.question}</p>
                  )}

                  {(() => {
                    const d = disclosureFor(bound);
                    if (d === null) return null;
                    if (d.ok !== true) {
                      return (
                        <p data-testid="shiso-disclosure-unavailable" className="mt-2 text-[11px] text-red-300/90 bg-red-500/10 border border-red-500/25 rounded-lg px-2 py-1.5">
                          {d.message}
                        </p>
                      );
                    }
                    return (
                      <div
                        data-testid="shiso-identity-disclosure"
                        className="mt-2 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 space-y-1"
                      >
                        <p className="text-[10px] uppercase tracking-wide text-gray-500 font-semibold">
                          USDA identity you would approve
                        </p>
                        <p className="text-[11px] text-gray-300">
                          <span className="text-gray-500">Recipe says:</span>{' '}
                          <span data-testid="shiso-disclosure-authored">{d.authoredOriginal}</span>
                        </p>
                        <p className="text-[11px] text-gray-300">
                          <span className="text-gray-500">Currently selected:</span>{' '}
                          <span data-testid="shiso-disclosure-current">{d.currentDescription ?? 'no record selected'}</span>
                        </p>
                        <p className="text-[11px] text-gray-200">
                          <span className="text-gray-500">Proposed USDA record:</span>{' '}
                          <span data-testid="shiso-disclosure-proposed" className="font-semibold text-teal-200">
                            {d.proposedDescription}
                          </span>
                        </p>
                        {d.qualifierWarning !== null && (
                          <p
                            data-testid="shiso-qualifier-warning"
                            className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1.5 mt-1"
                          >
                            {d.qualifierWarning}
                          </p>
                        )}
                        <p className="text-[10px] text-gray-500 leading-snug">{d.nutrientNote}</p>
                      </div>
                    );
                  })()}

                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    {appliedIds.includes(bound.proposal_id) ? (
                      <>
                        <span className="text-[11px] text-emerald-300">Applied to your working review</span>
                        <button
                          type="button"
                          onClick={() => undoProposal(bound)}
                          className="text-[11px] px-2 py-1 rounded-lg border border-white/15 text-gray-300 hover:bg-white/5"
                        >
                          Withdraw
                        </button>
                      </>
                    ) : rejectedIds.includes(bound.proposal_id) ? (
                      <span className="text-[11px] text-gray-500">Dismissed — nothing was changed</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          data-testid="shiso-proposal-apply"
                          disabled={applyBusy || !shiso.canApplyProposal}
                          onClick={() => void confirmProposal(bound)}
                          className="text-[11px] px-2 py-1 rounded-lg bg-teal-500/20 text-teal-200 border border-teal-500/40 hover:bg-teal-500/30 disabled:opacity-40"
                          title={
                            shiso.canApplyProposal
                              ? 'Apply this to your UNSAVED working review'
                              : 'Open Advanced Nutrition to apply suggestions'
                          }
                        >
                          Use this
                        </button>
                        <button
                          type="button"
                          data-testid="shiso-proposal-reject"
                          onClick={() => dismissProposal(bound)}
                          className="text-[11px] px-2 py-1 rounded-lg border border-white/15 text-gray-300 hover:bg-white/5"
                        >
                          No thanks
                        </button>
                        {!shiso.canApplyProposal && (
                          <span className="text-[10px] text-gray-500">
                            Open Advanced Nutrition to apply a suggestion.
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
              {applyReport !== null && (
                <p data-testid="shiso-apply-report" className="text-[11px] text-emerald-300/90 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
                  {applyReport}
                </p>
              )}
              {applyError !== null && (
                <p data-testid="shiso-apply-error" className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                  {applyError}
                </p>
              )}
            </div>
          )}
        </div>

        {pendingKitchenApproval !== null && (
          <div className={isFullPage ? 'kc-shiso-approval-dock' : 'px-5 pt-3'}>
            <ShisoKitchenApprovalCard
              key={pendingKitchenApproval.id}
              approvalId={pendingKitchenApproval.id}
              task={pendingKitchenApproval.task}
              requiredScopes={pendingKitchenApproval.requiredScopes}
              authority={kitchenAuthority}
              onDecision={settleKitchenApproval}
            />
          </div>
        )}

        {pendingImageLocalization !== null && (
          <div className={isFullPage ? 'kc-shiso-approval-dock' : 'px-5 pt-3'}>
            <ShisoImageLocalizationApprovalCard
              key={pendingImageLocalization.id}
              approvalId={pendingImageLocalization.id}
              targets={pendingImageLocalization.targets}
              onDecision={settleImageLocalizationApproval}
            />
          </div>
        )}

        <footer className={`${isFullPage
          ? 'kc-shiso-workspace-composer border-t px-5 py-3'
          : 'border-t border-white/10 px-5 py-3'}${pendingKitchenApproval !== null ? ' is-approval-pending' : ''}`}>
          {workingRecipe !== null && workingRecipe.saveStatus !== 'saving' && (
            <div className="kc-studio-chips" data-testid="shiso-contextual-chips" aria-label="Contextual recipe actions">
              {workingUnsaved !== null && (
                <>
                  <button
                    type="button"
                    disabled={busy || createdSaveBusy}
                    onClick={() => void send('Make it spicy.')}
                    className="kc-studio-chip-btn"
                  >
                    Make it spicy
                  </button>
                  <button
                    type="button"
                    disabled={busy || createdSaveBusy}
                    onClick={() => void send(`Scale to ${(workingUnsaved.draft.servings ?? 2) + 2} servings.`)}
                    className="kc-studio-chip-btn"
                  >
                    Scale to {(workingUnsaved.draft.servings ?? 2) + 2} servings
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy || createdSaveBusy}
                onClick={() => void send('What can I prep ahead?')}
                className="kc-studio-chip-btn"
              >
                What can I prep ahead?
              </button>
              {workingRecipe.savedRecipe !== null && !workingRecipe.savedRecipe.image && (
                <button
                  type="button"
                  disabled={busy || createdSaveBusy || imageState.phase === 'quoting' || imageState.phase === 'generating'}
                  onClick={() => void send('Try the image again.')}
                  className="kc-studio-chip-btn"
                >
                  Try the image again
                </button>
              )}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="flex items-end gap-2"
          >
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={1}
              placeholder="Ask Shiso…"
              disabled={createdSaveBusy || conversationLoading}
              className="flex-1 px-3 py-2 text-sm bg-[#141414] border border-white/10 rounded-xl text-gray-200 placeholder:text-gray-600 focus:outline-none focus:border-amber-500 resize-none disabled:opacity-50"
            />
            {dictation.available && (
              <button
                type="button"
                data-testid="shiso-dictation"
                aria-pressed={dictation.listening}
                aria-label={dictation.listening ? 'Stop voice input' : 'Start voice input'}
                title={dictation.listening ? 'Stop listening' : 'Dictate to SHISO'}
                disabled={busy || createdSaveBusy || conversationLoading}
                onClick={() => { if (dictation.listening) dictation.stop(); else dictation.start(); }}
                className={`kc-shiso-voice-btn${dictation.listening ? ' is-listening' : ''}`}
              >
                <Mic className="w-4 h-4" />
              </button>
            )}
            {heartVoice.available && lastAssistantText !== null && (
              <button
                type="button"
                data-testid="shiso-listen"
                aria-label={heartVoiceBusy ? 'Stop SHISO narration' : 'Listen to the latest SHISO reply'}
                title={heartVoiceBusy ? 'Stop reading' : 'Listen to the latest reply'}
                onClick={() => { if (heartVoiceBusy) heartVoice.stop(); else void heartVoice.speak(lastAssistantText); }}
                className={`kc-shiso-voice-btn${heartVoiceBusy ? ' is-speaking' : ''}`}
              >
                {heartVoiceBusy ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            )}
            {busy && (
              <button
                type="button"
                data-testid="shiso-stop"
                onClick={stop}
                aria-label="Stop the current turn"
                className="kc-shiso-stop px-3 py-2 rounded-xl flex items-center gap-1.5 text-sm font-semibold"
              >
                <Square className="w-3.5 h-3.5" />
                Stop
              </button>
            )}
            <button
              type="submit"
              disabled={createdSaveBusy || conversationLoading || draft.trim().length === 0}
              className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 disabled:opacity-40 disabled:hover:bg-amber-500 text-black rounded-xl flex items-center gap-1.5 text-sm font-bold"
            >
              <Send className="w-3.5 h-3.5" />
              {busy ? 'Replace turn' : 'Send'}
            </button>
          </form>
          <p className="text-[10px] text-gray-600 mt-2">
            Recipe drafts stay unsaved until you choose Save. Authorized kitchen and nutrition actions may be saved automatically under their existing permissions.
          </p>
          {(dictation.listening || dictation.error !== null || heartVoiceBusy || heartVoice.state === 'error') && (
            <p
              role="status"
              data-testid="shiso-voice-status"
              className={`kc-shiso-voice-status${dictation.listening ? ' is-listening' : ''}`}
            >
              {dictation.listening
                ? 'Listening — speak naturally, then pause.'
                : dictation.error
                  ?? (heartVoiceBusy
                    ? 'Reading the latest reply. Use the speaker to stop.'
                    : heartVoice.reason ?? 'Voice narration is unavailable.')}
            </p>
          )}
        </footer>
      </>)}
    </div>
  );
}
