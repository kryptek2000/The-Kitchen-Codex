import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react';
import { AlertTriangle, BookOpen, ChevronRight, FolderOpen, Globe2, Plus, RotateCcw, Search, SearchX, SlidersHorizontal, Star, X } from 'lucide-react';
import {
  ObsidianRecipe,
  VaultSyncStatus,
  FilterState,
  ActiveTimer,
  MealPlanDay,
  MealPlanSlot,
  ShoppingCategoryGroup,
  ThemeId,
  DEFAULT_THEME_ID,
  isThemeId,
  VaultNote,
  RecipeNutrition,
  ParsedIngredient,
} from './types';
import {
  DEFAULT_VAULT_PATH,
  getStarterVaultRecipes,
  isBuiltInRecipe,
  STARTER_MEAL_PLAN,
  STARTER_SHOPPING_CATEGORIES,
} from './data/starterVault';
import {
  buildSavedStarterCopy,
  importSignatureStarterCollection,
  saveStarterRecipeToVault,
  type SignatureImportSummary,
  type StarterSaveResult,
} from './application/starterCollection';
import {
  connectionStateForRestoreAction,
  queryVaultWritePermission,
  reconnectRememberedVault,
  resolveVaultRestoreAction,
  type VaultWritePermission,
} from './core/vaultConnection';
import {
  createVaultSessionAuthority,
  type VaultCollectionIntent,
  type VaultSession,
  type VaultSessionKind,
  type VaultTransition,
} from './core/vaultSession';
import type { VaultAdapter } from './application/adapters/VaultAdapter';
import { createVaultAssetScope, type SessionAssetRunner, type VaultAssetScope, type VaultCollectionImportStart } from './utils/vaultAssets';
import { validateRecipeAssetReferences } from './utils/assetReferences';
import { createSessionAssetRunner } from './utils/sessionAssets';
import { VaultAssetScopeProvider } from './hooks/VaultAssetScopeContext';
import { getRecipeImage } from './utils/imageHelper';
import { assessRecipeImageHealth } from './core/recipeImage';
import { cleanRecipeTitle, parseIngredientLine, parseObsidianRecipeMarkdown, serializeRecipeToObsidianMarkdown } from './utils/markdownParser';
import { normalizeUnit } from './utils/measurements';
import {
  pickVaultDirectory,
  saveRecipeToVaultFile,
  parseUploadedFileList,
  parseDroppedFilesAndFolders,
  getDirectoryHandleFromIDB,
  saveDirectoryHandleToIDB,
  clearDirectoryHandleFromIDB,
  isFileSystemAccessSupported,
  scanVaultAssetsFromHandle,
} from './utils/vaultFileSystem';
import {
  createAppServices,
  loadVaultContent,
  GuardedVaultWriteUnavailableError,
  saveRecipeWithVaultAdapter,
  deleteRecipeWithVaultAdapter,
  saveMealPlanWithVaultAdapter,
  saveShoppingListWithVaultAdapter,
  vaultErrorMessage,
  mergeHydratedSetting,
  createTimer,
  reconcileTimer,
  reconcileTimers,
  pauseTimer,
  resumeTimer,
  migrateLegacyTimer,
  upsertTimer,
  applyAdvancedNutrition,
  ADVANCED_NUTRITION_APPLY_UI_MESSAGE,
} from './application';
import { deepEqualRecipeValue, rebaseRecipeOntoLatest, enqueueRecipeWrite as enqueueRecipeWriteHelper, normalizeRecipeWriteKey } from './application/recipeWriteCoordination';
import { resolveRecipeVaultPath } from './core/vaultPath';
import { verifyPersistedNutritionBlock } from './application/advancedNutritionApply';
import {
  createBrowserSettingsAdapter,
  createBrowserNetworkAdapter,
  createBrowserVaultAdapter,
  createBrowserAssetAdapter,
  createBrowserSecretAdapter,
  createBrowserShisoDictationAdapter,
  browserRemoteImageDownloader,
} from './platform/browser';
import {
  createVaultSessionId,
  fetchGeneratedPreviewBytes,
  recipeImagePreviewPath,
  type RecipeImageRecoverySupport,
} from './application/recipeImageRecovery';
import {
  beginDesktopInitialization,
  completeDesktopInitialization,
  createDesktopDirectoryHandle,
  ensureDesktopManagedVault,
  getDesktopVaultInfo,
  isDesktopDirectoryHandle,
  isDesktopRuntime,
  openDesktopVaultFolder,
  seedStarterCopies,
  setDesktopActiveVault,
} from './platform/desktop';
import { saveGeneratedRecipeImageToVault, hashCanonicalMarkdown, type GeneratedImageSaveResult } from './application/recipeImageSave';
import { saveWorkingRecipeWithStagedImageToVault } from './application/shisoWorkingRecipeSave';
import type { ShisoWorkingRecipeSaveRequest, ShisoWorkingRecipeSaveResult } from './application/shisoWorkingRecipe';
import { localizeRecipeImageToVault } from './application/recipeImageLocalization';
import { AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE, hasConditionalMarkdownWrite } from './application/recipeImagePersistence';
import { shisoDraftVaultScopeFor } from './application/shisoDraftVaultScope';
import {
  readKitchenAuthoritySessionDenials,
  writeKitchenAuthoritySessionDenials,
} from './application/kitchenAuthoritySessionDenials';
import { hydrateAiSelections } from './application/aiSelection';
import {
  MEASUREMENT_PREFERENCE_SETTINGS_KEY,
  saveMeasurementPreference,
} from './application/measurementPreference';
import {
  normalizeMeasurementPreference,
  type MeasurementPreference,
} from './core/measurementPreference';
import type { SettingsAdapter } from './application/adapters/SettingsAdapter';
import {
  resolveUnresolvedRowsWithAi,
  type WholeRecipeSemanticSource,
} from './application/nutritionAiResolve';
import { AI_FIRST_GENERATE_ENABLED, resolveWithAiFirst } from './application/nutritionAiFirst';
import {
  buildResolvedCookingLineTargets,
  buildUnresolvedCookingRetentionFallbackProposals,
  requestCookingAdjustmentProposals,
} from './application/nutritionAiCooking';
import { requestNutritionWebResearch } from './application/nutritionWebResearch';
import { requestUnresolvedNutrientEstimates } from './application/nutritionUnresolvedEstimates';
import {
  requestUsdaBrandedFoodLookup,
  verifyUsdaBrandedContributionsForApply,
} from './application/nutritionBrandedFoods';
import { brandedReviewIdentity } from './core/nutritionV2/brandedEvidenceTrust';
import { sameCookingEvidenceBinding } from './core/shiso/cookingEvidenceBinding';
import {
  NUTRITION_AI_REFRESHING_MESSAGE,
  UNAVAILABLE_EFFECTIVE_CAPABILITIES,
  nutritionAiUnavailableMessage,
  recomposeNutritionAiClientState,
  unresolvedNutritionAiClientState,
  type NutritionAiClientState,
  type NutritionAiEffectiveCapabilities,
} from './application/nutritionAiClientState';
// AI-5D: product-state predicates are re-exported by the composition owner, so the
// shell never imports the product-access module and never becomes a contract consumer.
import {
  createNutritionRefreshSequencer,
  isAiAdvancedProductAccessRead,
  isBasicProductAccessRead,
  type NutritionProductAccessRead,
} from './application/nutritionAiClientState';

import { requestAiMassEstimateOffers } from './application/nutritionAiEstimate';
import { buildAiSelectionRequestOptions } from './application/aiSelection';
import {
  createRecipeContextInstanceToken,
  createRecipeContextRequestId,
  requestRecipeContextReview,
} from './application/nutritionAiRecipeContext';

/** The ONE dedicated AI-3 route. It never shares the AI-2 planning route. */
const AI_ESTIMATE_ENDPOINT = '/api/nutrition/estimate-mass';
import type { NutritionCapabilities } from './core/nutritionV2/nutritionCapabilities';
import { getEndpointAccessHeaders } from './application/endpointAccess';
import { loadProductionAdvancedNutritionSession } from './browser/advancedNutritionBundle';
import { useAdvancedNutritionBundle } from './application-ui/useAdvancedNutritionBundle';
import { ShisoEntryProvider, useShiso } from './application-ui/shisoEntryPoints';
import { ShisoModal } from './components/ShisoModal';
import { createShisoVaultCapability, type ShisoVaultCapability } from './application/shisoVaultCapabilities';
import { createShisoKitchenCapability } from './application/shisoKitchen';
import { createShisoNutritionReviewController, type ShisoNutritionReviewController } from './application/shisoNutritionReview';
import { adaptRecipe, analyzeRecipe } from './core/nutritionV2/phase4';
import type { ShisoToolContext } from './application/shisoTools';
import type { NetworkAdapter } from './application/adapters/NetworkAdapter';
import type { RuntimeBundleResult } from './core/nutritionV2/runtime';
import type { ShisoHistoryRailProps } from './components/ShisoHistoryRail';
import {
  buildConversationCorpus,
  buildConversationIndex,
  conversationRecipeIdentity,
  createConversationRecord,
  defaultNewConversationKey,
  deleteConversationWithOutcome,
  renameConversation,
  retryConversationMetadataCleanup,
  searchConversations,
  type ShisoConversationCorpusEntry,
  type ShisoConversationIndex,
} from './application/shisoConversationIndex';
import { SHISO_ACTIVE_CONVERSATION_KEY } from './application/shisoConversationPersistence';
import {
  resolveShisoConversationKey,
  shisoConversationContextKeyOf,
} from './application/shisoConversationIdentity';
import { applyShisoIngredientEdits } from './core/shiso/recipeEditing';
import { scaleShisoRecipe } from './core/shiso/recipeScaling';
import {
  extendWorkingRecipe,
  undoLastWorkingEdit,
  type ShisoWorkingRecipeCore,
} from './core/shiso/workingRecipe';
import {
  recipeIdentityOf,
  verifySaveGrant,
  type ShisoSaveGrant,
} from './core/shiso/saveAuthorization';
import { resolveShisoBoundRecipe, shisoAllowsAmbientRecipe } from './core/shiso/recipeBinding';
import type { ShisoNutritionCorrectionIntent } from './core/shiso/protocol';
import {
  createNutritionIngredientCorrectionOperation,
  validateNutritionIngredientCorrectionOperation,
  type NutritionIngredientCorrectionOperation,
} from './core/shiso/nutritionIngredientCorrection';
import {
  createNutritionWriteAuthority,
  currentSavedRecipeForStandingWrite,
  nutritionFingerprint,
  recipeWithoutNutrition,
  sameNutritionValue,
  validateNutritionWriteAuthority,
  semanticRecipeDigest,
  NutritionWriteAuthorityBlockedError,
  type NutritionWriteAuthority,
  type NutritionWriteAuthorityFailure,
} from './core/shiso/nutritionWriteAuthority';
import {
  SHISO_NUTRITION_AUTHORITY_SETTING,
  grantNutritionAuthority,
  nutritionAuthorityEnabled,
  nutritionAuthorityVaultScope,
  parseNutritionAuthorityRecord,
  type ShisoNutritionAuthorityRecord,
} from './core/shiso/nutritionAuthority';
import {
  EMPTY_KITCHEN_AUTHORITY_SCOPES,
  SHISO_KITCHEN_AUTHORITY_SETTING,
  createKitchenAuthorityWriter,
  grantKitchenAuthority,
  kitchenAuthorityEnabled,
  parseKitchenAuthorityRecord,
  type ShisoKitchenAuthorityRecord,
  type ShisoKitchenAuthorityScopes,
} from './core/shiso/kitchenAuthority';
import {
  SHISO_NUTRITION_HISTORY_SETTING,
  appendNutritionChange,
  parseNutritionChangeHistory,
  type ShisoNutritionChangeRecord,
} from './application/nutritionChangeHistory';
import type {
  ShisoAnalysisOutcome,
  ShisoIngredientEditArgs,
  ShisoNutritionSourceSelectionOutcome,
  ShisoRecipeEditOutcome,
  ShisoRecipeInstructionEditArgs,
  ShisoRecipeScaleAdjustmentArgs,
  ShisoRecipeScaleOutcome,
  ShisoRecipeSaveOutcome,
} from './core/shiso/protocol';
import { playTimerChime } from './utils/audioAlert';
import { buildGalleryRoute, buildRecipeRoute, parseRecipeRoute } from './utils/recipeRoute';
import { APP_VERSION } from './version';
import ProviderSettings from './application-ui/ProviderSettings';
import { CodexAtelier } from './components/CodexAtelier';
import { generatedDraftToObsidianRecipe, saveGeneratedRecipeToVault, GeneratedRecipePathCollisionError } from './application/createForMe';
import type { GeneratedRecipeDraft, GeneratedRecipeProvenance } from './schema/generatedRecipe';
import { parseDurationToMinutes } from './schema/recipeValidator';
import {
  sameCanonicalRecipeIdentity,
  reconcileActiveRecipe,
  upsertCanonicalRecipe,
  removeCanonicalRecipe,
  normalizeCanonicalPath,
  deriveVaultSnapshotState,
} from './core/recipeIdentity';

import { VaultHeader } from './components/VaultHeader';
import { RecipeFilterBar } from './components/RecipeFilterBar';
import { RecipeCard } from './components/RecipeCard';
import { FeaturedRecipe } from './components/FeaturedRecipe';
import { splitFeatured } from './utils/featuredRecipe';
import { MobileRecipeRow } from './components/MobileRecipeRow';
import { SideNav } from './components/SideNav';
import { BottomNav } from './components/BottomNav';
import { RecipeDetailView } from './components/RecipeDetailView';
import { createVoiceCache } from './application/voiceCache';
import type {
  AdvancedNutritionAiResolveHandler,
  AdvancedNutritionCookingAdjustmentHandler,
  AdvancedNutritionResearchHandler,
  AdvancedNutritionBrandedLookupHandler,
  AdvancedNutritionAiEstimateHandler,
  AdvancedNutritionNutrientEstimateHandler,
  AdvancedNutritionRecipeContextReviewHandler,
  AdvancedNutritionApplyHandler,
  AdvancedNutritionApplyHandlerArgs,
  AdvancedNutritionApplyUiResult,
} from './components/AdvancedNutritionCard';
import { DataviewTableView } from './components/DataviewTableView';
import { MealPlannerView } from './components/MealPlannerView';
import { addRecipeToMealPlan, normalizeMealPlanDays } from './core/mealPlan';
import { resolveMealPlanSlotRecipe } from './core/shiso/kitchen';
import { ShoppingListView } from './components/ShoppingListView';
import { ThemesView, themeBackgroundColor } from './components/ThemesView';
import { ActiveTimersBar } from './components/ActiveTimersBar';
import { ConnectVaultModal } from './components/ConnectVaultModal';
import { RecipeGrabberWorkspace } from './components/RecipeGrabberModal';
import { VaultIntelligenceWorkspace } from './components/VaultIntelligenceModal';
import { AboutUpdatesModal } from './components/AboutUpdatesModal';
import { summarizeVaultHealth } from './utils/vaultIntelligence';

// Cooking Mode and the Recipe Editor are modal-heavy views only opened on
// demand. Lazy-load them so their code ships in separate chunks and is fetched
// when the user actually enters cooking mode or edits a recipe.
const CookingModeModal = React.lazy(() =>
  import('./components/CookingModeModal').then((m) => ({ default: m.CookingModeModal }))
);
const RecipeEditorWorkspace = React.lazy(() =>
  import('./components/RecipeEditorModal').then((m) => ({ default: m.RecipeEditorWorkspace }))
);

const INITIAL_FILTERS: FilterState = {
  search: '',
  tag: null,
  category: null,
  cuisine: null,
  difficulty: null,
  maxCookTime: null,
  minRating: null,
  ingredientSearch: '',
  onlyFavorites: false,
  sortBy: 'title',
  sortOrder: 'asc',
};

/** Logs a redacted SettingsAdapter write failure (never logs payload/secrets). */
function warnPersist(label: string, err: unknown): void {
  const detail = err instanceof Error ? err.message : typeof err === 'string' ? err : 'unknown error';
  console.warn(`Failed to persist ${label}:`, detail);
}

interface LoadedVaultData {
  recipes: ObsidianRecipe[];
  notes: VaultNote[];
  mealPlan?: MealPlanDay[];
  shoppingList?: ShoppingCategoryGroup[];
  folderName: string;
}

/**
 * Last accepted session kind. The read-only import is not durable across a
 * reload, but it must NOT be silently replaced by the old persisted FSA handle
 * when the app restarts. This marker is the persistent half of that rule; the
 * in-memory session authority is the live half.
 */
const LAST_VAULT_KIND_KEY = 'tkc_last_vault_session_kind';
type LastVaultKind = 'filesystem' | 'uploaded' | 'starter';

function readLastVaultKind(): LastVaultKind | null {
  try {
    const value = window.localStorage.getItem(LAST_VAULT_KIND_KEY);
    return value === 'filesystem' || value === 'uploaded' || value === 'starter' ? value : null;
  } catch {
    return null;
  }
}

function writeLastVaultKind(kind: LastVaultKind): boolean {
  try {
    window.localStorage.setItem(LAST_VAULT_KIND_KEY, kind);
    return true;
  } catch {
    return false;
  }
}

export interface ImportedCollectionSnapshot {
  recipes: ObsidianRecipe[];
  notes: VaultNote[];
  mealPlan: MealPlanDay[];
  shoppingList: ShoppingCategoryGroup[];
  folderName: string;
}

function isVaultSessionSuperseded(error: unknown): boolean {
  return Boolean(error) && (error as { name?: unknown }).name === 'VaultSessionSupersededError';
}

/** NUT-AUTH-02-F1: an Apply completion that lost its initiating lifecycle. */
class NutritionApplyLifecycleStaleError extends Error {
  constructor() {
    super('nutrition_apply_lifecycle_stale');
    this.name = 'NutritionApplyLifecycleStaleError';
  }
}

/** Parse one authored ingredient without materializing undefined own fields. */
function authoredIngredientFromText(text: string): ParsedIngredient {
  const parsed = parseIngredientLine(text) as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(parsed).filter(([, value]) => value !== undefined),
  ) as unknown as ParsedIngredient;
}

/**
 * True when two authored lines express the SAME quantity, unit and food name.
 * A nutrition-binding correction must not rewrite `2 tsp` to `2 teaspoons`:
 * that is a pure respelling, gives the line a new identity/ref, and needlessly
 * replaces the working review. The correct operation is an authenticated source
 * selection on the existing line.
 */
function sameAuthoredMeasurementMeaning(before: string, after: string): boolean {
  const left = authoredIngredientFromText(before);
  const right = authoredIngredientFromText(after);
  const normalizedName = (value: string): string => value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const unit = (value: string | undefined): string => normalizeUnit(String(value ?? '').toLowerCase());
  return (left.amount ?? null) === (right.amount ?? null)
    && unit(left.unit) === unit(right.unit)
    && normalizedName(left.name) === normalizedName(right.name);
}

function vaultSessionSupersededError(): Error {
  const error = new Error('The active Vault changed before this operation could complete.');
  Object.defineProperty(error, 'name', { value: 'VaultSessionSupersededError' });
  return error;
}

/**
 * SHISO H-2 — the UNSAVED working copy of the selected recipe.
 *
 * `base` is the canonical recipe the working copy derives from (identity
 * binding); `working` is the edited recipe the UI displays; `changes` is the
 * bounded human-readable account; `history` is the per-edit undo record. This
 * state is memory-only: it is never persisted, and it is discarded on Save,
 * Discard, or any successful canonical write of the same recipe.
 */
type ShisoWorkingRecipeState = ShisoWorkingRecipeCore<ObsidianRecipe, ParsedIngredient> & {
  /** Set only when a completed Save cannot prove the retained Undo ancestry. */
  readonly historyConflict?: string;
};

/**
 * NUT-AUTH-02-F2: the bounded result of completing a canonical write against
 * the SHISO draft it represents.
 */
type DraftCompletionKind = 'none' | 'cleared' | 'retained' | 'conflict';

interface DraftCompletion {
  readonly state: ShisoWorkingRecipeState | null;
  readonly kind: DraftCompletionKind;
}

interface RecipeCommitOutcome {
  readonly committed: ObsidianRecipe | null;
  readonly draft: DraftCompletionKind;
}

/**
 * A history entry sequence is a verifiable descendant only when the saved
 * operation's history is an exact prefix of the newer ledger. Array length
 * alone is not ancestry.
 */
function historyIsPrefix<TIngredient>(
  saved: readonly { readonly index: number; readonly previous: TIngredient }[],
  latest: readonly { readonly index: number; readonly previous: TIngredient }[],
): boolean {
  if (latest.length < saved.length) return false;
  for (let index = 0; index < saved.length; index += 1) {
    if (!deepEqualRecipeValue(saved[index], latest[index])) return false;
  }
  return true;
}

/**
 * The first pending edit per ingredient index must start from the value the
 * completed Save actually committed. Later pending edits may chain through
 * intermediate user values, but the first Undo must never cross the committed
 * boundary.
 */
function pendingHistoryStartsAtCommitted(
  committed: ObsidianRecipe,
  pending: readonly { readonly index: number; readonly previous: ParsedIngredient }[],
): boolean {
  if (pending.length === 0) return true;
  const committedIngredients = Array.isArray(committed.ingredients)
    ? committed.ingredients as ParsedIngredient[]
    : [];
  const firstByIndex = new Map<number, ParsedIngredient>();
  for (const entry of pending) {
    if (!firstByIndex.has(entry.index)) firstByIndex.set(entry.index, entry.previous);
  }
  for (const [index, previous] of firstByIndex) {
    if (!deepEqualRecipeValue(committedIngredients[index], previous)) return false;
  }
  return true;
}

function draftConflictState(draft: ShisoWorkingRecipeState): ShisoWorkingRecipeState {
  return Object.freeze({
    ...draft,
    historyConflict:
      'This draft changed while an earlier save completed. Discard it and reapply your changes before saving.',
  });
}

/**
 * NUT-AUTH-02-F2: reconcile a retained descendant draft onto the recipe that a
 * canonical Save actually committed.
 *
 * - It never touches a draft with a different saved base (a newer independent
 *   draft).
 * - It keeps only the pending history suffix whose first entry starts at the
 *   committed ingredient value.
 * - If ancestry cannot be proven, it preserves the content and marks a bounded
 *   conflict instead of manufacturing a new history baseline.
 */
function reconcileWorkingCopyAfterCommit(
  committed: ObsidianRecipe,
  savedDraft: ShisoWorkingRecipeState,
  latestDraft: ShisoWorkingRecipeState | null,
): DraftCompletion {
  if (latestDraft === null) return { state: null, kind: 'none' };
  if (!sameCanonicalRecipeIdentity(latestDraft.base, committed)) {
    return { state: latestDraft, kind: 'none' };
  }
  // A draft based on a different saved snapshot began independently of this
  // write. Leave it untouched; its own next Save will rebase it safely.
  if (
    semanticRecipeDigest(latestDraft.base, { includeNutrition: true }) !==
    semanticRecipeDigest(savedDraft.base, { includeNutrition: true })
  ) {
    return { state: latestDraft, kind: 'retained' };
  }
  if (latestDraft.historyConflict) {
    return { state: latestDraft, kind: 'conflict' };
  }

  // Ownership and ancestry must be established BEFORE any equality-based
  // clearing. An Undo during Save can make the rebased result equal to the
  // committed recipe while the newer working value is still the user's action.
  if (!historyIsPrefix(savedDraft.history, latestDraft.history)) {
    return { state: draftConflictState(latestDraft), kind: 'conflict' };
  }
  const pendingHistory = latestDraft.history.slice(savedDraft.history.length);
  if (!pendingHistoryStartsAtCommitted(committed, pendingHistory)) {
    return { state: draftConflictState(latestDraft), kind: 'conflict' };
  }

  const rebased = rebaseRecipeOntoLatest(committed, latestDraft.base, latestDraft.working);
  if (
    semanticRecipeDigest(rebased, { includeNutrition: true }) ===
    semanticRecipeDigest(committed, { includeNutrition: true })
  ) {
    return { state: null, kind: 'cleared' };
  }

  const committedIngredients = Array.isArray(committed.ingredients)
    ? committed.ingredients as ParsedIngredient[]
    : [];
  const workingIngredients = Array.isArray(rebased.ingredients)
    ? rebased.ingredients as ParsedIngredient[]
    : [];
  const pendingIndices = new Set<number>();
  const max = Math.max(committedIngredients.length, workingIngredients.length);
  for (let index = 0; index < max; index += 1) {
    if (!deepEqualRecipeValue(committedIngredients[index], workingIngredients[index])) {
      pendingIndices.add(index);
    }
  }
  const changes = pendingIndices.size > 0
    ? [...pendingIndices].sort((a, b) => a - b).map((index) => {
        const before = committedIngredients[index]?.original ?? '';
        const after = workingIngredients[index]?.original ?? '';
        return `${before} → ${after}`;
      })
    : ['Recipe changed while saving'];
  return {
    state: Object.freeze({
      base: committed,
      working: rebased,
      changes,
      history: pendingHistory,
    }),
    kind: 'retained',
  };
}

/**
 * Reads a connected vault handle through the application VaultAdapter
 * orchestration, then runs the legacy ASSET-ONLY pass (images) as a second,
 * separate pass. This is the bootstrap-edge composition: Markdown data comes
 * from the adapter; images/assets stay on the legacy `scanVaultAssetsFromHandle`
 * path. Exactly ONE Markdown scan per load (no `scanVaultDirectory` double scan).
 */
async function loadVaultFromHandle(handle: any, assetScope: VaultAssetScope): Promise<LoadedVaultData> {
  const vault = createBrowserVaultAdapter(handle);
  const scan = await loadVaultContent(vault, () =>
    scanVaultAssetsFromHandle(handle, assetScope).catch((err) =>
      console.warn('Background vault asset scan failed:', err)
    )
  );
  return {
    recipes: scan.recipes,
    notes: scan.notes,
    mealPlan: scan.mealPlan,
    shoppingList: scan.shoppingList,
    folderName: (handle && typeof handle.name === 'string') ? handle.name : '',
  };
}

function recipeImageStateOf(recipes: readonly ObsidianRecipe[]): Map<string, string> {
  return new Map(recipes.map((recipe) => [recipe.id, String(recipe.image ?? '')]));
}

function recipeImageStateChanged(
  previous: ReadonlyMap<string, string>,
  next: ReadonlyMap<string, string>,
): boolean {
  for (const [id, image] of previous) {
    if (!next.has(id)) {
      // Deleting a recipe with an image changes image state; deleting a
      // missing-image recipe is caught by the resolve-time existence check.
      if (image.trim().length > 0) return true;
      continue;
    }
    if (next.get(id) !== image) return true;
  }
  // Adding an unrelated recipe does not make an existing missing-image
  // inventory stale. Its image state is independent.
  return false;
}

export interface AppProps {
  /** Deterministic fixture seam; production composition leaves this undefined. */
  readonly shisoVaultCapabilityOverride?: ShisoVaultCapability;
  /** Deterministic provider transport seam; production composition leaves this undefined. */
  readonly shisoNetworkAdapterOverride?: NetworkAdapter;
  /** Deterministic authenticated USDA bundle seam; production uses the locked loader. */
  readonly shisoNutritionBundleLoaderOverride?: () => Promise<RuntimeBundleResult>;
  /** Deterministic settings seam for real-App capability tests; production leaves this undefined. */
  readonly shisoSettingsAdapterOverride?: SettingsAdapter;
}

export default function App({
  shisoVaultCapabilityOverride,
  shisoNetworkAdapterOverride,
  shisoNutritionBundleLoaderOverride,
  shisoSettingsAdapterOverride,
}: AppProps = {}) {
  // ONE Recipe Vault. Brand-new users see the nine application-owned starter
  // recipes as a read-only cookbook. Once a personal Vault is connected or
  // imported, the Vault view contains ONLY the user's personal recipes; starter
  // templates are hidden until the user explicitly imports them.
  const starterRecipes = useMemo(() => getStarterVaultRecipes(), []);
  const [personalRecipes, setPersonalRecipes] = useState<ObsidianRecipe[]>([]);
  const [hasPersonalVaultCollection, setHasPersonalVaultCollection] = useState(false);
  useEffect(() => {
    // Any actual personal recipe (created, imported, or saved) takes over the
    // one Vault view from the first-run starter cookbook.
    if (personalRecipes.length > 0) setHasPersonalVaultCollection(true);
  }, [personalRecipes.length]);
  // In-memory only personalization for the first-run starter cookbook.
  const [starterOverrides, setStarterOverrides] = useState<Record<string, Partial<ObsidianRecipe>>>({});
  const recipes = useMemo<ObsidianRecipe[]>(() => {
    if (hasPersonalVaultCollection) return personalRecipes;
    return starterRecipes.map((recipe) => {
      const override = recipe.builtInId ? starterOverrides[recipe.builtInId] : undefined;
      return override ? { ...recipe, ...override } : recipe;
    });
  }, [hasPersonalVaultCollection, personalRecipes, starterRecipes, starterOverrides]);

  // Vault Notes State (Non-recipe notes in the Obsidian vault, like ingredients, techniques, wine guides)
  const [notes, setNotes] = useState<VaultNote[]>(() => {
    return [];
  });

  // Vault Sync Status.
  // NOTE (UD-2A.2): there is deliberately NO count field here. The recipe and
  // note totals are derived from the canonical in-memory state (`recipes.length`
  // / `notes.length`) and passed to the interface as props, so a count can
  // never drift from the collection it describes.
  const [vaultStatus, setVaultStatus] = useState<VaultSyncStatus>({
    isConnected: false,
    vaultPath: DEFAULT_VAULT_PATH,
    accessType: 'starter_vault',
    connectionState: 'starter',
  });

  // Non-vault browser adapters (always available, independent of vault connection).
  // Created once per App mount (local composition, NOT module-global/singleton).
  // Browser adapters are constructed through the platform/browser composition
  // module (the single place that news up concrete browser adapters; Phase 4D3C).
  // Settings/network are independent of a vault connection (built once); the
  // vault adapter is only constructible once a directory handle is connected.
  const settingsAdapter = useMemo(
    () => shisoSettingsAdapterOverride ?? createBrowserSettingsAdapter(),
    [shisoSettingsAdapterOverride],
  );
  const productionNetworkAdapter = useMemo(
    () =>
      createBrowserNetworkAdapter({
        authorizationHeaders: getEndpointAccessHeaders,
        imageSessionBootstrap: true,
      }),
    []
  );
  const networkAdapter = shisoNetworkAdapterOverride ?? productionNetworkAdapter;
  const voiceService = useMemo(() => createVoiceCache(networkAdapter), [networkAdapter]);
  const shisoDictationAdapter = useMemo(() => createBrowserShisoDictationAdapter(), []);
  // App-owned voice service lifecycle. The service is created once per App
  // instance and shared by Recipe Detail (prewarming) and Cooking Mode
  // (foreground narration). It must survive ordinary rerenders, be
  // disposed only when the owning App genuinely unmounts, and be replaced
  // with fresh state on remount.
  //
  // StrictMode (src/main.tsx) replays effects in development
  // (mount -> cleanup -> remount) with the same memoized service still
  // active. Disposing synchronously in that cleanup would leave the
  // remounted App holding a disposed service. Cleanup therefore defers
  // disposal by a macrotask; the remount setup synchronously cancels the
  // pending timer, so only a genuine unmount (no remount) disposes.
  // If the owned service is ever replaced (adapter transition), the old
  // instance is disposed in the new setup where the instances differ.
  const voiceMountedRef = useRef(false);
  const voiceDisposalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevVoiceServiceRef = useRef<typeof voiceService | null>(null);
  useEffect(() => {
    voiceMountedRef.current = true;
    if (voiceDisposalTimerRef.current) {
      clearTimeout(voiceDisposalTimerRef.current);
      voiceDisposalTimerRef.current = null;
    }
    const prev = prevVoiceServiceRef.current;
    if (prev && prev !== voiceService) {
      try { prev.dispose(); } catch {}
    }
    prevVoiceServiceRef.current = voiceService;
    return () => {
      voiceMountedRef.current = false;
      if (voiceDisposalTimerRef.current) clearTimeout(voiceDisposalTimerRef.current);
      const serviceToDispose = voiceService;
      voiceDisposalTimerRef.current = setTimeout(() => {
        voiceDisposalTimerRef.current = null;
        if (!voiceMountedRef.current) {
          try { serviceToDispose.dispose(); } catch {}
        }
      }, 0);
    };
  }, [voiceService]);
  // The browser shell truthfully exposes NO provider-secret storage (read-only,
  // `supportsWrites() === false`). No provider key is ever persisted client-side.
  const secretAdapter = useMemo(() => createBrowserSecretAdapter(), []);

  // Application service composition (Phase 4C3B/4D2A). Constructed from the SAME
  // authoritative FSA handle stored in vaultStatus — no second picker, no extra
  // IndexedDB record, no module-global singleton. Memoized per-handle so it is
  // recreated only when the vault handle actually changes.
  const vaultServices = useMemo(() => {
    if (!vaultStatus.folderHandle) return null;
    const vault = createBrowserVaultAdapter(vaultStatus.folderHandle);
    return createAppServices({ vault, settings: settingsAdapter, network: networkAdapter, secret: secretAdapter });
  }, [vaultStatus.folderHandle, settingsAdapter, networkAdapter, secretAdapter]);
  const vaultAdapter = vaultServices?.adapters.vault ?? null;

  // ONE live Vault authority. Every scan, write, import, autosave, and handle
  // persistence belongs to the session recorded here. `activeVaultRef` pairs
  // that session with the authorized adapter/handle, so a stale render closure
  // can never write through an adapter that belongs to a different session.
  const vaultAuthority = useMemo(() => createVaultSessionAuthority(), []);
  const initialAssetScope = useMemo(() => createVaultAssetScope(null, { active: true }), []);
  const [activeAssetScope, setActiveAssetScope] = useState<VaultAssetScope>(initialAssetScope);
  const pendingImportScopesRef = useRef<Map<number, VaultAssetScope>>(new Map());
  const desktopVaultPreparationRef = useRef<Promise<void> | null>(null);
  const vaultSessionRef = useRef<VaultSession>(vaultAuthority.current());
  const activeVaultRef = useRef<{
    session: VaultSession;
    adapter: VaultAdapter | null;
    handle: any;
    assetScope: VaultAssetScope;
  }>({
    session: vaultSessionRef.current,
    adapter: null,
    handle: null,
    assetScope: initialAssetScope,
  });
  const vaultHydratedRef = useRef(true);
  // F2-A: one application-owned image-mutation revision. Every canonical image
  // change observed in the live recipe collection advances it, regardless of
  // which surface performed the change. SHISO evidence binds to this revision;
  // it is not a second Vault authority and does not alter storage.
  const imageMutationRevisionRef = useRef(0);
  const [imageMutationRevision, setImageMutationRevision] = useState(0);
  const markImageMutation = useCallback(() => {
    imageMutationRevisionRef.current += 1;
    setImageMutationRevision(imageMutationRevisionRef.current);
  }, []);
  const getImageMutationRevision = useCallback(() => imageMutationRevisionRef.current, []);
  const previousRecipeImagesRef = useRef<Map<string, string> | null>(null);

  // Centralized observation: only an actual canonical image-field change
  // advances the image revision. Presentation, selection, favorites, ratings,
  // and nutrition edits leave it unchanged.
  useEffect(() => {
    const next = recipeImageStateOf(recipes);
    if (previousRecipeImagesRef.current && recipeImageStateChanged(previousRecipeImagesRef.current, next)) {
      markImageMutation();
    }
    previousRecipeImagesRef.current = next;
  }, [recipes, markImageMutation]);
  // Revisions captured around the image save's OWN collection invalidation.
  // The handler must compare the pre-save and post-save values without treating
  // this save's expected +1 as a concurrent-write conflict.
  const appUnmountedRef = useRef(false);
  const shutdownTransitionRef = useRef<VaultTransition | null>(null);
  const assetScopeDisposalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    appUnmountedRef.current = false;
    if (assetScopeDisposalTimerRef.current) {
      clearTimeout(assetScopeDisposalTimerRef.current);
      assetScopeDisposalTimerRef.current = null;
    }
    // StrictMode replays effects: a preceding fake cleanup must not leave the
    // real remounted app with a permanently blocked write barrier.
    if (shutdownTransitionRef.current) {
      vaultAuthority.cancelTransition(shutdownTransitionRef.current);
      shutdownTransitionRef.current = null;
    }
    return () => {
      appUnmountedRef.current = true;
      // Block every not-yet-started write. Already-started writes retain their
      // lease and are allowed to settle; nothing new may begin.
      shutdownTransitionRef.current = vaultAuthority.beginShutdownTransition('uploaded');
      const activeScope = activeVaultRef.current.assetScope;
      const pendingScopes = [...pendingImportScopesRef.current.values()];
      pendingImportScopesRef.current.clear();
      // Defer disposal so a StrictMode remount can cancel it.
      assetScopeDisposalTimerRef.current = setTimeout(() => {
        assetScopeDisposalTimerRef.current = null;
        activeScope.deactivate();
        for (const scope of pendingScopes) scope.deactivate();
      }, 0);
    };
  }, [vaultAuthority]);

  const activateAssetScope = useCallback((
    scope: VaultAssetScope,
    session: VaultSession,
    adapter: VaultAdapter | null,
    handle: any
  ) => {
    const previous = activeVaultRef.current.assetScope;
    scope.activate(session.id);
    vaultSessionRef.current = session;
    activeVaultRef.current = { session, adapter, handle, assetScope: scope };
    if (previous !== scope) previous.deactivate();
    setActiveAssetScope(scope);
    return scope;
  }, []);
  // Exact state that was hydrated from the active Vault. The autosave effects
  // skip an unchanged hydration, so connecting does not rewrite files merely to
  // update their generated date. A real user change still persists normally.
  const hydratedMealPlanRef = useRef<MealPlanDay[] | null>(null);
  const hydratedShoppingRef = useRef<ShoppingCategoryGroup[] | null>(null);

  // Keep the active ref's adapter in lockstep with the rendered composition
  // ONLY when the exact same session/handle is current. A stale render can
  // never donate its adapter to a newer session.
  useLayoutEffect(() => {
    const active = activeVaultRef.current;
    if (
      active.session.kind === 'filesystem' &&
      active.handle === vaultStatus.folderHandle &&
      vaultAdapter
    ) {
      activeVaultRef.current = { ...active, adapter: vaultAdapter };
    }
  }, [vaultAdapter, vaultStatus.folderHandle]);

  // Current browser permission for the ACTIVE File System Access handle. This
  // is deliberately separate from adapter existence: a handle can exist while
  // read/write permission is 'prompt', 'denied', or no longer queryable. Only
  // a fresh 'granted' result may unlock a bulk write.
  const [vaultWritePermission, setVaultWritePermission] = useState<VaultWritePermission>('unknown');
  const checkVaultWritePermission = useCallback(async (
    session: VaultSession,
    handle: any
  ): Promise<VaultWritePermission> => {
    if (!vaultAuthority.isCurrent(session) || activeVaultRef.current.handle !== handle) {
      return 'unknown';
    }
    const permission = await queryVaultWritePermission(handle);
    if (!vaultAuthority.isCurrent(session) || activeVaultRef.current.handle !== handle) {
      return 'unknown';
    }
    return permission;
  }, [vaultAuthority]);
  const refreshVaultWritePermission = useCallback(async (handle: any = activeVaultRef.current.handle) => {
    const session = activeVaultRef.current.session;
    const permission = await checkVaultWritePermission(session, handle);
    if (vaultAuthority.isCurrent(session) && activeVaultRef.current.handle === handle) {
      setVaultWritePermission(permission);
    }
    return permission;
  }, [checkVaultWritePermission, vaultAuthority]);

  useEffect(() => {
    void refreshVaultWritePermission();
  }, [refreshVaultWritePermission, vaultStatus.folderHandle]);

  // Recheck when the window regains focus. This is a non-prompting query, so
  // it is safe outside a user gesture.
  useEffect(() => {
    const onFocus = () => {
      void refreshVaultWritePermission();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshVaultWritePermission]);

  /**
   * Composite Asset + recipe operation bound to ONE originating session. The
   * lease covers both the binary Asset write and any recipe save performed
   * inside the callback. A transition either prevents the operation from
   * starting or waits for it to settle; a stale operation can never resolve an
   * asset in A and a recipe in B.
   */
  const runSessionAssetOperation = useMemo<SessionAssetRunner>(() => createSessionAssetRunner({
    authority: vaultAuthority,
    getActive: () => activeVaultRef.current,
    createDeps: (handle, assetScope) => ({
      asset: createBrowserAssetAdapter(handle),
      folderHandle: handle,
      downloadRemoteImage: browserRemoteImageDownloader,
      assetScope,
    }),
    isUnavailable: () => appUnmountedRef.current,
  }), [vaultAuthority]);

  // Phase 4.5B: ONE in-memory Advanced Nutrition bundle load for the page. It is
  // lazy — nothing is fetched, decoded, or installed at startup. The first
  // explicit "Open Advanced Nutrition" action begins authentication; the
  // resulting genuine Phase 4 session is retained in memory across recipe
  // navigation for the lifetime of the page and is never persisted.
  const advancedNutritionBundle = useAdvancedNutritionBundle(
    shisoNutritionBundleLoaderOverride ?? loadProductionAdvancedNutritionSession,
  );

  // F3: one application-owned review controller for a general SHISO turn. It
  // holds the same Phase 4 state that Advanced Nutrition would expose, while
  // the shell remains the only Apply/Save authority.
  const shisoNutritionReviewRef = useRef<ShisoNutritionReviewController | null>(null);
  const shisoSelectedRecipeForReviewRef = useRef<ObsidianRecipe | null>(null);
  const ensureNutritionAccessForShisoRef = useRef<(() => Promise<void>) | null>(null);
  /** NUT-INTEL-01-F1: immutable pre-Apply correction operation for the next Apply. */
  const nutritionCorrectionOperationRef = useRef<NutritionIngredientCorrectionOperation | null>(null);
  const nutritionCorrectionAppliedRef = useRef<{
    readonly operation: NutritionIngredientCorrectionOperation;
    readonly base_digest: string;
    readonly reviewed_digest: string;
    readonly nutrition_fingerprint: string;
    readonly draft_generation: number;
  } | null>(null);
  const nutritionCorrectionSequenceRef = useRef(0);
  const nutritionCorrectionGrantsRef = useRef(new Map<string, {
    readonly intent: ShisoNutritionCorrectionIntent;
    readonly recipe_identity: string;
    readonly vault_scope: string;
    readonly draft_generation: number;
  }>());

  // Global SHISO is intentionally available before a recipe screen or the
  // Advanced Nutrition card is mounted. When it selects a Vault recipe and
  // requests nutrition, use the same authenticated Phase 4 session and the
  // same analyzer/calculator directly through an application-owned read port.
  // The recipe-detail card remains the reducer/write owner whenever it exists.
  const runIndependentShisoNutritionAnalysis = useCallback(async (
    recipe: NonNullable<ShisoToolContext['recipe']>,
    session: import('./core/nutritionV2/phase4').AdvancedNutritionSession,
    signal?: AbortSignal,
    seed?: {
      readonly recipe: import('./types').ObsidianRecipe;
      readonly state: import('./core/nutritionV2/phase4').Phase4State;
    },
  ): Promise<ShisoAnalysisOutcome> => {
    if (signal?.aborted) {
      return {
        ok: false,
        analyzed: false,
        summary: 'Nutrition analysis was cancelled.',
        matched: 0,
        needs_amount: 0,
        needs_match: 0,
        total_lines: 0,
        unresolved_line_refs: [],
        preview_state: 'absent',
        message: 'Nutrition analysis was cancelled.',
      };
    }
    const selectedOwner = shisoSelectedRecipeForReviewRef.current;
    if (selectedOwner !== null) {
      // A pending correction already owns the authoritative corrected revision.
      // Re-analysis must continue THAT review, not replace it with a fresh
      // controller and lose every unaffected decision.
      const existing = shisoNutritionReviewRef.current;
      if (existing !== null && sameCanonicalRecipeIdentity(existing.recipe, selectedOwner)) {
        return existing.analyze(signal);
      }
      // The mounted card's registered state describes the LIVE displayed
      // revision (including an unsaved working-copy edit), while the bound
      // selection ref can still point at the saved base revision. When they
      // are the same canonical recipe, initialize the independent owner from
      // the live revision so SHISO analyzes the lines the user is actually
      // reviewing and keeps the pending edit intact.
      const reviewOwner = seed !== undefined
        && sameCanonicalRecipeIdentity(seed.recipe, selectedOwner)
        ? seed.recipe
        : selectedOwner;
      const matchingSeed = seed !== undefined
        && sameCanonicalRecipeIdentity(seed.recipe, reviewOwner)
        ? { state: seed.state }
        : undefined;
      const controller = createShisoNutritionReviewController(reviewOwner, session, matchingSeed, reviewOwner.codexNutrition);
      if (controller !== null) {
        shisoNutritionReviewRef.current = controller;
        return controller.analyze(signal);
      }
    }
    const adapted = adaptRecipe({
      title: recipe.title,
      servings: recipe.servings ?? 1,
      ingredients: recipe.ingredients.map((ingredient) => ({
        original: ingredient.text,
        name: ingredient.name,
        ...(ingredient.amount !== undefined ? { amount: ingredient.amount } : {}),
        ...(ingredient.unit !== undefined ? { unit: ingredient.unit } : {}),
        ...(ingredient.preparation !== undefined ? { note: ingredient.preparation } : {}),
      })),
    });
    if (!adapted.ok) {
      return {
        ok: false,
        analyzed: false,
        summary: 'This recipe could not be read for nutrition analysis.',
        matched: 0,
        needs_amount: 0,
        needs_match: 0,
        total_lines: recipe.ingredients.length,
        unresolved_line_refs: [],
        preview_state: 'absent',
        message: 'The recipe ingredients could not be adapted for the authenticated nutrition engine.',
      };
    }
    const analysis = analyzeRecipe(session, adapted.recipe.adapted, adapted.recipe.base_servings);
    if (signal?.aborted) {
      return {
        ok: false,
        analyzed: false,
        summary: 'Nutrition analysis was cancelled.',
        matched: 0,
        needs_amount: 0,
        needs_match: 0,
        total_lines: analysis.rows.length,
        unresolved_line_refs: [],
        preview_state: 'absent',
        message: 'Nutrition analysis was cancelled.',
      };
    }
    const unresolved = analysis.rows
      .filter((row) => row.status === 'needs_amount' || row.status === 'needs_match' || row.status === 'unresolved')
      .map((row) => row.line_ref);
    return {
      ok: true,
      analyzed: true,
      summary: `${analysis.summary.matched} of ${analysis.summary.total} ingredient lines resolved`,
      matched: analysis.summary.matched,
      needs_amount: analysis.summary.needs_amount,
      needs_match: analysis.summary.needs_match + analysis.summary.unresolved,
      total_lines: analysis.summary.total,
      unresolved_line_refs: unresolved,
      preview_state: unresolved.length === 0 ? 'complete' : 'partial',
    };
  }, []);
  // SHISO — one conversation, three entry points (global, recipe, nutrition).
  // `ShisoEntryProvider` lives in main.tsx ABOVE this component, so the context
  // is available here as well as inside the recipe / nutrition surfaces.
  const shiso = useShiso();
  const returnToRecipeVault = useCallback(() => {
    setIsShisoWorkspaceOpen(false);
    shiso.close();
    setVaultView('all');
    setActiveTab('grid');
    setSelectedRecipe(null);
  }, [shiso]);

  // Asset save dependencies, supplied BY the browser shell: the binary storage
  // boundary (BrowserAssetAdapter) + the fixed-purpose remote image downloader.
  // The components receive this as a plain dependency object (they never import a
  // platform/browser module); shared vaultAssets code no longer imports platform.
  const imageService = useMemo(() => {
    const folderHandle = vaultStatus.folderHandle;
    return {
      folderHandle,
      asset: folderHandle ? createBrowserAssetAdapter(folderHandle) : undefined,
      downloadRemoteImage: browserRemoteImageDownloader,
    };
  }, [vaultStatus.folderHandle]);

  // Vault Intelligence Image Recovery support (v0.7 Phase 2B). Built ONLY for a
  // connected, WRITABLE (File System Access) vault with an AssetAdapter and an
  // explicit vault session id — the capability gate for the Generate Image
  // action. Surfaces without full support (Obsidian plugin, starter vault,
  // uploaded folder) get a truthful unavailable reason instead of fake support.
  const vaultSessionId = useMemo(() => {
    return vaultStatus.folderHandle ? createVaultSessionId() : '';
  }, [vaultStatus.folderHandle]);

  const recipeImageRecoverySupport = useMemo((): RecipeImageRecoverySupport | undefined => {
    const folderHandle = vaultStatus.folderHandle;
    if (!folderHandle || vaultStatus.accessType !== 'filesystem_api' || !vaultSessionId) return undefined;
    const asset = createBrowserAssetAdapter(folderHandle);
    const vault = createBrowserVaultAdapter(folderHandle);
    const supportsAuthoritativeImagePersistence = hasConditionalMarkdownWrite(vault);
    return {
      vaultSessionId,
      asset,
      computeContentHash: (recipe) => hashCanonicalMarkdown(recipe.rawMarkdown || ''),
      resolveCurrentRecipe: (recipe) => recipesRef.current.find((candidate) => candidate.id === recipe.id) ?? null,
      readCanonicalRecipeMarkdown: async (recipePath) => {
        const active = activeVaultRef.current;
        if (
          active.session.kind !== 'filesystem' ||
          !active.adapter ||
          active.handle !== folderHandle ||
          !vaultAuthority.isCurrent(active.session)
        ) {
          throw new Error('The active Vault changed before the recipe could be verified.');
        }
        return await active.adapter.readText(recipePath);
      },
      supportsAuthoritativeImagePersistence,
      ...(supportsAuthoritativeImagePersistence
        ? {}
        : {
            imagePersistenceUnavailableReason: AUTHORITATIVE_IMAGE_PERSISTENCE_REQUIREMENT_MESSAGE,
          }),
      getVaultLifecycle: () => {
        const active = activeVaultRef.current;
        const transition = vaultAuthority.pendingTransition();
        return `vault-session:${active.session.id}:transition:${transition?.id ?? 0}`;
      },
      saveImage: async ({ recipePath, recipeTitle, token, activeVaultSessionId, preview, replaceExisting }) => {
        // Trusted preview source: bytes via the authenticated preview endpoint,
        // metadata from the server-originated generation response (UI state).
        const previewSource = {
          resolvePreview: async (resolvedToken: string) => {
            if (resolvedToken !== token) return undefined;
            // Prefer the authenticated NetworkAdapter binary path; fall back to
            // the scoped browser helper for adapters without a binary path.
            // The generated preview MUST travel the authenticated application
            // binary transport. An adapter without a binary path FAILS CLOSED —
            // there is NO unauthenticated direct-fetch fallback.
            const viaAdapter = await fetchGeneratedPreviewBytes(networkAdapter, token);
            if (!viaAdapter) return undefined;
            const bytes = viaAdapter.bytes;
            return {
              token,
              bytes,
              contentType: preview.contentType,
              provider: preview.provider,
              model: preview.model,
              recipeContentHash: preview.recipeContentHash,
              vaultSessionId: preview.vaultSessionId,
            };
          },
        };
        const active = activeVaultRef.current;
        if (
          active.session.kind !== 'filesystem' ||
          !active.adapter ||
          active.handle !== folderHandle ||
          !vaultAuthority.isCurrent(active.session)
        ) {
          throw new Error('The active Vault changed before the image could be saved.');
        }
        const lease = vaultAuthority.beginWrite(active.session);
        if (!lease) throw new Error('The active Vault changed before the image could be saved.');
        try {
          const result = await saveGeneratedRecipeImageToVault(
            { vault: active.adapter, asset, assetScope: active.assetScope, previewSource },
            {
              recipePath,
              recipeTitle,
              token,
              activeVaultSessionId,
              approved: true,
              ...(replaceExisting === true ? { replaceExisting: true } : {}),
            }
          );
          // Invalidate stale scans before releasing the write lease.
          if (vaultAuthority.isCurrent(active.session)) vaultAuthority.markCollectionChanged(active.session);
          return result;
        } finally {
          lease.release();
        }
      },
      localizeImage: async ({
        recipePath,
        recipeTitle,
        expectedImageRef,
        expectedRecipeContentHash,
        activeVaultSessionId,
        approved,
        signal,
      }) => {
        const active = activeVaultRef.current;
        if (
          active.session.kind !== 'filesystem' ||
          !active.adapter ||
          active.handle !== folderHandle ||
          !vaultAuthority.isCurrent(active.session)
        ) {
          throw new Error('The active Vault changed before the image could be localized.');
        }
        const lease = vaultAuthority.beginWrite(active.session);
        if (!lease) throw new Error('The active Vault changed before the image could be localized.');
        try {
          const result = await localizeRecipeImageToVault(
            {
              vault: active.adapter,
              asset,
              downloadRemoteImage: browserRemoteImageDownloader,
              assetScope: active.assetScope,
            },
            {
              recipePath,
              recipeTitle,
              expectedImageRef,
              expectedRecipeContentHash,
              activeVaultSessionId,
              approved,
              ...(signal ? { signal } : {}),
            }
          );
          if (vaultAuthority.isCurrent(active.session)) vaultAuthority.markCollectionChanged(active.session);
          return result;
        } finally {
          lease.release();
        }
      },
    };
  }, [vaultStatus.folderHandle, vaultStatus.accessType, vaultSessionId, networkAdapter, vaultAuthority]);

  const imageRecoveryUnavailableReason = recipeImageRecoverySupport
    ? recipeImageRecoverySupport.supportsAuthoritativeImagePersistence === false
      ? recipeImageRecoverySupport.imagePersistenceUnavailableReason
      : undefined
    : vaultStatus.isConnected && vaultStatus.accessType === 'filesystem_api'
      ? 'Image recovery needs a writable vault connection.'
      : 'Image recovery is available in the browser app with a writable connected vault.';

  // Lightweight user-facing error surface for adapter save/delete failures
  // (no new notification framework — reuses the inline-alert UX pattern).
  const [vaultError, setVaultError] = useState<string | null>(null);
  const reportVaultError = (operation: 'save' | 'delete', label: string, err: unknown) => {
    console.warn(`Vault ${operation} "${label}" failed:`, err);
    setVaultError(vaultErrorMessage(operation, label, err));
  };
  const clearVaultError = () => setVaultError(null);

  /**
   * ACI-05: write the exact snapshot through the SAME canonical adapter writer
   * and session lease as the auto-save effects. Returns a truthful receipt; a
   * failed write never becomes a "saved" claim.
   */
  const persistMealPlanSnapshot = useCallback(async (
    next: MealPlanDay[],
  ): Promise<{ persisted: boolean; reason?: string }> => {
    const active = activeVaultRef.current;
    if (active.session.kind !== 'filesystem' || !active.session.writable || !active.adapter) {
      return { persisted: false, reason: 'no_writable_vault' };
    }
    if (!vaultAuthority.isCurrent(active.session) || vaultAuthority.writesBlocked()) {
      return { persisted: false, reason: 'vault_not_writable' };
    }
    const lease = vaultAuthority.beginWrite(active.session);
    if (!lease) return { persisted: false, reason: 'vault_busy' };
    try {
      await saveMealPlanWithVaultAdapter(active.adapter, next);
      if (!vaultAuthority.isCurrent(active.session)) {
        return { persisted: false, reason: 'vault_session_changed' };
      }
      hydratedMealPlanRef.current = next;
      vaultAuthority.markCollectionChanged(active.session);
      return { persisted: true };
    } catch (error) {
      if (vaultAuthority.isCurrent(active.session) && !vaultAuthority.writesBlocked()) {
        reportVaultError('save', 'Meal Plan', error);
      }
      return { persisted: false, reason: 'write_failed' };
    } finally {
      lease.release();
    }
  }, [vaultAuthority]);

  const persistShoppingSnapshot = useCallback(async (
    next: ShoppingCategoryGroup[],
  ): Promise<{ persisted: boolean; reason?: string }> => {
    const active = activeVaultRef.current;
    if (active.session.kind !== 'filesystem' || !active.session.writable || !active.adapter) {
      return { persisted: false, reason: 'no_writable_vault' };
    }
    if (!vaultAuthority.isCurrent(active.session) || vaultAuthority.writesBlocked()) {
      return { persisted: false, reason: 'vault_not_writable' };
    }
    const lease = vaultAuthority.beginWrite(active.session);
    if (!lease) return { persisted: false, reason: 'vault_busy' };
    try {
      await saveShoppingListWithVaultAdapter(active.adapter, next);
      if (!vaultAuthority.isCurrent(active.session)) {
        return { persisted: false, reason: 'vault_session_changed' };
      }
      hydratedShoppingRef.current = next;
      vaultAuthority.markCollectionChanged(active.session);
      return { persisted: true };
    } catch (error) {
      if (vaultAuthority.isCurrent(active.session) && !vaultAuthority.writesBlocked()) {
        reportVaultError('save', 'Shopping List', error);
      }
      return { persisted: false, reason: 'write_failed' };
    } finally {
      lease.release();
    }
  }, [vaultAuthority]);

  // Theme State (persisted via SettingsAdapter; hydrated on mount)
  const [theme, setTheme] = useState<ThemeId>(DEFAULT_THEME_ID);
  // UI-04-F1: persistent measurement preference for newly generated recipes.
  const [measurementPreference, setMeasurementPreference] = useState<MeasurementPreference>('none');
  const measurementPreferenceRef = useRef<MeasurementPreference>('none');
  measurementPreferenceRef.current = measurementPreference;
  const [nutritionAuthorityRecord, setNutritionAuthorityRecord] = useState<ShisoNutritionAuthorityRecord | null>(null);
  const [kitchenAuthorityRecord, setKitchenAuthorityRecord] = useState<ShisoKitchenAuthorityRecord | null>(null);
  const [kitchenAuthorityEffective, setKitchenAuthorityEffective] = useState<{
    active: boolean;
    scopes: ShisoKitchenAuthorityScopes;
  }>({ active: false, scopes: EMPTY_KITCHEN_AUTHORITY_SCOPES });
  const [nutritionChangeHistory, setNutritionChangeHistory] = useState<readonly ShisoNutritionChangeRecord[]>([]);
  // ACI-06-F1: kitchen authority writes are serialized and generation-guarded.
  // A late grant completion can never overwrite a newer revoke or scope change.
  const kitchenAuthorityWriter = useMemo(
    () => createKitchenAuthorityWriter(async (record) => {
      if (record === null) {
        await settingsAdapter.remove(SHISO_KITCHEN_AUTHORITY_SETTING);
      } else {
        await settingsAdapter.set(SHISO_KITCHEN_AUTHORITY_SETTING, record);
      }
    }),
    [settingsAdapter],
  );
  // Synchronous authority reader for an in-flight turn. React state is still
  // the presentation source; this ref makes revocation immediate even before
  // the next render commits.
  const kitchenAuthorityLiveRef = useRef<{
    active: boolean;
    scopes: ShisoKitchenAuthorityScopes;
  }>({ active: false, scopes: EMPTY_KITCHEN_AUTHORITY_SCOPES });
  // A per-Vault session revocation barrier. If a user removes a scope, the
  // persisted record or a late hydration cannot restore it. Disconnecting or
  // switching Vaults must not erase another Vault's denials; a new explicit
  // grant clears only the granted scopes after its persistence succeeds.
  const [kitchenAuthorityDeniedByVault] = useState<Map<string, ShisoKitchenAuthorityScopes>>(
    () => readKitchenAuthoritySessionDenials(),
  );
  const kitchenAuthorityDeniedFor = useCallback((vaultScope: string): ShisoKitchenAuthorityScopes =>
    vaultScope.length === 0
      ? EMPTY_KITCHEN_AUTHORITY_SCOPES
      : kitchenAuthorityDeniedByVault.get(vaultScope) ?? EMPTY_KITCHEN_AUTHORITY_SCOPES,
  [kitchenAuthorityDeniedByVault]);

  const nutritionAuthorityScope = useMemo(() => {
    if (!vaultStatus.isConnected || vaultStatus.accessType !== 'filesystem_api') return '';
    const handle = vaultStatus.folderHandle as { root?: unknown; name?: unknown } | undefined;
    const locator = typeof handle?.root === 'string'
      ? handle.root
      : typeof handle?.name === 'string'
        ? handle.name
        : vaultStatus.vaultPath;
    return nutritionAuthorityVaultScope({ kind: 'filesystem', locator });
  }, [vaultStatus.accessType, vaultStatus.folderHandle, vaultStatus.isConnected, vaultStatus.vaultPath]);
  const nutritionAuthorityActive = nutritionAuthorityEnabled(nutritionAuthorityRecord, nutritionAuthorityScope);
  const kitchenAuthorityActive = kitchenAuthorityEnabled(kitchenAuthorityRecord, nutritionAuthorityScope);
  // The recorded grant is the persisted source; the effective grant is the
  // record minus any scopes the user removed in this session. This effect is
  // the only place a hydration/record change can become live authority.
  useEffect(() => {
    if (nutritionAuthorityScope.length === 0) {
      // Disconnection preserves every Vault's session denials.
      const inactive = { active: false, scopes: EMPTY_KITCHEN_AUTHORITY_SCOPES };
      kitchenAuthorityLiveRef.current = inactive;
      setKitchenAuthorityEffective(inactive);
      return;
    }
    const denied = kitchenAuthorityDeniedFor(nutritionAuthorityScope);
    const recorded = kitchenAuthorityRecord?.scopes ?? EMPTY_KITCHEN_AUTHORITY_SCOPES;
    const scopes: ShisoKitchenAuthorityScopes = {
      plan: recorded.plan && !denied.plan,
      shopping: recorded.shopping && !denied.shopping,
      cooking: recorded.cooking && !denied.cooking,
      timers: recorded.timers && !denied.timers,
    };
    const active = kitchenAuthorityActive
      && (scopes.plan || scopes.shopping || scopes.cooking || scopes.timers);
    const effective = { active, scopes: active ? scopes : EMPTY_KITCHEN_AUTHORITY_SCOPES };
    kitchenAuthorityLiveRef.current = effective;
    setKitchenAuthorityEffective((current) =>
      current.active === effective.active
      && current.scopes.plan === effective.scopes.plan
      && current.scopes.shopping === effective.scopes.shopping
      && current.scopes.cooking === effective.scopes.cooking
      && current.scopes.timers === effective.scopes.timers
        ? current
        : effective
    );
  }, [kitchenAuthorityActive, kitchenAuthorityDeniedByVault, kitchenAuthorityDeniedFor, kitchenAuthorityRecord, nutritionAuthorityScope]);

  // ACI-02C: stable, opaque Vault identity for device-local draft continuity.
  // The live lifecycle remains a separate write guard; this scope survives
  // close/reopen and restart for the SAME Vault while never crossing Vaults.
  const shisoDraftVaultScope = useMemo(() => shisoDraftVaultScopeFor({
    nutritionAuthorityScope,
    accessType: vaultStatus.accessType,
    isConnected: vaultStatus.isConnected,
    vaultPath: vaultStatus.vaultPath,
    rememberedVaultName: vaultStatus.rememberedVaultName,
  }), [nutritionAuthorityScope, vaultStatus.accessType, vaultStatus.isConnected, vaultStatus.vaultPath, vaultStatus.rememberedVaultName]);

  const setNutritionAuthority = useCallback(async (enabled: boolean) => {
    shisoLifecycleEpochRef.current += 1;
    if (!enabled) {
      nutritionWriteAuthorityRef.current = null;
      setNutritionAuthorityRecord(null);
      await settingsAdapter.remove(SHISO_NUTRITION_AUTHORITY_SETTING);
      return;
    }
    const record = grantNutritionAuthority(nutritionAuthorityScope);
    await settingsAdapter.set(SHISO_NUTRITION_AUTHORITY_SETTING, record);
    setNutritionAuthorityRecord(record);
  }, [nutritionAuthorityScope, settingsAdapter]);

  const updateKitchenAuthority = useCallback(async (scopes: ShisoKitchenAuthorityScopes) => {
    shisoLifecycleEpochRef.current += 1;
    const current = kitchenAuthorityLiveRef.current;
    const vaultScope = nutritionAuthorityScope;
    const denied = kitchenAuthorityDeniedFor(vaultScope);
    // Removals apply immediately; a newly granted scope stays inactive until
    // its persistence succeeds. This is the live authority, not a render hint.
    const nextDenied: ShisoKitchenAuthorityScopes = {
      plan: denied.plan || (current.scopes.plan && !scopes.plan),
      shopping: denied.shopping || (current.scopes.shopping && !scopes.shopping),
      cooking: denied.cooking || (current.scopes.cooking && !scopes.cooking),
      timers: denied.timers || (current.scopes.timers && !scopes.timers),
    };
    if (vaultScope.length > 0) {
      kitchenAuthorityDeniedByVault.set(vaultScope, nextDenied);
      writeKitchenAuthoritySessionDenials(kitchenAuthorityDeniedByVault);
    }
    const retained: ShisoKitchenAuthorityScopes = {
      plan: current.scopes.plan && scopes.plan,
      shopping: current.scopes.shopping && scopes.shopping,
      cooking: current.scopes.cooking && scopes.cooking,
      timers: current.scopes.timers && scopes.timers,
    };
    const retainedActive = retained.plan || retained.shopping || retained.cooking || retained.timers;
    const retainedEffective = {
      active: retainedActive,
      scopes: retainedActive ? retained : EMPTY_KITCHEN_AUTHORITY_SCOPES,
    };
    kitchenAuthorityLiveRef.current = retainedEffective;
    setKitchenAuthorityEffective(retainedEffective);

    if (!scopes.plan && !scopes.shopping && !scopes.cooking && !scopes.timers) {
      setKitchenAuthorityRecord(null);
      await kitchenAuthorityWriter.write(null);
      return;
    }
    const record = grantKitchenAuthority(nutritionAuthorityScope, scopes);
    const result = await kitchenAuthorityWriter.write(record);
    if (result.applied) {
      const grantedDenied: ShisoKitchenAuthorityScopes = {
        plan: scopes.plan ? false : nextDenied.plan,
        shopping: scopes.shopping ? false : nextDenied.shopping,
        cooking: scopes.cooking ? false : nextDenied.cooking,
        timers: scopes.timers ? false : nextDenied.timers,
      };
      if (vaultScope.length > 0) {
        kitchenAuthorityDeniedByVault.set(vaultScope, grantedDenied);
        writeKitchenAuthoritySessionDenials(kitchenAuthorityDeniedByVault);
      }
      const granted = { active: true, scopes: record.scopes };
      kitchenAuthorityLiveRef.current = granted;
      setKitchenAuthorityEffective(granted);
      setKitchenAuthorityRecord(record);
    }
  }, [kitchenAuthorityDeniedByVault, kitchenAuthorityDeniedFor, kitchenAuthorityWriter, nutritionAuthorityScope]);

  const revokeKitchenAuthority = useCallback(async () => {
    shisoLifecycleEpochRef.current += 1;
    // Fail closed in this session immediately; the ordered remove settles the
    // persisted setting after any older grant write that is already in flight.
    if (nutritionAuthorityScope.length > 0) {
      kitchenAuthorityDeniedByVault.set(nutritionAuthorityScope, {
        plan: true,
        shopping: true,
        cooking: true,
        timers: true,
      });
      writeKitchenAuthoritySessionDenials(kitchenAuthorityDeniedByVault);
    }
    const inactive = { active: false, scopes: EMPTY_KITCHEN_AUTHORITY_SCOPES };
    kitchenAuthorityLiveRef.current = inactive;
    setKitchenAuthorityEffective(inactive);
    setKitchenAuthorityRecord(null);
    await kitchenAuthorityWriter.write(null);
  }, [kitchenAuthorityDeniedByVault, kitchenAuthorityWriter, nutritionAuthorityScope]);

  // Navigation & View State (persisted via SettingsAdapter; hydrated on mount)
  const [activeTab, setActiveTab] = useState<'grid' | 'dataview' | 'mealplan' | 'shopping' | 'themes' | 'providers'>('grid');
  // ONE Recipe Vault: the only collection views are all / favorites.
  const [vaultView, setVaultView] = useState<'all' | 'favorites'>('all');
  // Explicit Save-to-Vault feedback for the selected built-in recipe.
  const [starterSaveState, setStarterSaveState] = useState<StarterSaveResult | null>(null);
  const [starterSavePending, setStarterSavePending] = useState(false);
  const [signaturePromptOpen, setSignaturePromptOpen] = useState(false);
  const [signatureImportState, setSignatureImportState] = useState<{
    status: 'idle' | 'running' | 'done';
    completed: number;
    total: number;
    summary: SignatureImportSummary | null;
  }>({ status: 'idle', completed: 0, total: 0, summary: null });
  const [vaultNotice, setVaultNotice] = useState<{ tone: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const moreDialogRef = useRef<HTMLDialogElement>(null);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  useEffect(() => {
    const onResize = () => {
      // The recipe shelf switches between the card tree and the compact row
      // tree at 768px (Sol RV-2 tablet composition).
      const desktop = window.innerWidth >= 768;
      setIsDesktop(desktop);
      // The "More" sheet belongs to the bottom-navigation composition, which
      // ends at the desktop rail breakpoint.
      if (window.innerWidth >= 1024) setIsMoreOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const dlg = moreDialogRef.current;
    if (!dlg) return;
    if (isMoreOpen) {
      try {
        dlg.showModal();
      } catch {
        // already open
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [isMoreOpen]);

  const [selectedRecipe, setSelectedRecipe] = useState<ObsidianRecipe | null>(null);
  const [cookingRecipe, setCookingRecipeState] = useState<{ recipe: ObsidianRecipe; servings: number } | null>(null);
  useEffect(() => {
    setStarterSaveState(null);
  }, [selectedRecipe?.id]);

  // Stable recipe-detail route restoration. The canonical recipe id from the
  // browser fragment is resolved once the recipe collection is loaded, so a hard
  // refresh on a recipe detail page restores that recipe (never the gallery).
  const [routeRecipeId, setRouteRecipeId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const parsed = parseRecipeRoute(window.location.hash);
    return parsed.kind === 'recipe' ? parsed.id : null;
  });
  const suppressHashSyncRef = useRef(false);
  // True once the initial IndexedDB vault-reconnect attempt has settled, so an
  // unresolved route is only treated as not-found AFTER loading has finished
  // (never prematurely while the vault is still being scanned).
  const [vaultRestoreSettled, setVaultRestoreSettled] = useState(false);

  // Modals
  const [isConnectVaultOpen, setIsConnectVaultOpen] = useState(false);
  const [isAboutUpdatesOpen, setIsAboutUpdatesOpen] = useState(false);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  // C1.7 S2: full-page SHISO workspace. The compact modal and this workspace
  // are mutually exclusive presentations of the SAME engine and entry context.
  const [isShisoWorkspaceOpen, setIsShisoWorkspaceOpen] = useState(false);
  // C1.7 S3/S4: metadata-only conversation history. The index is derived from
  // read-only discovery of legacy transcripts; no transcript is rewritten.
  const [conversationIndex, setConversationIndex] = useState<ShisoConversationIndex>({
    version: 1,
    conversations: [],
    indexedAt: '',
  });
  const [conversationCorpus, setConversationCorpus] = useState<readonly ShisoConversationCorpusEntry[]>([]);
  const [activeConversationKeyOverride, setActiveConversationKeyOverride] = useState<string | null>(null);
  const [conversationReloadToken, setConversationReloadToken] = useState(0);
  const [historyDeleteError, setHistoryDeleteError] = useState<string | null>(null);
  const [historyCleanupKey, setHistoryCleanupKey] = useState<string | null>(null);
  const historyCleanupKeyRef = useRef<string | null>(null);
  historyCleanupKeyRef.current = historyCleanupKey;
  const [historySearchQuery, setHistorySearchQuery] = useState('');
  const [isGrabberOpen, setIsGrabberOpen] = useState(false);
  const [isVaultIntelligenceOpen, setIsVaultIntelligenceOpen] = useState(false);
  const [vaultIntelligenceRecipeId, setVaultIntelligenceRecipeId] = useState<string | null>(null);
  const [editingRecipe, setEditingRecipe] = useState<ObsidianRecipe | null>(null);
  const [isWindowDragging, setIsWindowDragging] = useState(false);
  const [grabberInitialUrl, setGrabberInitialUrl] = useState('');

  // A resumed recipe transcript is only valid while the matching recipe is
  // the active SHISO context. Global and creation conversations retain their
  // instance pointer while another context is open, so returning to that
  // context restores the same transcript instead of silently losing it.
  // ONE identity resolver for the shell and the conversation surface. A global
  // conversation stays global when select_vault_recipe binds a recipe inside
  // the same turn: the selection is an operation in that conversation, not a
  // conversation-identity change.
  const resolvedShisoConversationKey = resolveShisoConversationKey({
    source: shiso.source,
    stableRecipeIdentity: recipeIdentityOf(selectedRecipe),
    overrideKey: activeConversationKeyOverride,
  });
  const shisoConversationContextKey = resolvedShisoConversationKey.contextKey;
  const activeOverrideMatchesContext = resolvedShisoConversationKey.usesOverride;
  const activeConversationKeyForContext = activeOverrideMatchesContext ? activeConversationKeyOverride : null;
  const shouldClearMismatchedRecipeOverride = shiso.isOpen
    && shiso.source === 'recipe'
    && activeConversationKeyOverride !== null
    && activeConversationKeyOverride.startsWith('recipe:')
    && !activeOverrideMatchesContext;

  useEffect(() => {
    if (!shouldClearMismatchedRecipeOverride) return;
    setActiveConversationKeyOverride(null);
    void settingsAdapter.remove(SHISO_ACTIVE_CONVERSATION_KEY).catch(() => undefined);
  }, [shouldClearMismatchedRecipeOverride, settingsAdapter]);

  useEffect(() => {
    let cancelled = false;
    void settingsAdapter.get<unknown>(SHISO_ACTIVE_CONVERSATION_KEY).then((stored) => {
      if (cancelled || typeof stored !== 'string' || stored.length === 0) return;
      setActiveConversationKeyOverride((current) => current ?? stored);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [settingsAdapter]);

  const rememberActiveConversation = useCallback((key: string | null) => {
    if (key === null) {
      void settingsAdapter.remove(SHISO_ACTIVE_CONVERSATION_KEY).catch(() => undefined);
      return;
    }
    void settingsAdapter.set(SHISO_ACTIVE_CONVERSATION_KEY, key).catch(() => undefined);
  }, [settingsAdapter]);

  // C1.7 S3/S4: metadata index + bounded search corpus. Both are rebuilt from
  // the device-local transcripts through existing bounded loaders; nothing
  // here writes a transcript or touches Vault authority.
  const refreshConversations = useCallback(async () => {
    try {
      const next = await buildConversationIndex(settingsAdapter);
      setConversationIndex(next);
      setConversationCorpus(await buildConversationCorpus(settingsAdapter, next));
    } catch {
      // History is best-effort; a failure must never affect the chat engine.
    }
  }, [settingsAdapter]);

  const handleConversationsChanged = useCallback(() => {
    void refreshConversations();
  }, [refreshConversations]);

  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations, shiso.isOpen, isShisoWorkspaceOpen]);

  // A source transition is a conversation-identity boundary. Entering the
  // global or creation surface must not inherit the recipe selected in the
  // Vault or a previous recipe transcript. Entering a recipe/nutrition surface
  // binds only that explicit recipe.
  const previousShisoSourceRef = useRef(shiso.source);
  useEffect(() => {
    const previous = previousShisoSourceRef.current;
    if (previous === shiso.source) return;
    previousShisoSourceRef.current = shiso.source;
    if (historyCleanupKeyRef.current === null) setHistoryDeleteError(null);
    if (shiso.source === 'global' || shiso.source === 'create') {
      shisoSelectedRecipeForReviewRef.current = null;
      shisoNutritionReviewRef.current = null;
      shiso.clearSaveAuthorization();
      return;
    }
    if (selectedRecipeRef.current !== null) {
      shisoSelectedRecipeForReviewRef.current = selectedRecipeRef.current;
    }
  }, [shiso, shiso.source]);

  const resetShisoAmbientBinding = useCallback(() => {
    if (shisoConversationContextKey === 'global' || shisoConversationContextKey === 'create') {
      shisoSelectedRecipeForReviewRef.current = null;
      shisoNutritionReviewRef.current = null;
      shiso.clearSaveAuthorization();
      return;
    }
    if (selectedRecipeRef.current !== null) {
      shisoSelectedRecipeForReviewRef.current = selectedRecipeRef.current;
    }
  }, [shiso, shisoConversationContextKey]);

  const handleNewConversation = useCallback(async () => {
    // An outstanding metadata cleanup is independent of the active selection.
    // Clear only an unrelated transient conversation error.
    if (historyCleanupKeyRef.current === null) setHistoryDeleteError(null);
    try {
      const { key } = await createConversationRecord(settingsAdapter, shisoConversationContextKey);
      setActiveConversationKeyOverride(key);
      rememberActiveConversation(key);
      resetShisoAmbientBinding();
      await refreshConversations();
    } catch {
      // A failed metadata record must not disturb the active conversation.
    }
  }, [settingsAdapter, refreshConversations, shisoConversationContextKey, rememberActiveConversation, resetShisoAmbientBinding]);

  const handleResumeConversation = useCallback((key: string) => {
    // Resuming another conversation must not discard an outstanding physical
    // metadata cleanup or retarget it to the newly selected conversation.
    if (historyCleanupKeyRef.current === null) setHistoryDeleteError(null);
    const conversationContext = shisoConversationContextKeyOf(key);
    if (conversationContext.startsWith('recipe:')) {
      const recipeIdentity = conversationRecipeIdentity(key);
      const recipe = recipeIdentity === null
        ? undefined
        : recipes.find((candidate) => recipeIdentityOf(candidate) === recipeIdentity);
      if (recipe === undefined) {
        setVaultNotice({
          tone: 'info',
          message: 'That recipe conversation is unavailable in the currently connected Vault, so it was not opened.',
        });
        return;
      }
      // A history item is not permission to use another recipe. Resolve the
      // encoded identity against the live Vault snapshot first, then activate
      // the normal recipe entry context before the modal receives the key.
      setSelectedRecipe(recipe);
      shisoSelectedRecipeForReviewRef.current = recipe;
      shisoNutritionReviewRef.current = null;
      shiso.open('recipe');
    } else if (conversationContext === 'global') {
      setSelectedRecipe(null);
      shisoSelectedRecipeForReviewRef.current = null;
      shisoNutritionReviewRef.current = null;
      shiso.clearSaveAuthorization();
      shiso.open('global');
    } else if (conversationContext === 'create') {
      setSelectedRecipe(null);
      shisoSelectedRecipeForReviewRef.current = null;
      shisoNutritionReviewRef.current = null;
      shiso.clearSaveAuthorization();
      shiso.open('create');
    }
    setActiveConversationKeyOverride(key);
    setConversationReloadToken((value) => value + 1);
    rememberActiveConversation(key);
  }, [recipes, rememberActiveConversation, shiso]);

  const handleRenameConversation = useCallback(async (key: string, title: string) => {
    try {
      setConversationIndex(await renameConversation(settingsAdapter, key, title));
      await refreshConversations();
    } catch {
      // Rename failures leave the index unchanged.
    }
  }, [settingsAdapter, refreshConversations]);

  const handleDeleteConversation = useCallback(async (key: string) => {
    setHistoryDeleteError(null);
    setHistoryCleanupKey(null);
    const deletingActiveConversation = activeConversationKeyForContext === key ||
      (activeConversationKeyForContext === null && shisoConversationContextKey === key);
    try {
      const result = await deleteConversationWithOutcome(settingsAdapter, key);
      setConversationIndex(result.index);
      if (!result.transcriptRemoved) {
        // Physical removal failed. Keep the transcript, history row and active
        // pointer intact so the owner can retry without losing access.
        setHistoryDeleteError('The conversation could not be removed from storage. It is still available; try deleting it again.');
        await refreshConversations();
        return;
      }
      if (!result.metadataRemoved) {
        setHistoryCleanupKey(key);
        setHistoryDeleteError('The transcript was removed, but its history entry could not be cleaned up. Use Retry cleanup to finish removing it.');
      }
      // A deleted active transcript gets a fresh key. The old key is tombstoned
      // by the persistence layer, so any late save cannot resurrect it, while
      // the new conversation remains eligible for normal persistence.
      if (deletingActiveConversation) {
        const nextKey = defaultNewConversationKey(shisoConversationContextKey);
        setActiveConversationKeyOverride(nextKey);
        rememberActiveConversation(nextKey);
        resetShisoAmbientBinding();
      } else if (key === activeConversationKeyOverride) {
        // The deleted key may be retained for another context. Replace both
        // pointer layers with a fresh key in that context so returning there
        // cannot resume a tombstoned transcript or fall back to one.
        const nextKey = defaultNewConversationKey(shisoConversationContextKeyOf(key));
        setActiveConversationKeyOverride(nextKey);
        rememberActiveConversation(nextKey);
      }
      await refreshConversations();
    } catch {
      setHistoryDeleteError('The conversation could not be deleted. It is still available; try again.');
    }
  }, [settingsAdapter, refreshConversations, activeConversationKeyForContext, shisoConversationContextKey, activeConversationKeyOverride, rememberActiveConversation, resetShisoAmbientBinding]);

  const handleRetryCleanup = useCallback(async () => {
    const key = historyCleanupKey;
    if (key === null) return;
    try {
      const result = await retryConversationMetadataCleanup(settingsAdapter, key);
      setConversationIndex(result.index);
      if (historyCleanupKeyRef.current !== key) {
        // A newer cleanup target or deletion owns the banner now. This stale
        // completion must not clear or overwrite it.
        await refreshConversations();
        return;
      }
      if (result.ok) {
        setHistoryDeleteError(null);
        setHistoryCleanupKey(null);
      } else {
        setHistoryDeleteError('The history entry still could not be removed. Restore index persistence and use Retry cleanup again.');
      }
      await refreshConversations();
    } catch {
      if (historyCleanupKeyRef.current === key) {
        setHistoryDeleteError('The history entry still could not be removed. Restore index persistence and use Retry cleanup again.');
      }
    }
  }, [historyCleanupKey, settingsAdapter, refreshConversations]);

  const historySearchResults = useMemo(
    () => searchConversations(conversationCorpus, historySearchQuery),
    [conversationCorpus, historySearchQuery],
  );

  const conversationHistoryProps: ShisoHistoryRailProps = {
    conversations: conversationIndex.conversations,
    activeKey: activeConversationKeyForContext ?? shisoConversationContextKey,
    searchQuery: historySearchQuery,
    searchResults: historySearchResults,
    onSearchChange: setHistorySearchQuery,
    onNew: () => void handleNewConversation(),
    onResume: handleResumeConversation,
    onRename: (key, title) => void handleRenameConversation(key, title),
    onDelete: (key) => void handleDeleteConversation(key),
    deleteError: historyDeleteError,
    onRetryCleanup: historyCleanupKey === null ? undefined : () => void handleRetryCleanup(),
  };

  // Recheck the CURRENT handle permission whenever the Vault modal opens. This
  // covers a permission change made in browser UI while the app stayed open.
  useEffect(() => {
    if (!isConnectVaultOpen) return;
    void refreshVaultWritePermission();
  }, [isConnectVaultOpen, refreshVaultWritePermission]);

  // SHISO H-2 — the UNSAVED working copy produced by authorized chat edits.
  // Memory-only: never persisted here, cleared on Save/Discard (or any
  // successful canonical write of the same recipe). A ref mirrors the state so
  // the conversation tools (which await between steps) always read the latest
  // working copy rather than a stale render closure.
  const [shisoWorkingRecipe, setShisoWorkingRecipe] = useState<ShisoWorkingRecipeState | null>(null);
  const shisoWorkingRecipeRef = useRef<ShisoWorkingRecipeState | null>(null);
  /**
   * ACI-03: one coherent scale operation must undo servings and instruction
   * edits together with ingredient changes. The ingredient ledger alone cannot
   * represent those fields, so this snapshot restores the complete prior working
   * state. It is valid only while the scaled state remains the latest mutation.
   */
  const shisoScaleUndoRef = useRef<{
    readonly identity: string;
    readonly before: ShisoWorkingRecipeState | null;
    readonly historyLengthBefore: number;
    readonly afterHistoryLength: number;
    readonly afterChangesLength: number;
    readonly afterWorking: ObsidianRecipe;
  } | null>(null);
  // NUT-AUTH-02: the authority for the CURRENT nutrition Apply operation. It is
  // created only after a successful Apply and cleared on save/discard/switch.
  const nutritionWriteAuthorityRef = useRef<NutritionWriteAuthority | null>(null);
  const nutritionWriteOperationSeqRef = useRef(0);
  // NUT-AUTH-02-F1: monotonic identities. Draft generations change on every
  // working-copy mutation. Lifecycle epochs change on edits, discard, recipe or
  // Vault switch, revocation, a new Apply and save completion. Identities are
  // never reused or derived from recipe content.
  const shisoDraftGenerationRef = useRef(0);
  const shisoLifecycleEpochRef = useRef(0);
  // Monotonic per-edit identity. Unlike an ingredient index or previous value,
  // it cannot be reused after Undo, discard or replacement.
  const shisoEditSequenceRef = useRef(0);
  const updateShisoWorkingRecipe = useCallback((
    next: ShisoWorkingRecipeState | null,
    options?: { readonly bumpEpoch?: boolean; readonly invalidateOperation?: boolean; readonly preserveScaleUndo?: boolean },
  ) => {
    if (options?.preserveScaleUndo !== true) shisoScaleUndoRef.current = null;
    shisoWorkingRecipeRef.current = next;
    shisoDraftGenerationRef.current += 1;
    if (next === null) {
      nutritionCorrectionOperationRef.current = null;
      nutritionCorrectionAppliedRef.current = null;
      // A completed save or an explicit discard ends the independent working
      // review too. Leaving it registered made a freshly reopened saved recipe
      // report an unsaved working-nutrition state.
      shisoNutritionReviewRef.current = null;
    }
    if (next === null || (options?.invalidateOperation ?? true)) {
      nutritionWriteAuthorityRef.current = null;
    }
    if (options?.bumpEpoch ?? true) shisoLifecycleEpochRef.current += 1;
    setShisoWorkingRecipe(next);
  }, []);
  /**
   * NUT-AUTH-02-F2: a Vault transition starts synchronously invalidating every
   * reversible standing nutrition operation. The draft itself is preserved.
   * Returning to the original Vault does not restore the operation.
   */
  const invalidateStandingNutritionOperation = useCallback(() => {
    shisoLifecycleEpochRef.current += 1;
    nutritionWriteAuthorityRef.current = null;
  }, []);

  // Filters & Search
  const [searchQuery, setSearchQuery] = useState('');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [filters, setFilters] = useState<FilterState>(INITIAL_FILTERS);

  // Active Timers (persisted via SettingsAdapter; hydrated on mount)
  const [activeTimers, setActiveTimersState] = useState<ActiveTimer[]>([]);

  // Meal Plan & Shopping List (Canonical Source: Vault Notes `Meal Plan.md` & `Shopping List.md`)
  const [mealPlan, setMealPlanState] = useState<MealPlanDay[]>(() => normalizeMealPlanDays(STARTER_MEAL_PLAN));
  const [shoppingCategories, setShoppingCategoriesState] = useState<ShoppingCategoryGroup[]>(STARTER_SHOPPING_CATEGORIES);
  /** ACI-05 synchronous mirrors for the kitchen capability. */
  const mealPlanRef = useRef<MealPlanDay[]>(mealPlan);
  const shoppingCategoriesRef = useRef<ShoppingCategoryGroup[]>(shoppingCategories);
  const activeTimersRef = useRef<ActiveTimer[]>(activeTimers);
  const cookingRecipeRef = useRef<{ recipe: ObsidianRecipe; servings: number } | null>(cookingRecipe);
  /**
   * ACI-05. Every state write updates its synchronous mirror in the SAME call,
   * so a capability receipt awaited across a disk write can never miss an
   * ordinary UI edit that lands during that await.
   */
  const setMealPlan = useCallback((next: MealPlanDay[] | ((prev: MealPlanDay[]) => MealPlanDay[])) => {
    const value = typeof next === 'function' ? next(mealPlanRef.current) : next;
    mealPlanRef.current = value;
    setMealPlanState(value);
  }, []);
  const setShoppingCategories = useCallback((next: ShoppingCategoryGroup[] | ((prev: ShoppingCategoryGroup[]) => ShoppingCategoryGroup[])) => {
    const value = typeof next === 'function' ? next(shoppingCategoriesRef.current) : next;
    shoppingCategoriesRef.current = value;
    setShoppingCategoriesState(value);
  }, []);
  const setActiveTimers = useCallback((next: ActiveTimer[] | ((prev: ActiveTimer[]) => ActiveTimer[])) => {
    const value = typeof next === 'function' ? next(activeTimersRef.current) : next;
    activeTimersRef.current = value;
    setActiveTimersState(value);
  }, []);
  const setCookingRecipe = useCallback((next: { recipe: ObsidianRecipe; servings: number } | null) => {
    cookingRecipeRef.current = next;
    setCookingRecipeState(next);
  }, []);
  useEffect(() => { mealPlanRef.current = mealPlan; }, [mealPlan]);
  useEffect(() => { shoppingCategoriesRef.current = shoppingCategories; }, [shoppingCategories]);
  useEffect(() => { activeTimersRef.current = activeTimers; }, [activeTimers]);
  useEffect(() => { cookingRecipeRef.current = cookingRecipe; }, [cookingRecipe]);

  // Canonical vault integrity (R2). `vaultAuthority` is the ONE identity
  // source for scans, writes, imports, autosaves, and handle persistence.
  // `vaultHydrated` remains the autosave hydration gate, mirrored in a ref so a
  // transition can disable it synchronously before React re-renders.
  const [vaultHydrated, setVaultHydrated] = useState(true);
  const setVaultHydratedState = useCallback((hydrated: boolean) => {
    vaultHydratedRef.current = hydrated;
    setVaultHydrated(hydrated);
  }, []);
  // Tracks the CURRENT active canonical references so a snapshot commit reconciles
  // them against the latest committed state (avoids closing over stale values).
  const activeRefs = useRef({ selectedRecipe: null as ObsidianRecipe | null, cookingRecipe: null as { recipe: ObsidianRecipe; servings: number } | null, editingRecipe: null as ObsidianRecipe | null });
  // Live selected-recipe identity for async owners (Save/Edit) that must not
  // trust a stale render closure after navigation.
  const selectedRecipeRef = useRef<ObsidianRecipe | null>(selectedRecipe);
  useEffect(() => {
    activeRefs.current = { selectedRecipe, cookingRecipe, editingRecipe };
  }, [selectedRecipe, cookingRecipe, editingRecipe]);

  const resetSessionScopedUi = useCallback((showSignaturePrompt: boolean, preserveRoute = false, preserveEditor = false) => {
    const preservedEditingRecipe = preserveEditor ? activeRefs.current.editingRecipe : null;
    setStarterSaveState(null);
    setStarterSavePending(false);
    setVaultNotice(null);
    setSignatureImportState({ status: 'idle', completed: 0, total: 0, summary: null });
    setSignaturePromptOpen(showSignaturePrompt);
    setVaultView('all');
    if (!preserveRoute) setRouteRecipeId(null);
    if (!preserveEditor) {
      setIsEditorOpen(false);
      setEditingRecipe(null);
    }
    setSelectedRecipe(null);
    cookingRecipeRef.current = null;
    setCookingRecipe(null);
    setIsGrabberOpen(false);
    setGrabberInitialUrl('');
    setIsVaultIntelligenceOpen(false);
    setVaultIntelligenceRecipeId(null);
    activeRefs.current = {
      selectedRecipe: null,
      cookingRecipe: null,
      editingRecipe: preservedEditingRecipe,
    };
    if (preservedEditingRecipe) setEditingRecipe(preservedEditingRecipe);
    updateShisoWorkingRecipe(null);
    shisoSelectedRecipeForReviewRef.current = null;
    shisoNutritionReviewRef.current = null;
  }, [updateShisoWorkingRecipe]);

  // Applies a SUCCESSFUL canonical FSA snapshot. The caller must have installed
  // the matching session (inside `commitTransition`) before this runs.
  const commitVaultSnapshot = useCallback((result: LoadedVaultData, session: VaultSession, folderHandle: any) => {
    if (!vaultAuthority.isCurrent(session)) return false;
    shisoSelectedRecipeForReviewRef.current = null;
    shisoNutritionReviewRef.current = null;
    const next = deriveVaultSnapshotState(result, activeRefs.current);
    setPersonalRecipes(next.recipes);
    setHasPersonalVaultCollection(true);
    personalRecipesRef.current = next.recipes;
    recipesRef.current = next.recipes;
    committedRecipesRef.current = next.recipes;
    setNotes(next.notes);
    mealPlanRef.current = next.mealPlan;
    shoppingCategoriesRef.current = next.shoppingList;
    setMealPlan(next.mealPlan);
    setShoppingCategories(next.shoppingList);
    hydratedMealPlanRef.current = next.mealPlan;
    hydratedShoppingRef.current = next.shoppingList;
    setSelectedRecipe(next.selectedRecipe);
    cookingRecipeRef.current = next.cookingRecipe;
    setCookingRecipe(next.cookingRecipe);
    setEditingRecipe(next.editingRecipe);
    setVaultStatus({
      isConnected: true,
      accessType: 'filesystem_api',
      connectionState: 'connected',
      vaultPath: (folderHandle as any)?.isDesktopVault && typeof (folderHandle as any)?.root === 'string'
        ? (folderHandle as any).root
        : result.folderName
          ? `Vault / ${result.folderName}`
          : 'My Recipe Vault',
      folderHandle,
      rememberedVaultName: undefined,
    });
    setVaultHydratedState(true);
    vaultAuthority.markCollectionChanged(session);
    return true;
  }, [markImageMutation, vaultAuthority, setVaultHydratedState]);

  const applyUploadedCollection = useCallback((snapshot: ImportedCollectionSnapshot) => {
    setPersonalRecipes(snapshot.recipes);
    setHasPersonalVaultCollection(true);
    personalRecipesRef.current = snapshot.recipes;
    recipesRef.current = snapshot.recipes;
    committedRecipesRef.current = snapshot.recipes;
    setNotes(snapshot.notes);
    const normalizedMealPlan = normalizeMealPlanDays(snapshot.mealPlan);
    setMealPlan(normalizedMealPlan);
    setShoppingCategories(snapshot.shoppingList);
    hydratedMealPlanRef.current = normalizedMealPlan;
    hydratedShoppingRef.current = snapshot.shoppingList;
    setVaultStatus({
      isConnected: true,
      accessType: 'uploaded_folder',
      connectionState: 'connected',
      vaultPath: `Vault / ${snapshot.folderName}`,
    });
    setVaultHydratedState(true);
    resetSessionScopedUi(true);
  }, [resetSessionScopedUi, setVaultHydratedState]);

  /**
   * Commits an FSA snapshot through the barrier and persists its handle only
   * for the winning session. The handle save is epoch- and identity-guarded, so
   * an older save cannot resurrect a Vault that was replaced by a read-only
   * import.
   */
  const transitionToFilesystemVault = useCallback(async (
    transition: VaultTransition,
    handle: any,
    result: LoadedVaultData,
    assetScope: VaultAssetScope,
    options?: { showSignaturePrompt?: boolean; persistHandle?: boolean; preserveEditor?: boolean }
  ): Promise<{ accepted: boolean; session?: VaultSession; writesSettled: boolean }> => {
    // Defense in depth for every caller: no reversible standing operation may
    // survive the transition boundary even if a begin-site was missed.
    invalidateStandingNutritionOperation();
    const adapter = createBrowserVaultAdapter(handle);
    let adopted = false;
    let outcome;
    try {
      outcome = await vaultAuthority.commitTransition(transition, (session) => {
        if (!commitVaultSnapshot(result, session, handle)) {
          throw new Error('Vault snapshot was no longer current.');
        }
        resetSessionScopedUi(
          Boolean(options?.showSignaturePrompt),
          !options?.showSignaturePrompt,
          Boolean(options?.preserveEditor)
        );
        setVaultWritePermission('unknown');
        activateAssetScope(assetScope, session, adapter, handle);
        adopted = true;
      });
    } catch (error) {
      if (!adopted) assetScope.deactivate();
      throw error;
    }
    if (!outcome.accepted || !outcome.session) {
      if (!adopted) assetScope.deactivate();
      // A newer intent may have invalidated this transition without beginning
      // its own transition yet (e.g. a folder parse that later fails). Restore
      // the previous session's autosave gate when no transition owns it.
      if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
      return { accepted: false, writesSettled: outcome.writesSettled };
    }

    const session = outcome.session;
    void refreshVaultWritePermission(handle);

    if (isDesktopDirectoryHandle(handle)) {
      // Persist restart authority only while this accepted session still owns
      // the transition. A newer selection must never inherit or overwrite it.
      if (vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
        try {
          await setDesktopActiveVault(handle.root);
          writeLastVaultKind('filesystem');
        } catch (error) {
          if (vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
            setVaultNotice({
              tone: 'error',
              message:
                'The Vault is open, but the desktop app could not save it as the remembered Vault. The previously remembered Vault will be used next launch.',
            });
          }
          console.warn('Could not remember native desktop Vault path:', error);
        }
      }
    } else if (options?.persistHandle === false) {
      if (!writeLastVaultKind('filesystem') && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
        setVaultNotice({
          tone: 'info',
          message: 'Connected to this Vault, but the browser could not record the active session. A reload may return to the starter cookbook.',
        });
      }
    } else {
      const saved = await saveDirectoryHandleToIDB(handle, {
        shouldPersist: () => vaultAuthority.isCurrent(session) && activeVaultRef.current.handle === handle,
      });
      if (saved && !writeLastVaultKind('filesystem') && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
        setVaultNotice({
          tone: 'info',
          message: 'Connected to this Vault, but the browser could not record the active session. A reload may return to the starter cookbook.',
        });
      }
      if (!saved && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
        // Never leave the previous handle as the silent startup authority.
        const cleared = await clearDirectoryHandleFromIDB();
        if (vaultAuthority.isCurrent(session)) {
          writeLastVaultKind(cleared ? 'starter' : 'uploaded');
          setVaultNotice({
            tone: 'error',
            message: cleared
              ? 'Connected to this Vault for this session, but the browser could not remember it for the next launch. The previous Vault was forgotten.'
              : 'Connected to this Vault for this session, but the browser could not update its remembered Vault. A previous Vault may still ask to reconnect after a reload; it will not replace this session automatically.',
          });
        }
      }
    }
    if (!outcome.writesSettled && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
      setVaultNotice({
        tone: 'info',
        message: 'The previous Vault operation is still finishing. Its result will not be merged into this Vault.',
      });
    }
    return { accepted: true, session, writesSettled: outcome.writesSettled };
  }, [activateAssetScope, commitVaultSnapshot, refreshVaultWritePermission, resetSessionScopedUi, vaultAuthority]);

  /**
   * Desktop zero-setup preparation. The managed native Vault is created only
   * when a user actually saves (or explicitly authorizes a write), never during
   * application launch. Starter copies are seeded idempotently under a durable
   * initialization marker; an existing non-empty Vault is never seeded.
   */
  const ensureDesktopVaultForSave = useCallback(async (): Promise<void> => {
    if (!isDesktopRuntime()) return;
    const active = activeVaultRef.current;

    // A restarted, interrupted initialization can be connected but incomplete.
    if (active.session.kind === 'filesystem' && active.adapter && isDesktopDirectoryHandle(active.handle)) {
      try {
        const info = await getDesktopVaultInfo();
        if (info?.isManaged && info.exists && !info.initialized && info.path === active.handle.root) {
          const claim = await beginDesktopInitialization(info.path);
          if (claim.action === 'claimed' || claim.action === 'resume') {
            await seedStarterCopies(
              active.handle,
              starterRecipes.map((recipe) => buildSavedStarterCopy(recipe))
            );
            await completeDesktopInitialization(info.path);
            const refreshed = await loadVaultFromHandle(active.handle, active.assetScope);
            if (vaultAuthority.isCurrent(active.session)) {
              const draft = activeRefs.current.editingRecipe;
              commitVaultSnapshot(refreshed, active.session, active.handle);
              if (draft) {
                activeRefs.current.editingRecipe = draft;
                setEditingRecipe(draft);
              }
            }
          }
        }
      } catch (error) {
        console.warn('Desktop Vault starter resume failed:', error);
        throw error;
      }
      return;
    }

    if (desktopVaultPreparationRef.current) return desktopVaultPreparationRef.current;

    const preparation = (async () => {
      const info = await ensureDesktopManagedVault();
      if (!info?.path) throw new Error('The desktop app could not create a local Recipe Vault.');
      const handle = createDesktopDirectoryHandle(info.path);
      const claim = await beginDesktopInitialization(info.path);
      if (claim.action === 'claimed' || claim.action === 'resume') {
        await seedStarterCopies(handle, starterRecipes.map((recipe) => buildSavedStarterCopy(recipe)));
        await completeDesktopInitialization(info.path);
      }
      const transition = vaultAuthority.beginTransition('filesystem');
      if (!transition) throw new Error('A Vault change is already in progress. Please try again.');
      invalidateStandingNutritionOperation();
      const assetScope = createVaultAssetScope(null, { active: false });
      try {
        const result = await loadVaultFromHandle(handle, assetScope);
        if (!vaultAuthority.isTransitionCurrent(transition)) {
          assetScope.deactivate();
          throw new Error('A newer Vault action replaced this save. Nothing was written.');
        }
        const outcome = await transitionToFilesystemVault(transition, handle, result, assetScope, {
          showSignaturePrompt: false,
          persistHandle: false,
          preserveEditor: true,
        });
        if (!outcome.accepted) throw new Error('The desktop Recipe Vault could not be activated. Your draft was kept.');
      } catch (error) {
        assetScope.deactivate();
        if (vaultAuthority.isTransitionCurrent(transition)) vaultAuthority.cancelTransition(transition);
        if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
        throw error;
      }
    })();

    desktopVaultPreparationRef.current = preparation;
    try {
      await preparation;
    } finally {
      desktopVaultPreparationRef.current = null;
    }
  }, [
    commitVaultSnapshot,
    setVaultHydratedState,
    starterRecipes,
    transitionToFilesystemVault,
    vaultAuthority,
  ]);

  /**
   * The single read-only collection transition. Reads/writes for the previous
   * Vault are blocked immediately; already-started writes are allowed to settle
   * before the new collection is applied.
   */
  const transitionToUploadedCollection = useCallback(async (
    snapshot: ImportedCollectionSnapshot,
    intent?: VaultCollectionIntent,
    explicitAssetScope?: VaultAssetScope
  ): Promise<boolean> => {
    let assetScope = explicitAssetScope;
    if (intent) {
      if (!assetScope) {
        assetScope = pendingImportScopesRef.current.get(intent.id);
      }
      // The intent is consumed even when its scope was passed explicitly. A
      // stale map entry would otherwise be mistaken for a provisional scope
      // and deactivated by a later import (possibly after it became active).
      pendingImportScopesRef.current.delete(intent.id);
    }
    if (!assetScope) assetScope = createVaultAssetScope(null, { active: false });
    // The intent was registered before the first parse await. A newer import
    // invalidates it; an older parse therefore cannot replace the newer one.
    const transition = intent
      ? vaultAuthority.beginCollectionTransition(intent, 'uploaded')
      : vaultAuthority.beginTransition('uploaded');
    invalidateStandingNutritionOperation();
    if (!transition) {
      assetScope.deactivate();
      return false;
    }
    const hadActiveWrites = vaultAuthority.activeWriteCount() > 0;
    setVaultHydratedState(false);
    if (hadActiveWrites) {
      setVaultNotice({ tone: 'info', message: 'Finishing the current Vault operation before switching…' });
    }
    let adopted = false;
    let outcome;
    try {
      outcome = await vaultAuthority.commitTransition(transition, (session) => {
        applyUploadedCollection(snapshot);
        setVaultWritePermission('unknown');
        activateAssetScope(assetScope, session, null, null);
        adopted = true;
      });
    } catch (error) {
      if (!adopted) assetScope.deactivate();
      if (vaultAuthority.isTransitionCurrent(transition)) vaultAuthority.cancelTransition(transition);
      if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
      throw error;
    }
    if (!outcome.accepted || !outcome.session) {
      if (!adopted) assetScope.deactivate();
      if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
      return false;
    }

    const session = outcome.session;
    const markerWritten = writeLastVaultKind('uploaded');
    const handleCleared = await clearDirectoryHandleFromIDB();
    if (vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
      if (!markerWritten || !handleCleared) {
        setVaultNotice({
          tone: 'error',
          message: markerWritten && !handleCleared
            ? 'The imported collection is active, but the browser could not forget the previous Vault handle. Reloads are marked as an imported session and will not auto-reconnect that Vault.'
            : 'The imported collection is active, but the browser could not record that the previous Vault was replaced. Do not reload until you have re-imported these files.',
        });
      }
      if (!outcome.writesSettled) {
        setVaultNotice({
          tone: 'info',
          message: 'The previous Vault operation is still finishing. Its result will not be merged into this imported collection.',
        });
      }
    }
    return true;
  }, [activateAssetScope, applyUploadedCollection, setVaultHydratedState, vaultAuthority]);

  /**
   * Starts a folder-import intent and its destination asset scope BEFORE the
   * first parse await. The scope is provisional: registrations are captured but
   * invisible until the transition commits. A newer intent deactivates older
   * provisional scopes and revokes their owned URLs.
   */
  const beginCollectionImportWithScope = useCallback((): VaultCollectionImportStart => {
    const activeScope = activeVaultRef.current.assetScope;
    for (const [id, scope] of [...pendingImportScopesRef.current]) {
      // Only provisional scopes belong in this map. Never deactivate the
      // currently authoritative collection's scope, even if a stale entry
      // somehow survived.
      pendingImportScopesRef.current.delete(id);
      if (scope === activeScope) continue;
      scope.deactivate();
    }
    const intent = vaultAuthority.beginCollectionIntent();
    invalidateStandingNutritionOperation();
    const assetScope = createVaultAssetScope(null, { active: false });
    pendingImportScopesRef.current.set(intent.id, assetScope);
    return { intent, assetScope };
  }, [vaultAuthority]);

  // Re-authorise a REMEMBERED Vault and reconnect it. The browser only allows
  // `requestPermission()` from a user gesture, so this is invoked directly from
  // the "Reconnect Vault" button. It never clears a valid handle on failure.
  const handleReconnectVault = useCallback(async () => {
    const transition = vaultAuthority.beginTransition('filesystem');
    invalidateStandingNutritionOperation();
    const assetScope = createVaultAssetScope(null, { active: false });
    setVaultHydratedState(false);
    const outcome = await reconnectRememberedVault<LoadedVaultData>({
      getHandle: () => getDirectoryHandleFromIDB(),
      requestPermission: (handle: any) => handle.requestPermission({ mode: 'readwrite' }),
      load: (handle: any) => loadVaultFromHandle(handle, assetScope),
    });
    if (!vaultAuthority.isTransitionCurrent(transition)) {
      assetScope.deactivate();
      return; // superseded by a user transition
    }

    if (outcome.status === 'reconnected') {
      try {
        await transitionToFilesystemVault(transition, outcome.handle, outcome.data, assetScope, {
          showSignaturePrompt: true,
          persistHandle: true,
        });
      } catch (err) {
        assetScope.deactivate();
        if (vaultAuthority.isTransitionCurrent(transition)) vaultAuthority.cancelTransition(transition);
        if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
        console.warn('Reconnect snapshot was not applied:', err);
      }
      return;
    }

    assetScope.deactivate();
    vaultAuthority.cancelTransition(transition);
    setVaultHydratedState(true);
    if (outcome.status === 'no-handle' || outcome.status === 'unsupported') {
      // Preserve any valid active session; only the starter shell falls back.
      if (vaultAuthority.current().kind === 'starter') {
        setVaultStatus((s) => ({ ...s, isConnected: false, connectionState: 'starter' }));
      }
      return;
    }
    // 'denied' and 'error': the Vault stays remembered, but the browser will
    // not re-authorise it — say so plainly instead of showing sample data.
    if (vaultAuthority.current().kind === 'starter') {
      setVaultStatus((s) => ({ ...s, isConnected: false, connectionState: 'permission_denied' }));
    }
  }, [setVaultHydratedState, transitionToFilesystemVault, vaultAuthority]);

  // In-memory canonical state update AFTER a successful image save (the vault
  // write itself already happened inside the save flow — never re-written here).
  /**
   * Saved-image publication: read the exact canonical Markdown back from the
   * active Vault instead of mutating only an in-memory projection. This is
   * authoritative under concurrent writes and guarantees the visible recipe
   * matches the file that was committed.
   */
  const handleRecipeImageSaved = useCallback((recipeId: string, imagePath: string) => {
    const existing = recipesRef.current.find((recipe) => recipe.id === recipeId);
    if (!existing || isBuiltInRecipe(existing)) return;
    // The canonical writer has already committed. Invalidate inventory evidence
    // synchronously, even before the async canonical readback updates React state.
    markImageMutation();
    const active = activeVaultRef.current;
    const path = existing.filePath || existing.fileName || existing.id;
    if (!active.adapter || !path) {
      setPersonalRecipes((prev) => prev.map((recipe) => recipe.id === recipeId ? { ...recipe, image: imagePath } : recipe));
      setSelectedRecipe((prev) => prev && prev.id === recipeId ? { ...prev, image: imagePath } : prev);
      return;
    }
    void (async () => {
      try {
        const markdown = await active.adapter!.readText(path);
        if (!vaultAuthority.isCurrent(active.session)) return;
        const fileName = path.split('/').pop() || path;
        const parsed = parseObsidianRecipeMarkdown(markdown, fileName, path);
        if (parsed.image !== imagePath) {
          setVaultNotice({
            tone: 'error',
            message: 'The image save was reported, but the canonical recipe does not contain the expected image reference. The image was not published to the recipe view.',
          });
          return;
        }
        const refreshed = { ...parsed, id: existing.id };
        setPersonalRecipes((prev) => prev.map((recipe) => recipe.id === recipeId ? refreshed : recipe));
        setSelectedRecipe((prev) => prev && prev.id === recipeId ? refreshed : prev);
        if (shisoSelectedRecipeForReviewRef.current && sameCanonicalRecipeIdentity(shisoSelectedRecipeForReviewRef.current, existing)) {
          shisoSelectedRecipeForReviewRef.current = refreshed;
        }
      } catch {
        setVaultNotice({
          tone: 'info',
          message: 'The image was saved, but the app could not re-read the recipe. Refresh the Vault to view the committed image.',
        });
      }
    })();
  }, [vaultAuthority, markImageMutation]);

  // Update document title with version
  useEffect(() => {
    document.title = `The Kitchen Codex ${APP_VERSION} — My Recipe Vault`;
  }, []);

  // 1. Reconnect to IndexedDB directory handle on mount if permission granted
  //    (UD-2A.2). The handle is persisted across browser restarts, but the
  //    browser's PERMISSION is session-scoped: after a restart `queryPermission`
  //    reports 'prompt'. The previous implementation treated anything other
  //    than 'granted' as "no vault" and silently fell back to the starter
  //    Vault, so a remembered Vault looked like a fresh install. The restore
  //    decision is now explicit: reconnect when permitted, otherwise remember
  //    the Vault and offer a user-gesture reconnect (requestPermission).
  useEffect(() => {
    let isMounted = true;
    async function restoreVaultConnection() {
      try {
        if (isDesktopRuntime()) {
          const restoreSession = vaultAuthority.current();
          const desktopLastKind = readLastVaultKind();
          if (desktopLastKind === 'uploaded' || desktopLastKind === 'starter') return;
          const info = await getDesktopVaultInfo();
          if (!isMounted || !vaultAuthority.isCurrent(restoreSession) || restoreSession.kind !== 'starter') {
            return;
          }
          // A managed Vault with no completed marker and no recipe files is an
          // interrupted/never-started first save. Stay on the read-only starter
          // cookbook until the user's first write resumes initialization.
          const shouldReconnect = !!info?.exists && !!info.path && (
            !info.isManaged || info.initialized === true || info.hasMarkdown === true
          );
          if (!shouldReconnect) return;
          const handle = createDesktopDirectoryHandle(info.path);
          const transition = vaultAuthority.beginAutomaticTransition('filesystem');
          if (!transition) return;
          invalidateStandingNutritionOperation();
          const assetScope = createVaultAssetScope(null, { active: false });
          setVaultHydratedState(false);
          try {
            const result = await loadVaultFromHandle(handle, assetScope);
            if (!isMounted || !vaultAuthority.isTransitionCurrent(transition)) {
              assetScope.deactivate();
              return;
            }
            await transitionToFilesystemVault(transition, handle, result, assetScope, {
              showSignaturePrompt: false,
              persistHandle: false,
            });
          } catch (error) {
            assetScope.deactivate();
            if (vaultAuthority.isTransitionCurrent(transition)) vaultAuthority.cancelTransition(transition);
            if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
            console.warn('Desktop Vault restore failed:', error);
          }
          return;
        }

        // A read-only import is not durable across a reload, but it must not be
        // silently replaced by the previous writable handle either. The marker
        // is the persistent half of that authority.
        const lastKind = readLastVaultKind();
        if (lastKind === 'uploaded' || lastKind === 'starter') {
          await clearDirectoryHandleFromIDB();
          return;
        }

        const restoreSession = vaultAuthority.current();
        const handle = await getDirectoryHandleFromIDB();
        if (!isMounted || !vaultAuthority.isCurrent(restoreSession) || restoreSession.kind !== 'starter') {
          return;
        }
        const permission = handle && typeof handle.queryPermission === 'function'
          ? await handle.queryPermission({ mode: 'readwrite' })
          : null;
        if (!isMounted || !vaultAuthority.isCurrent(restoreSession)) return;
        const action = resolveVaultRestoreAction(!!handle, permission);
        if (action.kind === 'reconnect') {
          // Automatic reconnect may only begin when no user intent exists. If
          // the user picks B while this check/handle read was pending, this
          // returns null and A never becomes authoritative.
          const transition = vaultAuthority.beginAutomaticTransition('filesystem');
          if (!transition) return;
          invalidateStandingNutritionOperation();
          const assetScope = createVaultAssetScope(null, { active: false });
          setVaultHydratedState(false);
          try {
            const result = await loadVaultFromHandle(handle, assetScope);
            if (!isMounted || !vaultAuthority.isTransitionCurrent(transition)) {
              assetScope.deactivate();
              return;
            }
            await transitionToFilesystemVault(transition, handle, result, assetScope, {
              showSignaturePrompt: false,
              persistHandle: false,
            });
          } catch (err) {
            assetScope.deactivate();
            if (vaultAuthority.isTransitionCurrent(transition)) vaultAuthority.cancelTransition(transition);
            if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
            console.warn('Automatic Vault snapshot was not applied:', err);
          }
          return;
        }
        if (action.kind === 'none') return;
        // The Vault IS remembered, but the browser will not re-authorise it
        // without a user gesture. Remember it and surface an explicit
        // "Reconnect Vault" action — never silently present the starter Vault
        // as though it were the user's connected Vault.
        if (!vaultAuthority.isCurrent(restoreSession)) return;
        setVaultStatus((s) => ({
          ...s,
          isConnected: false,
          accessType: 'starter_vault',
          connectionState: connectionStateForRestoreAction(action),
          rememberedVaultName:
            handle && typeof handle.name === 'string' ? handle.name : undefined,
        }));
      } catch (err) {
        console.warn('Auto-reconnect vault check:', err);
      }
    }
    restoreVaultConnection().finally(() => {
      if (isMounted) setVaultRestoreSettled(true);
    });
    return () => {
      isMounted = false;
    };
  }, [setVaultHydratedState, transitionToFilesystemVault, vaultAuthority]);

  // Stable recipe-detail route restoration. On mount the fragment is the
  // authority: once the recipe collection contains the routed id, the same
  // detail view is restored. This waits for the vault/recipe loading state and
  // only falls back to the gallery AFTER loading has settled and the id is
  // genuinely absent.
  useEffect(() => {
    if (routeRecipeId === null) return;
    const match = recipes.find((recipe) => recipe.id === routeRecipeId);
    if (match) {
      setRouteRecipeId(null);
      if (activeRefs.current.selectedRecipe?.id === match.id) return;
      suppressHashSyncRef.current = true;
      setSelectedRecipe(match);
      return;
    }
    if (vaultRestoreSettled) {
      // Invalid/missing recipe route: fail safely back to the gallery.
      setRouteRecipeId(null);
      suppressHashSyncRef.current = true;
      setSelectedRecipe(null);
    }
  }, [recipes, routeRecipeId, vaultRestoreSettled]);

  // Keep the browser fragment in sync with the selected recipe. A popstate /
  // route-restoration driven change suppresses this sync so back/forward
  // navigation is not clobbered.
  useEffect(() => {
    const desired = selectedRecipe ? buildRecipeRoute(selectedRecipe.id) : buildGalleryRoute();
    if (suppressHashSyncRef.current) {
      suppressHashSyncRef.current = false;
      return;
    }
    if (typeof window === 'undefined' || window.location.hash === desired) return;
    window.history.pushState(null, '', desired);
  }, [selectedRecipe]);

  // Browser back/forward. A recipe fragment restores that recipe; the gallery
  // fragment returns to the gallery.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      const parsed = parseRecipeRoute(window.location.hash);
      if (parsed.kind === 'recipe') {
        setRouteRecipeId(parsed.id);
        return;
      }
      suppressHashSyncRef.current = true;
      setSelectedRecipe(null);
      setRouteRecipeId(null);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Normalize an empty fragment to the gallery route once on mount so the first
  // user navigation does not create a spurious history entry.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.location.hash === '') {
      window.history.replaceState(null, '', buildGalleryRoute());
    }
  }, []);

  // 2. Background Re-Sync on Window Focus: Live updates from Obsidian desktop.
  // The scan token is bound to BOTH the session identity and its collection
  // revision, so a scan that started before a write or transition cannot commit.
  useEffect(() => {
    const handleWindowFocus = async () => {
      const active = activeVaultRef.current;
      if (active.session.kind !== 'filesystem' || !active.handle) return;
      const scan = vaultAuthority.beginScan(active.session);
      if (!scan) return;
      try {
        const result = await loadVaultFromHandle(active.handle, active.assetScope);
        if (
          appUnmountedRef.current ||
          !vaultAuthority.isScanCurrent(scan) ||
          !vaultAuthority.isCurrent(active.session) ||
          activeVaultRef.current.handle !== active.handle
        ) {
          return;
        }
        commitVaultSnapshot(result, active.session, active.handle);
      } catch (err) {
        if (vaultAuthority.isScanCurrent(scan)) {
          console.warn('Background vault scan on focus failed:', err);
        }
      }
    };

    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [commitVaultSnapshot, vaultAuthority]);

  // Hydrate persisted UI preferences from the SettingsAdapter once after mount.
  // The adapter is async, so stored values are applied asynchronously. To avoid
  // a startup race (user changes a value BEFORE hydration completes), hydration
  // NEVER overwrites a value the user already changed away from its default;
  // and persist effects are gated on `settingsHydrated` so defaults are never
  // written over stored preferences before hydration. `settingsHydrated` is a
  // STATE so persist effects re-run (and flush any pending user change) when it
  // flips to true.
  const [settingsHydrated, setSettingsHydrated] = useState(false);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [savedTheme, savedTab, savedTimers, savedNutritionAuthority, savedNutritionHistory, savedKitchenAuthority, savedMeasurementPreference] = await Promise.all([
          settingsAdapter.get<ThemeId>('obsidian_vault_theme'),
          settingsAdapter.get<'grid' | 'dataview' | 'mealplan' | 'shopping' | 'themes' | 'providers'>('obsidian_active_tab'),
          settingsAdapter.get<ActiveTimer[]>('obsidian_active_cooking_timers'),
          settingsAdapter.get<unknown>(SHISO_NUTRITION_AUTHORITY_SETTING),
          settingsAdapter.get<unknown>(SHISO_NUTRITION_HISTORY_SETTING),
          settingsAdapter.get<unknown>(SHISO_KITCHEN_AUTHORITY_SETTING),
          settingsAdapter.get<unknown>(MEASUREMENT_PREFERENCE_SETTINGS_KEY),
        ]);
        if (cancelled) return;
        setTheme((cur) =>
          mergeHydratedSetting(
            cur,
            savedTheme,
            (t) => t === DEFAULT_THEME_ID,
            (t): t is ThemeId => isThemeId(t)
          )
        );
        setActiveTab((cur) =>
          mergeHydratedSetting(
            cur,
            savedTab,
            (t) => t === 'grid',
            (t) => t === 'grid' || t === 'dataview' || t === 'mealplan' || t === 'shopping' || t === 'themes' || t === 'providers'
          )
        );
        // Timers: default is an empty list. Only apply a persisted timer list if
        // the user has not already started a timer (which would make it non-empty).
        // Persisted timers are migrated (legacy -> endsAt) and reconciled against
        // the wall clock so elapsed time while the app was closed is accounted for.
        setActiveTimers((cur) => {
          const now = Date.now();
          const migrated = (Array.isArray(savedTimers) ? savedTimers : [])
            .map((t) => migrateLegacyTimer(t, now))
            .map((t) => reconcileTimer(t, now).timer);
          return mergeHydratedSetting(cur, migrated, (t) => Array.isArray(t) && t.length === 0, (t) => Array.isArray(t));
        });
        setNutritionAuthorityRecord(parseNutritionAuthorityRecord(savedNutritionAuthority));
        setNutritionChangeHistory(parseNutritionChangeHistory(savedNutritionHistory));
        setKitchenAuthorityRecord(parseKitchenAuthorityRecord(savedKitchenAuthority));
        setMeasurementPreference((cur) =>
          mergeHydratedSetting(
            cur,
            savedMeasurementPreference === 'us_customary'
              || savedMeasurementPreference === 'metric'
              || savedMeasurementPreference === 'none'
              ? savedMeasurementPreference
              : undefined,
            (value) => value === 'none',
            (value): value is MeasurementPreference =>
              value === 'us_customary' || value === 'metric' || value === 'none'
          )
        );
      } catch (err) {
        console.warn('Failed to hydrate persisted settings:', err);
      } finally {
        if (!cancelled) setSettingsHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [settingsAdapter]);

  // 2b. CENTRAL APPLICATION BOOTSTRAP — hydrate AI provider/model selection
  // preferences BEFORE any AI feature can execute. This is deliberately NOT a
  // UI-panel side effect (ProviderSettings may never be opened). The application
  // selection layer fails closed while hydration is pending and after a settings
  // read error, so there is NO server-default routing window.
  useEffect(() => {
    let cancelled = false;
    hydrateAiSelections(settingsAdapter).catch((err) => {
      if (!cancelled) {
        console.warn(
          'Failed to hydrate AI provider selections:',
          err instanceof Error ? err.message : 'unknown error'
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [settingsAdapter]);

  const handleMeasurementPreferenceChange = useCallback(async (next: MeasurementPreference) => {
    const normalized = normalizeMeasurementPreference(next);
    const previous = measurementPreferenceRef.current;
    measurementPreferenceRef.current = normalized;
    setMeasurementPreference(normalized);
    try {
      await saveMeasurementPreference(settingsAdapter, normalized);
    } catch (err) {
      measurementPreferenceRef.current = previous;
      setMeasurementPreference(previous);
      throw err;
    }
  }, [settingsAdapter]);

  // 3. UI Preferences to the SettingsAdapter (localStorage-backed)
  //
  // The document element is the SINGLE theme scope. The previous composition
  // also rendered `data-theme` on the application root, which meant a partial
  // theme application (for example an external screenshot harness setting only
  // `<html>`) left the root's semantic variables on the old palette while
  // legacy class remaps switched to the new one. That is exactly how a dark
  // page and a light-theme heading can end up in the same frame. Applying the
  // attribute in a layout effect removes that split and prevents a first-paint
  // flash.
  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.style.colorScheme = theme === 'parchment' ? 'light' : 'dark';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', themeBackgroundColor(theme));
    if (settingsHydrated) {
      settingsAdapter.set('obsidian_vault_theme', theme).catch((err) => warnPersist('theme', err));
    }
  }, [theme, settingsAdapter, settingsHydrated]);

  useEffect(() => {
    if (settingsHydrated) {
      settingsAdapter.set('obsidian_active_tab', activeTab).catch((err) => warnPersist('active tab', err));
    }
  }, [activeTab, settingsAdapter, settingsHydrated]);

  useEffect(() => {
    if (settingsHydrated) {
      settingsAdapter.set('obsidian_active_cooking_timers', activeTimers).catch((err) => warnPersist('active cooking timers', err));
    }
  }, [activeTimers, settingsAdapter, settingsHydrated]);

  // 4. Auto-save Meal Plan note to the vault through the adapter if connected.
  //    The write holds a session lease, so a transition either prevents it from
  //    starting or waits for it to settle. A stale completion never reports into
  //    a newer session.
  useEffect(() => {
    if (!vaultHydratedRef.current) return undefined;
    const active = activeVaultRef.current;
    if (active.session.kind !== 'filesystem' || !active.adapter) return undefined;
    const { session, adapter } = active;
    let cancelled = false;
    const run = async () => {
      if (!vaultHydratedRef.current || !vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) return;
      if (hydratedMealPlanRef.current !== null && JSON.stringify(hydratedMealPlanRef.current) === JSON.stringify(mealPlan)) return;
      const lease = vaultAuthority.beginWrite(session);
      if (!lease) return;
      try {
        await saveMealPlanWithVaultAdapter(adapter, mealPlan);
        if (vaultAuthority.isCurrent(session)) {
          hydratedMealPlanRef.current = mealPlan;
          vaultAuthority.markCollectionChanged(session);
        }
      } catch (e) {
        if (!cancelled && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
          reportVaultError('save', 'Meal Plan', e);
        }
      } finally {
        lease.release();
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [mealPlan, vaultAdapter, vaultHydrated, vaultAuthority]);

  // 5. Auto-save Shopping List note to the vault through the adapter if connected.
  useEffect(() => {
    if (!vaultHydratedRef.current) return undefined;
    const active = activeVaultRef.current;
    if (active.session.kind !== 'filesystem' || !active.adapter) return undefined;
    const { session, adapter } = active;
    let cancelled = false;
    const run = async () => {
      if (!vaultHydratedRef.current || !vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) return;
      if (hydratedShoppingRef.current !== null && JSON.stringify(hydratedShoppingRef.current) === JSON.stringify(shoppingCategories)) return;
      const lease = vaultAuthority.beginWrite(session);
      if (!lease) return;
      try {
        await saveShoppingListWithVaultAdapter(adapter, shoppingCategories);
        if (vaultAuthority.isCurrent(session)) {
          hydratedShoppingRef.current = shoppingCategories;
          vaultAuthority.markCollectionChanged(session);
        }
      } catch (e) {
        if (!cancelled && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
          reportVaultError('save', 'Shopping List', e);
        }
      } finally {
        lease.release();
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [shoppingCategories, vaultAdapter, vaultHydrated, vaultAuthority]);

  // Timers Background Interval Engine — refreshes display state once per second.
  // The authoritative clock is `endsAt`; reconciliation (not blind decrement)
  // accounts for browser throttling, suspended tabs, sleep, and time while closed.
  useEffect(() => {
    const timerInterval = setInterval(() => {
      setActiveTimers((prevTimers) => {
        if (prevTimers.length === 0) return prevTimers;
        const { timers: updated, completed } = reconcileTimers(prevTimers, Date.now());
        for (let i = 0; i < completed; i += 1) {
          playTimerChime();
        }
        return updated;
      });
    }, 1000);

    return () => clearInterval(timerInterval);
  }, []);

  // Connect local folder via File System Access API.
  // The transition starts BEFORE the scan so no new write can begin against the
  // previous Vault. A slow scan that loses to a newer transition never commits
  // and never persists its handle.
  const handleDirectVaultConnected = async (
    folderHandle: any
  ): Promise<{ recipeCount: number; noteCount: number; accepted: boolean; message?: string }> => {
    // An explicit folder selection is a new authority decision. Revoke the
    // previous Vault's standing nutrition grant before the new handle can win,
    // including the browser edge case where two folders share the same name.
    // Selection is the user's intent boundary. Invalidate before the settings
    // await so a staged standing write cannot slip through while it runs.
    invalidateStandingNutritionOperation();
    setNutritionAuthorityRecord(null);
    // The kitchen grant uses its ordered, generation-guarded writer so a grant
    // that was already in flight cannot land after this revoke.
    await revokeKitchenAuthority().catch(() => undefined);
    await settingsAdapter.remove(SHISO_NUTRITION_AUTHORITY_SETTING).catch(() => undefined);
    const transition = vaultAuthority.beginTransition('filesystem');
    const assetScope = createVaultAssetScope(null, { active: false });
    setVaultHydratedState(false);
    try {
      const result = await loadVaultFromHandle(folderHandle, assetScope);
      if (!vaultAuthority.isTransitionCurrent(transition)) {
        assetScope.deactivate();
        return {
          recipeCount: 0,
          noteCount: 0,
          accepted: false,
          message: 'A newer Vault selection replaced this connection. The active collection was not changed.',
        };
      }
      const outcome = await transitionToFilesystemVault(transition, folderHandle, result, assetScope, {
        showSignaturePrompt: true,
        persistHandle: true,
      });
      if (!outcome.accepted) {
        return {
          recipeCount: 0,
          noteCount: 0,
          accepted: false,
          message: 'A newer Vault selection replaced this connection. The active collection was not changed.',
        };
      }
      return { recipeCount: result.recipes.length, noteCount: result.notes.length, accepted: true };
    } catch (error) {
      assetScope.deactivate();
      if (vaultAuthority.isTransitionCurrent(transition)) vaultAuthority.cancelTransition(transition);
      if (!vaultAuthority.writesBlocked()) setVaultHydratedState(true);
      throw error;
    }
  };

  // Legacy dead-code connect entrypoint, kept consistent with the adapter flow.
  const handleConnectVault = async () => {
    try {
      const { folderHandle } = await pickVaultDirectory();
      if (folderHandle) await handleDirectVaultConnected(folderHandle);
    } catch (err: any) {
      if (err.name !== 'AbortError') {
        alert(err.message || 'Could not connect to Obsidian vault folder.');
      }
    }
  };

  // Upload folder fallback. A folder selection is a complete read-only
  // collection import and goes through the same session transition barrier.
  const handleUploadFolder = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    // Identity + provisional destination scope BEFORE the first await: a slower
    // older parse can never replace a newer accepted folder.
    const { intent, assetScope } = beginCollectionImportWithScope();
    try {
      if (files.length === 0) {
        await transitionToUploadedCollection({
          recipes: [],
          notes: [],
          mealPlan: [],
          shoppingList: [],
          folderName: 'Empty folder',
        }, intent, assetScope);
        return;
      }
      const parsed = await parseUploadedFileList(files, assetScope);
      const folderName = files[0]?.webkitRelativePath?.split('/')[0] || 'Selected folder';
      await transitionToUploadedCollection({
        recipes: parsed.recipes,
        notes: parsed.notes || [],
        mealPlan: parsed.mealPlan ?? [],
        shoppingList: parsed.shoppingList ?? [],
        folderName,
      }, intent, assetScope);
    } catch (err) {
      // Parsing failed before state replacement; the active collection remains.
      assetScope.deactivate();
      console.error('Failed to import files:', err);
    }
  };

  // Save / Update Recipe
  //
  // H-2: the canonical write is factored into `commitRecipeWrite` so the SHISO
  // save capability uses the very SAME authoritative path as the editor. Any
  // successful canonical write also RESOLVES the unsaved SHISO working copy for
  // that recipe (the written recipe now contains those changes).
  // Shared per-recipe write coordination. Every full-recipe snapshot write
  // (normal save, nutrition update, favorite toggle) for the same canonical
  // recipe is serialized through this chain, so a stale snapshot from one path
  // cannot overwrite a newer successful write from another path.
  const recipeWriteChainsRef = useRef<Map<string, Promise<void>>>(new Map());
  const enqueueRecipeWrite = useCallback((recipe: ObsidianRecipe, task: () => Promise<void>) => {
    return enqueueRecipeWriteHelper(recipeWriteChainsRef.current, recipe, task);
  }, []);

  const commitRecipeWrite = useCallback(
    async (
      savedRecipe: ObsidianRecipe,
      baseRecipe?: ObsidianRecipe,
      options?: {
        readonly useDesiredRawMarkdown?: boolean;
        readonly beforeWrite?: (input: {
          readonly latest: ObsidianRecipe | undefined;
          readonly base: ObsidianRecipe | undefined;
          readonly toWrite: ObsidianRecipe;
        }) => void;
        /** Last reversible authority check inside the adapter, before commit. */
        readonly beforeCommit?: (input: {
          readonly latest: ObsidianRecipe | undefined;
          readonly base: ObsidianRecipe | undefined;
          readonly toWrite: ObsidianRecipe;
        }) => void;
        /** The exact working draft this write represents, when it owns one. */
        readonly draft?: ShisoWorkingRecipeState;
        /** The caller has established that `draft` is the complete write. */
        readonly draftIsComplete?: boolean;
        /** Reject any destination that cannot provide a guarded commit. */
        readonly requireGuardedDestination?: boolean;
        /** ACI-01-F1: verify the persisted nutrition block before reporting success. */
        readonly verifyNutritionReadback?: boolean;
      },
    ) => {
      if (isBuiltInRecipe(savedRecipe) || isBuiltInRecipe(baseRecipe)) {
        throw new Error('Signature Collection originals are read-only. Save this recipe to My Vault first.');
      }
      const base = baseRecipe ?? committedRecipesRef.current.find((r) => sameCanonicalRecipeIdentity(r, savedRecipe)) ?? recipesRef.current.find((r) => sameCanonicalRecipeIdentity(r, savedRecipe));
      // Capture the destination BEFORE queueing. A task that reaches the front
      // of the per-recipe queue after a transition must never adopt the newer
      // Vault's adapter/session.
      const requested = activeVaultRef.current;
      const requestedSession = requested.session;
      const requestedAdapter = requested.adapter;
      // The draft this write was created from. A newer draft remains owned by
      // its own operation until this canonical publication completes.
      const savedDraft = options?.draft ?? shisoWorkingRecipeRef.current;
      let committed: ObsidianRecipe | null = null;
      let draftOutcome: DraftCompletionKind = 'none';
      const run = async () => {
        if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(requestedSession)) {
          throw vaultSessionSupersededError();
        }
        if (requestedSession.kind === 'filesystem' && !requestedAdapter) {
          throw vaultSessionSupersededError();
        }
        if (
          options?.requireGuardedDestination &&
          (!requestedAdapter || typeof requestedAdapter.writeTextGuarded !== 'function')
        ) {
          throw new GuardedVaultWriteUnavailableError();
        }
        const latest = committedRecipesRef.current.find((r) => sameCanonicalRecipeIdentity(r, savedRecipe));
        const rebased = rebaseRecipeOntoLatest(latest, base, savedRecipe);
        const toWrite = options?.useDesiredRawMarkdown === true
          ? { ...rebased, rawMarkdown: savedRecipe.rawMarkdown }
          : rebased;
        // NUT-AUTH-02: revalidate at the queued-write boundary. A decision made
        // before queueing is not authoritative if the saved base changed while
        // this task waited.
        options?.beforeWrite?.({ latest, base, toWrite });
        if (requestedAdapter) {
          const lease = vaultAuthority.beginWrite(requestedSession);
          if (!lease) throw vaultSessionSupersededError();
          try {
            const validation = await validateRecipeAssetReferences(
              {
                asset: createBrowserAssetAdapter(requested.handle),
                folderHandle: requested.handle,
                assetScope: requested.assetScope,
              },
              toWrite
            );
            if (!validation.ok) {
              throw new Error(validation.reason || 'The active Vault could not verify this recipe image reference.');
            }
            await saveRecipeWithVaultAdapter(requestedAdapter, toWrite, {
              beforeCommit: options?.beforeCommit
                ? () => options.beforeCommit!({ latest, base, toWrite })
                : undefined,
            });
            // ACI-01-F1: a standing nutrition save is reported as successful
            // only after the actual persisted Markdown is read back and its
            // canonical nutrition block matches the exact authorized block.
            if (options?.verifyNutritionReadback === true && toWrite.codexNutrition !== undefined) {
              const markdown = await requestedAdapter.readText(resolveRecipeVaultPath(toWrite));
              if (!verifyPersistedNutritionBlock(markdown, toWrite, toWrite.codexNutrition)) {
                throw new Error('nutrition_save_verification_failed');
              }
            }
            committed = toWrite;
          } finally {
            lease.release();
          }
          if (!vaultAuthority.isCurrent(requestedSession)) return;
          vaultAuthority.markCollectionChanged(requestedSession);
        } else {
          // Disconnected workflow: preserve the existing download-to-disk fallback.
          options?.beforeCommit?.({ latest, base, toWrite });
          await saveRecipeToVaultFile(toWrite, undefined);
          committed = toWrite;
        }
        // A pending transition keeps the OLD session authoritative until it
        // commits. Updating the old state here is safe: a later commit replaces
        // it, while a failed/cancelled transition preserves the verified write.
        if (!vaultAuthority.isCurrent(requestedSession)) return;
        committedRecipesRef.current = upsertCanonicalRecipe(committedRecipesRef.current, toWrite);
        setPersonalRecipes((prev) => upsertCanonicalRecipe(prev, toWrite));
        setSelectedRecipe((prev) => (prev && sameCanonicalRecipeIdentity(prev, toWrite) ? toWrite : prev));
        // NUT-AUTH-02-F2: the canonical writer is the ONE draft-completion
        // owner. It completes before any auxiliary await (for example the
        // nutrition-history settings write) can run.
        if (savedDraft !== null) {
          const completesDraft = options?.draftIsComplete ?? (
            sameCanonicalRecipeIdentity(savedDraft.base, toWrite) &&
            semanticRecipeDigest(savedDraft.working, { includeNutrition: true }) ===
              semanticRecipeDigest(toWrite, { includeNutrition: true })
          );
          if (completesDraft) {
            const completion = reconcileWorkingCopyAfterCommit(toWrite, savedDraft, shisoWorkingRecipeRef.current);
            if (completion.kind === 'cleared') {
              updateShisoWorkingRecipe(null);
            } else if (completion.kind === 'retained' || completion.kind === 'conflict') {
              updateShisoWorkingRecipe(completion.state);
            }
            draftOutcome = completion.kind;
          }
        }
      };
      await enqueueRecipeWrite(savedRecipe, run);
      return { committed, draft: draftOutcome } satisfies RecipeCommitOutcome;
    },
    [updateShisoWorkingRecipe, enqueueRecipeWrite, vaultAuthority],
  );

  const handleSaveRecipe = async (savedRecipe: ObsidianRecipe) => {
    if (isBuiltInRecipe(savedRecipe)) {
      throw new Error('Signature Collection originals are read-only. Use Save to My Vault, then edit the saved copy.');
    }
    await ensureDesktopVaultForSave();
    // Write FIRST: Obsidian Markdown is the canonical source of truth. React state is
    // only updated AFTER the canonical write succeeds, so a failed write leaves the
    // prior canonical state (and the open editor) intact (defect C).
    try {
      const saveBase = editingRecipe && sameCanonicalRecipeIdentity(editingRecipe, savedRecipe) ? editingRecipe : undefined;
      const imageBefore = String((saveBase ?? recipesRef.current.find((recipe) => recipe.id === savedRecipe.id))?.image ?? '');
      const ratingChanged = saveBase ? saveBase.rating !== savedRecipe.rating : false;
      const toSave: ObsidianRecipe = {
        ...savedRecipe,
        ratingExplicit: ratingChanged ? true : (saveBase?.ratingExplicit ?? savedRecipe.ratingExplicit ?? (savedRecipe.frontmatter?.rating !== undefined)),
        ratingSource: ratingChanged ? (savedRecipe.rating > 0 ? 'personal' : undefined) : (saveBase?.ratingSource ?? savedRecipe.ratingSource),
      };
      await commitRecipeWrite(toSave, saveBase);
      if (String(toSave.image ?? '') !== imageBefore) markImageMutation();
    } catch (err) {
      if (isVaultSessionSuperseded(err)) {
        // The caller (editor/grabber) must know the recipe was NOT saved so it
        // can keep its draft and roll back any transaction-owned asset.
        throw err;
      }
      // Surface the failure; do NOT claim persistence succeeded (editor stays open).
      reportVaultError('save', savedRecipe.title || 'recipe', err);
      throw err;
    }
    setIsEditorOpen(false);
    setEditingRecipe(null);
  };

  /**
   * Explicit, single-recipe copy of a built-in Signature recipe into the
   * connected personal Vault. No background/bulk copy and no overwrite.
   */
  const handleSaveStarterToVault = async (builtIn: ObsidianRecipe) => {
    if (!isBuiltInRecipe(builtIn) || starterSavePending) return;
    if (vaultAuthority.writesBlocked()) {
      setVaultNotice({ tone: 'info', message: 'A Vault change is in progress. Wait for it to finish before saving this recipe.' });
      return;
    }
    try {
      await ensureDesktopVaultForSave();
    } catch (error: any) {
      setVaultNotice({ tone: 'error', message: error?.message || 'The desktop Recipe Vault could not be prepared. No files were changed.' });
      return;
    }
    const active = activeVaultRef.current;
    const session = active.session;
    if (session.kind !== 'filesystem' || !active.adapter) {
      const result: StarterSaveResult = {
        status: 'unavailable',
        message: 'Connect a writable Vault before saving this recipe. No files were changed.',
      };
      if (vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
        setStarterSaveState(result);
        setVaultNotice({ tone: 'info', message: result.message });
      }
      return;
    }

    const permission = await queryVaultWritePermission(active.handle);
    if (!vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) return;
    setVaultWritePermission(permission);
    if (permission !== 'granted') {
      const result: StarterSaveResult = {
        status: 'permission_required',
        message: 'Write access to this Vault is not granted. Reconnect the Vault and allow read/write access before saving. No files were changed.',
      };
      setStarterSaveState(result);
      setVaultNotice({ tone: 'info', message: result.message });
      return;
    }

    setStarterSavePending(true);
    setStarterSaveState(null);
    setVaultNotice(null);
    try {
      const starterAsset = createBrowserAssetAdapter(active.handle);
      const result = await saveStarterRecipeToVault({
        vault: active.adapter,
        builtIn,
        personalRecipes: personalRecipesRef.current,
        validateRecipe: async (recipe) =>
          validateRecipeAssetReferences(
            { asset: starterAsset, folderHandle: active.handle, assetScope: active.assetScope },
            recipe
          ),
        isCurrent: () => !appUnmountedRef.current && vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked(),
        runWrite: async (operation) => {
          if (appUnmountedRef.current || !vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) {
            return { executed: false };
          }
          const currentPermission = await queryVaultWritePermission(active.handle);
          if (currentPermission !== 'granted') return { executed: false };
          if (!vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) {
            return { executed: false };
          }
          const lease = vaultAuthority.beginWrite(session);
          if (!lease) return { executed: false };
          try {
            const value = await operation();
            if (vaultAuthority.isCurrent(session)) vaultAuthority.markCollectionChanged(session);
            return { executed: true, value };
          } finally {
            lease.release();
          }
        },
      });
      if (appUnmountedRef.current || !vaultAuthority.isCurrent(session)) return;

      setStarterSaveState(result);
      if ((result.status === 'saved' || result.status === 'already_saved') && result.recipe) {
        const verified = result.recipe;
        const next = upsertCanonicalRecipe(personalRecipesRef.current, verified);
        personalRecipesRef.current = next;
        committedRecipesRef.current = upsertCanonicalRecipe(committedRecipesRef.current, verified);
        setPersonalRecipes(next);
        setHasPersonalVaultCollection(true);
        vaultAuthority.markCollectionChanged(session);
        // Open the ACTUAL personal copy so nutrition/edit/favorite/delete are
        // immediately available instead of leaving the user on the read-only
        // starter template.
        setSelectedRecipe(verified);
        setVaultView('all');
        setVaultNotice({
          tone: 'success',
          message: result.message,
        });
      } else {
        setVaultNotice({
          tone: result.status === 'unavailable' || result.status === 'permission_required' || result.status === 'cancelled' ? 'info' : 'error',
          message: result.message,
        });
      }
    } catch (error) {
      if (appUnmountedRef.current || !vaultAuthority.isCurrent(session)) return;
      const message = isVaultSessionSuperseded(error)
        ? 'The Vault changed before this save completed. The recipe was not added to the new Vault.'
        : 'The recipe could not be saved to My Vault. The built-in template is unchanged.';
      setStarterSaveState({ status: isVaultSessionSuperseded(error) ? 'cancelled' : 'error', message });
      setVaultNotice({ tone: 'info', message });
    } finally {
      if (vaultAuthority.isCurrent(session)) setStarterSavePending(false);
    }
  };

  const handleImportSignatureNine = async () => {
    if (signatureImportState.status === 'running') return;
    if (vaultAuthority.writesBlocked()) {
      setVaultNotice({ tone: 'info', message: 'A Vault change is in progress. Wait for it to finish before importing recipes.' });
      return;
    }
    if (isDesktopRuntime() && activeVaultRef.current.session.kind !== 'filesystem') {
      try {
        await ensureDesktopVaultForSave();
      } catch (error: any) {
        setVaultNotice({ tone: 'error', message: error?.message || 'The desktop Recipe Vault could not be prepared.' });
        return;
      }
    }
    const active = activeVaultRef.current;
    const session = active.session;
    if (session.kind !== 'filesystem' || !active.adapter) {
      if (vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
        setVaultNotice({
          tone: 'info',
          message: 'A writable Vault connection is required before importing recipes. No files were changed.',
        });
      }
      return;
    }

    // Recheck the live permission at click time. Rendering state can be stale
    // if the browser revoked access after the panel was displayed.
    const permission = await queryVaultWritePermission(active.handle);
    if (!vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked() || activeVaultRef.current.handle !== active.handle) {
      return;
    }
    setVaultWritePermission(permission);
    if (permission !== 'granted') {
      const message = permission === 'denied'
        ? 'Write access to this Vault is denied. Reconnect the Vault and allow read/write access before importing recipes. No files were changed.'
        : permission === 'prompt'
          ? 'The browser has not granted read/write access to this Vault. Reconnect the Vault and allow access before importing recipes. No files were changed.'
          : permission === 'unsupported'
            ? 'Writable access could not be verified for this Vault. Choose a writable Vault folder before importing recipes. No files were changed.'
            : 'Writable access to this Vault is not available. Reconnect a writable Vault folder before importing recipes. No files were changed.';
      setVaultNotice({ tone: permission === 'denied' ? 'error' : 'info', message });
      return;
    }

    const total = starterRecipes.length;
    let cancelReason: string | undefined;
    setSignatureImportState({ status: 'running', completed: 0, total, summary: null });
    setVaultNotice(null);
    try {
      const starterAsset = createBrowserAssetAdapter(active.handle);
      const summary = await importSignatureStarterCollection({
        vault: active.adapter,
        builtIns: starterRecipes,
        personalRecipes: personalRecipesRef.current,
        validateRecipe: async (recipe) =>
          validateRecipeAssetReferences(
            { asset: starterAsset, folderHandle: active.handle, assetScope: active.assetScope },
            recipe
          ),
        isCurrent: () => !appUnmountedRef.current && vaultAuthority.isCurrent(session),
        getCancelReason: () => cancelReason,
        onProgress: (completed, progressTotal) => {
          if (appUnmountedRef.current || !vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) return;
          setSignatureImportState((current) => ({ ...current, status: 'running', completed, total: progressTotal }));
        },
        runWrite: async (operation) => {
          if (appUnmountedRef.current || !vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) {
            cancelReason = 'The active Vault changed before this recipe could be written.';
            return { executed: false };
          }
          const currentPermission = await queryVaultWritePermission(active.handle);
          if (currentPermission !== 'granted') {
            cancelReason = 'Write permission is no longer granted. Remaining recipes were not written.';
            return { executed: false };
          }
          if (!vaultAuthority.isCurrent(session) || vaultAuthority.writesBlocked()) {
            cancelReason = 'The active Vault changed before this recipe could be written.';
            return { executed: false };
          }
          const lease = vaultAuthority.beginWrite(session);
          if (!lease) {
            cancelReason = 'The active Vault changed before this recipe could be written.';
            return { executed: false };
          }
          try {
            const value = await operation();
            if (vaultAuthority.isCurrent(session)) vaultAuthority.markCollectionChanged(session);
            return { executed: true, value };
          } finally {
            lease.release();
          }
        },
      });

      // A completion from a COMMITTED superseded session must never mutate the
      // new Vault. A merely pending transition still leaves the old session
      // authoritative; its verified partial result is safe because a later
      // commit replaces this state, while a failed/cancelled transition keeps it.
      if (appUnmountedRef.current || !vaultAuthority.isCurrent(session)) {
        console.warn('Discarded a Signature import completion from a previous Vault session.');
        return;
      }

      if (summary.recipes.length > 0) {
        let next = personalRecipesRef.current;
        for (const recipe of summary.recipes) {
          next = upsertCanonicalRecipe(next, recipe);
        }
        personalRecipesRef.current = next;
        committedRecipesRef.current = next;
        setPersonalRecipes(next);
        vaultAuthority.markCollectionChanged(session);
      }
      setHasPersonalVaultCollection(true);
      setSignatureImportState({ status: 'done', completed: total, total, summary });
      const hasProblems = summary.permissionRequired > 0 || summary.failed > 0 || summary.verificationFailed > 0 || summary.pathConflicts > 0;
      const stopped = summary.cancelled > 0;
      setVaultNotice({
        tone: stopped ? (summary.added > 0 ? 'info' : 'error') : summary.added > 0 && !hasProblems ? 'success' : hasProblems ? 'error' : 'info',
        message: summary.cancelReason ? `${summary.message} ${summary.cancelReason}` : summary.message,
      });
    } catch (error) {
      if (appUnmountedRef.current || !vaultAuthority.isCurrent(session)) return;
      const message = isVaultSessionSuperseded(error)
        ? 'The Vault changed before this import completed. Any files already written remain in the previous Vault and were not merged into the new one.'
        : 'The Signature Nine import stopped unexpectedly. Any files already written remain; the active collection was not updated.';
      setSignatureImportState({ status: 'done', completed: 0, total, summary: null });
      setVaultNotice({ tone: 'error', message });
    }
  };

  const dismissSignatureImport = () => {
    setSignaturePromptOpen(false);
    setSignatureImportState({ status: 'idle', completed: 0, total: 0, summary: null });
  };

  /**
   * H-2 — applies structured ingredient edits to the UNSAVED working copy
   * through the ONE core editing engine. The core function re-derives every
   * line reference against the CURRENT recipe, so a stale reference fails
   * closed. Nothing is written here; the working copy is memory-only until the
   * user explicitly saves.
   */
  const applyShisoEdits = useCallback(
    async (edits: readonly ShisoIngredientEditArgs[]): Promise<ShisoRecipeEditOutcome> => {
      const currentWorking = shisoWorkingRecipeRef.current;
      if (currentWorking?.historyConflict) {
        return {
          ok: false,
          applied: [],
          refused: [],
          summary: currentWorking.historyConflict,
          working_unsaved: true,
          note: 'Nothing was changed. Discard the conflicted draft and reapply your edits before saving.',
        };
      }
      const base =
        currentWorking !== null &&
        selectedRecipe !== null &&
        sameCanonicalRecipeIdentity(currentWorking.base, selectedRecipe)
          ? currentWorking.working
          : selectedRecipe;
      if (base === null) {
        return {
          ok: false,
          applied: [],
          refused: [],
          summary: 'No recipe is open to edit.',
          working_unsaved: false,
          note: '',
        };
      }
      const boundRecipe = shisoSelectedRecipeForReviewRef.current;
      if (boundRecipe !== null && !sameCanonicalRecipeIdentity(base, boundRecipe)) {
        return {
          ok: false,
          applied: [],
          refused: [],
          summary: 'That edit was addressed to a different recipe. Nothing was changed.',
          working_unsaved: currentWorking !== null,
          note: 'The active recipe changed before the edit completed; reapply it against the current recipe.',
        };
      }
      const result = applyShisoIngredientEdits(base, edits);
      if (result.ok === true && result.applied.length === 0) {
        return {
          ok: false,
          applied: [],
          refused: result.refused,
          summary: result.summary,
          working_unsaved: currentWorking !== null,
          note: 'No ingredient change was applied, so the working copy was left untouched.',
        };
      }
      if (result.ok !== true) {
        const failure = result as { message?: string };
        return {
          ok: false,
          applied: [],
          refused: [],
          summary: failure.message ?? 'No ingredient change could be applied.',
          working_unsaved: false,
          note: '',
        };
      }
      const sameWorking =
        currentWorking !== null && sameCanonicalRecipeIdentity(currentWorking.base, base)
          ? currentWorking
          : null;
      // A successful unrelated edit invalidates an APPLIED correction result,
      // but it does NOT erase the pending review-required transaction. Failed or
      // refused edits preserve both.
      if (nutritionCorrectionOperationRef.current !== null) {
        nutritionCorrectionAppliedRef.current = null;
      }
      const pendingScale = shisoScaleUndoRef.current;
      const currentForEdit = sameWorking !== null
        && pendingScale !== null
        && pendingScale.identity === recipeIdentityOf(sameWorking.base)
        && sameWorking.working === pendingScale.afterWorking
        && sameWorking.history.length === pendingScale.afterHistoryLength
        && sameWorking.changes.length === pendingScale.afterChangesLength
        ? { ...sameWorking, history: sameWorking.history.slice(0, pendingScale.historyLengthBefore) }
        : sameWorking;
      const next = extendWorkingRecipe<ObsidianRecipe, ParsedIngredient>({
        current: currentForEdit,
        base,
        working: result.recipe as unknown as ObsidianRecipe,
        ledger: result.ledger.map((entry) => ({
          index: entry.index,
          previous: entry.previous as ParsedIngredient,
          editId: `shiso-edit-${shisoEditSequenceRef.current += 1}`,
        })),
        changeLines: result.applied.map((entry) => `${entry.before} → ${entry.after}`.slice(0, 300)),
        maxChanges: 24,
      });
      updateShisoWorkingRecipe(next);
      return {
        ok: true,
        applied: result.applied,
        refused: result.refused,
        summary: result.summary,
        working_unsaved: true,
        note:
          'Saved: no. These changes exist only in the UNSAVED working copy. Say so plainly, and tell the user ' +
          'they can review the changes and save when they are ready.',
      };
    },
    [selectedRecipe, updateShisoWorkingRecipe],
  );

  /**
   * ACI-03 — deterministic saved-recipe scaling through the SAME working-copy
   * owner as ingredient edits. The core scales unambiguous numeric quantities,
   * applies explicit absolute overrides for non-linear lines, and rewrites only
   * the instruction steps the caller explicitly supplied. The result is an
   * UNSAVED working copy; Save remains separate and explicit.
   */
  const scaleShisoWorkingRecipe = useCallback(
    async (input: {
      readonly targetServings: number;
      readonly adjustments: readonly ShisoRecipeScaleAdjustmentArgs[];
      readonly instructionEdits: readonly ShisoRecipeInstructionEditArgs[];
    }): Promise<ShisoRecipeScaleOutcome> => {
      const currentWorking = shisoWorkingRecipeRef.current;
      if (currentWorking?.historyConflict) {
        return {
          ok: false,
          summary: currentWorking.historyConflict,
          applied: [],
          skipped: [],
          instruction_changes: [],
          serving_change: null,
          working_unsaved: true,
          note: 'Nothing was changed. Discard the conflicted draft and reapply your changes before saving.',
        };
      }
      const base =
        currentWorking !== null &&
        selectedRecipe !== null &&
        sameCanonicalRecipeIdentity(currentWorking.base, selectedRecipe)
          ? currentWorking.working
          : selectedRecipe;
      if (base === null) {
        return {
          ok: false,
          summary: 'No recipe is open to scale.',
          applied: [],
          skipped: [],
          instruction_changes: [],
          serving_change: null,
          working_unsaved: false,
          note: '',
        };
      }
      const boundRecipe = shisoSelectedRecipeForReviewRef.current;
      if (boundRecipe !== null && !sameCanonicalRecipeIdentity(base, boundRecipe)) {
        return {
          ok: false,
          summary: 'That scaling request was addressed to a different recipe. Nothing was changed.',
          applied: [],
          skipped: [],
          instruction_changes: [],
          serving_change: null,
          working_unsaved: currentWorking !== null,
          note: 'The active recipe changed before the scaling completed; retry it against the current recipe.',
        };
      }
      const result = scaleShisoRecipe(base, {
        target_servings: input.targetServings,
        adjustments: input.adjustments,
        instruction_edits: input.instructionEdits,
      });
      if (!result.ok || result.recipe === undefined) {
        return {
          ...result,
          working_unsaved: currentWorking !== null,
        };
      }
      const sameWorking =
        currentWorking !== null && sameCanonicalRecipeIdentity(currentWorking.base, base)
          ? currentWorking
          : null;
      if (nutritionCorrectionOperationRef.current !== null) {
        nutritionCorrectionAppliedRef.current = null;
      }
      const nextIngredients = Array.isArray(result.recipe['ingredients'])
        ? (result.recipe['ingredients'] as ParsedIngredient[])
        : [];
      const previousIngredients = Array.isArray((base as ObsidianRecipe).ingredients)
        ? (base as ObsidianRecipe).ingredients
        : [];
      const ledger: Array<{ index: number; previous: ParsedIngredient; editId: string }> = [];
      const changeLines: string[] = [];
      for (let index = 0; index < nextIngredients.length; index += 1) {
        const previous = previousIngredients[index];
        const next = nextIngredients[index];
        if (previous === undefined || next === undefined) continue;
        if (JSON.stringify(previous) === JSON.stringify(next)) continue;
        ledger.push({
          index,
          previous,
          editId: `shiso-scale-${shisoEditSequenceRef.current += 1}`,
        });
        changeLines.push(`${previous.original} → ${next.original}`.slice(0, 300));
      }
      if (result.serving_change !== null) {
        changeLines.push(`servings: ${result.serving_change.from} → ${result.serving_change.to}`);
      }
      for (const change of result.instruction_changes) {
        changeLines.push(`step ${change.step_index + 1}: ${change.before} → ${change.after}`.slice(0, 300));
      }
      const next = extendWorkingRecipe<ObsidianRecipe, ParsedIngredient>({
        current: sameWorking,
        base,
        working: result.recipe as unknown as ObsidianRecipe,
        ledger,
        changeLines,
        maxChanges: 24,
      });
      const beforeScale = sameWorking;
      updateShisoWorkingRecipe(next, { preserveScaleUndo: true });
      shisoScaleUndoRef.current = {
        identity: recipeIdentityOf(base),
        before: beforeScale ?? null,
        historyLengthBefore: beforeScale?.history.length ?? 0,
        afterHistoryLength: next.history.length,
        afterChangesLength: next.changes.length,
        afterWorking: next.working,
      };
      return {
        ...result,
        working_unsaved: true,
        note:
          'The scaled recipe exists only in the UNSAVED working copy. Say so plainly, and tell the user ' +
          'they can review it and save when they are ready.',
      };
    },
    [selectedRecipe, updateShisoWorkingRecipe],
  );

  /**
   * NUT-INTEL-01-F1 — trusted, scoped SHISO nutrition ingredient correction.
   *
   * This is NOT the general recipe editor. It:
   *   - requires the exact current authored line and an exact replacement;
   *   - refuses to ride on unrelated working-copy changes;
   *   - creates the immutable pre-Apply operation BEFORE touching state;
   *   - changes only the WORKING copy and recalculates the existing Phase 4
   *     review against the authenticated session;
   *   - never applies or saves. The normal Apply and explicit Save remain the
   *     only persistence boundaries, now carrying the operation's exact refs.
   */
  const applyIndependentNutritionIngredientCorrection = useCallback(async (input: {
    readonly line_ref: string;
    readonly corrected_text: string;
    readonly authorization_id?: string;
  }): Promise<import('./core/shiso/protocol').ShisoNutritionIngredientCorrectionOutcome> => {
    const fail = (code: string, summary: string) => ({
      ok: false as const,
      line_ref: input.line_ref,
      summary,
      recalculation: 'absent' as const,
      working_unsaved: shisoWorkingRecipeRef.current !== null,
      code,
    });
    const grantId = typeof input.authorization_id === 'string' ? input.authorization_id : '';
    const grant = grantId.length > 0 ? nutritionCorrectionGrantsRef.current.get(grantId) : undefined;
    if (grantId.length > 0) nutritionCorrectionGrantsRef.current.delete(grantId);
    if (grant === undefined) {
      return fail('correction_not_authorized', 'No affirmative user authorization exists for this authored ingredient correction. No ingredient was changed.');
    }
    const grantRecipe = resolveShisoBoundRecipe(shisoSourceRef.current, shisoSelectedRecipeForReviewRef.current, selectedRecipeRef.current);
    if (grantRecipe === null
      || recipeIdentityOf(grantRecipe) !== grant.recipe_identity
      || nutritionAuthorityScope !== grant.vault_scope
      || shisoDraftGenerationRef.current !== grant.draft_generation
      || grant.intent.line_ref !== input.line_ref
      || grant.intent.after_text.trim() !== input.corrected_text.trim()
      || shisoWorkingRecipeRef.current !== null) {
      return fail('correction_not_authorized', 'That correction authorization is stale or belongs to a different recipe, Vault or working revision. Nothing was changed.');
    }
    if (nutritionAiClientStateRef.current?.productAccessIsAiAdvanced !== true) {
      return fail('unavailable', 'Advanced Nutrition editing is not enabled for this deployment.');
    }
    const currentWorking = shisoWorkingRecipeRef.current;
    if (currentWorking !== null) {
      return fail(
        'mixed_working_copy',
        'This recipe already has unsaved working-copy changes. Save or discard them before using a nutrition ingredient correction, so no unrelated edit is authorized.',
      );
    }
    const boundRecipe = resolveShisoBoundRecipe(
      shisoSourceRef.current,
      shisoSelectedRecipeForReviewRef.current,
      selectedRecipeRef.current,
    );
    if (boundRecipe === null) return fail('no_active_recipe', 'No recipe is bound to this nutrition correction.');
    // Resolve the correction against the CURRENT authoritative saved revision,
    // not a conversation snapshot captured before a just-completed save. The
    // committed collection is the canonical post-write state; the digest checks
    // themselves remain unchanged.
    const base = committedRecipesRef.current.find((recipe) =>
      sameCanonicalRecipeIdentity(recipe, boundRecipe)
    ) ?? boundRecipe;
    if (isBuiltInRecipe(base)) {
      return fail('no_active_recipe', 'Signature Collection originals are read-only. Save a personal copy before correcting nutrition.');
    }
    const session = advancedNutritionBundle.session;
    if (session === null) {
      return fail('no_nutrition_review', 'The authenticated USDA catalogue is not loaded, so nutrition cannot be recalculated.');
    }
    const adapted = adaptRecipe(base);
    if (!adapted.ok) return fail('stale_recipe', 'The current recipe could not be adapted for a nutrition correction.');
    const index = adapted.recipe.adapted.findIndex((entry) => entry.line_ref === input.line_ref);
    if (index < 0) return fail('stale_recipe', 'That ingredient line is no longer part of the current recipe.');
    const beforeText = adapted.recipe.adapted[index].ingredient.original.trim();
    const afterText = input.corrected_text.trim();
    if (afterText.length === 0 || afterText.length > 1000 || /[\r\n]/.test(afterText)) {
      return fail('invalid_arguments', 'The corrected ingredient must be one bounded, non-empty authored line.');
    }
    if (beforeText === afterText) {
      return fail('invalid_arguments', 'The corrected ingredient is identical to the current authored line.');
    }
    if (sameAuthoredMeasurementMeaning(beforeText, afterText)) {
      return fail(
        'invalid_arguments',
        'The authored quantity, unit and food are unchanged. This is a nutrition-binding correction, not an ingredient rewrite. Select the compatible authenticated USDA source on the existing line; do not change the authored text.',
      );
    }
    const ingredients = Array.isArray(base.ingredients) ? base.ingredients : null;
    if (ingredients === null || ingredients[index] === undefined) {
      return fail('stale_recipe', 'The current recipe ingredients could not be read for correction.');
    }
    const correctedRecipe: ObsidianRecipe = {
      ...recipeWithoutNutrition(base),
      ingredients: [
        ...ingredients.slice(0, index),
        authoredIngredientFromText(afterText),
        ...ingredients.slice(index + 1),
      ],
      rawMarkdown: '',
    };
    const correctedAdapted = adaptRecipe(correctedRecipe);
    if (!correctedAdapted.ok) {
      return fail('stale_recipe', 'The corrected recipe could not be adapted. Nothing was changed.');
    }
    const reviewedLineRef = correctedAdapted.recipe.adapted[index]?.line_ref;
    if (reviewedLineRef === undefined) {
      return fail('stale_recipe', 'The corrected ingredient line could not be identified. Nothing was changed.');
    }
    const corrections = [{
      line_ref: reviewedLineRef,
      before_text: beforeText,
      after_text: afterText,
    }];
    const created = createNutritionIngredientCorrectionOperation({
      base,
      reviewed: correctedRecipe,
      corrections,
      vaultScope: nutritionAuthorityScope,
      operationId: `nutrition-correction-${Date.now()}-${nutritionCorrectionSequenceRef.current += 1}`,
    });
    if (created.ok !== true) {
      return fail(
        created.reason === 'invalid_input' ? 'invalid_arguments' : 'stale_recipe',
        'The correction could not be bound to the exact saved recipe and authored line. Nothing was changed.',
      );
    }
    // Preserve the existing review evidence for every unaffected line. The
    // mounted Advanced Nutrition card is the working-review owner; prefer its
    // live Phase 4 state over the fallback independent controller. The
    // corrected line has a new content-derived ref, so its old match/portion or
    // AI contribution cannot bind to it; unchanged lines keep their explicit
    // selections, user masses and accepted AI contributions.
    const cardReviewState = shiso.getNutritionReviewState?.() ?? null;
    const previousReviewState = cardReviewState?.state
      ?? shisoNutritionReviewRef.current?.getState()
      ?? null;
    const seed = previousReviewState !== null && previousReviewState.recipeKey === adapted.recipe.recipe_key
      ? { state: previousReviewState }
      : undefined;
    const controller = createShisoNutritionReviewController(correctedRecipe, session, seed);
    if (controller === null) {
      return fail('stale_recipe', 'The corrected recipe could not be prepared for nutrition analysis. Nothing was changed.');
    }
    const analysis = controller.analyze();
    if (!analysis.ok) {
      return fail('no_nutrition_review', analysis.message ?? 'The corrected nutrition review could not be calculated. Nothing was changed.');
    }
    shisoNutritionReviewRef.current = controller;
    shisoSelectedRecipeForReviewRef.current = correctedRecipe;
    const next = extendWorkingRecipe<ObsidianRecipe, ParsedIngredient>({
      current: null,
      base,
      working: correctedRecipe,
      ledger: [{
        index,
        previous: ingredients[index] as ParsedIngredient,
        editId: `nutrition-correction-${shisoEditSequenceRef.current += 1}`,
      }],
      changeLines: [`${beforeText} → ${afterText}`.slice(0, 300)],
      maxChanges: 24,
    });
    updateShisoWorkingRecipe(next);
    nutritionCorrectionOperationRef.current = created.operation;
    nutritionCorrectionAppliedRef.current = null;
    const snapshot = controller.getSnapshot();
    return {
      ok: true,
      line_ref: reviewedLineRef,
      before_text: beforeText,
      after_text: afterText,
      operation_id: created.operation.operation_id,
      summary:
        `Corrected "${beforeText}" to "${afterText}" in the UNSAVED working copy. ` +
        `Nutrition was recalculated for the corrected authored line: ${snapshot?.summary ?? analysis.summary}. ` +
        'Nothing was applied or saved.',
      recalculation: analysis.preview_state === 'complete' ? 'complete' : 'partial',
      working_unsaved: true,
    };
  }, [
    advancedNutritionBundle.session,
    isBuiltInRecipe,
    nutritionAuthorityScope,
    shiso.getNutritionReviewState,
    updateShisoWorkingRecipe,
  ]);

  /**
   * H-2 — one-step undo: restores the ingredient a single edit replaced. This
   * is the visible undo path for authorized chat edits.
   */
  const undoLastShisoEdit = useCallback(() => {
    const current = shisoWorkingRecipeRef.current;
    if (current === null || current.historyConflict) return;
    const scaleUndo = shisoScaleUndoRef.current;
    if (
      scaleUndo !== null
      && recipeIdentityOf(current.base) === scaleUndo.identity
      && current.working === scaleUndo.afterWorking
      && current.history.length === scaleUndo.afterHistoryLength
      && current.changes.length === scaleUndo.afterChangesLength
    ) {
      // One coherent scale operation: restore servings, instructions, ingredient
      // quantities and the prior undo/change history together.
      shisoScaleUndoRef.current = null;
      updateShisoWorkingRecipe(scaleUndo.before);
      return;
    }
    shisoScaleUndoRef.current = null;
    const next = undoLastWorkingEdit<ObsidianRecipe, ParsedIngredient>(current, (working, index, previous) => {
      const ingredients = [...(working.ingredients as ParsedIngredient[])];
      if (ingredients[index] === undefined) return null;
      ingredients[index] = previous;
      return { ...working, ingredients, rawMarkdown: '' };
    });
    if (next !== null) updateShisoWorkingRecipe(next);
  }, [updateShisoWorkingRecipe]);

  /**
   * H-2 — persists the UNSAVED working recipe through the EXISTING canonical
   * save path.
   *
   * H-2 SECURITY (the adversarial boundary): before ANY write this owner
   * INDEPENDENTLY re-verifies the save grant:
   *
   *   - the grant must be structurally authorized (only the trusted entry
   *     surface constructs one; a model tool call cannot);
   *   - an assistant-initiated grant must be bound to the SAME recipe identity
   *     that is actually being saved, so a stale (recipe switched) or replayed
   *     authorization fails closed.
   *
   * The visible Save control passes a `ui` grant (the trusted user event is its
   * own authorization).
   */
  const saveShisoWorkingRecipe = useCallback(
    async (grant?: ShisoSaveGrant): Promise<ShisoRecipeSaveOutcome> => {
      const current = shisoWorkingRecipeRef.current;
      // Capture the correction operation BEFORE the canonical writer clears the
      // working copy, so the nutrition history can record the exact correction.
      const pendingCorrectionOperation = nutritionCorrectionOperationRef.current;
      if (current === null) {
        return {
          ok: true,
          saved: false,
          reason_code: 'nothing_unsaved',
          message: 'There is nothing to save — this recipe has no unsaved changes from Shiso.',
        };
      }
      // A hidden draft for another recipe must never be saved from the recipe
      // that is currently displayed. This was the cross-recipe notification/
      // write path: the working-copy ref survived navigation while the UI showed
      // a different recipe.
      const activeRecipe = shisoSelectedRecipeForReviewRef.current ?? selectedRecipeRef.current;
      if (activeRecipe === null || !sameCanonicalRecipeIdentity(current.base, activeRecipe)) {
        return {
          ok: false,
          saved: false,
          reason_code: 'stale_recipe',
          message: 'That unsaved draft belongs to a different recipe. Return to that recipe to save it; nothing was written.',
        };
      }
      const verdict = verifySaveGrant(grant, recipeIdentityOf(current.base), nutritionAuthorityScope);
      if (verdict.ok !== true) {
        return {
          ok: false,
          saved: false,
          reason_code: verdict.reason,
          message:
            verdict.reason === 'stale_recipe'
              ? 'That save was authorized for a different recipe, so nothing was saved. Ask again for this recipe.'
              : verdict.reason === 'stale_vault'
                ? 'The active Vault changed after nutrition authority was granted. Nothing was saved.'
              : 'Saving needs your explicit instruction (for example “save my changes”) or the Save button. Nothing was saved.',
        };
      }
      const requestDraftGeneration = shisoDraftGenerationRef.current;
      const requestEpoch = shisoLifecycleEpochRef.current;
      const requestAuthority = nutritionWriteAuthorityRef.current;
      // F2: bind the request to the exact live Vault session too. Captured
      // scope alone does not prove that a transition has not started.
      const requestVaultSession = activeVaultRef.current.session;
      const assertStandingRequestCurrent = () => {
        if (
          shisoLifecycleEpochRef.current !== requestEpoch ||
          shisoDraftGenerationRef.current !== requestDraftGeneration ||
          shisoWorkingRecipeRef.current !== current ||
          nutritionWriteAuthorityRef.current !== requestAuthority ||
          activeVaultRef.current.session !== requestVaultSession ||
          !vaultAuthority.isCurrent(requestVaultSession) ||
          vaultAuthority.pendingTransition() !== null ||
          (grant?.is_operation_current !== undefined && grant.is_operation_current() !== true)
        ) {
          throw new NutritionWriteAuthorityBlockedError('stale_operation');
        }
      };
      const revalidateStandingWrite = (input: {
        readonly latest: ObsidianRecipe | undefined;
        readonly toWrite: ObsidianRecipe;
      }) => {
        assertStandingRequestCurrent();
        // B7: an existing-recipe standing save requires the CURRENT saved
        // recipe. Falling back to the captured base would treat a missing or
        // deleted current recipe as proof of the saved revision.
        const currentSaved = currentSavedRecipeForStandingWrite({ latest: input.latest, base: current.base });
        if (currentSaved === null) {
          throw new NutritionWriteAuthorityBlockedError('stale_recipe');
        }
        const recheck = validateNutritionWriteAuthority({
          authority: requestAuthority,
          base: currentSaved,
          working: input.toWrite,
          vaultScope: nutritionAuthorityScope,
        });
        if (!recheck.ok) {
          const reason = (recheck as { readonly ok: false; readonly reason: NutritionWriteAuthorityFailure }).reason;
          throw new NutritionWriteAuthorityBlockedError(reason);
        }
      };
      if (grant?.via === 'standing_nutrition') {
        const validation = validateNutritionWriteAuthority({
          authority: requestAuthority,
          base: current.base,
          working: current.working,
          vaultScope: nutritionAuthorityScope,
        });
        if (!validation.ok) {
          const reason = (validation as { readonly ok: false; readonly reason: string }).reason;
          if (reason === 'nothing_unsaved') {
            return {
              ok: false,
              saved: false,
              reason_code: 'nothing_unsaved',
              message: 'There is nothing new to save.',
            };
          }
          if (reason === 'mixed_working_copy') {
            return {
              ok: false,
              saved: false,
              reason_code: 'mixed_working_copy',
              message: 'Nutrition updated. Other recipe changes are pending. Review and save your recipe.',
            };
          }
          return {
            ok: false,
            saved: false,
            reason_code: 'stale_nutrition_operation',
            message: reason === 'missing_authority'
              ? 'Nutrition was applied but automatic save authorization is unavailable. Review and save your recipe.'
              : reason === 'stale_vault'
                ? 'The active Vault changed after the nutrition review. Refresh the review before saving.'
                : 'The recipe changed after the nutrition review. Refresh the review before saving.',
          };
        }
      }
      const correctionConsistencyFailure = (working: ObsidianRecipe, base: ObsidianRecipe): string | null => {
        if (pendingCorrectionOperation === null) return null;
        const appliedCorrection = nutritionCorrectionAppliedRef.current;
        if (appliedCorrection === null
          || appliedCorrection.operation.operation_id !== pendingCorrectionOperation.operation_id
          || appliedCorrection.base_digest !== semanticRecipeDigest(base, { includeNutrition: true })
          || appliedCorrection.reviewed_digest !== pendingCorrectionOperation.reviewed_recipe_digest
          || semanticRecipeDigest(working, { includeNutrition: false }) !== pendingCorrectionOperation.reviewed_recipe_digest
          || appliedCorrection.nutrition_fingerprint !== nutritionFingerprint(working)
          || working.codexNutrition === undefined
          || appliedCorrection.draft_generation !== shisoDraftGenerationRef.current) {
          return 'The ingredient correction is waiting for a successful nutritional Apply. Nothing was saved. Apply the corrected review, then Save.';
        }
        return null;
      };
      const correctionStartFailure = correctionConsistencyFailure(current.working, current.base);
      if (correctionStartFailure !== null) {
        return {
          ok: false,
          saved: false,
          reason_code: 'correction_requires_apply',
          message: correctionStartFailure,
        };
      }
      if (current.historyConflict) {
        return {
          ok: false,
          saved: false,
          reason_code: 'write_failed',
          message: current.historyConflict,
        };
      }
      const nutritionChanged = JSON.stringify(current.working.codexNutrition ?? null) !== JSON.stringify(current.base.codexNutrition ?? null);
      const revalidateCorrectionWrite = (input: {
        readonly latest: ObsidianRecipe | undefined;
        readonly toWrite: ObsidianRecipe;
      }) => {
        if (pendingCorrectionOperation === null) return;
        const currentSaved = currentSavedRecipeForStandingWrite({ latest: input.latest, base: current.base });
        if (currentSaved === null) throw new NutritionWriteAuthorityBlockedError('stale_recipe');
        if (correctionConsistencyFailure(input.toWrite, currentSaved) !== null) {
          throw new NutritionWriteAuthorityBlockedError('stale_operation');
        }
      };
      const guardWrite = grant?.via === 'standing_nutrition' || pendingCorrectionOperation !== null;
      let commitOutcome: RecipeCommitOutcome | null = null;
      try {
        commitOutcome = await commitRecipeWrite(current.working, current.base, {
          draft: current,
          draftIsComplete: true,
          verifyNutritionReadback: current.working.codexNutrition !== undefined,
          ...(guardWrite
            ? {
                requireGuardedDestination: true,
                beforeWrite: (input: { latest: ObsidianRecipe | undefined; toWrite: ObsidianRecipe }) => {
                  if (grant?.via === 'standing_nutrition') revalidateStandingWrite(input);
                  revalidateCorrectionWrite(input);
                },
                beforeCommit: (input: { latest: ObsidianRecipe | undefined; toWrite: ObsidianRecipe }) => {
                  if (grant?.via === 'standing_nutrition') revalidateStandingWrite(input);
                  revalidateCorrectionWrite(input);
                },
              }
            : {}),
        });
      } catch (err) {
        if (err instanceof NutritionWriteAuthorityBlockedError) {
          return {
            ok: false,
            saved: false,
            reason_code: err.reason === 'mixed_working_copy' ? 'mixed_working_copy' : 'stale_nutrition_operation',
            message: err.reason === 'mixed_working_copy'
              ? 'Nutrition updated. Other recipe changes are pending. Review and save your recipe.'
              : 'The recipe changed after the nutrition review. Refresh the review before saving.',
          };
        }
        if (err instanceof GuardedVaultWriteUnavailableError) {
          return { ok: false, saved: false, reason_code: 'write_failed', message: err.message };
        }
        if (isVaultSessionSuperseded(err)) {
          return { ok: false, saved: false, reason_code: 'write_failed', message: 'The Vault changed before this save completed. Nothing was written to the new Vault.' };
        }
        reportVaultError('save', current.working.title || 'recipe', err);
        return { ok: false, saved: false, reason_code: 'write_failed', message: 'The recipe could not be saved to the vault.' };
      }
      const retainedNewerDraft = commitOutcome?.draft === 'retained' || commitOutcome?.draft === 'conflict';
      let historyRecorded = true;
      if (nutritionChanged) {
        const block = current.working.codexNutrition;
        const sources = block && 'sources' in block && Array.isArray(block.sources)
          ? block.sources.join(', ')
          : 'reviewed nutrition evidence';
        const correctionOperation = pendingCorrectionOperation;
        const recordCorrections = correctionOperation !== null
          && correctionOperation.recipe_identity === recipeIdentityOf(current.base)
          && correctionOperation.vault_scope === nutritionAuthorityScope
          ? correctionOperation.corrections
          : undefined;
        const record: ShisoNutritionChangeRecord = {
          id: `${nutritionAuthorityScope}:${recipeIdentityOf(current.base)}:${Date.now()}`,
          vault_scope: nutritionAuthorityScope,
          recipe_identity: recipeIdentityOf(current.base),
          recipe_title: current.working.title,
          changed_at: new Date().toISOString(),
          reason: grant?.via === 'standing_nutrition'
            ? 'SHISO applied and saved a reviewed nutrition update under standing Vault authority.'
            : 'A reviewed Advanced Nutrition update was saved.',
          evidence: `The saved nutrition block retained its own ingredient provenance and source identifiers (${sources}).${recordCorrections === undefined ? '' : ' The save also carried one exact, scoped nutrition ingredient correction.'}`,
          previous: current.base.codexNutrition,
          next: current.working.codexNutrition,
          ...(recordCorrections !== undefined
            ? { corrections: Object.freeze(recordCorrections.map((correction) => Object.freeze({ ...correction }))) }
            : {}),
        };
        const nextHistory = appendNutritionChange(nutritionChangeHistory, record);
        setNutritionChangeHistory(nextHistory);
        try {
          await settingsAdapter.set(SHISO_NUTRITION_HISTORY_SETTING, nextHistory);
        } catch {
          historyRecorded = false;
        }
      }
      // A delayed completion may clear only the exact operation it completed.
      // The canonical writer already owns draft completion; this scoped
      // fallback handles a retained newer draft without erasing a correction
      // that the user started after this Save crossed an asynchronous boundary.
      if (pendingCorrectionOperation !== null
        && nutritionCorrectionOperationRef.current?.operation_id === pendingCorrectionOperation.operation_id) {
        nutritionCorrectionOperationRef.current = null;
        if (nutritionCorrectionAppliedRef.current?.operation.operation_id === pendingCorrectionOperation.operation_id) {
          nutritionCorrectionAppliedRef.current = null;
        }
      }
      return {
        ok: true,
        saved: true,
        message: `Saved "${current.working.title}" with ${current.changes.length + Number(nutritionChanged)} recipe change(s).${retainedNewerDraft ? ' Newer unsaved changes remain.' : ''}${historyRecorded ? '' : ' The recipe was saved, but the local nutrition restore history could not be recorded.'}`,
      };
    },
    [commitRecipeWrite, nutritionAuthorityScope, nutritionChangeHistory, settingsAdapter, updateShisoWorkingRecipe, vaultAuthority],
  );

  // SHISO H-2 — register the recipe-edit/save applier with the ONE Shiso entry
  // point surface. The registered functions always read the latest working copy
  // through the ref, so a mid-turn edit can never be applied against stale
  // state. An absent applier makes every edit capability fail closed.
  const registerRecipeEditApplier = shiso.registerRecipeEditApplier;
  useEffect(() => {
    return registerRecipeEditApplier({
      applyEdits: (edits) => applyShisoEdits(edits),
      scale: (input) => scaleShisoWorkingRecipe(input),
      save: (grant) => saveShisoWorkingRecipe(grant),
      discard: () => updateShisoWorkingRecipe(null),
    });
  }, [registerRecipeEditApplier, applyShisoEdits, scaleShisoWorkingRecipe, saveShisoWorkingRecipe, updateShisoWorkingRecipe]);

  // NUT-INTEL-01-F1: the same trusted correction operation is a first-class
  // SHISO entry point as well as the chat tool port. It remains scoped to the
  // working copy and never applies or saves on its own.
  const correctIndependentNutritionIngredient = useCallback(async (input: {
    readonly line_ref: string;
    readonly corrected_text: string;
  }): Promise<import('./core/shiso/protocol').ShisoNutritionIngredientCorrectionOutcome> =>
    applyIndependentNutritionIngredientCorrection(input),
  [applyIndependentNutritionIngredientCorrection]);

  const issueCorrectionAuthorization = useCallback((intent: ShisoNutritionCorrectionIntent): string | null => {
    if (shisoWorkingRecipeRef.current !== null) return null;
    const recipe = resolveShisoBoundRecipe(shisoSourceRef.current, shisoSelectedRecipeForReviewRef.current, selectedRecipeRef.current);
    if (recipe === null) return null;
    const identity = recipeIdentityOf(recipe);
    if (identity.length === 0 || nutritionAuthorityScope.length === 0) return null;
    const adapted = adaptRecipe(recipe);
    if (!adapted.ok) return null;
    const entry = adapted.recipe.adapted.find((candidate) => candidate.line_ref === intent.line_ref);
    if (!entry || entry.ingredient.original.trim() !== intent.before_text.trim()) return null;
    const id = `correction-grant-${Date.now()}-${nutritionCorrectionSequenceRef.current += 1}`;
    const grants = nutritionCorrectionGrantsRef.current;
    if (grants.size >= 8) grants.clear();
    grants.set(id, Object.freeze({
      intent: Object.freeze({ ...intent, before_text: entry.ingredient.original.trim(), after_text: intent.after_text.trim() }),
      recipe_identity: identity,
      vault_scope: nutritionAuthorityScope,
      draft_generation: shisoDraftGenerationRef.current,
    }));
    return id;
  }, [nutritionAuthorityScope]);

  const hasPendingNutritionCorrection = useCallback(
    () => nutritionCorrectionOperationRef.current !== null,
    [],
  );

  const registerNutritionIngredientCorrectionApplier =
    shiso.registerNutritionIngredientCorrectionApplier;
  useEffect(() => {
    return registerNutritionIngredientCorrectionApplier(
      correctIndependentNutritionIngredient,
    );
  }, [registerNutritionIngredientCorrectionApplier, correctIndependentNutritionIngredient]);

  // Publish the bounded working-copy summary (the ONE visible banner account).
  const publishWorkingRecipe = shiso.publishWorkingRecipe;
  const shisoWorkingForSelected =
    shisoWorkingRecipe !== null &&
    selectedRecipe !== null &&
    sameCanonicalRecipeIdentity(shisoWorkingRecipe.base, selectedRecipe)
      ? shisoWorkingRecipe
      : null;
  const shisoWorkingChangeLines = useMemo(
    () => shisoWorkingForSelected === null
      ? []
      : [
          ...shisoWorkingForSelected.changes,
          ...(JSON.stringify(shisoWorkingForSelected.working.codexNutrition ?? null) !== JSON.stringify(shisoWorkingForSelected.base.codexNutrition ?? null)
            ? ['Advanced Nutrition applied']
            : []),
        ],
    [shisoWorkingForSelected],
  );
  // Publish the working-recipe summary in a LAYOUT effect so the visible
  // Apply/Save banner reflects a just-applied Advanced Nutrition block in the
  // SAME paint. A passive effect left a transient "saved" frame after Apply
  // even though the block existed only in the working copy. This remains a
  // display-order fix; it never writes or saves anything.
  useLayoutEffect(() => {
    if (shisoWorkingForSelected === null) {
      publishWorkingRecipe(null);
      return;
    }
    publishWorkingRecipe({
      unsaved: true,
      nutrition_unsaved: JSON.stringify(shisoWorkingForSelected.working.codexNutrition ?? null) !==
        JSON.stringify(shisoWorkingForSelected.base.codexNutrition ?? null),
      change_count: shisoWorkingChangeLines.length,
      changes: shisoWorkingChangeLines,
      can_undo: shisoWorkingForSelected.history.length > 0 || shisoScaleUndoRef.current !== null,
    });
  }, [shisoWorkingForSelected, shisoWorkingChangeLines, publishWorkingRecipe]);

  /**
   * H-2 — the recipe every surface DISPLAYS: the unsaved working copy when one
   * exists for the selected recipe, otherwise the canonical recipe. Advanced
   * Nutrition, the detail view and the Shiso conversation all read this, so an
   * authorized edit is immediately visible everywhere.
   */
  const displayRecipe: ObsidianRecipe | null =
    shisoWorkingForSelected?.working ?? selectedRecipe;

  const restorableNutritionChange = useMemo(() => {
    if (selectedRecipe === null || nutritionAuthorityScope.length === 0) return null;
    const identity = recipeIdentityOf(selectedRecipe);
    return [...nutritionChangeHistory].reverse().find((record) =>
      record.vault_scope === nutritionAuthorityScope && record.recipe_identity === identity,
    ) ?? null;
  }, [nutritionAuthorityScope, nutritionChangeHistory, selectedRecipe]);

  const restorePreviousNutrition = useCallback(async () => {
    const recipe = selectedRecipe;
    const record = restorableNutritionChange;
    if (recipe === null || record === null) return;
    // Compare the nutrition values semantically. A Vault refresh may recreate
    // the same block with different object/key order; JSON.stringify would then
    // refuse a valid restore as if newer work existed.
    if (!sameNutritionValue(recipe.codexNutrition ?? null, record.next ?? null)) {
      setVaultNotice({
        tone: 'error',
        message: 'Nutrition changed after this history entry was recorded, so Restore stopped without overwriting newer work.',
      });
      return;
    }
    let restoredIngredients = recipe.ingredients;
    if (record.corrections !== undefined && record.corrections.length > 0) {
      const ingredients = Array.isArray(recipe.ingredients) ? [...recipe.ingredients] : null;
      if (ingredients === null) {
        setVaultNotice({ tone: 'error', message: 'This recipe could not be restored because its ingredients are unavailable.' });
        return;
      }
      for (const correction of record.corrections) {
        const current = ingredients[correction.index];
        if (current === undefined || current.original.trim() !== correction.after_text.trim()) {
          setVaultNotice({
            tone: 'error',
            message: 'The corrected ingredient changed after this history entry was recorded, so Restore stopped without overwriting newer work.',
          });
          return;
        }
        ingredients[correction.index] = authoredIngredientFromText(correction.before_text);
      }
      restoredIngredients = ingredients;
    }
    const restoredBase = { ...recipe, ingredients: restoredIngredients, codexNutrition: record.previous, rawMarkdown: '' };
    const restored = record.previous === undefined
      ? (() => {
          const frontmatter = { ...(recipe.frontmatter ?? {}) };
          delete frontmatter.codex_nutrition;
          const withoutNutrition = { ...restoredBase, frontmatter };
          return { ...withoutNutrition, rawMarkdown: serializeRecipeToObsidianMarkdown(withoutNutrition) };
        })()
      : restoredBase;
    try {
      await commitRecipeWrite(restored, recipe, { useDesiredRawMarkdown: record.previous === undefined });
      const remaining = nutritionChangeHistory.filter((item) => item.id !== record.id);
      setNutritionChangeHistory(remaining);
      // The canonical restore is complete here. Publish that fact immediately;
      // the history-setting cleanup is not part of the user-visible write and
      // must not delay the confirmation under slow or parallel disk I/O.
      setVaultNotice({
        tone: 'success',
        message: record.corrections !== undefined && record.corrections.length > 0
          ? `Restored the previous nutrition values and the exact authored ingredient line for "${recipe.title}".`
          : `Restored the previous nutrition values for "${recipe.title}".`,
      });
      try {
        await settingsAdapter.set(SHISO_NUTRITION_HISTORY_SETTING, remaining);
      } catch {
        // Keep the successful restore. A stale history entry is harmless: the
        // restore guard refuses any entry whose saved block no longer matches.
      }
    } catch (error) {
      setVaultNotice({
        tone: 'error',
        message: isVaultSessionSuperseded(error)
          ? 'The Vault changed before Restore completed. No nutrition was overwritten.'
          : 'The previous nutrition values could not be restored. The current recipe remains unchanged.',
      });
    }
  }, [commitRecipeWrite, nutritionChangeHistory, restorableNutritionChange, selectedRecipe, settingsAdapter]);

  // Create for Me save (generated-save scoped). A same-title file is NEVER
  // overwritten: on a collision this throws GeneratedRecipePathCollisionError
  // before any write, so the modal keeps the draft open with a bounded message.
  const handleSaveGeneratedRecipe = async (recipe: ObsidianRecipe) => {
    await ensureDesktopVaultForSave();
    const active = activeVaultRef.current;
    const session = active.session;
    const imageBefore = String(recipesRef.current.find((candidate) => sameCanonicalRecipeIdentity(candidate, recipe))?.image ?? '');
    if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(session)) {
      throw vaultSessionSupersededError();
    }
    try {
      if (active.adapter) {
        const lease = vaultAuthority.beginWrite(session);
        if (!lease) throw vaultSessionSupersededError();
        try {
          const validation = await validateRecipeAssetReferences(
            {
              asset: createBrowserAssetAdapter(active.handle),
              folderHandle: active.handle,
              assetScope: active.assetScope,
            },
            recipe
          );
          if (!validation.ok) {
            throw new Error(validation.reason || 'The active Vault could not verify this recipe image reference.');
          }
          await saveGeneratedRecipeToVault(active.adapter, recipe);
        } finally {
          lease.release();
        }
      } else {
        // Disconnected: no vault exists()-check support; preserve the download-to-disk
        // fallback for this generated draft (out of collision-safety scope).
        await saveRecipeToVaultFile(recipe, undefined);
      }
    } catch (err) {
      if (err instanceof GeneratedRecipePathCollisionError) {
        throw err; // let the modal surface the collision message and keep edits
      }
      if (isVaultSessionSuperseded(err)) throw err;
      reportVaultError('save', recipe.title || 'recipe', err);
      throw err;
    }
    if (!vaultAuthority.isCurrent(session)) return;
    if (active.adapter) vaultAuthority.markCollectionChanged(session);
    if (String(recipe.image ?? '') !== imageBefore) markImageMutation();
    // Insert/update by canonical vault-path identity (never basename), so a root
    // `Dish.md` can never replace `B/Dish.md` on a basename match. Keep the live
    // authority mirror synchronously current for immediate dependent image work.
    recipesRef.current = upsertCanonicalRecipe(recipesRef.current, recipe);
    setPersonalRecipes((prev) => upsertCanonicalRecipe(prev, recipe));
  };

  // UI-04: explicit save of the authoritative SHISO working recipe, optionally
  // committing its staged (pre-save) image in the SAME canonical transaction.
  const handleSaveWorkingRecipe = async (
    input: ShisoWorkingRecipeSaveRequest,
  ): Promise<ShisoWorkingRecipeSaveResult> => {
    const staged = input.stagedImage;
    if (staged === undefined) {
      const recipeToSave = input.preparedRecipe
        ?? generatedDraftToObsidianRecipe({ draft: input.draft, provenance: input.provenance });
      await handleSaveGeneratedRecipe(recipeToSave);
      // Return the canonical readback projection (exact Markdown) so later
      // image operations bind to the stored content hash, never a pre-save copy.
      const active = activeVaultRef.current;
      if (active.adapter) {
        try {
          const path = recipeToSave.filePath || recipeToSave.fileName || recipeToSave.id;
          const markdown = await active.adapter.readText(path);
          const fileName = path.split('/').pop() || path;
          const parsed = parseObsidianRecipeMarkdown(markdown, fileName, path);
          if (parsed.image === recipeToSave.image) {
            const canonical: ObsidianRecipe = { ...parsed, id: recipeToSave.id, rawMarkdown: markdown };
            recipesRef.current = upsertCanonicalRecipe(recipesRef.current, canonical);
            setPersonalRecipes((prev) => upsertCanonicalRecipe(prev, canonical));
            return { recipe: canonical };
          }
        } catch {
          // The save already verified its own readback; fall back to the same record.
        }
      }
      return { recipe: recipeToSave };
    }
    await ensureDesktopVaultForSave();
    const active = activeVaultRef.current;
    const session = active.session;
    if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(session)) {
      throw vaultSessionSupersededError();
    }
    if (!active.adapter || !active.handle) {
      throw new Error('Saving a recipe image requires the connected writable Vault.');
    }
    const lease = vaultAuthority.beginWrite(session);
    if (!lease) throw vaultSessionSupersededError();
    try {
      const asset = createBrowserAssetAdapter(active.handle);
      const previewSource = {
        resolvePreview: async (resolvedToken: string) => {
          if (resolvedToken !== staged.token) return undefined;
          const viaAdapter = await fetchGeneratedPreviewBytes(networkAdapter, staged.token);
          if (!viaAdapter) return undefined;
          return {
            token: staged.token,
            bytes: viaAdapter.bytes,
            contentType: staged.contentType || viaAdapter.contentType,
            provider: staged.provider,
            model: staged.model,
            recipeContentHash: staged.recipeContentHash,
            vaultSessionId: staged.vaultSessionId ?? '',
          };
        },
        invalidatePreview: async (token: string) => {
          try {
            await networkAdapter.request({ method: 'DELETE', path: recipeImagePreviewPath(token) });
          } catch {
            // Best effort; the preview token expires by TTL.
          }
        },
      };
      const activeVaultSessionId = vaultSessionId || `session-${String(session.id).slice(0, 48)}`;
      const result = await saveWorkingRecipeWithStagedImageToVault(
        {
          vault: active.adapter,
          asset,
          assetScope: active.assetScope,
          previewSource,
        },
        {
          draft: input.draft,
          provenance: input.provenance,
          expectedRevisionHash: input.revisionHash,
          token: staged.token,
          activeVaultSessionId,
          approved: true,
          ...(input.preparedRecipe !== undefined ? { preparedRecipe: input.preparedRecipe } : {}),
        },
      );
      if (vaultAuthority.isCurrent(session)) vaultAuthority.markCollectionChanged(session);
      recipesRef.current = upsertCanonicalRecipe(recipesRef.current, result.recipe);
      setPersonalRecipes((prev) => upsertCanonicalRecipe(prev, result.recipe));
      markImageMutation();
      return { recipe: result.recipe, image: result.image };
    } finally {
      lease.release();
    }
  };

  // Update Nutrition on a recipe and save to Obsidian Markdown frontmatter
  const handleUpdateNutrition = async (recipe: ObsidianRecipe, nutrition: RecipeNutrition) => {
    if (isBuiltInRecipe(recipe)) return;
    const updatedRecipe: ObsidianRecipe = {
      ...recipe,
      nutrition,
      calories: nutrition.calories !== undefined ? nutrition.calories.toString() : recipe.calories,
      ratingExplicit: recipe.ratingExplicit,
      ratingSource: recipe.ratingSource,
    };
    // Keep the existing raw body; the preserving canonical serializer patches
    // only the nutrition/frontmatter fields that changed.

    // Write FIRST then commit state (defect C): a failed canonical write must not
    // mutate the displayed canonical recipe. Route through commitRecipeWrite so
    // nutrition edits share the per-recipe write queue with favorite toggles.
    try {
      await commitRecipeWrite(updatedRecipe, recipe);
    } catch (err) {
      if (!isVaultSessionSuperseded(err)) reportVaultError('save', updatedRecipe.title || 'recipe', err);
      return;
    }
  };

  // Phase 5B: Apply moves the freshly authorized nutrition block into the
  // unsaved recipe working copy. The existing banner's explicit Save to vault
  // action remains the only persistence boundary.
  const handleApplyAdvancedNutrition: AdvancedNutritionApplyHandler = async (
    args: AdvancedNutritionApplyHandlerArgs
  ): Promise<AdvancedNutritionApplyUiResult> => {
    if (shisoWorkingRecipeRef.current?.historyConflict) {
      return { ok: false, message: shisoWorkingRecipeRef.current.historyConflict };
    }
    // A new Apply attempt invalidates any previous operation authority and
    // lifecycle before any early return. A failed attempt must never leave an
    // older grant or a stale completion able to authorize a later save.
    shisoLifecycleEpochRef.current += 1;
    const applyEpoch = shisoLifecycleEpochRef.current;
    nutritionWriteAuthorityRef.current = null;
    // AUTHORITATIVE PRODUCT-ACCESS GATE. The Advanced Apply operation is not a
    // Basic feature. This check runs at the operation boundary, not only in the
    // button render, so a Basic deployment cannot apply an Advanced review even if
    // a stale/forged UI state reaches this handler.
    if (nutritionAiClientStateRef.current?.productAccessIsAiAdvanced !== true) {
      return {
        ok: false,
        message:
          'Advanced Nutrition editing is not enabled for this deployment. Basic Nutrition remains available in Nutrition & Macros.',
      };
    }
    if (isBuiltInRecipe(args.recipe)) {
      return {
        ok: false,
        message: 'Signature Collection originals are read-only. Save this recipe to My Vault before applying nutrition changes.',
      };
    }
    // SINC-2R2: branded evidence is server-authenticated. The working review may
    // contain a proposal, but Apply is the trust boundary: re-verify the exact
    // contribution against the server-held source snapshot and the exact local
    // target before any persistence authorization can run.
    const brandedContributions = args.state.aiNutrition?.contributions.filter(
      (entry) => entry.source_kind === 'usda_branded'
    ) ?? [];
    let applyState = args.state;
    if (brandedContributions.length > 0) {
      const recipeDigest = args.state.preview?.ingredient_digest;
      const reviewIdentity = brandedReviewIdentity(
        args.state.sessionIdentity ?? '',
        args.state.recipeKey ?? '',
        args.state.baseServings
      );
      if (!recipeDigest) {
        return { ok: false, message: 'The branded evidence is not bound to a current recipe review. Recalculate and review again.' };
      }
      let verified: Awaited<ReturnType<typeof verifyUsdaBrandedContributionsForApply>>;
      try {
        verified = await verifyUsdaBrandedContributionsForApply({
          network: networkAdapter,
          contributions: brandedContributions,
          recipeDigest,
          reviewIdentity,
        });
      } catch {
        return { ok: false, message: 'USDA Branded evidence could not be re-verified. Nothing was applied.' };
      }
      if (verified.ok !== true) {
        return { ok: false, message: verified.message };
      }
      const verifiedByLine = new Map(verified.contributions.map((entry) => [entry.line_ref, entry]));
      const contributions = args.state.aiNutrition!.contributions.map((entry) =>
        entry.source_kind === 'usda_branded' ? verifiedByLine.get(entry.line_ref) ?? entry : entry
      );
      applyState = {
        ...args.state,
        aiNutrition: {
          ...args.state.aiNutrition!,
          contributions: Object.freeze(contributions),
        },
      };
    }
    // NUT-INTEL-01-F1: validate the PRE-Apply correction operation against the
    // saved base and the exact reviewed recipe. This happens before the Apply
    // owner writes anything, and the captured reviewed digest is later reused
    // instead of being derived from the applied result.
    const requestedCorrectionOperation = args.ingredientCorrectionOperation
      ?? nutritionCorrectionOperationRef.current;
    let correctionOperation: NutritionIngredientCorrectionOperation | null = null;
    if (requestedCorrectionOperation !== null) {
      const existingWorking = shisoWorkingRecipeRef.current;
      const validationBase = existingWorking !== null
        && sameCanonicalRecipeIdentity(existingWorking.base, args.recipe)
        ? existingWorking.base
        : selectedRecipe !== null && sameCanonicalRecipeIdentity(selectedRecipe, args.recipe)
          ? selectedRecipe
          : args.recipe;
      const validatedCorrection = validateNutritionIngredientCorrectionOperation({
        operation: requestedCorrectionOperation,
        base: validationBase,
        working: args.recipe,
        vaultScope: nutritionAuthorityScope,
      });
      if (validatedCorrection.ok !== true) {
        // A stale review is not a terminal correction transaction. Keep the
        // pending operation so Save still requires matching nutrition, but
        // invalidate any obsolete applied authority. The draft remains available
        // for a fresh review or explicit discard.
        nutritionCorrectionAppliedRef.current = null;
        return {
          ok: false,
          message: 'The exact pre-Apply ingredient correction snapshot no longer matches this review. Nothing was applied. Your corrected ingredient and newer edits remain unsaved; discard the draft or restore the reviewed edit state before saving.',
        };
      }
      correctionOperation = validatedCorrection.operation;
    }

    let appliedBase: ObsidianRecipe | null = null;
    let appliedWorking: ObsidianRecipe | null = null;
    const result = await applyAdvancedNutrition({
      session: args.session,
      recipe: args.recipe,
      state: applyState,
      expectedMode: args.expectedMode,
      ...(args.reviewReasons !== undefined ? { reviewReasons: args.reviewReasons } : {}),
      write: async (updated: ObsidianRecipe) => {
        if (shisoLifecycleEpochRef.current !== applyEpoch) {
          throw new NutritionApplyLifecycleStaleError();
        }
        const existingWorking = shisoWorkingRecipeRef.current;
        const sameWorking = existingWorking !== null && sameCanonicalRecipeIdentity(existingWorking.base, updated)
          ? existingWorking
          : null;
        const selectedBase = selectedRecipe !== null && sameCanonicalRecipeIdentity(selectedRecipe, updated)
          ? selectedRecipe
          : args.recipe;
        const base = sameWorking?.base ?? selectedBase;
        appliedBase = base;
        appliedWorking = updated;
        updateShisoWorkingRecipe(Object.freeze({
          base,
          working: updated,
          // Keep the ingredient-only undo history aligned with `changes`; the
          // nutrition change is reported separately in the working banner.
          changes: sameWorking?.changes ?? Object.freeze([]),
          history: sameWorking?.history ?? Object.freeze([]),
        }), { bumpEpoch: false, invalidateOperation: false });
      },
    }, { delegatedNutritionSelection: nutritionAuthorityActive });

    if (result.ok) {
      if (shisoLifecycleEpochRef.current !== applyEpoch) {
        return {
          ok: false,
          message: 'The recipe changed while nutrition was being applied. Review the current working recipe before saving.',
        };
      }
      if (appliedBase !== null && appliedWorking !== null) {
        // NUT-AUTH-02 Phase B: no trusted nutrition-specific recipe-ingredient
        // correction operation exists yet. The authority therefore authorizes
        // the nutrition block only; a future trusted operation must supply
        // explicit line refs here. Arbitrary SHISO ingredient edits must never
        // be retroactively authorized by the nutrition review.
        // NUT-INTEL-01: a trusted nutrition operation may supply exact
        // ingredient-line corrections. The pure validator proves the before/after
        // text and the changed-ref set; an absent or invalid correction list
        // yields no extra authority and preserves the existing mixed-save block.
        const authorizedIngredientLineRefs = correctionOperation !== null
          ? correctionOperation.corrections.map((correction) => correction.line_ref)
          : [];
        const created = createNutritionWriteAuthority({
          base: appliedBase,
          // A trusted correction uses the IMMUTABLE pre-Apply reviewed snapshot
          // and digest. It is never rebuilt from appliedWorking. Without a
          // correction operation this is the normal nutrition-only authority.
          reviewed: correctionOperation !== null
            ? correctionOperation.reviewed_recipe
            : args.recipe,
          applied: appliedWorking,
          vaultScope: nutritionAuthorityScope,
          operationId: `nutrition-op-${Date.now()}-${nutritionWriteOperationSeqRef.current += 1}`,
          ...(correctionOperation !== null
            ? { reviewedRecipeDigest: correctionOperation.reviewed_recipe_digest }
            : {}),
          ...(authorizedIngredientLineRefs.length > 0
            ? { authorizedIngredientLineRefs }
            : {}),
        });
        if (created.ok) nutritionWriteAuthorityRef.current = created.authority;
        if (correctionOperation !== null) {
          nutritionCorrectionAppliedRef.current = {
            operation: correctionOperation,
            base_digest: semanticRecipeDigest(appliedBase, { includeNutrition: true }),
            reviewed_digest: correctionOperation.reviewed_recipe_digest,
            nutrition_fingerprint: nutritionFingerprint(appliedWorking),
            draft_generation: shisoDraftGenerationRef.current,
          };
        }
      }
      return {
        ok: true,
        mode: result.result.mode,
        message: 'Nutrition was applied to the working recipe. It is not saved to your Vault yet; use Save all recipe changes in the recipe banner when ready.',
      };
    }
    const failureCode = (result as { ok: false; failure: { code: keyof typeof ADVANCED_NUTRITION_APPLY_UI_MESSAGE } })
      .failure.code;
    return { ok: false, message: ADVANCED_NUTRITION_APPLY_UI_MESSAGE[failureCode] };
  };

  const handleApplyAdvancedNutritionRef = useRef<AdvancedNutritionApplyHandler>(handleApplyAdvancedNutrition);
  handleApplyAdvancedNutritionRef.current = handleApplyAdvancedNutrition;

  // F3: general SHISO uses the exact same Phase 5B Apply authority as the
  // visible Advanced Nutrition card. The controller is checked against the
  // current selected recipe before use, so a navigation change cannot apply a
  // stale review to another recipe.
  const applyIndependentShisoNutritionReview = useCallback(async () => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    if (controller === null || currentRecipe === null) {
      return { ok: false, applied: false, message: 'No current SHISO nutrition review is available to apply.' };
    }
    if (!sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)) {
      return { ok: false, applied: false, message: 'The recipe changed while SHISO was calculating; no stale nutrition review was applied.' };
    }
    if (nutritionAiClientStateRef.current?.productAccessIsAiAdvanced !== true) {
      await ensureNutritionAccessForShisoRef.current?.();
    }
    const correctionOperation = nutritionCorrectionOperationRef.current;
    const priorBlock = selectedRecipeRef.current?.codexNutrition;
    const priorFrontmatter = selectedRecipeRef.current?.frontmatter;
    const applyRecipe = correctionOperation !== null && priorBlock !== undefined
      ? {
          ...controller.recipe,
          codexNutrition: priorBlock,
          ...(priorFrontmatter !== null && typeof priorFrontmatter === 'object'
            ? { frontmatter: { ...priorFrontmatter, codex_nutrition: priorFrontmatter['codex_nutrition'] } }
            : {}),
        }
      : controller.recipe;
    const result = await handleApplyAdvancedNutritionRef.current({
      session: controller.session,
      recipe: applyRecipe,
      state: controller.getState(),
      expectedMode: (priorBlock ?? currentRecipe.codexNutrition) ? 'replace' : 'create',
      ...(correctionOperation !== null ? { ingredientCorrectionOperation: correctionOperation } : {}),
    });
    return { ok: result.ok, applied: result.ok, message: result.message };
  }, []);

  const getIndependentShisoNutritionSnapshot = useCallback(() => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    return controller !== null && currentRecipe !== null && sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)
      ? controller.getSnapshot()
      : null;
  }, []);

  /**
   * NUT-INTEL-01-LA1-F2 — LIVE COMMITTED source for SHISO saved nutrition.
   *
   * An applied Advanced block lives only in the SHISO working copy until Save
   * succeeds. This helper therefore reads the synchronously committed collection
   * (falling back to the canonical bound recipe when the collection does not
   * carry it), never the working draft. It returns the canonical
   * recipe/Vault identity alongside the recipe so the observation layer can
   * keep committed nutrition bound to the SAVED revision while the working
   * draft carries a different ingredient revision.
   */
  const resolveShisoSavedNutritionSource = useCallback((): {
    readonly recipe: unknown;
    readonly identity: string;
  } | null => {
    // COMMITTED authority only. An applied Advanced block lives in the
    // SHISO working copy until Save succeeds; it must never be decoded here as
    // evidence of a persistent write.
    const bound = resolveShisoBoundRecipe(
      shisoSourceRef.current,
      shisoSelectedRecipeForReviewRef.current,
      selectedRecipeRef.current,
    );
    if (bound === null) return null;
    const recipe = committedRecipesRef.current.find((candidate) =>
      sameCanonicalRecipeIdentity(candidate, bound)
    ) ?? bound;
    const identity = recipeIdentityOf(recipe);
    return identity.length > 0 ? { recipe, identity } : null;
  }, []);

  const getShisoSavedNutritionRecipe = useCallback(
    () => resolveShisoSavedNutritionSource()?.recipe ?? null,
    [resolveShisoSavedNutritionSource],
  );

  const getShisoSavedNutritionRecipeIdentity = useCallback(
    () => resolveShisoSavedNutritionSource()?.identity ?? null,
    [resolveShisoSavedNutritionSource],
  );

  const isShisoNutritionWorkingCopyApplied = useCallback(() => {
    const working = shisoWorkingRecipeRef.current;
    return working !== null &&
      JSON.stringify(working.working.codexNutrition ?? null) !==
        JSON.stringify(working.base.codexNutrition ?? null);
  }, []);

  const applyIndependentShisoNutritionSourceSelection = useCallback((input: {
    readonly lineRef: string;
    readonly fdcId: number;
    readonly portionIndex: number;
    readonly selectionOrigin?: 'shiso_user_directed' | 'shiso_delegated';
  }): ShisoNutritionSourceSelectionOutcome => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    if (controller === null || currentRecipe === null || !sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)) {
      return {
        ok: false,
        line_ref: input.lineRef,
        summary: 'No current SHISO nutrition review is available for that source selection.',
        recalculation: 'absent',
        working_unsaved: false,
        code: 'no_active_review',
      };
    }
    return controller.selectUsdaNutritionSource(input);
  }, []);

  const applyIndependentShisoNutritionCookingAdjustment = useCallback((input: {
    readonly lineRef: string;
    readonly decision: 'retained_percent' | 'discarded' | 'unresolved';
    readonly retentionPercent?: number;
    readonly rationale: string;
    readonly limitations?: string;
    readonly expectedEvidenceBinding?: import('./core/shiso/cookingEvidenceBinding').ShisoCookingEvidenceBinding;
  }): import('./core/shiso/protocol').ShisoCookingAdjustmentOutcome => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    if (controller === null || currentRecipe === null || !sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)) {
      return {
        ok: false,
        line_ref: input.lineRef,
        summary: 'No current SHISO nutrition review is available for that cooking adjustment.',
        recalculation: 'absent',
        working_unsaved: false,
        code: 'no_active_review',
      };
    }
    return controller.applyCookingAdjustment(input);
  }, []);

  const acceptIndependentShisoNutrition = useCallback((
    contributions: readonly import('./core/nutritionV2/aiContribution').AiNutrientContribution[],
    supplements?: readonly import('./core/nutritionV2/aiContribution').AiNutrientSupplement[],
  ) => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    return controller !== null && currentRecipe !== null && sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)
      ? controller.acceptAiNutrition(contributions, supplements)
      : false;
  }, []);

  // ==========================================================================
  // AI-5C — EFFECTIVE NUTRITION AI CLIENT STATE (the ONE shell decision owner)
  // ==========================================================================
  //
  // Previously the shell resolved a provider-derived capability set once and used it
  // directly as if it were entitlement. That conflated two different questions: it
  // could not tell "this deployment is Basic" from "no provider is configured", and
  // it silently reported both as one generic message.
  //
  // AI-5C composes them explicitly:
  //
  //     EFFECTIVE = PRODUCT ENTITLED (server-owned, read-only awareness)
  //              AND OPERATIONALLY READY (pre-existing provider surface)
  //
  // per feature, never OR. The product read comes from the read-only
  // `/api/nutrition/product-access` endpoint and is resolved through the unchanged
  // AI-5A contract; readiness still comes from `resolveNutritionAiCapabilities`
  // reading `/api/providers`, which this phase does not reinterpret.
  //
  // AWARENESS IS NOT AUTHORITY: this cached value is an in-memory UX optimization
  // only. It is never persisted, never sent back to the server, and never treated as
  // authorization. Every AI request still reaches the AI-5B gate, which resolves
  // product access from its own server-side configuration and denies a Basic
  // deployment independently — so a forged or stale `ai_advanced` belief here
  // changes nothing about what the server will do.
  //
  // LAZY: the product-status request happens only when the user actually loads the
  // Advanced Nutrition experience, never on ordinary startup or recipe browsing. A
  // page that never opens Advanced Nutrition performs no AI-5C request at all.
  // AI-5D SPLITS THE TWO LIFETIMES. Product access is deployment-scoped and stable,
  // so it stays cached. Operational readiness is DYNAMIC, so it is never cached
  // forever: it is re-read on demand and invalidated immediately on any relevant
  // text-runtime change.
  const nutritionProductReadRef = useRef<NutritionProductAccessRead | null>(null);
  const nutritionAiClientStateRef = useRef<NutritionAiClientState | null>(null);
  const nutritionRefreshingRef = useRef(false);
  // ONE monotonic sequencing authority for the initial load, an explicit Retry, and
  // every Provider-Settings-triggered refresh. There are deliberately no competing
  // counters: an older async completion can never overwrite a newer one.
  const nutritionRefreshGenerationRef = useRef(createNutritionRefreshSequencer());

  const publishNutritionAiPresentation = useCallback((state: NutritionAiClientState, refreshing: boolean) => {
    setNutritionAiPresentation({
      available: refreshing ? false : state.available,
      reason: refreshing
        ? NUTRITION_AI_REFRESHING_MESSAGE
        : nutritionAiUnavailableMessage(state.availability),
      refreshing,
      // Retry is offered only where it can actually help: a provider that may come
      // back, or a status we may not yet have verified. A definitive Basic product
      // answer is policy, not a transient failure, so it never offers Retry.
      canRetry: !refreshing && (state.availability === 'provider_unavailable' || state.availability === 'product_access_unverified'),
      advancedEditingAccess: state.productAccessIsAiAdvanced
        ? ('entitled' as const)
        : state.productAccessIsBasic
          ? ('basic' as const)
          : ('unknown' as const),
    });
  }, []);

  /**
   * The single refresh entry point. ALL of initial load, Retry, and
   * Provider-Settings invalidation funnel through here, so they share one
   * generation counter and cannot race each other.
   *
   * `reuseProductAccess` is the AI-5D distinction in one flag: an ordinary provider
   * recovery re-reads READINESS ONLY and reuses the known canonical product access,
   * while an explicit Retry after an unverified status re-reads product access too.
   */
  const runNutritionAiRefresh = useCallback(
    async (options: { reuseProductAccess: boolean }): Promise<void> => {
      const generation = nutritionRefreshGenerationRef.current.begin();
      nutritionRefreshingRef.current = true;

      const cachedProductAccess = nutritionProductReadRef.current;
      // Fail closed IMMEDIATELY, before any await: a known readiness-affecting
      // change must never leave AI executable against yesterday's answer. This is
      // what closes the stale-window on credential revocation.
      const currentState = nutritionAiClientStateRef.current;
      if (currentState !== null) publishNutritionAiPresentation(currentState, true);

      try {
        const state = await recomposeNutritionAiClientState(
          networkAdapter,
          options.reuseProductAccess && cachedProductAccess !== null ? cachedProductAccess : undefined,
        );
        // STALE COMPLETION GUARD: a newer refresh superseded this one, so this
        // result must not rewrite the ref, the presentation, or re-enable AI.
        if (!nutritionRefreshGenerationRef.current.isCurrent(generation)) return;
        // Only a RESOLVED product read may become the cached stable truth. Unknown
        // stays unknown and is deliberately not cached as a product answer.
        if (state.productAccessStatus.status === 'resolved') {
          nutritionProductReadRef.current = state.productAccessStatus;
        }
        nutritionAiClientStateRef.current = state;
        nutritionRefreshingRef.current = false;
        publishNutritionAiPresentation(state, false);
      } catch {
        if (!nutritionRefreshGenerationRef.current.isCurrent(generation)) return;
        nutritionRefreshingRef.current = false;
        const fallback = unresolvedNutritionAiClientState();
        nutritionAiClientStateRef.current = fallback;
        publishNutritionAiPresentation(fallback, false);
      }
    },
    [networkAdapter, publishNutritionAiPresentation],
  );
  ensureNutritionAccessForShisoRef.current = async () => {
    if (nutritionAiClientStateRef.current?.productAccessIsAiAdvanced === true) return;
    await runNutritionAiRefresh({ reuseProductAccess: false });
  };

  /**
   * AI-5D IMMEDIATE INVALIDATION on a readiness-affecting change.
   *
   * Called by Provider Settings when something that can change TEXT execution truth
   * changed. It carries NO secret and grants NO authority: it means only "the cached
   * nutrition operational-readiness result may now be stale".
   *
   * Crucially it does NOT trigger product-access resolution. If Advanced Nutrition
   * has never been opened there is no cached product truth and nothing is fetched —
   * the first entry into Advanced Nutrition still owns the lazy boundary. If the
   * known answer is Basic, a provider change cannot grant Advanced, so no readiness
   * request is made at all.
   */
  const invalidateNutritionReadiness = useCallback(() => {
    if (nutritionProductReadRef.current === null) return; // never resolved: stay lazy
    const cached = nutritionProductReadRef.current;
    const knownBasic = isBasicProductAccessRead(cached);
    if (knownBasic) return; // provider configuration cannot turn Basic into Advanced
    void runNutritionAiRefresh({ reuseProductAccess: true });
  }, [runNutritionAiRefresh]);

  /**
   * The user-triggered recovery control ("Retry AI availability").
   *
   * From a provider-unavailable state it reuses known canonical product access and
   * refreshes READINESS ONLY. From an unverified state it re-reads product access
   * first, stopping at Basic if that is what the server now says. It is never
   * offered for a definitive Basic product answer.
   */
  const handleRetryNutritionAiAvailability = useCallback(() => {
    if (nutritionRefreshingRef.current) return; // no duplicate refreshes
    const cached = nutritionProductReadRef.current;
    const knownAdvanced = cached !== null && isAiAdvancedProductAccessRead(cached);
    void runNutritionAiRefresh({ reuseProductAccess: knownAdvanced });
  }, [runNutritionAiRefresh]);

  /**
   * Projects the AND-composed effective availability into the EXISTING
   * operational `NutritionCapabilities` shape, so every existing AI port gates on
   * effective availability without any of them being rewritten.
   *
   * `deterministicReview` and `manualEditing` are literal `true` here because they
   * describe the deterministic ENGINE available in this build. PRODUCT entitlement
   * to open the Advanced workspace and edit USDA matches/portions is separate and
   * is derived from the server-owned product tier in the presentation state below.
   * Only the AI assistance layer is gated by provider readiness.
   */
  const toEffectiveNutritionCapabilities = useCallback(
    (effective: NutritionAiEffectiveCapabilities): NutritionCapabilities =>
      Object.freeze({
        tier: effective.aiInterpretation ? ('ai_advanced' as const) : ('basic' as const),
        deterministicReview: true as const,
        manualEditing: true as const,
        aiInterpretation: effective.aiInterpretation,
        aiCandidateOrchestration: effective.aiCandidateOrchestration,
        aiEstimation: effective.aiBoundedMassEstimation ? ('available' as const) : ('disabled' as const),
      }),
    [],
  );

  /**
   * The single centralized effective-capability decision every AI port gates on.
   *
   * AI-5D: this reads the CURRENT composed state at CALL time rather than capturing
   * a value, so a port can never execute against a stale readiness result, and it
   * fails closed whenever a refresh is in flight. It never re-derives availability
   * itself and never becomes an authority.
   */
  const currentEffectiveNutritionCapabilities = useCallback((): NutritionCapabilities => {
    if (nutritionRefreshingRef.current) {
      return toEffectiveNutritionCapabilities(UNAVAILABLE_EFFECTIVE_CAPABILITIES);
    }
    const state = nutritionAiClientStateRef.current;
    if (state === null) return toEffectiveNutritionCapabilities(UNAVAILABLE_EFFECTIVE_CAPABILITIES);
    return toEffectiveNutritionCapabilities(state.effectiveCapabilities);
  }, [toEffectiveNutritionCapabilities]);

  /** Async facade so existing AI ports keep their single-decision call shape. */
  const resolveEffectiveNutritionCapabilitiesOnce = useCallback(async (): Promise<NutritionCapabilities> =>
    currentEffectiveNutritionCapabilities(),
  [currentEffectiveNutritionCapabilities]);

  /**
   * The bounded presentation state handed to the Advanced Nutrition UI.
   *
   * Components receive the effective AI availability, a fixed bounded reason,
   * and the SEPARATE product entitlement for Advanced editing. They never call
   * the status endpoint, never import the application layer, never inspect the
   * environment, never infer BYOK, and never resolve entitlement themselves.
   *
   * Before the lazy read completes this is `unknown` rather than Basic, so the UI
   * cannot claim a product fact the server has not stated and cannot open the
   * paid Advanced workspace.
   */
  const [nutritionAiPresentation, setNutritionAiPresentation] = useState<{
    readonly available: boolean;
    readonly reason: string | null;
    readonly refreshing: boolean;
    readonly canRetry: boolean;
    readonly advancedEditingAccess: 'unknown' | 'basic' | 'entitled';
  }>(() => {
    const initial = unresolvedNutritionAiClientState();
    return {
      available: initial.available,
      reason: nutritionAiUnavailableMessage(initial.availability),
      refreshing: false,
      canRetry: true,
      advancedEditingAccess: 'unknown',
    };
  });

  /**
   * The Advanced Nutrition user-triggered boundary.
   *
   * Entering the experience loads the lazy USDA bundle AND resolves AI-5C client
   * state. This is the ONLY trigger, which is what keeps the product-status request
   * off the ordinary startup path. Readiness resolution failures are contained: the
   * bundle still loads and deterministic/manual nutrition is unaffected.
   */
  const handleLoadAdvancedNutritionBundle = useCallback(() => {
    advancedNutritionBundle.load();
    // AI-5D: entering Advanced Nutrition owns the lazy product-access boundary. On a
    // SECOND entry the stable product read is reused, so re-entering never re-asks
    // the product-status endpoint for an already-known answer.
    const cached = nutritionProductReadRef.current;
    const knownAdvanced = cached !== null && isAiAdvancedProductAccessRead(cached);
    void runNutritionAiRefresh({ reuseProductAccess: knownAdvanced });
  }, [advancedNutritionBundle, runNutritionAiRefresh]);

  /**
   * Lightweight product-tier read used only to decide whether Basic or Advanced
   * UI may be offered. It never loads the USDA bundle and never probes a
   * provider; it reuses the same server-owned product access endpoint and cached
   * decision.
   */
  const handleResolveAdvancedEditingAccess = useCallback(() => {
    if (nutritionRefreshingRef.current) return;
    if (nutritionProductReadRef.current !== null) return;
    void runNutritionAiRefresh({ reuseProductAccess: false });
  }, [runNutritionAiRefresh]);

  // Optional AI-assisted USDA resolution port. This shell owns the network +
  // application layer; the Advanced Nutrition UI receives ONLY this bounded port
  // (it never imports the application layer). Advisory only: the resolver sends
  // bounded unresolved-ingredient text and returns deterministic local candidates.
  // AI-1 activates the LIVE canonical semantic path: bounded ingredient rows ->
  // canonical interpretation route -> client re-sanitization -> deterministic
  // source reconciliation -> the SAME deterministic resolvers.
  const handleResolveAdvancedNutritionAi: AdvancedNutritionAiResolveHandler = async ({
    session,
    rows,
    adapted,
    issueKinds,
    liveRows,
    state,
    recipe,
    orchestration,
  }) => {
    // Phase 9B-3C: build the WHOLE-recipe semantic source from the authored
    // recipe and the SAME deterministic adapter the card already used, so the
    // requested line references are the exact canonical ones — never fabricated.
    // Every authored ingredient goes in ORIGINAL order, and the complete bounded
    // instruction list is included: whole-recipe interpretation reasons over the
    // instructions, so sending only the exception rows would discard that context.
    let wholeRecipe: WholeRecipeSemanticSource | undefined;
    if (recipe !== undefined) {
      const ingredients = recipe.ingredients
        .map((ingredient) => ingredient.original ?? ingredient.name ?? '')
        .map((original) => original.trim())
        .filter((original) => original.length > 0);
      const targetLineRefs = rows
        .map((row) => row.line_ref)
        .filter((lineRef): lineRef is string => typeof lineRef === 'string' && lineRef.length > 0);
      if (ingredients.length > 0 && targetLineRefs.length > 0) {
        wholeRecipe = {
          recipe: { ingredients: ingredients.map((name) => ({ name })) },
          instructions: recipe.instructions.map((step) => ({ text: step.text })),
          targets: targetLineRefs.map((line_ref) => ({ line_ref })),
        };
      }
    }
    return resolveUnresolvedRowsWithAi({
      network: networkAdapter,
      session,
      rows,
      adapted,
      issueKinds,
      liveRows,
      state,
      capabilities: await resolveEffectiveNutritionCapabilitiesOnce(),
      liveCanonicalInterpretation: true,
      // AN-ARCH-1: ONLY the explicit Generate operation authorizes a validated
      // AI semantic match to remain automatic. The manual AI-help action keeps
      // the conservative below-threshold offer contract unchanged.
      ...(orchestration === 'generate' ? { acceptValidatedSemanticMatches: true } : {}),
      ...(wholeRecipe !== undefined ? { wholeRecipe } : {}),
    });
  };

  /**
   * AI-FIRST GENERATE — the experimental two-pass workflow.
   *
   * ONE explicit Generate action. Pass 1 is the released whole-recipe semantic
   * route. The browser then performs bounded full-catalog USDA discovery and
   * sends the ACTUAL candidate descriptions to the pass-2 evaluation route. The
   * returned opaque refs are resolved against the SAME local session and every
   * selection is re-authenticated before the existing card merge sees it.
   *
   * No third pass, no hidden retry, no fallback to the legacy AI resolver.
   */
  const handleResolveAdvancedNutritionAiFirst: AdvancedNutritionAiResolveHandler = async ({
    session,
    rows,
    adapted,
    recipe,
    signal,
  }) => {
    let wholeRecipe: WholeRecipeSemanticSource | undefined;
    if (recipe !== undefined) {
      const ingredients = recipe.ingredients
        .map((ingredient) => ingredient.original ?? ingredient.name ?? '')
        .map((original) => original.trim())
        .filter((original) => original.length > 0);
      const targetLineRefs = rows
        .map((row) => row.line_ref)
        .filter((lineRef): lineRef is string => typeof lineRef === 'string' && lineRef.length > 0);
      if (ingredients.length > 0 && targetLineRefs.length > 0) {
        wholeRecipe = {
          recipe: { ingredients: ingredients.map((name) => ({ name })) },
          instructions: recipe.instructions.map((step) => ({ text: step.text })),
          targets: targetLineRefs.map((line_ref) => ({ line_ref })),
        };
      }
    }
    return resolveWithAiFirst({
      network: networkAdapter,
      session,
      rows,
      adapted,
      capabilities: await resolveEffectiveNutritionCapabilitiesOnce(),
      ...(recipe !== undefined ? { recipe } : {}),
      ...(wholeRecipe !== undefined ? { wholeRecipe } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
  };

  /**
   * ASA-06-F1 cooking-adjustment evaluation for the explicit Analyze with SHISO
   * pass and SHISO conversations. ONE bounded request to the selected culinary
   * model when available; never assigns a local rule-based percentage. When a
   * model is unavailable, cooking-relevant lines are recorded ONLY as an
   * explicit unresolved-retention limitation (partial coverage, no percentage).
   * Never applies or saves by itself.
   */
  const handleEvaluateAdvancedNutritionCooking = useCallback(async ({
    session,
    adapted,
    state,
    recipe,
    signal,
    targetLineRefs,
  }: Parameters<AdvancedNutritionCookingAdjustmentHandler>[0]): ReturnType<AdvancedNutritionCookingAdjustmentHandler> => {
    let aiResult;
    try {
      aiResult = await requestCookingAdjustmentProposals({
        network: networkAdapter,
        recipe,
        session,
        adapted,
        state,
        capabilities: await resolveEffectiveNutritionCapabilitiesOnce(),
        ...(signal !== undefined ? { signal } : {}),
        ...(targetLineRefs !== undefined ? { targetLineRefs } : {}),
      });
    } catch {
      aiResult = {
        ok: false as const,
        message: 'SHISO culinary model is unavailable; no cooking-retention percentage was estimated.',
        aiAttempted: false,
        code: 'unavailable',
      };
    }
    if (aiResult.ok === true) {
      return {
        ok: true,
        proposals: aiResult.proposals,
        message: aiResult.message,
        aiAttempted: aiResult.aiAttempted,
      };
    }
    // A malformed/invalid model response fails closed; it is never replaced by a
    // rule-based or alternate-provider estimate.
    if (aiResult.code !== 'unavailable' && aiResult.code !== 'rate_limited') {
      return {
        ok: false,
        message: aiResult.message,
        aiAttempted: aiResult.aiAttempted,
        ...(aiResult.code !== undefined ? { code: aiResult.code } : {}),
      };
    }
    const allTargets = buildResolvedCookingLineTargets({ session, adapted, state })
      .filter((target) => target.has_cooking_decision !== true);
    const authorized = targetLineRefs !== undefined ? new Set(targetLineRefs) : null;
    const targets = authorized === null
      ? allTargets
      : allTargets.filter((target) => authorized.has(target.line_ref));
    const unresolved = buildUnresolvedCookingRetentionFallbackProposals({ recipe, targets });
    if (unresolved.length === 0) {
      return {
        ok: true,
        proposals: Object.freeze([]),
        message: `${aiResult.message} No cooking-retention candidate line was identified; the authored quantities remain unchanged.`,
        aiAttempted: aiResult.aiAttempted,
      };
    }
    return {
      ok: true,
      proposals: unresolved,
      message: `${aiResult.message} Cooking retention is recorded as unresolved for ${unresolved.length} line${unresolved.length === 1 ? '' : 's'}; no percentage was estimated.`,
      aiAttempted: aiResult.aiAttempted,
    };
  }, [networkAdapter, resolveEffectiveNutritionCapabilitiesOnce]);

  /** ASA-06-F1: bounded culinary-model cooking proposals for the independent SHISO review owner. */
  const requestIndependentShisoNutritionCookingProposals = useCallback(async (input: {
    readonly signal?: AbortSignal;
    readonly targetLineRefs?: readonly string[];
  }): Promise<import('./core/shiso/protocol').ShisoCookingRetentionProposalOutcome> => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    if (controller === null || currentRecipe === null || !sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)) {
      return {
        ok: false,
        message: 'No current SHISO nutrition review is available for cooking-retention analysis.',
        aiAttempted: false,
        code: 'no_active_review',
      };
    }
    const adaptation = adaptRecipe(controller.recipe);
    if (!adaptation.ok) {
      return {
        ok: false,
        message: 'This recipe could not be read for cooking-retention analysis.',
        aiAttempted: false,
        code: 'invalid_recipe',
      };
    }
    const state = controller.getState();
    if (state.recipeKey !== adaptation.recipe.recipe_key || state.sessionIdentity === null) {
      return {
        ok: false,
        message: 'The recipe or review changed; stale cooking-retention analysis was discarded.',
        aiAttempted: false,
        code: 'stale_recipe',
      };
    }
    const supportsBinding = typeof controller.getCookingEvidenceBinding === 'function';
    const bindingBefore = supportsBinding ? controller.getCookingEvidenceBinding!() : null;
    const outcome = await handleEvaluateAdvancedNutritionCooking({
      session: controller.session,
      adapted: adaptation.recipe.adapted,
      state,
      recipe: controller.recipe,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(input.targetLineRefs !== undefined ? { targetLineRefs: input.targetLineRefs } : {}),
    });
    if (outcome.code === 'invalid_target') {
      return {
        ok: false,
        message: outcome.message,
        aiAttempted: outcome.aiAttempted === true,
        code: 'invalid_target',
      };
    }
    if (supportsBinding) {
      const afterController = shisoNutritionReviewRef.current;
      const afterRecipe = shisoSelectedRecipeForReviewRef.current;
      const sameOwner = afterController === controller
        && afterRecipe !== null
        && sameCanonicalRecipeIdentity(controller.recipe, afterRecipe);
      const bindingAfter = sameOwner ? controller.getCookingEvidenceBinding!() : null;
      if (
        bindingBefore === null ||
        !sameOwner ||
        bindingAfter === null ||
        !sameCookingEvidenceBinding(bindingBefore, bindingAfter)
      ) {
        return {
          ok: false,
          message: 'The recipe, review, source, or Vault evidence changed while the culinary estimate was running; the obsolete estimate was discarded and nothing was applied or saved.',
          aiAttempted: outcome.aiAttempted === true,
          code: 'stale_evidence',
        };
      }
    }
    return {
      ok: outcome.ok,
      ...(outcome.proposals !== undefined ? { proposals: outcome.proposals } : {}),
      message: outcome.message,
      aiAttempted: outcome.aiAttempted === true,
      ...(outcome.ok ? {} : { code: outcome.code ?? 'cooking_unavailable' }),
    };
  }, [handleEvaluateAdvancedNutritionCooking]);

  const applyIndependentShisoNutritionCookingBatch = useCallback(async (input: {
    readonly proposals: readonly import('./core/shiso/protocol').ShisoCookingBatchProposal[];
    readonly expectedTargetRefs: readonly string[];
    readonly expectedEvidenceBinding?: import('./core/shiso/cookingEvidenceBinding').ShisoCookingEvidenceBinding;
  }): Promise<import('./core/shiso/protocol').ShisoCookingBatchOutcome> => {
    const controller = shisoNutritionReviewRef.current;
    const currentRecipe = shisoSelectedRecipeForReviewRef.current;
    if (controller === null || currentRecipe === null || !sameCanonicalRecipeIdentity(controller.recipe, currentRecipe)) {
      return {
        ok: false,
        applied: [],
        summary: 'No current SHISO nutrition review is available for that cooking adjustment.',
        recalculation: 'absent',
        working_unsaved: false,
        code: 'no_active_review',
      };
    }
    return controller.applyCookingAdjustmentBatch(input);
  }, []);

  /**
   * AN-WEB-1 — explicit external nutrition research.
   *
   * The application transport re-validates every returned source-backed
   * contribution against the exact requested lines. Evidence remains an OFFER
   * until the user accepts it in Advanced Nutrition.
   */
  /**
   * SINC-2 — explicit USDA Branded Foods lookup.
   *
   * Only the selected food term leaves the browser. The server owns the USDA
   * key and returns validated source snapshots. Nothing is applied here.
   */
  const handleSearchBrandedFoods: AdvancedNutritionBrandedLookupHandler = async ({
    lineRef,
    query,
    signal,
  }) => {
    const result = await requestUsdaBrandedFoodLookup({
      network: networkAdapter,
      lineRef,
      query,
      ...(signal !== undefined ? { signal } : {}),
    });
    if (result.ok !== true) {
      return {
        ok: false,
        code: result.code,
        message: result.message,
        ...(result.retryAfterSeconds !== undefined ? { retryAfterSeconds: result.retryAfterSeconds } : {}),
      };
    }
    return {
      ok: true,
      message: result.message,
      candidates: result.candidates,
      cacheStatus: result.cacheStatus,
      retrievedAt: result.retrievedAt,
    };
  };

  const handleResearchAdvancedNutritionAi: AdvancedNutritionResearchHandler = async ({
    targets,
    lineRefs,
    lineTextByRef,
    signal,
  }) => {
    const result = await requestNutritionWebResearch({
      network: networkAdapter,
      targets,
      lineRefs,
      lineTextByRef,
      ...(signal !== undefined ? { signal } : {}),
    });
    if (result.ok !== true) {
      return {
        ok: false,
        code: result.code,
        message: result.message,
        skipped: result.skipped,
      };
    }
    const contributionByRef = new Map(result.contributions.map((entry) => [entry.line_ref, entry]));
    const offers = result.evidence.map((evidence) => {
      const contribution = contributionByRef.get(evidence.line_ref);
      return {
        line_ref: evidence.line_ref,
        ingredient: contribution?.ingredient ?? evidence.food_identity,
        source_title: evidence.source_title,
        source_url: evidence.source_url,
        quantity_basis: evidence.quantity_basis,
        classification: 'source_backed' as const,
        nutrients: evidence.nutrients,
        limitations: evidence.limitations,
      };
    });
    return {
      ok: true,
      message: result.message,
      contributions: result.contributions,
      offers,
      skipped: result.skipped,
    };
  };

  /**
   * AI-3 PRODUCTION COMPOSITION OWNER — bounded mass estimates.
   *
   * This is a THIN adapter. It does not parse, hash, build a provider payload,
   * implement eligibility, compute a midpoint, dispatch a selection or persist.
   * All of that lives in `requestAiMassEstimateOffers` and the Phase-4/session
   * evidence owner it calls.
   *
   * Capability: the adapter gates FIRST. A Basic tier costs zero provider calls.
   */
  const handleEstimateMassesWithAi: AdvancedNutritionAiEstimateHandler = useCallback(
    async ({ state, lines, servings, request_token }) => {
      const session = advancedNutritionBundle.session;
      if (session === null || session === undefined) {
        return { ok: true, offers: [], refused: [], message: 'Advanced Nutrition is still loading.' };
      }
      try {
        return await requestAiMassEstimateOffers({
          state,
          lines,
          // The shell's single centralized EFFECTIVE capability decision (AI-5C:
          // product entitled AND operationally ready), used verbatim. The adapter
          // has no other way to learn availability, and it must never re-derive it.
          capabilities: await resolveEffectiveNutritionCapabilitiesOnce(),
          session,
          transport: {
            request: async (request) => {
              const response = await networkAdapter.post<{
                ok?: boolean;
                request_id?: string;
                estimates?: ReadonlyArray<Record<string, unknown>>;
                code?: string;
              }>(
                AI_ESTIMATE_ENDPOINT,
                request,
                await buildAiSelectionRequestOptions(),
              );
              const data = response.data;
              if (response.ok !== true || data?.ok !== true) {
                return { ok: false, code: data?.code };
              }
              return {
                ok: true,
                request_id: data.request_id,
                estimates: (data.estimates ?? []) as ReadonlyArray<Record<string, unknown>>,
              };
            },
          },
        });
      } catch {
        return { ok: true, offers: [], refused: [], message: 'AI estimate failed.' };
      }
    },
    [advancedNutritionBundle.session, networkAdapter, resolveEffectiveNutritionCapabilitiesOnce],
  );

  /**
   * NUT-INTEL-01 — Tier-C unresolved-line nutrient estimation.
   *
   * This is a thin shell adapter over the EXISTING whole-recipe AI estimate
   * route. It gates on the SAME composed effective AI interpretation capability
   * as the AI-first analysis, performs no direct fetch, receives no credential,
   * and returns only validated `ai_estimate` contributions for the exact lines
   * the review still reports unresolved. The card owns combination, review and
   * the existing Apply/standing-save boundary.
   */
  const handleEstimateNutrientsWithAi: AdvancedNutritionNutrientEstimateHandler = useCallback(
    async ({ recipe, unresolvedLineRefs, signal }) => {
      const readiness = nutritionAiClientStateRef.current;
      if (
        nutritionRefreshingRef.current ||
        readiness === null ||
        readiness.effectiveCapabilities.aiInterpretation !== true
      ) {
        return {
          ok: false,
          code: 'unavailable',
          message: 'SHISO nutrition estimation is unavailable. The deterministic review is unchanged.',
        };
      }
      try {
        return await requestUnresolvedNutrientEstimates({
          network: networkAdapter,
          recipe,
          unresolvedLineRefs,
          ...(signal !== undefined ? { signal } : {}),
        });
      } catch {
        return {
          ok: false,
          code: 'unavailable',
          message: 'SHISO nutrition estimation is unavailable. The deterministic review is unchanged.',
        };
      }
    },
    [networkAdapter],
  );

  /**
   * The AI-4D2 EXPLICIT recipe-context REVIEW port.
   *
   * Called ONLY from the review control the user clicks. It performs the two-step
   * chain (one provider interpretation, then deterministic reconciliation) and
   * returns an INERT review session with an empty decision overlay: nothing is
   * accepted here, and no nutrition state is touched.
   *
   * `recipeInstance` is an opaque memory-only token minted per review session. It
   * is not a path, URL or recipe id, and it is never persisted.
   *
   * Capability (AI-5C): the adapter gates FIRST on the composed EFFECTIVE
   * `aiRecipeContextReview` bit — product entitlement AND compatible text-AI
   * operational readiness — so a Basic deployment, an unready provider, or an
   * unverifiable product status all cost zero provider calls, exactly like every
   * other AI surface in this shell.
   */
  const handleReviewRecipeContextWithAi: AdvancedNutritionRecipeContextReviewHandler = useCallback(
    async ({ recipe: target }) => {
      // AI-5D: gate on the CURRENT composed per-feature bit, read at call time so a
      // stale closure can never authorize a review after invalidation.
      const state = nutritionAiClientStateRef.current;
      const reviewAvailable =
        !nutritionRefreshingRef.current &&
        state !== null &&
        state.effectiveCapabilities.aiRecipeContextReview;
      if (!reviewAvailable) {
        return {
          ok: false,
          message: "Recipe context review isn't available right now.",
        };
      }
      try {
        // The same AI selection headers every other text AI surface sends.
        const options = await buildAiSelectionRequestOptions();
        return await requestRecipeContextReview({
          network: networkAdapter,
          source: {
            recipe: {
              title: target.title,
              servings: target.servings,
              ingredients: target.ingredients.map((ingredient) => ({
                original: ingredient.original ?? ingredient.name ?? '',
                name: ingredient.name,
              })),
            },
            instructions: target.instructions.map((step) => ({ text: step.text })),
            recipeInstance: createRecipeContextInstanceToken(),
          },
          requestId: createRecipeContextRequestId(),
          headers: options.headers,
          signal: options.signal,
        });
      } catch {
        return {
          ok: false,
          message: "Recipe context review isn't available right now.",
        };
      }
    },
    [networkAdapter, currentEffectiveNutritionCapabilities]
  );

  // Save or Create a Vault Note (e.g. ingredient or technique created from wikilink modal)
  const handleSaveNoteToVault = async (note: VaultNote) => {
    const active = activeVaultRef.current;
    const session = active.session;
    if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(session)) return;

    setNotes((prev) => {
      const idx = prev.findIndex((n) => n.id === note.id || n.fileName.toLowerCase() === note.fileName.toLowerCase());
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = note;
        return next;
      }
      return [note, ...prev];
    });

    if (active.handle) {
      const lease = vaultAuthority.beginWrite(session);
      if (!lease) return;
      try {
        const fileName = note.fileName.endsWith('.md') ? note.fileName : `${note.fileName}.md`;
        let targetDir = active.handle;
        try {
          targetDir = await active.handle.getDirectoryHandle('Notes', { create: true });
        } catch {
          targetDir = active.handle;
        }
        const fileHandle = await targetDir.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(note.rawMarkdown);
        await writable.close();
        if (vaultAuthority.isCurrent(session)) vaultAuthority.markCollectionChanged(session);
      } catch (err) {
        if (vaultAuthority.isCurrent(session) && !vaultAuthority.writesBlocked()) {
          console.warn('Could not write note to vault filesystem:', err);
        }
      } finally {
        lease.release();
      }
    }
  };

  // Delete Recipe
  const handleDeleteRecipe = async (recipeToDelete: ObsidianRecipe) => {
    if (isBuiltInRecipe(recipeToDelete)) return;
    const active = activeVaultRef.current;
    const session = active.session;
    if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(session)) return;
    // Write FIRST: only remove from state after the vault delete succeeds (defect C).
    if (active.adapter) {
      const lease = vaultAuthority.beginWrite(session);
      if (!lease) return;
      try {
        await deleteRecipeWithVaultAdapter(active.adapter, recipeToDelete);
      } catch (err) {
        if (vaultAuthority.isCurrent(session)) {
          // The disk delete failed: do NOT claim it was deleted. Keep prior state.
          reportVaultError('delete', recipeToDelete.title || 'recipe', err);
        }
        return;
      } finally {
        lease.release();
      }
    }
    if (!vaultAuthority.isCurrent(session)) return;
    if (active.adapter) vaultAuthority.markCollectionChanged(session);
    // Remove by canonical vault-path identity, never basename (defect B).
    setPersonalRecipes((prev) => removeCanonicalRecipe(prev, recipeToDelete));
    setSelectedRecipe((prev) => (prev && sameCanonicalRecipeIdentity(prev, recipeToDelete) ? null : prev));
    if (cookingRecipeRef.current && sameCanonicalRecipeIdentity(cookingRecipeRef.current.recipe, recipeToDelete)) {
      cookingRecipeRef.current = null;
      setCookingRecipe(null);
    }
    markImageMutation();
  };

  // Start Cooking Mode. The ref makes the change visible synchronously to the
  // ACI-05 kitchen capability without changing the existing modal flow.
  const setCookingMode = (next: { recipe: ObsidianRecipe; servings: number } | null) => {
    cookingRecipeRef.current = next;
    setCookingRecipe(next);
  };
  const handleStartCooking = (recipe: ObsidianRecipe, servings?: number) => {
    setCookingMode({
      recipe,
      servings: servings || recipe.servings || 4,
    });
  };

  // Add Timer — single global entry point used by Recipe Detail, Cooking Mode,
  // the custom timer UI and the ACI-05 kitchen capability. `semanticKey` (from
  // Cooking Mode) makes a repeat start RESTART/REPLACE the same step timer.
  const setTimersAndRef = (next: ActiveTimer[]) => {
    activeTimersRef.current = next;
    setActiveTimers(next);
  };
  const startKitchenTimer = (
    recipeTitle: string,
    minutes: number,
    label: string,
    semanticKey?: string,
  ): ActiveTimer => {
    const now = Date.now();
    const totalSecs = Math.round(minutes * 60);
    const newTimer = createTimer(
      {
        id: `${now}-${Math.random()}`,
        recipeTitle,
        label,
        totalSeconds: totalSecs,
        createdAt: now,
        semanticKey,
      },
      now
    );
    const next = upsertTimer(activeTimersRef.current, newTimer, semanticKey);
    setTimersAndRef(next);
    return next.find((timer) => timer.id === newTimer.id || (semanticKey && timer.semanticKey === semanticKey)) ?? newTimer;
  };
  const handleStartTimer = (recipeTitle: string, minutes: number, label: string, semanticKey?: string) => {
    startKitchenTimer(recipeTitle, minutes, label, semanticKey);
  };

  const handleToggleTimer = (id: string) => {
    const now = Date.now();
    setTimersAndRef(
      activeTimersRef.current.map((t) => (t.id === id ? (t.isRunning ? pauseTimer(t, now) : resumeTimer(t, now)) : t)),
    );
  };

  const handleDeleteTimer = (id: string) => {
    setTimersAndRef(activeTimersRef.current.filter((t) => t.id !== id));
  };

  const handleAddCustomTimer = () => {
    const minStr = prompt('Enter timer duration in minutes:', '10');
    if (!minStr) return;
    const mins = parseFloat(minStr);
    if (!isNaN(mins) && mins > 0) {
      handleStartTimer('Kitchen Timer', mins, `${mins} min timer`);
    }
  };

  // Authoritative committed PERSONAL recipe state (updated only after successful
  // writes and vault loads). Built-ins are intentionally absent: no write path may
  // ever rebase or persist a built-in original.
  const committedRecipesRef = useRef<ObsidianRecipe[]>([]);

  // Keep synchronous mirrors so toggles never read a stale closure.
  const recipesRef = useRef(recipes);
  const personalRecipesRef = useRef<ObsidianRecipe[]>(personalRecipes);
  const notesRef = useRef<VaultNote[]>(notes);
  const starterOverridesRef = useRef<Record<string, Partial<ObsidianRecipe>>>({});
  useEffect(() => {
    personalRecipesRef.current = personalRecipes;
  }, [personalRecipes]);
  useEffect(() => {
    notesRef.current = notes;
  }, [notes]);
  useEffect(() => {
    starterOverridesRef.current = starterOverrides;
  }, [starterOverrides]);
  useEffect(() => {
    recipesRef.current = recipes;
  }, [recipes]);
  const nutritionAuthorityRecipeIdentityRef = useRef('');
  useEffect(() => {
    const nextIdentity = selectedRecipe === null ? '' : recipeIdentityOf(selectedRecipe);
    if (nextIdentity !== nutritionAuthorityRecipeIdentityRef.current) {
      nutritionAuthorityRecipeIdentityRef.current = nextIdentity;
      shisoLifecycleEpochRef.current += 1;
      nutritionWriteAuthorityRef.current = null;
    }
    selectedRecipeRef.current = selectedRecipe;
    // Global/create SHISO never adopts an ambient selected recipe. An explicit
    // in-conversation selection sets the SHISO ref directly and is preserved.
    if (shiso.source === 'global' || shiso.source === 'create') return;
    if (
      selectedRecipe !== null &&
      (shisoSelectedRecipeForReviewRef.current === null || !sameCanonicalRecipeIdentity(shisoSelectedRecipeForReviewRef.current, selectedRecipe))
    ) {
      shisoSelectedRecipeForReviewRef.current = selectedRecipe;
      shisoNutritionReviewRef.current = null;
    }
  }, [selectedRecipe, shiso.source]);

  // Assistant Save authorization must use the live recipe authority, not the
  // optional display recipe prop. General/create SHISO deliberately renders with
  // no recipe context; an ambient selected recipe must NOT become an implicit
  // SHISO binding. Only an explicit selection inside the conversation counts.
  const shisoSourceRef = useRef(shiso.source);
  shisoSourceRef.current = shiso.source;

  const getShisoSaveAuthorizationRecipe = useCallback(() => {
    const working = shisoWorkingRecipeRef.current;
    const active = resolveShisoBoundRecipe(shisoSourceRef.current, shisoSelectedRecipeForReviewRef.current, selectedRecipeRef.current);
    // A working copy belongs to its recipe/nutrition context. Global/create
    // conversations never inherit it as ambient save authority, and a hidden
    // draft for another recipe must never issue an authorization for itself.
    if (
      working?.base &&
      shisoAllowsAmbientRecipe(shisoSourceRef.current) &&
      active !== null &&
      sameCanonicalRecipeIdentity(working.base, active)
    ) {
      return working.base;
    }
    return active;
  }, []);

  // R2 image generation uses the canonical recipe, never an unsaved working copy.
  // This keeps generation/save bound to the Markdown whose hash was previewed.
  const getShisoImageRecipe = useCallback(() => {
    return resolveShisoBoundRecipe(shisoSourceRef.current, shisoSelectedRecipeForReviewRef.current, selectedRecipeRef.current);
  }, []);
  const getShisoImageRecipeById = useCallback((recipeId: string) => {
    return recipesRef.current.find((candidate) => candidate.id === recipeId) ?? null;
  }, []);

  // SHISO agent foundation: one application-owned, read-only Vault capability
  // object. It reads the live App refs, so a Vault transition is immediately
  // reflected and any retained recipe selection is invalidated by session id.
  const shisoVaultCapabilities = useMemo(() => createShisoVaultCapability({
    getRecipes: () => recipesRef.current,
    getNoteCount: () => notesRef.current.length,
    getIdentity: () => ({
      id: `vault-session:${activeVaultRef.current.session.id}`,
      source: activeVaultRef.current.session.kind === 'uploaded' || vaultStatus.accessType === 'uploaded_folder'
        ? 'imported'
        : vaultStatus.connectionState === 'connected' || vaultStatus.isConnected
          ? 'personal'
          : 'starter',
    }),
    // Lifecycle identity changes at transition initiation AND completion. It is
    // read live from the existing Vault session authority, never cached in a
    // render closure, so an in-flight Vault-dependent operation can revalidate
    // the exact live context before publication.
    getLifecycleId: () => {
      const session = activeVaultRef.current.session;
      const transition = vaultAuthority.pendingTransition();
      return `vault-session:${session.id}:transition:${transition?.id ?? 0}`;
    },
    onSelectRecipe: (recipe) => {
      selectedRecipeRef.current = recipe;
      shisoSelectedRecipeForReviewRef.current = recipe;
      shisoNutritionReviewRef.current = null;
      setSelectedRecipe(recipe);
      setVaultView('all');
    },
    assessImageHealth: async (recipe, signal) => {
      if (signal?.aborted) return null;
      return assessRecipeImageHealth({ image: recipe.image }, { asset: imageService.asset });
    },
  }), [vaultStatus.accessType, vaultStatus.connectionState, vaultStatus.isConnected, imageService]);
  const handleShisoVaultRecipeSelected = useCallback((recipeId: string) => {
    const selected = recipesRef.current.find((entry) => entry.id === recipeId) ?? (() => {
      // The capability seam used by the real-App integration tests can
      // represent a connected Vault before the gallery state has been
      // hydrated. Reconstruct only the bounded application recipe projection
      // so the normal RecipeDetail/AdvancedNutritionCard owner is mounted;
      // this is never a filesystem read or a second nutrition engine. The
      // production capability's source callback supplies the canonical object
      // in the normal path.
      const detail = (shisoVaultCapabilityOverride ?? shisoVaultCapabilities).getRecipe(recipeId);
      if (detail === null) return undefined;
      const difficulty = detail.difficulty === 'Medium' || detail.difficulty === 'Hard' ? detail.difficulty : 'Easy';
      const rating = Number(detail.metadata['rating'] ?? 0);
      return {
        id: detail.id,
        fileName: detail.file_name,
        filePath: detail.file_path,
        rawMarkdown: '',
        title: detail.title,
        tags: [...detail.tags],
        category: detail.category,
        cuisine: detail.cuisine,
        ...(detail.servings !== null ? { servings: detail.servings } : {}),
        ...(detail.description ? { description: detail.description } : {}),
        ...(detail.metadata['prep_time'] ? { prepTime: detail.metadata['prep_time'] } : {}),
        ...(detail.metadata['cook_time'] ? { cookTime: detail.metadata['cook_time'] } : {}),
        ...(detail.metadata['total_time'] ? { totalTime: detail.metadata['total_time'] } : {}),
        difficulty,
        rating: Number.isFinite(rating) ? rating : 0,
        ingredients: detail.ingredients.map((ingredient) => ({
          original: ingredient.text,
          name: ingredient.name,
          ...(ingredient.amount !== undefined ? { amount: ingredient.amount } : {}),
          ...(ingredient.unit !== undefined ? { unit: ingredient.unit } : {}),
          ...(ingredient.preparation !== undefined ? { note: ingredient.preparation } : {}),
        })),
        instructions: detail.instructions.map((step, index) => ({ stepNumber: index + 1, text: step.text })),
        callouts: [],
        dataviewFields: { ...detail.metadata },
        wikilinks: [],
      } satisfies ObsidianRecipe;
    })();
    if (selected !== undefined) {
      selectedRecipeRef.current = selected;
      shisoSelectedRecipeForReviewRef.current = selected;
      shisoNutritionReviewRef.current = null;
      setSelectedRecipe(selected);
      setVaultView('all');
    }
  }, [shisoVaultCapabilityOverride, shisoVaultCapabilities]);
  // UI-01: the full-page Recipe Grabber workspace owns the main view while
  // the shell (desktop rail / mobile navigation / header) remains mounted.
  // Opening it cleanly closes other full-page routes, filters and menus.
  const openRecipeGrabber = useCallback((initialUrl?: string) => {
    setGrabberInitialUrl(initialUrl ?? '');
    setIsGrabberOpen(true);
    setIsVaultIntelligenceOpen(false);
    setVaultIntelligenceRecipeId(null);
    setIsEditorOpen(false);
    setEditingRecipe(null);
    setIsMoreOpen(false);
    setIsFilterOpen(false);
  }, []);
  const closeRecipeGrabber = useCallback(() => {
    setIsGrabberOpen(false);
    setGrabberInitialUrl('');
  }, []);

  // UI-02: the full-page Recipe Editor & Creation workspace owns the main view
  // while the shell (desktop rail / mobile navigation / header) stays mounted.
  // New Recipe, Edit Recipe and imported-draft entry points all use this same
  // route; Cancel/Back simply return to the originating shell context without
  // writing anything. The working draft remains intact across failed saves.
  const closeRecipeEditor = useCallback(() => {
    setIsEditorOpen(false);
    setEditingRecipe(null);
  }, []);
  const openRecipeEditor = useCallback((recipe: ObsidianRecipe | null = null) => {
    setIsGrabberOpen(false);
    setGrabberInitialUrl('');
    setIsVaultIntelligenceOpen(false);
    setVaultIntelligenceRecipeId(null);
    setEditingRecipe(recipe);
    setIsEditorOpen(true);
    setIsMoreOpen(false);
    setIsFilterOpen(false);
  }, []);

  // CKI-02: the full-page Vault Intelligence workspace owns the main view. The
  // shell (desktop rail / mobile navigation / header) stays mounted around it.
  // Opening from a recipe selects that recipe in Recovery; opening from global
  // navigation starts at Overview. Nothing here mutates a recipe or selection.
  const openVaultIntelligence = useCallback((recipeId: string | null = null) => {
    setIsGrabberOpen(false);
    setGrabberInitialUrl('');
    setVaultIntelligenceRecipeId(recipeId);
    setIsVaultIntelligenceOpen(true);
    setIsEditorOpen(false);
    setEditingRecipe(null);
    setIsMoreOpen(false);
    setIsFilterOpen(false);
  }, []);
  const closeVaultIntelligence = useCallback(() => {
    setIsVaultIntelligenceOpen(false);
    setVaultIntelligenceRecipeId(null);
  }, []);
  const openRecipeFromVaultIntelligence = useCallback((recipeId: string) => {
    const target = recipesRef.current.find((entry) => entry.id === recipeId);
    if (!target) return;
    setIsVaultIntelligenceOpen(false);
    setVaultIntelligenceRecipeId(null);
    setSelectedRecipe(target);
    setVaultView('all');
    setActiveTab('grid');
  }, []);

  const favoriteOperationIdRef = useRef<Map<string, number>>(new Map());
  const ratingOperationIdRef = useRef<Map<string, number>>(new Map());

  const updatePersonalRecipes = useCallback((updater: (current: ObsidianRecipe[]) => ObsidianRecipe[]) => {
    const next = updater(personalRecipesRef.current);
    personalRecipesRef.current = next;
    setPersonalRecipes(next);
    if (hasPersonalVaultCollection) {
      recipesRef.current = next;
    } else {
      recipesRef.current = starterRecipes.map((recipe) => {
        const override = recipe.builtInId ? starterOverridesRef.current[recipe.builtInId] : undefined;
        return override ? { ...recipe, ...override } : recipe;
      });
    }
  }, [hasPersonalVaultCollection, starterRecipes]);

  const updateStarterOverride = useCallback((builtInId: string, patch: Partial<ObsidianRecipe>) => {
    const next = {
      ...starterOverridesRef.current,
      [builtInId]: { ...(starterOverridesRef.current[builtInId] || {}), ...patch },
    };
    starterOverridesRef.current = next;
    recipesRef.current = recipesRef.current.map((recipe) =>
      recipe.isBuiltIn && recipe.builtInId === builtInId ? { ...recipe, ...patch } : recipe
    );
    setStarterOverrides(next);
  }, []);

  // Toggle Favorite
  //
  // Personal recipes persist through the authoritative recipe-storage mechanism
  // (write first, then commit state). Built-in favorites are in-memory demo state
  // only: they never write to the Vault and are never counted as personal.
  const handleToggleFavorite = (recipeId: string) => {
    const current =
      recipesRef.current.find((r) => r.id === recipeId) ||
      (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId
        ? selectedRecipeRef.current
        : undefined);
    if (!current) return;

    const nextFavorite = !Boolean(current.isFavorite);

    if (isBuiltInRecipe(current)) {
      if (!current.builtInId) return;
      updateStarterOverride(current.builtInId, { isFavorite: nextFavorite });
      if (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId) {
        const optimisticSelected = { ...selectedRecipeRef.current, isFavorite: nextFavorite };
        selectedRecipeRef.current = optimisticSelected;
        setSelectedRecipe(optimisticSelected);
      }
      return;
    }

    const sessionAtRequest = activeVaultRef.current.session;
    if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(sessionAtRequest)) return;

    // Operation identity for this toggle, so a stale failed write cannot roll
    // back a newer optimistic user selection.
    const operationId = (favoriteOperationIdRef.current.get(recipeId) ?? 0) + 1;
    favoriteOperationIdRef.current.set(recipeId, operationId);

    const optimisticRecipe: ObsidianRecipe = { ...current, isFavorite: nextFavorite };
    recipesRef.current = recipesRef.current.map((r) =>
      r.id === recipeId ? optimisticRecipe : r
    );
    updatePersonalRecipes((prev) => prev.map((r) => (r.id === recipeId ? optimisticRecipe : r)));
    if (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId) {
      const optimisticSelected: ObsidianRecipe = { ...selectedRecipeRef.current, isFavorite: nextFavorite };
      selectedRecipeRef.current = optimisticSelected;
      setSelectedRecipe(optimisticSelected);
    }

    if (!vaultAdapter) return;

    const persist = async () => {
      if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(sessionAtRequest)) return;
      const latest = personalRecipesRef.current.find((r) => r.id === recipeId);
      if (!latest) return;
      try {
        await commitRecipeWrite(latest, current);
      } catch (err) {
        if (isVaultSessionSuperseded(err)) return;
        reportVaultError('save', latest.title || 'recipe', err);
        // Roll back ONLY if no newer toggle has superseded this operation.
        if (favoriteOperationIdRef.current.get(recipeId) === operationId) {
          const revertedFavorite = current.isFavorite;
          recipesRef.current = recipesRef.current.map((r) =>
            r.id === recipeId ? { ...r, isFavorite: revertedFavorite } : r
          );
          updatePersonalRecipes((prev) =>
            prev.map((r) => (r.id === recipeId ? { ...r, isFavorite: revertedFavorite } : r))
          );
          if (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId) {
            const revertedSelected: ObsidianRecipe = { ...selectedRecipeRef.current, isFavorite: revertedFavorite };
            selectedRecipeRef.current = revertedSelected;
            setSelectedRecipe(revertedSelected);
          }
        }
      }
    };

    // Fire and forget; commitRecipeWrite serializes the actual write per recipe.
    void persist();
  };


  // Rate recipe (interactive five-star). Personal recipes persist through the
  // authoritative recipe-storage path; built-in ratings are in-memory only and
  // never touch the Vault. Rating 0 represents an unrated/cleared recipe.
  const handleRateRecipe = async (recipeId: string, rating: number) => {
    const current =
      recipesRef.current.find((r) => r.id === recipeId) ||
      (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId
        ? selectedRecipeRef.current
        : undefined);
    if (!current) return;

    const nextRating = Math.min(5, Math.max(0, Math.round(rating)));
    const ratingPatch = {
      rating: nextRating,
      ratingExplicit: true,
      ratingSource: nextRating > 0 ? 'personal' as const : undefined,
    };

    if (isBuiltInRecipe(current)) {
      if (!current.builtInId) return;
      updateStarterOverride(current.builtInId, ratingPatch);
      if (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId) {
        const optimisticSelected = { ...selectedRecipeRef.current, ...ratingPatch };
        selectedRecipeRef.current = optimisticSelected;
        setSelectedRecipe(optimisticSelected);
      }
      return;
    }

    const sessionAtRequest = activeVaultRef.current.session;
    if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(sessionAtRequest)) return;

    const operationId = (ratingOperationIdRef.current.get(recipeId) ?? 0) + 1;
    ratingOperationIdRef.current.set(recipeId, operationId);

    const optimisticRecipe: ObsidianRecipe = { ...current, ...ratingPatch };
    recipesRef.current = recipesRef.current.map((r) =>
      r.id === recipeId ? optimisticRecipe : r
    );
    updatePersonalRecipes((prev) => prev.map((r) => (r.id === recipeId ? optimisticRecipe : r)));
    if (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId) {
      const optimisticSelected: ObsidianRecipe = { ...selectedRecipeRef.current, ...ratingPatch };
      selectedRecipeRef.current = optimisticSelected;
      setSelectedRecipe(optimisticSelected);
    }

    if (!vaultAdapter) return;

    const persist = async () => {
      if (vaultAuthority.writesBlocked() || !vaultAuthority.isCurrent(sessionAtRequest)) return;
      const latest = personalRecipesRef.current.find((r) => r.id === recipeId);
      if (!latest) return;
      try {
        await commitRecipeWrite(latest, current);
      } catch (err) {
        if (isVaultSessionSuperseded(err)) return;
        reportVaultError('save', latest.title || 'recipe', err);
        if (ratingOperationIdRef.current.get(recipeId) === operationId) {
          const revertedRating = current.rating;
          recipesRef.current = recipesRef.current.map((r) =>
            r.id === recipeId ? { ...r, rating: revertedRating, ratingSource: current.ratingSource } : r
          );
          updatePersonalRecipes((prev) =>
            prev.map((r) => (r.id === recipeId ? { ...r, rating: revertedRating, ratingSource: current.ratingSource } : r))
          );
          if (selectedRecipeRef.current && selectedRecipeRef.current.id === recipeId) {
            const revertedSelected: ObsidianRecipe = { ...selectedRecipeRef.current, rating: revertedRating, ratingSource: current.ratingSource };
            selectedRecipeRef.current = revertedSelected;
            setSelectedRecipe(revertedSelected);
          }
        }
      }
    };

    void persist();
  };

  // Filter by Wikilink
  const handleFilterByWikilink = (wikilink: string) => {
    setSearchQuery(wikilink);
    setSelectedRecipe(null);
    setActiveTab('grid');
  };

  // Shopping List & Meal Plan synchronization helper
  const generateShoppingFromMealPlan = (
    plan: MealPlanDay[],
    recipesList: ObsidianRecipe[],
    previousCategories: ShoppingCategoryGroup[] = []
  ): ShoppingCategoryGroup[] => {
    const totalMeals = plan.reduce(
      (acc, d) =>
        acc +
        (d.breakfast?.recipeTitle ? 1 : 0) +
        (d.lunch?.recipeTitle ? 1 : 0) +
        (d.dinner?.recipeTitle ? 1 : 0),
      0
    );

    // If meal plan is empty, shopping list is empty!
    if (totalMeals === 0) {
      return [];
    }

    // Preserve previously checked states
    const checkedMap = new Map<string, boolean>();
    previousCategories.forEach((group) => {
      group.items.forEach((item) => {
        if (item.isChecked) {
          checkedMap.set(`${group.category}::${item.text}`, true);
        }
      });
    });

    const groups: ShoppingCategoryGroup[] = [];

    plan.forEach((day) => {
      const slots: { type: 'Breakfast' | 'Lunch' | 'Dinner'; slot?: MealPlanSlot }[] = [
        { type: 'Breakfast', slot: day.breakfast },
        { type: 'Lunch', slot: day.lunch },
        { type: 'Dinner', slot: day.dinner },
      ];

      slots.forEach(({ type, slot }) => {
        if (!slot?.recipeId && !slot?.recipeTitle) return;

        const matchingRecipe = resolveMealPlanSlotRecipe(recipesList, slot);

        if (matchingRecipe && matchingRecipe.ingredients.length > 0) {
          const categoryName = `${day.dayName} ${type}: ${matchingRecipe.title}`;
          groups.push({
            category: categoryName,
            items: matchingRecipe.ingredients.map((ing, idx) => {
              const cleanText = ing.original.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, '').trim() || ing.name;
              const key = `${categoryName}::${cleanText}`;
              return {
                id: `${day.dayName}-${type}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
                text: cleanText,
                recipeSources: [`${day.dayName} ${type}`],
                isChecked: !!checkedMap.get(key),
              };
            }),
          });
        }
      });
    });

    return groups;
  };

  // Meal Plan Handlers
  const handleSelectSlotRecipe = (
    dayIndex: number,
    mealType: 'breakfast' | 'lunch' | 'dinner',
    recipe: ObsidianRecipe
  ) => {
    const next = normalizeMealPlanDays(mealPlanRef.current);
    next[dayIndex] = {
      ...next[dayIndex],
      [mealType]: {
        recipeId: recipe.id,
        recipeTitle: recipe.title,
        ...(recipe.servings !== undefined ? { servings: recipe.servings } : {}),
      },
    };
    const nextShopping = generateShoppingFromMealPlan(next, recipesRef.current, shoppingCategoriesRef.current);
    mealPlanRef.current = next;
    setMealPlan(next);
    shoppingCategoriesRef.current = nextShopping;
    setShoppingCategories(nextShopping);
  };

  const handleRemoveSlotRecipe = (
    dayIndex: number,
    mealType: 'breakfast' | 'lunch' | 'dinner'
  ) => {
    const next = normalizeMealPlanDays(mealPlanRef.current);
    next[dayIndex] = {
      ...next[dayIndex],
      [mealType]: undefined,
    };
    const nextShopping = generateShoppingFromMealPlan(next, recipesRef.current, shoppingCategoriesRef.current);
    mealPlanRef.current = next;
    setMealPlan(next);
    shoppingCategoriesRef.current = nextShopping;
    setShoppingCategories(nextShopping);
  };

  const handleResetMealPlan = () => {
    const next = normalizeMealPlanDays([]);
    mealPlanRef.current = next;
    shoppingCategoriesRef.current = [];
    setMealPlan(next);
    setShoppingCategories([]);
  };

  const handleAddToMealPlan = (r: ObsidianRecipe) => {
    const next = addRecipeToMealPlan(mealPlanRef.current, r);
    const nextShopping = generateShoppingFromMealPlan(next, recipesRef.current, shoppingCategoriesRef.current);
    mealPlanRef.current = next;
    setMealPlan(next);
    shoppingCategoriesRef.current = nextShopping;
    setShoppingCategories(nextShopping);
    setActiveTab('mealplan');
  };

  const handleGenerateWeeklyShoppingList = () => {
    const nextShopping = generateShoppingFromMealPlan(normalizeMealPlanDays(mealPlanRef.current), recipesRef.current, shoppingCategoriesRef.current);
    shoppingCategoriesRef.current = nextShopping;
    setShoppingCategories(nextShopping);
    setActiveTab('shopping');
  };

  // Shopping List helpers
  const handleAddToShoppingList = (recipe: ObsidianRecipe, ingredientStrings: string[]) => {
    setShoppingCategories((prev) => {
      const categoryName = `Recipe: ${recipe.title}`;
      const newItems = ingredientStrings.map((text, idx) => {
        const cleanText = text.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, '').trim();
        return {
          id: `${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
          text: cleanText || text,
          recipeSources: [recipe.title],
          isChecked: false,
        };
      });

      const existingIndex = prev.findIndex((g) => g.category === categoryName);
      if (existingIndex >= 0) {
        const next = [...prev];
        next[existingIndex] = {
          ...next[existingIndex],
          items: [...next[existingIndex].items, ...newItems],
        };
        return next;
      }

      return [
        ...prev,
        {
          category: categoryName,
          items: newItems,
        },
      ];
    });
  };

  const handleToggleShoppingItem = (category: string, itemId: string) => {
    setShoppingCategories((prev) =>
      prev.map((group) => {
        if (group.category === category) {
          return {
            ...group,
            items: group.items.map((i) =>
              i.id === itemId ? { ...i, isChecked: !i.isChecked } : i
            ),
          };
        }
        return group;
      })
    );
  };

  const handleAddShoppingItem = (category: string, text: string) => {
    setShoppingCategories((prev) => {
      const targetCategory = category || (prev[0]?.category || 'General');
      const existing = prev.find((g) => g.category === targetCategory);
      if (existing) {
        return prev.map((group) =>
          group.category === targetCategory
            ? {
                ...group,
                items: [
                  ...group.items,
                  { id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`, text, recipeSources: ['Custom'], isChecked: false },
                ],
              }
            : group
        );
      }
      return [
        ...prev,
        {
          category: targetCategory,
          items: [
            { id: `${Date.now()}-${Math.random().toString(36).substring(2, 6)}`, text, recipeSources: ['Custom'], isChecked: false },
          ],
        },
      ];
    });
  };

  const handleDeleteShoppingItem = (category: string, itemId: string) => {
    setShoppingCategories((prev) =>
      prev.map((group) => {
        if (group.category === category) {
          return {
            ...group,
            items: group.items.filter((i) => i.id !== itemId),
          };
        }
        return group;
      })
    );
  };

  const handleClearDoneShopping = () => {
    setShoppingCategories((prev) =>
      prev.map((group) => ({
        ...group,
        items: group.items.filter((i) => !i.isChecked),
      }))
    );
  };

  const handleGenerateShoppingForDay = (day: MealPlanDay) => {
    const mealSlots: { mealType: string; slot: MealPlanDay['breakfast'] }[] = [
      { mealType: 'Breakfast', slot: day.breakfast },
      { mealType: 'Lunch', slot: day.lunch },
      { mealType: 'Dinner', slot: day.dinner },
    ].filter((entry) => entry.slot?.recipeId || entry.slot?.recipeTitle);

    if (mealSlots.length === 0) return;

    const dayCategoryGroups: ShoppingCategoryGroup[] = [];

    mealSlots.forEach(({ mealType, slot }) => {
      const matchingRecipe = resolveMealPlanSlotRecipe(recipes, slot);

      if (matchingRecipe && matchingRecipe.ingredients.length > 0) {
        dayCategoryGroups.push({
          category: `${day.dayName} ${mealType}: ${matchingRecipe.title}`,
          items: matchingRecipe.ingredients.map((ing, idx) => {
            const cleanText = ing.original.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, '').trim();
            return {
              id: `${Date.now()}-${idx}-${Math.random().toString(36).substring(2, 6)}`,
              text: cleanText || ing.name,
              recipeSources: [`${day.dayName} ${mealType}: ${matchingRecipe.title}`],
              isChecked: false,
            };
          }),
        });
      }
    });

    if (dayCategoryGroups.length > 0) {
      shoppingCategoriesRef.current = dayCategoryGroups;
      setShoppingCategories(dayCategoryGroups);
    }

    setActiveTab('shopping');
  };

  /**
   * ACI-05. One application-owned capability over the EXISTING Meal Planner,
   * Shopping List, Cooking Mode and timer state. No new storage or subsystem.
   */
  const shisoKitchenCapability = useMemo(() => createShisoKitchenCapability({
    getRecipes: () => recipesRef.current,
    getMealPlan: () => mealPlanRef.current,
    getShopping: () => shoppingCategoriesRef.current,
    getCookingRecipe: () => cookingRecipeRef.current,
    getTimers: () => activeTimersRef.current,
    now: () => Date.now(),
    getVaultState: () => {
      const session = activeVaultRef.current.session;
      return {
        connected: session.kind !== 'starter',
        writable: session.kind === 'filesystem' && session.writable && !vaultAuthority.writesBlocked(),
      };
    },
    setMealPlan: (next) => {
      mealPlanRef.current = next;
      setMealPlan(next);
    },
    setShopping: (next) => {
      shoppingCategoriesRef.current = next;
      setShoppingCategories(next);
    },
    setCookingRecipe: (next) => {
      cookingRecipeRef.current = next;
      setCookingMode(next);
    },
    setTimers: (next) => {
      setTimersAndRef(next);
    },
    persistMealPlan: persistMealPlanSnapshot,
    persistShopping: persistShoppingSnapshot,
  }), [persistMealPlanSnapshot, persistShoppingSnapshot, vaultAuthority]);

  // Compute Tags, Cuisines, Categories
  const availableTags = useMemo(() => {
    const set = new Set<string>();
    recipes.forEach((r) => r.tags.forEach((t) => set.add(t)));
    return Array.from(set);
  }, [recipes]);

  const availableCuisines = useMemo(() => {
    const set = new Set<string>();
    recipes.forEach((r) => r.cuisine && set.add(r.cuisine));
    return Array.from(set);
  }, [recipes]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>();
    recipes.forEach((r) => r.category && set.add(r.category));
    return Array.from(set);
  }, [recipes]);

  // Filtered & Sorted Recipes
  const filteredRecipes = useMemo(() => {
    return recipes.filter((recipe) => {
      // Search query (matches title, tags, ingredients, notes)
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const inTitle = recipe.title.toLowerCase().includes(q);
        const inTags = recipe.tags.some((t) => t.toLowerCase().includes(q));
        const inIngs = recipe.ingredients.some((i) => i.original.toLowerCase().includes(q));
        const inNotes = (recipe.notes || '').toLowerCase().includes(q);
        const inWikilinks = (recipe.wikilinks || []).some((wl) => wl.toLowerCase().includes(q));
        if (!inTitle && !inTags && !inIngs && !inNotes && !inWikilinks) return false;
      }

      // Tag filter
      if (filters.tag && !recipe.tags.includes(filters.tag)) return false;

      // Cuisine filter
      if (filters.cuisine && recipe.cuisine !== filters.cuisine) return false;

      // Category filter
      if (filters.category && recipe.category !== filters.category) return false;

      // Difficulty
      if (filters.difficulty && recipe.difficulty !== filters.difficulty) return false;

      // Favorites
      if (filters.onlyFavorites && !recipe.isFavorite) return false;

      // Navigation-only Favorites view. This is separate from the manual filter
      // controls, so navigating never erases the user's filters.
      if (vaultView === 'favorites' && activeTab === 'grid' && !recipe.isFavorite) return false;
      // Max Cook Time — recognized durations only; missing/unrecognized values
      // never masquerade as an invented 30-minute cook time.
      if (filters.maxCookTime) {
        const cookMin = parseDurationToMinutes(recipe.cookTime);
        if (cookMin === null || cookMin > filters.maxCookTime) return false;
      }

      return true;
    }).sort((a, b) => {
      if (filters.sortBy === 'title') {
        return a.title.localeCompare(b.title);
      } else if (filters.sortBy === 'rating') {
        return (b.rating || 0) - (a.rating || 0);
      } else if (filters.sortBy === 'cookTime') {
        const minA = parseDurationToMinutes(a.cookTime);
        const minB = parseDurationToMinutes(b.cookTime);
        if (minA === null && minB === null) return 0;
        if (minA === null) return 1;
        if (minB === null) return -1;
        return minA - minB;
      } else if (filters.sortBy === 'servings') {
        return (b.servings || 0) - (a.servings || 0);
      }
      return 0;
    });
  }, [recipes, searchQuery, filters, vaultView, activeTab]);

  const activeFilterCount =
    (filters.tag ? 1 : 0) +
    (filters.cuisine ? 1 : 0) +
    (filters.category ? 1 : 0) +
    (filters.difficulty ? 1 : 0) +
    (filters.maxCookTime ? 1 : 0) +
    (filters.onlyFavorites ? 1 : 0);

  // The vault result count only switches to the "Showing X of Y" form while a
  // search or filter is actually active, so the number is never printed twice.
  const vaultResultIsFiltered = Boolean(searchQuery) || activeFilterCount > 0;

  const isFavoritesView = vaultView === 'favorites' && activeTab === 'grid';
  const hasFavoriteRecipes = recipes.some((recipe) => recipe.isFavorite);
  const favoriteRecipeCount = useMemo(
    () => recipes.filter((recipe) => recipe.isFavorite).length,
    [recipes]
  );
  const collectionRecipeTotal = isFavoritesView ? favoriteRecipeCount : recipes.length;
  const collectionCountLabel = isFavoritesView
    ? `${collectionRecipeTotal} ${collectionRecipeTotal === 1 ? 'favorite' : 'favorites'}`
    : `${collectionRecipeTotal} ${collectionRecipeTotal === 1 ? 'recipe' : 'recipes'}`;

  // Deterministic featured selection is computed once for the spread and the
  // editorial folio line. No recommendation logic or persisted pin is added.
  const featuredSelection = useMemo(() => splitFeatured(filteredRecipes), [filteredRecipes]);
  const featuredPosition = featuredSelection.featured
    ? filteredRecipes.indexOf(featuredSelection.featured) + 1
    : 0;

  // The page introduction states the same connection truth as the header and
  // sidebar. Starter recipes are never introduced as the owner's private Vault.
  const vaultConnectionState = vaultStatus.connectionState ?? (vaultStatus.isConnected ? 'connected' : 'starter');
  const vaultNeedsReconnect =
    vaultConnectionState === 'reauthorization_required' || vaultConnectionState === 'permission_denied';
  const liveFilesystemVault = vaultStatus.isConnected && vaultStatus.accessType === 'filesystem_api';
  const vaultStateEyebrow =
    isFavoritesView
      ? 'Favorites'
      : !hasPersonalVaultCollection
        ? 'Starter cookbook'
        : vaultConnectionState === 'permission_denied'
          ? 'Vault access denied'
          : vaultConnectionState === 'reauthorization_required'
            ? 'Vault awaiting access'
            : vaultStatus.isConnected
              ? liveFilesystemVault
                ? 'Private vault'
                : 'Imported collection'
              : 'My Recipe Vault';
  const vaultIntroduction =
    isFavoritesView
      ? 'The recipes you have marked as favorites.'
      : !hasPersonalVaultCollection
        ? 'Nine carefully curated recipes are ready to cook. They are read-only starter templates until you connect a writable Vault and explicitly save or import them.'
        : vaultConnectionState === 'permission_denied'
          ? 'The browser refused access to your remembered Vault. Reconnect, or choose the folder again, to restore your own recipes.'
          : vaultConnectionState === 'reauthorization_required'
            ? 'Your Vault is remembered, but the browser needs your permission before its recipes can be shown.'
            : vaultStatus.isConnected
              ? liveFilesystemVault
                ? 'Your saved recipes, gathered from your connected Vault.'
                : 'Recipes loaded into this session. Connect a writable Vault folder to make future changes durable.'
              : 'My Recipe Vault.';
  const vaultPageTitle = isFavoritesView ? 'Favorites' : 'My Recipe Vault';

  const vaultHealthSummary = useMemo(() => {
    return summarizeVaultHealth(personalRecipes);
  }, [personalRecipes]);

  return (
    <VaultAssetScopeProvider scope={activeAssetScope}>
    <div
      className="relative flex min-h-screen flex-col bg-[var(--bg-root,#0C0C0C)] font-sans text-[var(--text-primary,#F3F4F6)] transition-colors duration-200 selection:bg-amber-500/30 selection:text-amber-200 lg:flex-row"
      onDragOver={(e) => {
        e.preventDefault();
        setIsWindowDragging(true);
      }}
      onDragLeave={(e) => {
        // If leaving the window
        if (!e.relatedTarget) {
          setIsWindowDragging(false);
        }
      }}
      onDrop={async (e) => {
        e.preventDefault();
        setIsWindowDragging(false);
        let folderDrop = false;
        let droppedFolderName = 'Dropped folder';
        try {
          const items = Array.from(e.dataTransfer.items || []);
          for (const item of items) {
            try {
              const entry = (item as any).webkitGetAsEntry?.();
              if (entry?.isDirectory) {
                folderDrop = true;
                if (typeof entry.name === 'string' && entry.name) droppedFolderName = entry.name;
                break;
              }
            } catch {
              // Ignore an item that cannot expose an entry.
            }
          }
        } catch {
          folderDrop = false;
        }
        const importSession = vaultAuthority.current();
        // Folder drops share the SAME intent + provisional asset scope as the
        // picker. Additive drops use the active collection scope.
        const folderStart = folderDrop ? beginCollectionImportWithScope() : null;
        const additiveAssetScope = folderDrop ? null : activeVaultRef.current.assetScope;
        try {
          const result = await parseDroppedFilesAndFolders(
            e.dataTransfer,
            folderStart?.assetScope ?? additiveAssetScope ?? undefined
          );

          if (folderDrop) {
            // A dropped folder is a complete imported collection and must go
            // through the same barrier/invalidation as the folder picker.
            await transitionToUploadedCollection({
              recipes: result.recipes,
              notes: result.notes ?? [],
              mealPlan: result.mealPlan ?? [],
              shoppingList: result.shoppingList ?? [],
              folderName: droppedFolderName,
            }, folderStart?.intent, folderStart?.assetScope);
            return;
          }

          // Additive file drops still belong to the collection they were
          // dropped into. If the active session changed while parsing, discard.
          if (!vaultAuthority.isCurrent(importSession) || vaultAuthority.writesBlocked()) {
            return;
          }
          const parsedNotes = result.notes ?? [];

          if (result.recipes.length > 0) {
            setPersonalRecipes((prev) => {
              const map = new Map(prev.map((r) => [r.id, r]));
              result.recipes.forEach((r) => map.set(r.id, r));
              return Array.from(map.values());
            });
          }
          if (parsedNotes.length > 0) {
            setNotes((prev) => {
              const map = new Map(prev.map((n) => [n.id, n]));
              parsedNotes.forEach((n) => map.set(n.id, n));
              return Array.from(map.values());
            });
          }
          if (result.mealPlan) setMealPlan(normalizeMealPlanDays(result.mealPlan));
          if (result.shoppingList) setShoppingCategories(result.shoppingList);

          if (result.recipes.length > 0 || result.mealPlan || result.shoppingList || parsedNotes.length > 0) {
            setHasPersonalVaultCollection(true);
            setVaultNotice(null);
            setVaultStatus((prev) => ({
              ...prev,
              isConnected: true,
              accessType: 'uploaded_folder',
              connectionState: 'connected',
            }));
            setSignatureImportState({ status: 'idle', completed: 0, total: 0, summary: null });
            setSignaturePromptOpen(true);
          }
        } catch (err) {
          folderStart?.assetScope.deactivate();
          console.warn('Drop error:', err);
        }
      }}
    >
      {/* Global Drag and Drop Dropzone Indicator */}
      {isWindowDragging && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex flex-col items-center justify-center p-6 border-4 border-dashed border-amber-500 pointer-events-none">
          <div className="max-w-md rounded-2xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-8 text-center shadow-2xl">
            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--accent-text,#F59E0B)] motion-safe:animate-bounce">
              <FolderOpen className="h-8 w-8" strokeWidth={1.75} aria-hidden="true" />
            </div>
            <h3 className="mb-1 font-serif text-[20px] font-semibold text-[var(--text-primary,#F3F4F6)]">
              Drop Recipe Files or Folder
            </h3>
            <p className="text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
              Release to instantly parse recipes, notes, Meal Plan.md, and Shopping List.md into The Kitchen Codex.
            </p>
          </div>
        </div>
      )}

      {/* Lightweight adapter save/delete error surface (inline alert, no new framework) */}
      {vaultError && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-xl">
          <div className="flex items-start gap-3 rounded-xl border border-[var(--border-subtle,rgba(255,255,255,0.08))] border-l-[3px] border-l-[var(--accent-text,#F59E0B)] bg-[var(--bg-surface,#141414)] px-4 py-3 text-[var(--text-primary,#F3F4F6)] shadow-2xl">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text,#F59E0B)]" strokeWidth={1.75} aria-hidden="true" />
            <p className="flex-1 text-[12px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">{vaultError}</p>
            <button
              onClick={clearVaultError}
              className="min-h-[40px] shrink-0 rounded-md px-2 text-[12px] text-[var(--text-primary,#F3F4F6)] transition-colors hover:bg-[var(--bg-elevated,#1E1E1E)]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Unified application shell — desktop sidebar */}
      <SideNav
        activeTab={activeTab}
        vaultIntelligenceActive={isVaultIntelligenceOpen}
        recipeGrabberActive={isGrabberOpen}
        setActiveTab={(tab) => {
          setIsVaultIntelligenceOpen(false);
          setVaultIntelligenceRecipeId(null);
          closeRecipeGrabber();
          closeRecipeEditor();
          setActiveTab(tab);
          setSelectedRecipe(null);
          setIsMoreOpen(false);
        }}
        vaultStatus={vaultStatus}
        recipeCount={recipes.length}
        noteCount={notes.length}
        onReconnectVault={handleReconnectVault}
        onOpenConnectVaultModal={() => setIsConnectVaultOpen(true)}
        onOpenNewRecipeModal={() => openRecipeEditor(null)}
        onOpenRecipeGrabber={() => openRecipeGrabber()}
        onOpenVaultIntelligence={() => openVaultIntelligence(null)}
        legacyRecipeCount={vaultHealthSummary.legacyCount + vaultHealthSummary.incompleteCount}
        onShisoOpen={() => {
          closeRecipeGrabber();
          closeRecipeEditor();
          shiso.open('global');
        }}
        onOpenShisoWorkspace={() => {
          closeRecipeGrabber();
          closeRecipeEditor();
          shiso.open('global');
          setIsShisoWorkspaceOpen(true);
        }}
        shisoActive={isShisoWorkspaceOpen}
        vaultView={vaultView}
        setVaultView={setVaultView}
        onFavorites={() => {
          closeRecipeGrabber();
          closeRecipeEditor();
          setVaultView('favorites');
          setActiveTab('grid');
          setSelectedRecipe(null);
        }}
      />

      <div className="flex-1 flex flex-col min-w-0">
      {/* Top Header */}
      <VaultHeader
        vaultStatus={vaultStatus}
        activeTab={activeTab}
        vaultView={vaultView}
        favoriteCount={favoriteRecipeCount}
        setActiveTab={(tab) => {
          setIsVaultIntelligenceOpen(false);
          setVaultIntelligenceRecipeId(null);
          closeRecipeGrabber();
          closeRecipeEditor();
          setActiveTab(tab);
          setSelectedRecipe(null);
        }}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        isFilterOpen={isFilterOpen}
        setIsFilterOpen={setIsFilterOpen}
        activeFilterCount={activeFilterCount}
        onOpenConnectVaultModal={() => setIsConnectVaultOpen(true)}
        recipeCount={recipes.length}
        noteCount={notes.length}
        onReconnectVault={handleReconnectVault}
        onOpenNewRecipeModal={() => openRecipeEditor(null)}
        onOpenRecipeGrabber={() => openRecipeGrabber()}
        onOpenVaultIntelligence={() => openVaultIntelligence(null)}
        legacyRecipeCount={vaultHealthSummary.legacyCount + vaultHealthSummary.incompleteCount}
        onRefreshVault={async () => {
          if (vaultAuthority.writesBlocked()) {
            setVaultNotice({ tone: 'info', message: 'A Vault change is in progress. Refresh is available once it finishes.' });
            return;
          }
          const active = activeVaultRef.current;
          if (active.session.kind === 'filesystem' && vaultAuthority.activeWriteCount(active.session) > 0) {
            setVaultNotice({ tone: 'info', message: 'A Vault operation is in progress. Refresh is available once it finishes.' });
            return;
          }
          if (active.session.kind === 'filesystem' && active.handle) {
            const scan = vaultAuthority.beginScan(active.session);
            if (!scan) return;
            try {
              const result = await loadVaultFromHandle(active.handle, active.assetScope);
              if (
                appUnmountedRef.current ||
                !vaultAuthority.isScanCurrent(scan) ||
                !vaultAuthority.isCurrent(active.session) ||
                activeVaultRef.current.handle !== active.handle
              ) {
                return;
              }
              commitVaultSnapshot(result, active.session, active.handle);
            } catch (err) {
              if (vaultAuthority.isScanCurrent(scan)) {
                console.warn('Re-scan failed:', err);
              }
            }
          } else if (active.session.kind === 'uploaded') {
            // A read-only upload has no persistent rescan source. Preserve the
            // imported recipes/notes/plan/shopping list and say so truthfully;
            // never substitute the Signature starter collection.
            setVaultNotice({
              tone: 'info',
              message: 'This imported collection is read-only and cannot be rescanned from disk. Your recipes, notes, meal plan, and shopping list are unchanged. Re-import the folder to update it.',
            });
          } else {
            // The actual active collection is the starter cookbook. Only then
            // is resetting the in-memory demo personalization/plan correct.
            setStarterOverrides({});
            setMealPlan(normalizeMealPlanDays(STARTER_MEAL_PLAN));
            setShoppingCategories(STARTER_SHOPPING_CATEGORIES);
            setVaultHydratedState(true);
          }
        }}
      />

      {/* Filter Drawer */}
      {isFilterOpen && (
        <RecipeFilterBar
          filters={filters}
          setFilters={setFilters}
          availableTags={availableTags}
          availableCuisines={availableCuisines}
          availableCategories={availableCategories}
          totalResults={filteredRecipes.length}
          onResetFilters={() => setFilters(INITIAL_FILTERS)}
          showSortBy={activeTab !== 'dataview'}
        />
      )}

      {/* Main View Router — the bottom navigation is fixed below 1024px, so the
          content column reserves 116px of clearance (Sol: ≥110px). */}
      <main className="flex-1 pb-[116px] lg:pb-0">
        {vaultNotice && (
          <div className="mx-auto w-full max-w-5xl px-4 pt-4 sm:px-6">
            <div
              data-testid="vault-notice"
              role={vaultNotice.tone === 'error' ? 'alert' : 'status'}
              className={`flex items-start justify-between gap-3 rounded-xl border-l-[3px] px-4 py-3 text-[12px] leading-relaxed ${
                vaultNotice.tone === 'success'
                  ? 'border-l-emerald-400 bg-emerald-500/10 text-[var(--text-primary,#F3F4F6)]'
                  : vaultNotice.tone === 'error'
                    ? 'border-l-amber-500 bg-amber-500/10 text-[var(--text-primary,#F3F4F6)]'
                    : 'border-l-[var(--accent-text,#F59E0B)] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)]'
              }`}
            >
              <span>{vaultNotice.message}</span>
              <button
                type="button"
                onClick={() => setVaultNotice(null)}
                aria-label="Dismiss message"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary,#9CA3AF)] hover:text-[var(--text-primary,#F3F4F6)]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
        {isEditorOpen ? (
          <React.Suspense
            fallback={
              <div className="kc-ed-workspace" role="status">
                <p className="py-12 text-center text-[var(--text-secondary,#9CA3AF)]">Loading editor…</p>
              </div>
            }
          >
            <RecipeEditorWorkspace
              key={editingRecipe ? `edit:${editingRecipe.id}:${editingRecipe.filePath}` : 'create'}
              initialRecipe={editingRecipe}
              folderHandle={vaultStatus.folderHandle}
              imageService={imageService}
              runSessionAsset={runSessionAssetOperation}
              onBeforeSave={ensureDesktopVaultForSave}
              network={networkAdapter}
              onSave={handleSaveRecipe}
              backLabel={
                editingRecipe && selectedRecipe && sameCanonicalRecipeIdentity(editingRecipe, selectedRecipe)
                  ? 'Back to Recipe'
                  : 'Back to Vault'
              }
              onOpenAiSettings={() => {
                closeRecipeEditor();
                setActiveTab('providers');
              }}
              onClose={closeRecipeEditor}
            />
          </React.Suspense>
        ) : isGrabberOpen ? (
          <RecipeGrabberWorkspace
            folderHandle={vaultStatus.folderHandle}
            imageService={imageService}
            runSessionAsset={runSessionAssetOperation}
            initialUrl={grabberInitialUrl}
            onClose={closeRecipeGrabber}
            onSaveRecipe={async (savedRecipe) => {
              await handleSaveRecipe(savedRecipe);
              setSelectedRecipe(savedRecipe);
            }}
            onOpenInEditor={(recipe) => openRecipeEditor(recipe)}
            network={networkAdapter}
          />
        ) : isVaultIntelligenceOpen ? (
          <VaultIntelligenceWorkspace
            onClose={closeVaultIntelligence}
            recipes={recipes}
            initialSelectedRecipeId={vaultIntelligenceRecipeId}
            network={networkAdapter}
            imageRecovery={recipeImageRecoverySupport}
            imageRecoveryUnavailableReason={imageRecoveryUnavailableReason}
            onRecipeImageSaved={handleRecipeImageSaved}
            vaultCapabilities={shisoVaultCapabilityOverride ?? shisoVaultCapabilities}
            onOpenRecipe={openRecipeFromVaultIntelligence}
            onSaveRecipe={async (updatedRecipe) => {
              await handleSaveRecipe(updatedRecipe);
              if (selectedRecipe && selectedRecipe.id === updatedRecipe.id) {
                setSelectedRecipe(updatedRecipe);
              }
            }}
          />
        ) : selectedRecipe && displayRecipe ? (
          <>
            {/* SHISO H-2 — the ONE visible account of unauthorized-not-yet-saved
                chat edits, with Save, one-step Undo, and Discard. */}
            {shisoWorkingForSelected !== null && (
              <div
                data-testid="shiso-working-recipe-banner"
                className="max-w-5xl mx-auto mt-4 kc-vault-surface"
              >
                <div className="rounded-xl border border-teal-500/30 bg-teal-500/10 px-4 py-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-teal-100">
                      {shisoWorkingForSelected.historyConflict ? (
                        <>
                          <strong>Draft conflict.</strong>{' '}
                          {shisoWorkingForSelected.historyConflict} Your Vault recipe is unchanged.
                        </>
                      ) : (
                        <>
                          <strong>Unsaved recipe changes.</strong>{' '}
                          {shisoWorkingChangeLines.length} change
                          {shisoWorkingChangeLines.length === 1 ? '' : 's'} are in the working copy. Saving writes the complete recipe. Your Vault recipe is unchanged until you save.
                        </>
                      )}
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="shiso-banner-save"
                        disabled={Boolean(shisoWorkingForSelected.historyConflict)}
                        onClick={() =>
                          void saveShisoWorkingRecipe({
                            authorized: true,
                            via: 'ui',
                            recipe_identity: '',
                            turn: 0,
                          })
                        }
                        className="text-[11px] px-2.5 py-1 rounded-lg bg-teal-500/25 text-teal-100 border border-teal-500/40 hover:bg-teal-500/35"
                      >
                        Save all recipe changes
                      </button>
                      <button
                        type="button"
                        data-testid="shiso-banner-undo"
                        disabled={Boolean(shisoWorkingForSelected.historyConflict) || (shisoWorkingForSelected.history.length === 0 && shisoScaleUndoRef.current === null)}
                        onClick={undoLastShisoEdit}
                        className="text-[11px] px-2.5 py-1 rounded-lg border border-white/15 text-gray-200 hover:bg-white/5 disabled:opacity-40"
                      >
                        Undo last recipe change
                      </button>
                      <button
                        type="button"
                        data-testid="shiso-banner-discard"
                        onClick={() => updateShisoWorkingRecipe(null)}
                        className="text-[11px] px-2.5 py-1 rounded-lg border border-white/15 text-gray-200 hover:bg-white/5"
                      >
                        Discard changes
                      </button>
                    </div>
                  </div>
                  <ul className="space-y-0.5">
                    {shisoWorkingChangeLines.slice(-4).map((change, index) => (
                      <li key={`${index}-${change}`} className="text-[11px] text-teal-200/90">• {change}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {restorableNutritionChange !== null && shisoWorkingForSelected === null && (
              <div data-testid="shiso-nutrition-change-history" className="mx-auto mt-4 max-w-5xl kc-vault-surface">
                <details className="rounded-xl border border-amber-500/25 bg-amber-500/8 px-4 py-3 text-[12px] text-[var(--text-secondary,#9CA3AF)]">
                  <summary className="cursor-pointer font-semibold text-[var(--text-primary,#F3F4F6)]">
                    SHISO nutrition change · {new Date(restorableNutritionChange.changed_at).toLocaleString()}
                  </summary>
                  <div className="mt-3 space-y-2">
                    <p><strong className="text-[var(--text-primary,#F3F4F6)]">Reason:</strong> {restorableNutritionChange.reason}</p>
                    <p><strong className="text-[var(--text-primary,#F3F4F6)]">Evidence:</strong> {restorableNutritionChange.evidence}</p>
                    <p>
                      <strong className="text-[var(--text-primary,#F3F4F6)]">Previous:</strong>{' '}
                      {restorableNutritionChange.previous ? `schema ${restorableNutritionChange.previous.schema}, ${'status' in restorableNutritionChange.previous ? restorableNutritionChange.previous.status : 'opaque'}` : 'no Advanced Nutrition block'}
                      {' → '}
                      <strong className="text-[var(--text-primary,#F3F4F6)]">Saved:</strong>{' '}
                      {restorableNutritionChange.next ? `schema ${restorableNutritionChange.next.schema}, ${'status' in restorableNutritionChange.next ? restorableNutritionChange.next.status : 'opaque'}` : 'none'}
                    </p>
                    <button
                      type="button"
                      data-testid="shiso-nutrition-restore"
                      onClick={() => { void restorePreviousNutrition(); }}
                      className="inline-flex min-h-[44px] items-center rounded-lg border border-amber-500/35 px-3 font-semibold text-[var(--text-primary,#F3F4F6)] hover:bg-amber-500/10"
                    >
                      Restore previous nutrition
                    </button>
                  </div>
                </details>
              </div>
            )}
            <RecipeDetailView
              recipe={displayRecipe}
            allRecipes={recipes}
            allNotes={notes}
            onBack={() => setSelectedRecipe(null)}
            onStartCooking={(recipe, servings) => handleStartCooking(recipe, servings)}
            onEditRecipe={(recipe) => openRecipeEditor(recipe)}
            onSaveToVault={handleSaveStarterToVault}
            starterSaveState={starterSaveState}
            starterSavePending={starterSavePending}
            onDeleteRecipe={handleDeleteRecipe}
            onAddToMealPlan={(recipe) => {
              handleAddToMealPlan(recipe);
              setSelectedRecipe(null);
            }}
            onToggleFavorite={handleToggleFavorite}
            onRateRecipe={handleRateRecipe}
            onAddToShoppingList={handleAddToShoppingList}
            onStartTimer={handleStartTimer}
            onFilterByWikilink={handleFilterByWikilink}
            onUpdateNutrition={handleUpdateNutrition}
            onSelectRecipe={(r) => setSelectedRecipe(r)}
            onSaveNoteToVault={handleSaveNoteToVault}
            onOpenVaultIntelligence={(recipeId) => openVaultIntelligence(recipeId || null)}
            network={networkAdapter}
            voiceService={voiceService}
            advancedNutritionSession={advancedNutritionBundle.session}
            advancedNutritionBundleStatus={advancedNutritionBundle.status}
            onLoadAdvancedNutritionBundle={handleLoadAdvancedNutritionBundle}
            onApplyAdvancedNutrition={handleApplyAdvancedNutrition}
            nutritionAuthority={{
              enabled: nutritionAuthorityActive,
              available: nutritionAuthorityScope.length > 0,
              recipeIdentity: recipeIdentityOf(displayRecipe),
              vaultScope: nutritionAuthorityScope,
              onChange: setNutritionAuthority,
            }}
            onResolveAdvancedNutritionAi={handleResolveAdvancedNutritionAi}
            onResolveAdvancedNutritionAiFirst={
              AI_FIRST_GENERATE_ENABLED ? handleResolveAdvancedNutritionAiFirst : undefined
            }
            onEvaluateAdvancedNutritionCooking={handleEvaluateAdvancedNutritionCooking}
            onResearchAdvancedNutritionAi={handleResearchAdvancedNutritionAi}
            onSearchBrandedFoods={handleSearchBrandedFoods}
            onEstimateMassesWithAi={handleEstimateMassesWithAi}
            onEstimateNutrientsWithAi={handleEstimateNutrientsWithAi}
            onReviewRecipeContextWithAi={handleReviewRecipeContextWithAi}
            advancedNutritionAiAvailability={{
              ...nutritionAiPresentation,
              onResolveAccess: handleResolveAdvancedEditingAccess,
              onRetry: handleRetryNutritionAiAvailability,
            }}
          />
          </>
        ) : activeTab === 'grid' ? (
          /* Vault page — Signature Edition reading order:
             state · introduction · actions · search/filters · feature · shelf. */
          <div id="vault-gallery-page" className="mx-auto w-full max-w-7xl kc-vault-surface pb-16">
            <section
              aria-labelledby="vault-page-title"
              className="border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] pb-6 pt-7 md:pb-7 md:pt-9"
            >
              <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
                <div className="max-w-3xl">
                  <p className="kc-eyebrow flex items-center gap-2">
                    <span className="h-px w-6 bg-[var(--accent-text,#F59E0B)]" aria-hidden="true" />
                    {vaultStateEyebrow}
                  </p>
                  <h1
                    id="vault-page-title"
                    className="kc-vault-page-title mt-3 font-serif font-medium text-[var(--text-primary,#F3F4F6)]"
                  >
                    {vaultPageTitle}
                  </h1>
                  <p className="mt-4 max-w-2xl text-[14px] leading-relaxed text-[var(--text-secondary,#9CA3AF)] md:text-[15px]">
                    {vaultIntroduction}
                  </p>
                  {vaultNeedsReconnect && (
                    <>
                      <button
                        type="button"
                        onClick={handleReconnectVault}
                        className="mt-4 inline-flex min-h-[44px] items-center gap-2 rounded-sm border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] px-3 text-sm font-semibold text-[var(--text-primary,#F3F4F6)] transition-colors duration-[140ms] hover:bg-amber-500/20"
                      >
                        <BookOpen className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                        Reconnect Vault
                      </button>
                      <div
                        data-testid="starter-preview-banner"
                        role="note"
                        className="mt-5 max-w-2xl border-l-2 border-[var(--accent-text,#F59E0B)] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] px-4 py-3"
                      >
                        <p className="text-[13px] leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
                          <strong className="text-[var(--text-primary,#F3F4F6)]">Starter Vault preview.</strong>{' '}
                          These are sample recipes, not the recipes in your remembered Vault. Reconnect to restore your own collection.
                        </p>
                      </div>
                    </>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-3">
                  <button
                    id="create-new-recipe-btn"
                    type="button"
                    onClick={() => openRecipeEditor(null)}
                    className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-sm bg-[var(--accent,#F59E0B)] px-5 text-sm font-semibold text-[var(--accent-contrast,#0C0C0C)] transition-colors duration-[140ms] hover:bg-[var(--accent-hover,#D97706)]"
                  >
                    <Plus className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                    New Recipe Note
                  </button>
                </div>
              </div>
            </section>

            <section
              aria-label="Search and filter recipes"
              className="border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] py-3.5"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative min-w-0 flex-1 sm:max-w-[600px]">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary,#9CA3AF)]"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <input
                    id="recipe-search-input"
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="Search recipes, tags, ingredients…"
                    aria-label="Search recipes"
                    className="h-[52px] w-full rounded-sm border border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] pl-10 pr-12 text-[15px] text-[var(--text-primary,#F3F4F6)] placeholder:text-[var(--text-secondary,#9CA3AF)] transition-colors duration-[140ms] focus:border-[var(--accent-text,#F59E0B)]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-0.5 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-sm text-[var(--text-secondary,#9CA3AF)] transition-colors hover:text-[var(--text-primary,#F3F4F6)]"
                      aria-label="Clear search"
                    >
                      <X className="h-4 w-4" strokeWidth={1.75} />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 sm:justify-start">
                  <button
                    id="toggle-filters-btn"
                    type="button"
                    onClick={() => setIsFilterOpen((prev) => !prev)}
                    aria-label={activeFilterCount > 0 ? `Filters (${activeFilterCount} active)` : 'Filters'}
                    aria-expanded={isFilterOpen}
                    className={`inline-flex min-h-[52px] items-center justify-center gap-2 rounded-sm border px-4 text-sm font-medium transition-colors duration-[140ms] ${
                      isFilterOpen || activeFilterCount > 0
                        ? 'border-[var(--accent-text,#F59E0B)] bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--text-primary,#F3F4F6)]'
                        : 'border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] text-[var(--text-secondary,#9CA3AF)] hover:text-[var(--text-primary,#F3F4F6)]'
                    }`}
                  >
                    <SlidersHorizontal className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                    Filters
                    {activeFilterCount > 0 && (
                      <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--accent,#F59E0B)] px-1 text-[10px] font-bold text-[var(--accent-contrast,#0C0C0C)]">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>

                  <p
                    className="whitespace-nowrap text-[12px] font-medium uppercase tracking-[0.12em] text-[var(--text-secondary,#9CA3AF)]"
                    aria-live="polite"
                  >
                    {vaultResultIsFiltered
                      ? `Showing ${filteredRecipes.length} of ${collectionRecipeTotal}`
                      : collectionCountLabel}
                  </p>
                </div>
              </div>
            </section>

            {filteredRecipes.length === 0 ? (
              hasPersonalVaultCollection && personalRecipes.length === 0 ? (
                <div className="mt-8 border border-dashed border-[var(--border-subtle,rgba(255,255,255,0.08))] px-6 py-16 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--accent-text,#F59E0B)]">
                    <BookOpen className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </div>
                  <h2 className="mt-5 font-serif text-3xl font-medium text-[var(--text-primary,#F3F4F6)]">
                    No recipes in this Vault yet
                  </h2>
                  <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
                    You can create a recipe, import your own notes, or optionally add the nine Signature recipes.
                    Existing Vault files are never overwritten.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    {vaultAdapter ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSignaturePromptOpen(true);
                          setIsConnectVaultOpen(true);
                        }}
                        className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-sm bg-[var(--accent,#F59E0B)] px-4 text-sm font-semibold text-[var(--accent-contrast,#0C0C0C)] transition-colors hover:bg-[var(--accent-hover,#D97706)]"
                      >
                        Add Signature Nine
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsConnectVaultOpen(true)}
                        className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-sm bg-[var(--accent,#F59E0B)] px-4 text-sm font-semibold text-[var(--accent-contrast,#0C0C0C)] transition-colors hover:bg-[var(--accent-hover,#D97706)]"
                      >
                        Connect a writable Vault
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openRecipeEditor(null)}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-sm border border-[var(--border-subtle,rgba(255,255,255,0.08))] px-4 text-sm font-medium text-[var(--text-secondary,#9CA3AF)] transition-colors hover:border-[var(--accent-text,#F59E0B)] hover:text-[var(--accent-text,#F59E0B)]"
                    >
                      New Recipe Note
                    </button>
                  </div>
                </div>
              ) : isFavoritesView && !hasFavoriteRecipes ? (
                <div className="mt-8 border border-dashed border-[var(--border-subtle,rgba(255,255,255,0.08))] px-6 py-16 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--accent-text,#F59E0B)]">
                    <Star className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </div>
                  <h2 className="mt-5 font-serif text-3xl font-medium text-[var(--text-primary,#F3F4F6)]">
                    No favorite recipes yet
                  </h2>
                  <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
                    Tap the heart on any recipe to save it here. Your full collection and filters remain available.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => setVaultView('all')}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-sm bg-[var(--accent,#F59E0B)] px-4 text-sm font-semibold text-[var(--accent-contrast,#0C0C0C)] transition-colors hover:bg-[var(--accent-hover,#D97706)]"
                    >
                      Browse all recipes
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-8 border border-dashed border-[var(--border-subtle,rgba(255,255,255,0.08))] px-6 py-16 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--accent-subtle,rgba(245,158,11,0.12))] text-[var(--accent-text,#F59E0B)]">
                    <SearchX className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                  </div>
                  <h2 className="mt-5 font-serif text-3xl font-medium text-[var(--text-primary,#F3F4F6)]">
                    No matching recipes found
                  </h2>
                  <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--text-secondary,#9CA3AF)]">
                    Try adjusting your search terms, clearing active tag filters, or creating and importing new recipe notes.
                  </p>
                  <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setFilters(INITIAL_FILTERS);
                      }}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-sm bg-[var(--accent,#F59E0B)] px-4 text-sm font-semibold text-[var(--accent-contrast,#0C0C0C)] transition-colors hover:bg-[var(--accent-hover,#D97706)]"
                    >
                      <RotateCcw className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      Reset All Filters
                    </button>
                    <button
                      type="button"
                      onClick={() => openRecipeGrabber()}
                      className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-sm border border-[var(--border-subtle,rgba(255,255,255,0.08))] px-4 text-sm font-medium text-[var(--text-secondary,#9CA3AF)] transition-colors hover:border-[var(--accent-text,#F59E0B)] hover:text-[var(--accent-text,#F59E0B)]"
                    >
                      <Globe2 className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                      Grab Recipe from Web
                    </button>
                  </div>
                </div>
              )
            ) : (
              <div className="space-y-12 pt-7 md:space-y-16 md:pt-8">
                {featuredSelection.featured && (
                  <FeaturedRecipe
                    key={`featured-${featuredSelection.featured.id}`}
                    recipe={featuredSelection.featured}
                    index={featuredPosition}
                    total={filteredRecipes.length}
                    onSelectRecipe={(recipe) => setSelectedRecipe(recipe)}
                    onStartCooking={(recipe) => handleStartCooking(recipe)}
                    onToggleFavorite={handleToggleFavorite}
                    onAddToMealPlan={(recipe) => handleAddToMealPlan(recipe)}
                  />
                )}

                {featuredSelection.rest.length > 0 && (
                  <section aria-labelledby="recipe-shelf-heading">
                    <div className="flex items-end justify-between gap-4 border-b border-[var(--border-subtle,rgba(255,255,255,0.08))] pb-4">
                      <div>
                        <p className="kc-eyebrow">The rest of the collection</p>
                        <h2
                          id="recipe-shelf-heading"
                          className="kc-section-title mt-2 font-serif font-medium text-[var(--text-primary,#F3F4F6)]"
                        >
                          On the shelf
                        </h2>
                      </div>
                      <p className="pb-1 text-[12px] font-medium uppercase tracking-[0.12em] text-[var(--text-secondary,#9CA3AF)]">
                        {featuredSelection.rest.length}{' '}
                        {featuredSelection.rest.length === 1 ? 'recipe' : 'recipes'}
                      </p>
                    </div>

                    {isDesktop ? (
                      <div className="kc-vault-grid pt-7">
                        {featuredSelection.rest.map((recipe) => (
                          <RecipeCard
                            key={recipe.id}
                            recipe={recipe}
                            onSelectRecipe={(item) => setSelectedRecipe(item)}
                            onStartCooking={(item) => handleStartCooking(item)}
                            onToggleFavorite={handleToggleFavorite}
                            onAddToMealPlan={(item) => handleAddToMealPlan(item)}
                          />
                        ))}
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border-subtle,rgba(255,255,255,0.08))]">
                        {featuredSelection.rest.map((recipe) => (
                          <div key={recipe.id} className="py-5 first:pt-6">
                            <MobileRecipeRow
                              recipe={recipe}
                              onSelectRecipe={(item) => setSelectedRecipe(item)}
                              onStartCooking={(item) => handleStartCooking(item)}
                              onToggleFavorite={handleToggleFavorite}
                              onAddToMealPlan={(item) => handleAddToMealPlan(item)}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
            )}
          </div>
        ) : activeTab === 'dataview' ? (
          /* Recipe Index — same Vault collection and shared search/filter authority */
          <DataviewTableView
            recipes={filteredRecipes}
            totalRecipeCount={recipes.length}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            filters={filters}
            onFiltersChange={setFilters}
            onResetFilters={() => setFilters(INITIAL_FILTERS)}
            activeFilterCount={activeFilterCount}
            isFilterOpen={isFilterOpen}
            onToggleFilterDrawer={() => setIsFilterOpen((prev) => !prev)}
            onSelectRecipe={(r) => setSelectedRecipe(r)}
            onStartCooking={(r) => handleStartCooking(r)}
          />
        ) : activeTab === 'mealplan' ? (
          /* Weekly Meal Planner View */
          <MealPlannerView
            recipes={recipes}
            mealPlan={mealPlan}
            onOpenRecipe={(id) => {
              const r = recipes.find((item) => item.id === id);
              if (r) setSelectedRecipe(r);
            }}
            onGenerateDayShoppingList={handleGenerateShoppingForDay}
            onGenerateWeeklyShoppingList={handleGenerateWeeklyShoppingList}
            onSelectSlotRecipe={handleSelectSlotRecipe}
            onRemoveSlotRecipe={handleRemoveSlotRecipe}
            onResetMealPlan={handleResetMealPlan}
          />
        ) : activeTab === 'shopping' ? (
          /* Shopping List View */
          <ShoppingListView
            categories={shoppingCategories}
            mealPlan={mealPlan}
            onToggleItem={handleToggleShoppingItem}
            onAddItem={handleAddShoppingItem}
            onDeleteItem={handleDeleteShoppingItem}
            onClearChecked={handleClearDoneShopping}
            onNavigateToMealPlan={() => setActiveTab('mealplan')}
          />
        ) : activeTab === 'providers' ? (
          /* The Codex Atelier — unified AI Studio workspace (UD-2B) */
          <CodexAtelier
            network={networkAdapter}
            settings={settingsAdapter}
            onTextAiRuntimeChanged={invalidateNutritionReadiness}
          />
        ) : (
          /* Themes View */
          <div className="max-w-7xl mx-auto kc-vault-surface py-6">
            <ThemesView
              currentTheme={theme}
              onSelectTheme={(newTheme) => setTheme(newTheme)}
            />
          </div>
        )}
      </main>

      {/* App Footer — below 1024px the fixed bottom navigation overlays the
          last 76–80px of the viewport, so the footer reserves that space and
          its own content stays clear of the navigation. */}
      <footer className="mt-auto border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)]">
        <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-2 kc-vault-surface py-4 pb-[92px] text-sm text-[var(--text-secondary,#9CA3AF)] sm:flex-row lg:pb-4">
          <div className="flex items-center gap-2">
            <span className="font-medium text-[var(--text-primary,#F3F4F6)]">My Recipe Vault</span>
            <button
              type="button"
              onClick={() => setIsAboutUpdatesOpen(true)}
              className="font-mono text-xs px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 border border-amber-500/20 font-medium hover:bg-amber-500/20"
              aria-label="About and updates"
            >
              {APP_VERSION}
            </button>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <span>Obsidian Compatible</span>
            <span>•</span>
            <span>Local-First &amp; Schema v1 Compliant</span>
          </div>
        </div>
      </footer>

      </div>

      {/* Mobile bottom navigation */}
      <BottomNav
        activeTab={activeTab}
        onVault={() => {
          setIsVaultIntelligenceOpen(false);
          setVaultIntelligenceRecipeId(null);
          closeRecipeGrabber();
          closeRecipeEditor();
          setVaultView('all');
          setActiveTab('grid');
          setSelectedRecipe(null);
          // The mobile header scrolls away with the document (the recipe rows
          // own the screen), so the Vault destination returns to the top where
          // the brand row and the search field live.
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        onStudio={() => {
          setIsVaultIntelligenceOpen(false);
          setVaultIntelligenceRecipeId(null);
          closeRecipeGrabber();
          closeRecipeEditor();
          setActiveTab('providers');
          setSelectedRecipe(null);
        }}
        onShiso={() => {
          setIsVaultIntelligenceOpen(false);
          setVaultIntelligenceRecipeId(null);
          closeRecipeGrabber();
          closeRecipeEditor();
          shiso.open('global');
        }}
        shisoActive={isShisoWorkspaceOpen}
        vaultIntelligenceActive={isVaultIntelligenceOpen}
        recipeGrabberActive={isGrabberOpen}
        onMore={() => setIsMoreOpen(true)}
      />

      {/* More dialog (below the desktop rail breakpoint) */}
      {isMoreOpen && (
        <dialog
          ref={moreDialogRef}
          aria-labelledby="more-dialog-title"
          onClose={() => setIsMoreOpen(false)}
          className="fixed inset-0 z-50 m-0 h-full w-full max-w-none max-h-none border-0 bg-transparent p-0 lg:hidden"
        >
          <div className="absolute inset-0 bg-black/60 backdrop-blur-[2px]" onClick={() => setIsMoreOpen(false)} />
          <div
            className="absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-2xl border-t border-[var(--border-subtle,rgba(255,255,255,0.08))] bg-[var(--bg-surface,#141414)] p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-[var(--text-primary,#F3F4F6)] shadow-2xl"
            role="document"
          >
            <div className="mb-3 flex items-center justify-between">
              <div><p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[var(--text-secondary,#9CA3AF)]">The Kitchen Codex</p><h2 id="more-dialog-title" className="font-serif text-[22px] text-[var(--text-primary,#F3F4F6)]">More</h2></div>
              <button
                onClick={() => setIsMoreOpen(false)}
                aria-label="Close More menu"
                className="flex h-11 w-11 items-center justify-center rounded-lg text-[var(--text-secondary,#9CA3AF)] transition-colors hover:bg-[var(--bg-elevated,#1E1E1E)] hover:text-[var(--text-primary,#F3F4F6)]"
              >
                <X className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            {[
              { label: 'New Recipe Note', action: () => openRecipeEditor(null) },
              { label: 'Favorites', action: () => { setVaultView('favorites'); setActiveTab('grid'); } },
              { label: 'Grab from Web', action: () => openRecipeGrabber() },
              { label: 'Vault Intelligence', action: () => openVaultIntelligence(null) },
              { label: 'Meal Planner', action: () => setActiveTab('mealplan') },
              { label: 'Shopping List', action: () => setActiveTab('shopping') },
              { label: 'Themes', action: () => setActiveTab('themes') },
              { label: 'AI Settings', action: () => setActiveTab('providers') },
              { label: 'Connect Vault', action: () => setIsConnectVaultOpen(true) },
              { label: 'Recipe Index', action: () => setActiveTab('dataview') },
            ].map((item) => (
              <button
                key={item.label}
                onClick={() => {
                  setIsVaultIntelligenceOpen(false);
                  setVaultIntelligenceRecipeId(null);
                  setIsGrabberOpen(false);
                  setGrabberInitialUrl('');
                  closeRecipeEditor();
                  item.action();
                  setSelectedRecipe(null);
                  setIsMoreOpen(false);
                }}
                className="flex min-h-[48px] w-full items-center justify-between rounded-lg px-3 text-left text-[15px] text-[var(--text-primary,#F3F4F6)] transition-colors duration-[140ms] hover:bg-[var(--bg-elevated,#1E1E1E)]"
              >
                <span>{item.label}</span>
                <ChevronRight className="h-4 w-4 text-[var(--text-muted,#6B7280)]" strokeWidth={1.75} aria-hidden="true" />
              </button>
            ))}
          </div>
        </dialog>
      )}

      {/* Floating Active Timers Bar — hidden while Cooking Mode is open to avoid a duplicate dock */}
      {!cookingRecipe && (
        <ActiveTimersBar
        timers={activeTimers}
        onToggleTimer={handleToggleTimer}
        onDeleteTimer={handleDeleteTimer}
        onAddCustomTimer={handleAddCustomTimer}
        />
      )}

      {/* Fullscreen Cooking Mode Modal */}
      {cookingRecipe && (
        <React.Suspense fallback={null}>
          <CookingModeModal
            recipe={cookingRecipe.recipe}
            servings={cookingRecipe.servings}
            network={networkAdapter}
            voiceService={voiceService}
            activeTimers={activeTimers}
            onStartTimer={handleStartTimer}
            onToggleTimer={handleToggleTimer}
            onDeleteTimer={handleDeleteTimer}
            onAddCustomTimer={handleAddCustomTimer}
            onClose={() => setCookingMode(null)}
          />
        </React.Suspense>
      )}

      {/* Connect Obsidian Vault Modal */}
      <ConnectVaultModal
        isOpen={isConnectVaultOpen}
        onClose={() => setIsConnectVaultOpen(false)}
        vaultStatus={vaultStatus}
        setVaultStatus={setVaultStatus}
        recipes={personalRecipes}
        setRecipes={setPersonalRecipes}
        setMealPlan={setMealPlan}
        setShoppingCategories={setShoppingCategories}
        setNotes={setNotes}
        signatureImportOffer={signaturePromptOpen}
        signatureImportWritable={Boolean(vaultAdapter) && vaultWritePermission === 'granted'}
        signatureImportPermission={vaultWritePermission}
        signatureImportState={signatureImportState}
        onImportSignatureNine={() => { void handleImportSignatureNine(); }}
        onDismissSignatureImport={dismissSignatureImport}
        onOpenVaultFolder={isDesktopRuntime() && activeVaultRef.current.handle?.isDesktopVault
          ? () => { void openDesktopVaultFolder(); }
          : undefined}
        onImportedCollectionActivated={() => {
          setHasPersonalVaultCollection(true);
          setVaultView('all');
          setSelectedRecipe(null);
          setCookingRecipe(null);
          setEditingRecipe(null);
          setStarterSaveState(null);
          setStarterSavePending(false);
          setVaultNotice(null);
          setSignatureImportState({ status: 'idle', completed: 0, total: 0, summary: null });
          setSignaturePromptOpen(true);
        }}
        onReplaceCollection={transitionToUploadedCollection}
        beginCollectionImport={beginCollectionImportWithScope}
        captureCollectionSession={() => activeVaultRef.current.session}
        isCollectionOperationCurrent={(token) =>
          vaultAuthority.isCurrent(token as VaultSession | null | undefined)
        }
        onOpenWebGrabber={() => openRecipeGrabber()}
        onDirectVaultConnected={handleDirectVaultConnected}
        measurementPreference={measurementPreference}
        onMeasurementPreferenceChange={handleMeasurementPreferenceChange}
      />

      {/* About & Updates Modal */}
      <AboutUpdatesModal
        isOpen={isAboutUpdatesOpen}
        onClose={() => setIsAboutUpdatesOpen(false)}
        network={networkAdapter}
      />

      {/* SHISO — one conversational surface, opened from the global header,
          a recipe, or Advanced Nutrition. The presentation changes in place;
          the engine, transcript, provider routing, and save lifecycle do not. */}
      <ShisoModal
        isOpen={shiso.isOpen}
        presentation={isShisoWorkspaceOpen ? 'fullpage' : 'modal'}
        onClose={() => { setIsShisoWorkspaceOpen(false); shiso.close(); }}
        onExpandToWorkspace={() => setIsShisoWorkspaceOpen(true)}
        onReturnToCompact={() => setIsShisoWorkspaceOpen(false)}
        onBackToVault={returnToRecipeVault}
        activeConversationKeyOverride={activeConversationKeyForContext}
        conversationReloadToken={conversationReloadToken}
        onConversationsChanged={handleConversationsChanged}
        conversationHistory={conversationHistoryProps}
        network={networkAdapter}
        dictationAdapter={shisoDictationAdapter}
        vaultCapabilities={shisoVaultCapabilityOverride ?? shisoVaultCapabilities}
        kitchen={shisoKitchenCapability}
        kitchenAuthority={{
          active: kitchenAuthorityEffective.active,
          scopes: kitchenAuthorityEffective.scopes,
          available: nutritionAuthorityScope.length > 0,
          read: () => kitchenAuthorityLiveRef.current,
          onChange: updateKitchenAuthority,
          onRevoke: revokeKitchenAuthority,
        }}
        vaultScope={shisoDraftVaultScope}
        onVaultRecipeSelected={handleShisoVaultRecipeSelected}
        getSaveAuthorizationRecipe={getShisoSaveAuthorizationRecipe}
        imageRecovery={recipeImageRecoverySupport}
        imageRecoveryUnavailableReason={imageRecoveryUnavailableReason}
        getImageRecipe={getShisoImageRecipe}
        getImageRecipeById={getShisoImageRecipeById}
        onRecipeImageSaved={handleRecipeImageSaved}
        imageMutationRevision={imageMutationRevision}
        getImageMutationRevision={getImageMutationRevision}
        nutritionAuthority={{
          enabled: nutritionAuthorityActive,
          vaultScope: nutritionAuthorityScope,
        }}
        // General SHISO can select a Vault recipe during the same turn. Keep
        // that selection inside the capability/review owner without changing
        // the conversation context key from `global` to `recipe:*` halfway
        // through the turn; recipe/nutrition entry points still receive their
        // normal bound recipe context.
        recipe={shiso.source === 'global' || shiso.source === 'create' ? null : displayRecipe}
        nutritionSession={advancedNutritionBundle.session}
        nutritionBundleStatus={advancedNutritionBundle.status}
        loadNutritionBundle={async () => {
          // Calls the SAME controller the user's own "Load USDA data" button
          // calls. Deliberately no polling and no timer: the controller installs
          // the session when it is ready and the next Shiso turn observes it.
          return advancedNutritionBundle.load();
        }}
        runIndependentNutritionAnalysis={runIndependentShisoNutritionAnalysis}
        getIndependentNutritionSnapshot={getIndependentShisoNutritionSnapshot}
        getSavedNutritionRecipe={getShisoSavedNutritionRecipe}
        getSavedNutritionRecipeIdentity={getShisoSavedNutritionRecipeIdentity}
        isNutritionWorkingCopyApplied={isShisoNutritionWorkingCopyApplied}
        acceptIndependentNutrition={acceptIndependentShisoNutrition}
        applyIndependentNutritionReview={applyIndependentShisoNutritionReview}
        applyIndependentNutritionSourceSelection={applyIndependentShisoNutritionSourceSelection}
        applyIndependentNutritionCookingAdjustment={applyIndependentShisoNutritionCookingAdjustment}
        applyIndependentNutritionCookingBatch={applyIndependentShisoNutritionCookingBatch}
        requestIndependentNutritionCookingProposals={requestIndependentShisoNutritionCookingProposals}
        correctIndependentNutritionIngredient={applyIndependentNutritionIngredientCorrection}
        issueCorrectionAuthorization={issueCorrectionAuthorization}
        hasPendingNutritionCorrection={hasPendingNutritionCorrection}
        nutritionRows={shiso.snapshot?.rows ?? []}
        nutritionAiContributions={shiso.snapshot?.aiContributions ?? []}
        nutritionReviewRows={shiso.snapshot?.reviewRows ?? []}
        nutritionSummary={shiso.snapshot?.summary ?? null}
        nutritionUnsaved={shiso.snapshot?.unsaved ?? false}
        settings={settingsAdapter}
        measurementPreference={measurementPreference}
        onSaveCreatedDraft={async (draft: GeneratedRecipeDraft, provenance: GeneratedRecipeProvenance, preparedRecipe?: ObsidianRecipe) => {
          const recipeToSave = preparedRecipe ?? generatedDraftToObsidianRecipe({ draft, provenance });
          await handleSaveGeneratedRecipe(recipeToSave);
          // Bind the exact canonical record for the requested image workflow;
          // the raw generated draft is never passed to image recovery.
          shisoSelectedRecipeForReviewRef.current = recipeToSave;
          shisoNutritionReviewRef.current = null;
          return recipeToSave;
        }}
        onSaveWorkingRecipe={async (input) => {
          const result = await handleSaveWorkingRecipe(input);
          shisoSelectedRecipeForReviewRef.current = result.recipe;
          shisoNutritionReviewRef.current = null;
          return result;
        }}
      />

    </div>
    </VaultAssetScopeProvider>
  );
}
