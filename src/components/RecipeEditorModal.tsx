import { hasPreferredAdvancedNutrition } from '../application/recipeNutritionPresentation';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  Save,
  FileCode,
  FileText,
  Plus,
  Trash2,
  Check,
  Sparkles,
  FolderDown,
  Upload,
  Folder,
  Image as ImageIcon,
  BrainCircuit,
  PenLine,
} from 'lucide-react';
import {
  ObsidianRecipe,
  ObsidianCallout,
  ParsedIngredient,
  RecipeStep,
  RecipeNutrition,
  RecoveredRecipeMetadata,
} from '../types';
import {
  parseObsidianRecipeMarkdown,
  serializeRecipePreservingContent,
  serializeRecipeToObsidianMarkdown,
} from '../utils/markdownParser';
import { saveImageToVaultAssets, saveImageToVaultAssetsCollisionSafe, type SaveImageDeps, type SessionAssetRunner } from '../utils/vaultAssets';
import { validateRecipeAssetReferences } from '../utils/assetReferences';
import { resolveNewRecipeVaultPath } from '../core/vaultPath';
import { validateGeneratedImage } from '../core/recipeImage';
import type { NetworkAdapter } from '../application/adapters/NetworkAdapter';
import { buildAiSelectionRequestOptions } from '../application/aiSelection';
import { useVaultImage } from '../hooks/useVaultImage';
import { useVaultAssetScope } from '../hooks/VaultAssetScopeContext';
import { createTemporaryPreviewUrl, getReferenceScheme, releaseTemporaryPreviewUrl } from '../utils/assetProvenance';
import {
  resolveSafePreviewImageReference,
  resolveSafePreviewImageUrl,
} from '../utils/recipeImageSafety';

export {
  canonicalHttpUrl,
  resolveSafePreviewImageReference,
  resolveSafePreviewImageUrl,
} from '../utils/recipeImageSafety';
import {
  canApplyNutritionEstimate,
  type NutritionAssessment,
} from '../core/nutritionSanity';
import { calculateProductionBasicNutrition } from '../browser/basicNutrition';
import {
  NUTRITION_INCOMPLETE_MESSAGE,
  isPartialMachineNutrition,
} from '../utils/nutrition';
import { RecipeImageChooser, type AiImagePanelState, type RecipeImageChooserMode } from './RecipeImageChooser';
import {
  buildRepresentativeSearchInput,
  findRepresentativeImages,
  mapRepresentativeImageError,
  selectRepresentativeImage,
} from '../application/representativeImage';
import {
  recipeImagePreviewPath,
  requestImageGenerationQuote,
  requestGeneratedRecipeImage,
  fetchGeneratedPreviewBytes,
  mapRecipeImageRecoveryError,
  RecipeImageProviderClientError,
  type RecipeImageGenerationQuote,
} from '../application/recipeImageRecovery';
import { fetchProviderCatalog } from '../application-ui/providerCatalog';
import type {
  RepresentativeImageCandidate,
  RepresentativeImageProvenance,
} from '../core/representativeImage';
import {
  buildRepresentativeImageQuery,
  buildRepresentativeImageSuggestions,
  isRepresentativeImageProvenance,
} from '../core/representativeImage';

export interface RecipeEditorWorkspaceProps {
  initialRecipe?: ObsidianRecipe | null;
  folderHandle?: any;
  /** Injected asset save dependencies (asset boundary + binary downloader) from the shell. */
  imageService?: SaveImageDeps;
  /** Session-bound composite asset+recipe runner supplied by the App shell. */
  runSessionAsset?: SessionAssetRunner;
  /** Desktop shell hook: prepare a managed native Vault before the transaction. */
  onBeforeSave?: () => Promise<void> | void;
  onSave: (recipe: ObsidianRecipe) => Promise<void> | void;
  /** App-backend API transport (injected by the bootstrap). */
  network: NetworkAdapter;
  onClose: () => void;
  /** Opens AI Settings (used when no image provider is configured). */
  onOpenAiSettings?: () => void;
  /** Contextual Back label supplied by the shell (recipe detail vs Vault). */
  backLabel?: string;
}

export interface RecipeEditorModalProps extends RecipeEditorWorkspaceProps {}

/**
 * Determines the provenance attached to a nutrition block on save.
 *
 * - When the user directly edited a nutrition value (`nutritionDirty`), the
 *   block becomes `user_defined` (a deliberate human action; confidence medium).
 * - Otherwise the existing provenance is preserved verbatim (including the
 *   `undefined` absence for legacy recipes). Opening/editing unrelated metadata
 *   never relabels an existing AI/database/source block.
 */
export function deriveNutritionProvenance(
  nutritionDirty: boolean,
  current: Pick<RecipeNutrition, 'source' | 'confidence' | 'confidenceNote'> | undefined
): Pick<RecipeNutrition, 'source' | 'confidence' | 'confidenceNote'> {
  if (nutritionDirty) {
    // Fresh manual values: drop the old note because it described prior provenance.
    return { source: 'user_defined', confidence: 'medium', confidenceNote: undefined };
  }
  return {
    source: current?.source,
    confidence: current?.confidence,
    confidenceNote: current?.confidenceNote,
  };
}

/** Safe non-nutrition editor fields a metadata recovery may populate. */
export interface RecoveredEditorFieldUpdates {
  prepTime?: string;
  cookTime?: string;
  servings?: number;
  category?: string;
  cuisine?: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
}

/** The exact plan the Auto Recover handler applies to editor state. */
export interface RecoveredMetadataApplicationPlan {
  /** Non-nutrition field updates (only when the current value is empty). */
  updates: RecoveredEditorFieldUpdates;
  /** Number of non-nutrition fields that will be applied. */
  recoveredCount: number;
  /** True when the recovery provided machine nutrition and/or calories. */
  hasRecoveredNutrition: boolean;
  /** True ONLY when the centralized contract authorized applying nutrition. */
  nutritionApplicable: boolean;
  /** The authorized whole-recipe nutrition block, or null when omitted. */
  nutrition: RecipeNutrition | null;
  /** True when recovered nutrition/calories were present but omitted. */
  nutritionOmitted: boolean;
}

/**
 * Pure planner for the Auto Recover Metadata handler.
 *
 * Safe non-nutrition metadata is always planned. MACHINE-GENERATED nutrition is
 * passed through the SAME authoritative applicability contract used by the
 * dedicated estimator (`canApplyNutritionEstimate`), NOT through a
 * client-supplied boolean. Because automated machine-nutrition application is
 * intentionally disabled, recovered nutrition is currently omitted entirely and
 * no nutrition field is ever partially written. Existing values are never
 * overwritten (non-nutrition updates are gated on an empty current value).
 */
export function planRecoveredMetadataApplication(
  rec: RecoveredRecipeMetadata,
  current: {
    prepTime?: string;
    cookTime?: string;
    servings?: string | number;
    calories?: string;
    category?: string;
    cuisine?: string;
    difficulty?: string;
  },
  baseServings: number
): RecoveredMetadataApplicationPlan {
  const updates: RecoveredEditorFieldUpdates = {};
  let recoveredCount = 0;

  if (rec.prepTime?.value && !current.prepTime) {
    updates.prepTime = rec.prepTime.value;
    recoveredCount++;
  }
  if (rec.cookTime?.value && !current.cookTime) {
    updates.cookTime = rec.cookTime.value;
    recoveredCount++;
  }
  if (rec.servings?.value && (!current.servings || current.servings === '')) {
    updates.servings = rec.servings.value;
    recoveredCount++;
  }
  if (rec.category?.value && !current.category) {
    updates.category = rec.category.value;
    recoveredCount++;
  }
  if (rec.cuisine?.value && !current.cuisine) {
    updates.cuisine = rec.cuisine.value;
    recoveredCount++;
  }
  if (rec.difficulty?.value && (!current.difficulty || current.difficulty === 'Easy')) {
    updates.difficulty = rec.difficulty.value;
    recoveredCount++;
  }

  const nutritionValue = rec.nutrition?.value as
    | (RecipeNutrition & { assessment?: NutritionAssessment })
    | undefined;
  const hasRecoveredCalories =
    typeof rec.calories?.value === 'number' && Number.isFinite(rec.calories.value);
  const hasRecoveredNutrition = Boolean(nutritionValue) || hasRecoveredCalories;

  let nutritionApplicable = false;
  let nutrition: RecipeNutrition | null = null;
  if (nutritionValue) {
    const nutritionBase =
      typeof nutritionValue.servings === 'number' &&
      Number.isFinite(nutritionValue.servings) &&
      nutritionValue.servings > 0
        ? nutritionValue.servings
        : baseServings;
    nutritionApplicable = canApplyNutritionEstimate(
      nutritionValue,
      nutritionValue.assessment,
      nutritionBase
    ).ok;
    if (nutritionApplicable) {
      nutrition = { ...nutritionValue, servings: nutritionBase };
    }
  }

  return {
    updates,
    recoveredCount,
    hasRecoveredNutrition,
    nutritionApplicable,
    nutrition,
    // A top-level calories-only recovery is part of the same machine nutrition
    // result; it is authorized only together with the nutrition block.
    nutritionOmitted: hasRecoveredNutrition && !nutritionApplicable,
  };
}

/**
 * The shared parser appends later unclassified body sections to `notes`.
 * Visual editing should show only the authored notes block; unknown/custom
 * sections remain untouched in the preserved Raw Markdown baseline.
 */
function editableNotesText(value: string | undefined): string {
  if (!value) return '';
  const lines = value.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    if (/^##\s+/.test(line)) break;
    kept.push(line);
  }
  return kept.join('\n').trimEnd();
}

export function RecipeEditorWorkspace({
  initialRecipe,
  folderHandle,
  imageService,
  runSessionAsset,
  onBeforeSave,
  network,
  onSave,
  onClose,
  onOpenAiSettings,
  backLabel,
}: RecipeEditorWorkspaceProps) {
  const assetScope = useVaultAssetScope();
  const [activeTab, setActiveTab] = useState<'visual' | 'markdown'>('visual');

  // Form State
  const [title, setTitle] = useState(initialRecipe?.title || '');
  const [fileName, setFileName] = useState(initialRecipe?.fileName || 'New Recipe.md');
  const [tagsInput, setTagsInput] = useState(initialRecipe?.tags?.join(', ') || 'food/recipes, dinner');
  const [cuisine, setCuisine] = useState(initialRecipe?.cuisine || '');
  const [category, setCategory] = useState(initialRecipe?.category || '');
  const [prepTime, setPrepTime] = useState(initialRecipe?.prepTime || '');
  const [cookTime, setCookTime] = useState(initialRecipe?.cookTime || '');
  const [totalTime, setTotalTime] = useState(initialRecipe?.totalTime || '');
  const initialYieldLabel = initialRecipe?.yieldLabel?.trim() || '';
  const [yieldLabel, setYieldLabel] = useState(initialYieldLabel);
  const [yieldText, setYieldText] = useState(() =>
    initialYieldLabel || (initialRecipe?.servings !== undefined ? String(initialRecipe.servings) : '')
  );
  const [servings, setServings] = useState<string | number>(
    initialYieldLabel ? '' : initialRecipe?.servings !== undefined ? initialRecipe.servings : ''
  );
  const [difficulty, setDifficulty] = useState<'Easy' | 'Medium' | 'Hard'>(
    initialRecipe?.difficulty || 'Easy'
  );
  const [rating, setRating] = useState(initialRecipe?.rating ?? 0);
  const [ratingExplicit, setRatingExplicit] = useState(
    initialRecipe?.ratingExplicit === true || initialRecipe?.frontmatter?.rating !== undefined
  );
  const [source, setSource] = useState(initialRecipe?.source || '');
  const [description, setDescription] = useState(initialRecipe?.description || '');
  // Initialize per-serving nutrition fields from the recipe's nutrition block.
  // If the block has a servings denominator, divide totals by servings to get per-serving.
  // Legacy: if only `calories` (string) is present without nutrition block, treat as per-serving.
  const initialServingsForNutrition = typeof initialRecipe?.nutrition?.servings === 'number'
    ? initialRecipe.nutrition.servings
    : 1;
  const computePerServing = (total: number | undefined, servings: number, whole = false): string => {
    if (total === undefined || total === null || servings <= 0) return '';
    const val = total / servings;
    // Calories & sodium: whole number; macros: 1 decimal.
    if (whole) return String(Math.round(val));
    return Number.isInteger(val) ? String(Math.round(val)) : String(Math.round(val * 10) / 10);
  };
  const [calories, setCalories] = useState(() =>
    initialRecipe?.nutrition?.calories !== undefined
      ? computePerServing(initialRecipe.nutrition.calories, initialServingsForNutrition, true)
      : initialRecipe?.calories?.toString() || ''
  );
  const [protein, setProtein] = useState(() =>
    initialRecipe?.nutrition?.protein !== undefined
      ? computePerServing(initialRecipe.nutrition.protein, initialServingsForNutrition)
      : ''
  );
  const [carbs, setCarbs] = useState(() =>
    initialRecipe?.nutrition?.carbohydrates !== undefined
      ? computePerServing(initialRecipe.nutrition.carbohydrates, initialServingsForNutrition)
      : ''
  );
  const [fat, setFat] = useState(() =>
    initialRecipe?.nutrition?.fat !== undefined
      ? computePerServing(initialRecipe.nutrition.fat, initialServingsForNutrition)
      : ''
  );
  const [fiber, setFiber] = useState(() =>
    initialRecipe?.nutrition?.fiber !== undefined
      ? computePerServing(initialRecipe.nutrition.fiber, initialServingsForNutrition)
      : ''
  );
  const [sodium, setSodium] = useState(() =>
    initialRecipe?.nutrition?.sodium !== undefined
      ? computePerServing(initialRecipe.nutrition.sodium, initialServingsForNutrition, true)
      : ''
  );
  // Initialize whole-recipe totals from the nutrition block (or legacy calories).
  const initialTotals = React.useMemo((): Partial<RecipeNutrition> => {
    if (initialRecipe?.nutrition) {
      const base = initialRecipe.nutrition.servings;
      const multiplier = typeof base === 'number' && base > 0 ? 1 : (Number(initialRecipe.servings) || 1);
      return Object.fromEntries(Object.entries(initialRecipe.nutrition).map(([key, value]) =>
        [key, ['calories', 'protein', 'carbohydrates', 'fat', 'fiber', 'sodium'].includes(key) && typeof value === 'number' ? value * multiplier : value]));
    }
    if (initialRecipe?.calories !== undefined && initialRecipe?.calories !== null) {
      const cal = typeof initialRecipe.calories === 'number' ? initialRecipe.calories : parseFloat(String(initialRecipe.calories));
      if (Number.isFinite(cal)) return { calories: cal * (Number(initialRecipe?.servings) || 1) };
    }
    return {};
  }, [initialRecipe]);
  const [image, setImage] = useState(initialRecipe?.image || '');
  const [isEstimatingNutrition, setIsEstimatingNutrition] = useState(false);
  const [nutritionError, setNutritionError] = useState<string | null>(null);
  const [nutritionSuccess, setNutritionSuccess] = useState(false);
  const [nutritionCoverageNote, setNutritionCoverageNote] = useState<string | null>(null);
  const [nutritionFromEstimate, setNutritionFromEstimate] = useState(false);
  const [nutritionPartial, setNutritionPartial] = useState(false);
  const [partialOverwriteApproved, setPartialOverwriteApproved] = useState(false);
  const priorCompleteNutrition = !!initialRecipe && !isPartialMachineNutrition(initialRecipe.nutrition) &&
    (!!initialRecipe.nutrition || (initialRecipe.calories !== undefined && initialRecipe.calories !== null && String(initialRecipe.calories).trim() !== ''));
  const [nutritionIngredientKey, setNutritionIngredientKey] = useState<string | null>(null);
  const [nutritionDirty, setNutritionDirty] = useState(false);
  const [nutritionProvenance, setNutritionProvenance] = useState<
    Pick<RecipeNutrition, 'source' | 'confidence' | 'confidenceNote'>
  >(() => ({
    source: initialRecipe?.nutrition?.source,
    confidence: initialRecipe?.nutrition?.confidence,
    confidenceNote: initialRecipe?.nutrition?.confidenceNote,
  }));
  // WHOLE-RECIPE totals (source of truth). These are the total nutrients for
  // the entire recipe batch. Per-serving display values are derived by dividing
  // by the current `servings` value. When the user edits a per-serving field,
  // the totals are updated (edited_value × current_servings). When servings
  // changes, per-serving display is recomputed from totals (unless that field
  // has been manually edited).
  const [nutritionTotals, setNutritionTotals] = useState<Partial<RecipeNutrition>>(initialTotals);
  // Legacy nutrition without its own denominator is per-serving data. If the
  // recipe also has no serving count, the first count supplied establishes the
  // batch total; after that, ordinary serving edits preserve the batch total.
  const legacyNutritionNeedsServingBasis = useRef(
    Object.keys(initialTotals).length > 0 &&
      !(typeof initialRecipe?.nutrition?.servings === 'number' && initialRecipe.nutrition.servings > 0) &&
      !(typeof initialRecipe?.servings === 'number' && initialRecipe.servings > 0)
  );
  // Track which per-serving fields have been manually edited since the last
  // calculation or servings change. Only dirty fields are NOT recomputed when
  // servings changes.
  const [nutritionDirtyFields, setNutritionDirtyFields] = useState<Set<string>>(new Set());
  const [isSavingImageAsset, setIsSavingImageAsset] = useState(false);
  const [isAssetPickerOpen, setIsAssetPickerOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const applyServingsValue = (value: string | number, syncYieldText = true) => {
    const nextServings = typeof value === 'number' ? value : parseFloat(value);
    if (legacyNutritionNeedsServingBasis.current && Number.isFinite(nextServings) && nextServings > 0) {
      // Preserve legacy per-serving values when the first serving count is
      // recovered/entered, then establish exact whole-recipe totals once.
      setNutritionTotals((current) => {
        const nutrientKeys = ['calories', 'protein', 'carbohydrates', 'fat', 'fiber', 'sodium'];
        return Object.fromEntries(Object.entries(current).map(([key, amount]) => [
          key,
          nutrientKeys.includes(key) && typeof amount === 'number' ? amount * nextServings : amount,
        ]));
      });
      legacyNutritionNeedsServingBasis.current = false;
    }
    setServings(value);
    if (syncYieldText) {
      setYieldLabel('');
      setYieldText(value === '' || value === null || value === undefined ? '' : String(value));
    }
  };

  const handleServingsChange = (value: string | number) => {
    applyServingsValue(value, true);
  };

  /**
   * One editorial Yield field: a pure positive number is a numeric serving
   * yield; anything else (descriptive count, range, item yield) is preserved
   * verbatim as the canonical `yieldLabel` and never becomes a person-serving
   * count or nutrition denominator.
   */
  const handleYieldInputChange = (raw: string) => {
    setYieldText(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setYieldLabel('');
      applyServingsValue('', false);
      return;
    }
    if (/^\d+(?:\.\d+)?$/.test(trimmed) && Number(trimmed) > 0) {
      setYieldLabel('');
      applyServingsValue(Number(trimmed), false);
      return;
    }
    setYieldLabel(trimmed);
    applyServingsValue('', false);
  };

  // Two-mode image chooser (Phase 2): Licensed Search (default, free) and
  // Generate with AI (explicit). Opening/switching/typing make ZERO provider calls.
  const [imageChooserMode, setImageChooserMode] = useState<RecipeImageChooserMode>('licensed');
  const [representativeOpen, setRepresentativeOpen] = useState(false);
  const [representativeCandidates, setRepresentativeCandidates] = useState<RepresentativeImageCandidate[]>([]);
  const [representativeQuery, setRepresentativeQuery] = useState('');
  const [representativeSearchTerms, setRepresentativeSearchTerms] = useState('');
  const [representativeSuggestions, setRepresentativeSuggestions] = useState<string[]>([]);
  const [representativeBusy, setRepresentativeBusy] = useState(false);
  const [representativeMessage, setRepresentativeMessage] = useState<string | null>(null);
  const [representativeError, setRepresentativeError] = useState<string | null>(null);
  // Monotonic search generation: a NEW search immediately invalidates any prior
  // candidate/preview selection, and a SLOW older response can never overwrite
  // or reauthorize results from a newer search.
  const [representativeSearchGeneration, setRepresentativeSearchGeneration] = useState(0);
  const representativeSearchGenRef = useRef(0);
  // Provenance of the CURRENT image. Initialized from the recipe's frontmatter
  // (a representative image already saved on this recipe).
  const [representativeProvenance, setRepresentativeProvenance] = useState<RepresentativeImageProvenance | null>(() => {
    const existing = initialRecipe?.frontmatter?.['codex_representative_image'];
    return isRepresentativeImageProvenance(existing) ? existing : null;
  });
  // True once the image has been changed through a NON-representative path, so
  // stale representative/generated provenance is removed on save.
  const [imageProvenanceCleared, setImageProvenanceCleared] = useState(false);
  // A selected representative OR AI-generated image whose Asset write is
  // DEFERRED until Save. The discriminator selects the truthful provenance.
  type PendingImage =
    | { kind: 'representative'; blob: Blob; ext: string; provenance: RepresentativeImageProvenance }
    | { kind: 'generated'; blob: Blob; ext: string; provider: string; model: string };
  const [pendingImage, setPendingImage] = useState<PendingImage | null>(null);
  // Object URLs created by THIS flow. They are revoked only after React has
  // switched away from them (or on unmount) — never while still active.
  const representativePreviewUrlsRef = useRef<Set<string>>(new Set());
  // Synchronous Save-transaction lock (I1): two clicks can never enter the
  // Asset writer twice. Released on every success and failure path.
  const saveTransactionRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  // Mount liveness (I2): false after unmount so late async completions never
  // create untracked object URLs or touch state.
  const mountedRef = useRef(true);
  // Monotonic preview-operation generation shared by the representative
  // select path (I2): close/replace bumps it so a late selection result is
  // dropped (and any late-created object URL immediately revoked).
  const previewRunRef = useRef(0);
  // Image/provenance state BEFORE the pending representative selection, so a
  // failed Save can restore the original recipe/image state.
  const preRepresentativeRef = useRef<{
    image: string;
    provenance: RepresentativeImageProvenance | null;
    cleared: boolean;
  } | null>(null);

  // ---- Generate with AI (Phase 2) -----------------------------------------
  const [aiPhase, setAiPhase] = useState<AiImagePanelState['phase']>('idle');
  const [aiQuote, setAiQuote] = useState<RecipeImageGenerationQuote | null>(null);
  const [aiPreview, setAiPreview] = useState<{ provider: string; model: string; previewUrl: string } | null>(null);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [aiMessageKind, setAiMessageKind] = useState<'info' | 'error'>('info');
  // undefined = unknown (show the Generate action; the server fails closed).
  const [aiProviderConfigured, setAiProviderConfigured] = useState<boolean | undefined>(undefined);
  const [aiBusy, setAiBusy] = useState(false);
  const aiProviderCheckedRef = useRef(false);
  // Monotonic AI-run generation. Cancel/close/replace bumps it so a late async
  // quote/generation result can never repopulate the panel after the dialog was
  // dismissed (the same liveness pattern as the licensed search).
  const aiRunRef = useRef(0);
  const invalidateAiRun = (): void => {
    aiRunRef.current += 1;
  };
  // The accepted generated preview whose Asset write is DEFERRED until Save.
  const aiPreviewRef = useRef<{
    token: string;
    blob: Blob;
    ext: string;
    provider: string;
    model: string;
    previewUrl: string;
  } | null>(null);
  // Truthful generated-image provenance initialized from the recipe frontmatter.
  const [generatedProvenance, setGeneratedProvenance] = useState<Record<string, unknown> | null>(() => {
    const existing = initialRecipe?.frontmatter?.['codex_generated_image'];
    return existing && typeof existing === 'object' && !Array.isArray(existing)
      ? (existing as Record<string, unknown>)
      : null;
  });

  useEffect(() => {
    // Do not revoke a preview while a Save transaction may still roll back to
    // it. Successful saves release preview URLs explicitly; failed saves restore
    // the still-live preview.
    if (saveTransactionRef.current) return;
    for (const url of representativePreviewUrlsRef.current) {
      if (url !== image) {
        releaseTemporaryPreviewUrl(url);
        representativePreviewUrlsRef.current.delete(url);
      }
    }
  }, [image]);

  useEffect(
    () => () => {
      mountedRef.current = false;
      // Advance every async generation so late quote/generation/byte results
      // can never repopulate a dismissed dialog (I2).
      aiRunRef.current += 1;
      previewRunRef.current += 1;
      representativeSearchGenRef.current += 1;
      for (const url of representativePreviewUrlsRef.current) releaseTemporaryPreviewUrl(url);
      representativePreviewUrlsRef.current.clear();
    },
    []
  );

  /**
   * Any NON-representative image change (manual URL, vault picker, upload,
   * Remove Image, AI generation) MUST clear representative provenance so a
   * different image never keeps stale licensing/attribution.
   */
  const setImageManually = (value: string): void => {
    setImage(value);
    setRepresentativeProvenance(null);
    setGeneratedProvenance(null);
    setImageProvenanceCleared(true);
    setPendingImage(null);
    aiPreviewRef.current = null;
    setAiPreview(null);
  };

  // DOM-derived editable image text is never passed raw to the shared image
  // resolver or a rendering sink. Canonical remote, approved bundled, Vault
  // local and scope/temporary-preview references survive; everything else is
  // withheld (the raw input remains editable so the user can correct it).
  const safeImageReference = resolveSafePreviewImageReference(image, assetScope);
  const previewImageUrl = useVaultImage(safeImageReference, undefined, folderHandle);
  const safePreviewImageUrl = resolveSafePreviewImageUrl(previewImageUrl, assetScope);
  const safeRemoteImage =
    safeImageReference && /^https?:\/\//i.test(safeImageReference)
      ? safeImageReference
      : undefined;

  // Callouts (all authored callouts survive; new/empty notes start with one
  // editable tip, omitted from the saved note while its content is blank).
  const [callouts, setCallouts] = useState<ObsidianCallout[]>(() => {
    const existing = (initialRecipe?.callouts || []).filter(
      (callout) => callout && typeof callout.content === 'string'
    );
    return existing.length > 0
      ? existing.map((callout) => ({ ...callout }))
      : [{ type: 'tip', title: "Chef's Tip", content: '' }];
  });

  // Ingredients text (line by line)
  const [ingredientsText, setIngredientsText] = useState(
    initialRecipe?.ingredients
      ?.map((i) => i.original)
      .join('\n') || ''
  );

  // Instructions text (numbered or step by step)
  const [instructionsText, setInstructionsText] = useState(
    initialRecipe?.instructions
      ?.map((step) => `${step.stepNumber}. ${step.text}`)
      .join('\n') || ''
  );

  const [notes, setNotes] = useState(() => editableNotesText(initialRecipe?.notes));

  // Raw Markdown buffer (the visual form and this buffer are synchronized only
  // at explicit mode boundaries so authored changes on either side can never be
  // silently overwritten).
  const [rawMarkdown, setRawMarkdown] = useState(initialRecipe?.rawMarkdown || '');
  const rawMarkdownTouchedRef = useRef(false);
  // Canonical baseline for preserving unknown frontmatter and custom sections
  // through visual edits. It advances only when raw Markdown is explicitly
  // hydrated back into the visual form.
  const baseRawMarkdownRef = useRef(initialRecipe?.rawMarkdown || '');
  const baseFrontmatterRef = useRef<Record<string, unknown>>(
    initialRecipe?.frontmatter ? { ...initialRecipe.frontmatter } : {}
  );
  const baseMetaRef = useRef({
    isFavorite: initialRecipe?.isFavorite,
    ratingExplicit: initialRecipe?.ratingExplicit,
    ratingSource: initialRecipe?.ratingSource,
  });

  const generateCurrentMarkdown = (
    imageOverride?: string,
    provenanceOverride: RepresentativeImageProvenance | null = representativeProvenance,
    generatedOverride: Record<string, unknown> | null = generatedProvenance
  ): string => {
    const tags = tagsInput.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
    const parsedIngs: ParsedIngredient[] = ingredientsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => ({
        original: l,
        name: l.replace(/^[-*+]\s*(\[[ xX]\]\s*)?/, ''),
      }));

    const parsedSteps: RecipeStep[] = instructionsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l, idx) => ({
        stepNumber: idx + 1,
        text: l.replace(/^\d+\.\s*/, ''),
      }));

    const parsedServings = typeof servings === 'number' ? servings : parseFloat(String(servings));
    const trimmedYieldLabel = yieldLabel.trim();
    const numericServings =
      !trimmedYieldLabel && !isNaN(parsedServings) && parsedServings > 0 ? parsedServings : undefined;
    // The editor fields hold PER-SERVING values for the CURRENT `servings` value.
    // On save, convert to WHOLE-RECIPE totals using the current parsedServings.
    // A descriptive/range yield is never a numeric person-serving denominator.
    const nutritionUsesServings =
      nutritionFromEstimate || nutritionDirty || Object.keys(nutritionTotals).length > 0;
    const nutritionServings = nutritionUsesServings && numericServings ? numericServings : undefined;

    // Calories may be entered as a plain number or with a unit suffix ("520 kcal").
    // Parse the numeric value WITHOUT stripping the decimal point (the old
    // `replace(/\D/g,'')` turned "374.8" into "3748").
    const parsedCalNum = (() => {
      const raw = calories.trim();
      if (!raw) return undefined;
      const direct = parseFloat(raw);
      if (Number.isFinite(direct)) return direct;
      return undefined;
    })();

    // When nutritionUsesServings is true, the editor fields hold PER-SERVING values
    // for the current `servings`. The saved nutrition block must store WHOLE-RECIPE
    // totals with the current `servings` as the denominator.
    const scaledProtein = nutritionTotals.protein;
    const scaledCarbs = nutritionTotals.carbohydrates;
    const scaledFat = nutritionTotals.fat;
    const scaledFiber = nutritionTotals.fiber;
    const scaledSodium = nutritionTotals.sodium;
    const scaledCalNum = nutritionTotals.calories;

    const hasNutrition = [scaledCalNum, scaledProtein, scaledCarbs, scaledFat, scaledFiber, scaledSodium].some(value => typeof value === 'number' && Number.isFinite(value));
    // Keep untrusted editable input behind the same allowlist/canonicalizer
    // before it can enter persisted recipe state (and downstream shared
    // cards/exports) or temporary Markdown previews.
    const safeImageForMarkdown =
      imageOverride !== undefined
        ? resolveSafePreviewImageReference(imageOverride, assetScope)
        : safeImageReference;
    const activeCallouts: ObsidianCallout[] = callouts
      .map((callout) => ({
        type: (callout.type || 'tip') as ObsidianCallout['type'],
        title: callout.title?.trim() || undefined,
        content: callout.content || '',
      }))
      .filter((callout) => callout.content.trim().length > 0);

    const partial: Partial<ObsidianRecipe> = {
      title: title || 'Untitled Recipe',
      tags: tags.length > 0 ? tags : ['food/recipes'],
      cuisine: cuisine || 'General',
      category: category || 'Main Course',
      prepTime: prepTime.trim() || undefined,
      cookTime: cookTime.trim() || undefined,
      totalTime: totalTime.trim() || undefined,
      servings: numericServings,
      yieldLabel: trimmedYieldLabel || undefined,
      difficulty,
      rating,
      ratingExplicit,
      source: source.trim() || undefined,
      // `isFavorite` is not edited by this modal. Carry it through the
      // regenerated Markdown so an unrelated visual edit cannot silently turn a
      // favorite off. Leave it absent for legacy/new recipes without a flag.
      isFavorite: baseMetaRef.current.isFavorite,
      // Legacy calories field: store PER-SERVING value (not scaled) for backward compatibility.
      calories: calories.trim() || (parsedCalNum !== undefined ? parsedCalNum.toString() : undefined),
      nutrition: hasNutrition
        ? (() => {
            const prov = deriveNutritionProvenance(nutritionDirty, nutritionProvenance);
            const persistedProvenance = nutritionPartial && nutritionFromEstimate
              ? {
                  source: 'offline_heuristic' as const,
                  confidence: 'low' as const,
                  confidenceNote: `${nutritionProvenance.confidenceNote ?? 'Pinned USDA estimate'} PARTIAL subtotal: unresolved ingredients are excluded; full recipe totals are unknown.`,
                }
              : prov;
            return {
              calories: scaledCalNum,
              protein: scaledProtein,
              carbohydrates: scaledCarbs,
              fat: scaledFat,
              fiber: scaledFiber,
              sodium: scaledSodium,
              servings: nutritionServings,
              source: persistedProvenance.source,
              confidence: persistedProvenance.confidence,
              confidenceNote: persistedProvenance.confidenceNote,
            };
          })()
        : undefined,
      image: safeImageForMarkdown || undefined,
      // Preserve the freeform intro/body prose. It may contain supported
      // Markdown/Obsidian/HTML image references that must survive the visual
      // save and reach destination validation rather than being silently lost.
      description: description || '',
      callouts: activeCallouts,
      ingredients: parsedIngs,
      instructions: parsedSteps,
      notes: notes || undefined,
      frontmatter: (() => {
        const fm: Record<string, unknown> = { ...baseFrontmatterRef.current };
        if (generatedOverride) {
          // An AI-generated image must not retain stale representative provenance.
          delete fm['codex_representative_image'];
          fm['codex_generated_image'] = generatedOverride;
        } else if (provenanceOverride) {
          // A representative image must not retain stale generated provenance.
          delete fm['codex_generated_image'];
          fm['codex_representative_image'] = provenanceOverride;
        } else if (imageProvenanceCleared) {
          // A non-representative image change clears stale representative AND
          // generated provenance (a different image must not keep stale licensing).
          delete fm['codex_representative_image'];
          delete fm['codex_generated_image'];
        }
        // The canonical serializer only writes these three fields when their
        // frontmatter slot already exists. Carry the current edited values so
        // new recipes and custom-frontmatter edits never lose them.
        fm.cuisine = cuisine || 'General';
        fm.category = category || 'Main Course';
        fm.difficulty = difficulty;
        return fm;
      })(),
    };

    return serializeRecipeToObsidianMarkdown(partial);
  };

  /**
   * Builds the canonical recipe represented by the current visual form while
   * preserving the authored Markdown body/frontmatter baseline for unknown
   * sections and custom metadata.
   */
  const buildVisualRecipeBase = (options?: {
    imagePathOverride?: string;
    provenanceOverride?: RepresentativeImageProvenance | null;
    generatedOverride?: Record<string, unknown> | null;
  }): ObsidianRecipe => {
    const md = generateCurrentMarkdown(
      options?.imagePathOverride,
      options?.provenanceOverride !== undefined
        ? options.provenanceOverride
        : representativeProvenance,
      options?.generatedOverride !== undefined
        ? options.generatedOverride
        : generatedProvenance
    );
    const safeName = fileName.endsWith('.md')
      ? fileName
      : `${(title || 'New Recipe').replace(/[\/\\?%*:|"<>]/g, '-')}.md`;
    const finalRecipe = parseObsidianRecipeMarkdown(
      md,
      safeName,
      // Existing recipe: keep authoritative filePath. New recipe: connected root.
      initialRecipe?.filePath || resolveNewRecipeVaultPath(safeName)
    );
    if (baseRawMarkdownRef.current) {
      // Existing authored body (including unknown headings/sections) anchors
      // the preserving serializer. New recipes keep the generated body.
      finalRecipe.rawMarkdown = baseRawMarkdownRef.current;
    }
    if (initialRecipe) {
      finalRecipe.isFavorite = baseMetaRef.current.isFavorite;
      finalRecipe.ratingSource = baseMetaRef.current.ratingSource;
    }
    finalRecipe.ratingExplicit = ratingExplicit;
    if (initialRecipe?.id) finalRecipe.id = initialRecipe.id;
    if (initialRecipe?.fileHandle) finalRecipe.fileHandle = initialRecipe.fileHandle;
    return finalRecipe;
  };

  /**
   * Applies explicit Recipe Markdown edits back onto the visual form so a mode
   * switch is a lossless view change, never a silent reset of authored content.
   */
  const hydrateVisualFromParsedMarkdown = (markdown: string, parsed: ObsidianRecipe) => {
    baseRawMarkdownRef.current = markdown;
    baseFrontmatterRef.current = { ...(parsed.frontmatter || {}) };
    baseMetaRef.current = {
      isFavorite: parsed.isFavorite,
      ratingExplicit: parsed.ratingExplicit === true,
      ratingSource: parsed.ratingSource,
    };

    setTitle(parsed.title || '');
    setTagsInput((parsed.tags || []).join(', '));
    setCuisine(parsed.cuisine || '');
    setCategory(parsed.category || '');
    setPrepTime(parsed.prepTime || '');
    setCookTime(parsed.cookTime || '');
    setTotalTime(parsed.totalTime || '');
    const nextYieldLabel = parsed.yieldLabel?.trim() || '';
    setYieldLabel(nextYieldLabel);
    if (nextYieldLabel) {
      setServings('');
      setYieldText(nextYieldLabel);
    } else if (parsed.servings !== undefined && parsed.servings !== null) {
      setServings(parsed.servings);
      setYieldText(String(parsed.servings));
    } else {
      setServings('');
      setYieldText('');
    }
    setDifficulty(parsed.difficulty || 'Easy');
    setRating(parsed.rating ?? 0);
    setRatingExplicit(parsed.ratingExplicit === true);
    setSource(parsed.source || '');
    setDescription(parsed.description || '');
    setIngredientsText((parsed.ingredients || []).map((ingredient) => ingredient.original).join('\n'));
    setInstructionsText(
      (parsed.instructions || [])
        .map((step) => `${step.stepNumber}. ${step.text}`)
        .join('\n')
    );
    setNotes(editableNotesText(parsed.notes));
    setCallouts(
      parsed.callouts && parsed.callouts.length > 0
        ? parsed.callouts.map((callout) => ({ ...callout }))
        : [{ type: 'tip', title: "Chef's Tip", content: '' }]
    );

    // Re-hydrate nutrition using the same total/per-serving contract as load.
    const block = parsed.nutrition;
    const blockHasDenominator =
      typeof block?.servings === 'number' && Number.isFinite(block.servings) && block.servings > 0;
    if (block) {
      const multiplier = blockHasDenominator ? 1 : Number(parsed.servings) || 1;
      const nextTotals: Partial<RecipeNutrition> = {
        ...(typeof block.calories === 'number' ? { calories: block.calories * multiplier } : {}),
        ...(typeof block.protein === 'number' ? { protein: block.protein * multiplier } : {}),
        ...(typeof block.carbohydrates === 'number' ? { carbohydrates: block.carbohydrates * multiplier } : {}),
        ...(typeof block.fat === 'number' ? { fat: block.fat * multiplier } : {}),
        ...(typeof block.fiber === 'number' ? { fiber: block.fiber * multiplier } : {}),
        ...(typeof block.sodium === 'number' ? { sodium: block.sodium * multiplier } : {}),
      };
      setNutritionTotals(nextTotals);
      const perBasis = blockHasDenominator ? (block.servings as number) : 1;
      setCalories(
        block.calories !== undefined
          ? computePerServing(block.calories, perBasis, true)
          : parsed.calories?.toString() || ''
      );
      setProtein(block.protein !== undefined ? computePerServing(block.protein, perBasis) : '');
      setCarbs(block.carbohydrates !== undefined ? computePerServing(block.carbohydrates, perBasis) : '');
      setFat(block.fat !== undefined ? computePerServing(block.fat, perBasis) : '');
      setFiber(block.fiber !== undefined ? computePerServing(block.fiber, perBasis) : '');
      setSodium(block.sodium !== undefined ? computePerServing(block.sodium, perBasis, true) : '');
      setNutritionProvenance({
        source: block.source,
        confidence: block.confidence,
        confidenceNote: block.confidenceNote,
      });
      legacyNutritionNeedsServingBasis.current =
        !blockHasDenominator &&
        !(typeof parsed.servings === 'number' && parsed.servings > 0) &&
        Object.keys(nextTotals).length > 0;
    } else if (
      parsed.calories !== undefined &&
      parsed.calories !== null &&
      String(parsed.calories).trim() !== ''
    ) {
      setCalories(String(parsed.calories));
      setProtein('');
      setCarbs('');
      setFat('');
      setFiber('');
      setSodium('');
      const rawCalories = parseFloat(String(parsed.calories));
      setNutritionTotals(
        Number.isFinite(rawCalories) ? { calories: rawCalories * (Number(parsed.servings) || 1) } : {}
      );
      setNutritionProvenance({});
      legacyNutritionNeedsServingBasis.current =
        Number.isFinite(rawCalories) && !(typeof parsed.servings === 'number' && parsed.servings > 0);
    } else {
      setCalories('');
      setProtein('');
      setCarbs('');
      setFat('');
      setFiber('');
      setSodium('');
      setNutritionTotals({});
      setNutritionProvenance({});
      legacyNutritionNeedsServingBasis.current = false;
    }
    setNutritionDirtyFields(new Set());
    setNutritionFromEstimate(false);
    setNutritionPartial(false);
    setPartialOverwriteApproved(false);
    setNutritionError(null);
    setNutritionSuccess(false);
    setNutritionCoverageNote(null);
    setNutritionDirty(false);

    const nextImage = parsed.image || '';
    if (pendingImage && nextImage !== image) {
      setPendingImage(null);
      aiPreviewRef.current = null;
      setAiPreview(null);
    }
    setImage(nextImage);
    const fm = parsed.frontmatter || {};
    const nextRepresentative = fm['codex_representative_image'];
    setRepresentativeProvenance(
      isRepresentativeImageProvenance(nextRepresentative) ? nextRepresentative : null
    );
    const nextGenerated = fm['codex_generated_image'];
    setGeneratedProvenance(
      nextGenerated && typeof nextGenerated === 'object' && !Array.isArray(nextGenerated)
        ? (nextGenerated as Record<string, unknown>)
        : null
    );
    setImageProvenanceCleared(false);
    setSaveError(null);
  };

  const handleSelectMode = (nextMode: 'visual' | 'markdown') => {
    if (nextMode === activeTab) return;
    if (nextMode === 'markdown') {
      const canonicalMarkdown = serializeRecipePreservingContent(buildVisualRecipeBase());
      setRawMarkdown(canonicalMarkdown);
      rawMarkdownTouchedRef.current = false;
      setActiveTab('markdown');
      return;
    }
    if (rawMarkdownTouchedRef.current) {
      const safeName = fileName.endsWith('.md')
        ? fileName
        : `${(title || 'New Recipe').replace(/[\/\\?%*:|"<>]/g, '-')}.md`;
      try {
        const parsed = parseObsidianRecipeMarkdown(
          rawMarkdown,
          safeName,
          initialRecipe?.filePath || resolveNewRecipeVaultPath(fileName)
        );
        hydrateVisualFromParsedMarkdown(rawMarkdown, parsed);
        rawMarkdownTouchedRef.current = false;
      } catch {
        // Never discard authored Markdown on a failed view switch.
        setSaveError(
          'The Recipe Markdown could not be read. Your Markdown is still here; fix it before switching to Visual Editor.'
        );
        return;
      }
    }
    setActiveTab('visual');
  };

  const handleModeTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    current: 'visual' | 'markdown'
  ) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: 'visual' | 'markdown' = current === 'visual' ? 'markdown' : 'visual';
    handleSelectMode(next);
    document.getElementById(next === 'visual' ? 'editor-visual-tab' : 'editor-markdown-tab')?.focus();
  };

  // Recompute per-serving display values when servings changes.
  // Only fields NOT manually edited (not in nutritionDirtyFields) are updated.
  useEffect(() => {
    const parsedServings = typeof servings === 'number' ? servings : parseFloat(String(servings));
    if (!isNaN(parsedServings) && parsedServings > 0 && Object.keys(nutritionTotals).length > 0) {
      const newCalories = nutritionTotals.calories !== undefined ? computePerServing(nutritionTotals.calories, parsedServings, true) : '';
      const newProtein = nutritionTotals.protein !== undefined ? computePerServing(nutritionTotals.protein, parsedServings) : '';
      const newCarbs = nutritionTotals.carbohydrates !== undefined ? computePerServing(nutritionTotals.carbohydrates, parsedServings) : '';
      const newFat = nutritionTotals.fat !== undefined ? computePerServing(nutritionTotals.fat, parsedServings) : '';
      const newFiber = nutritionTotals.fiber !== undefined ? computePerServing(nutritionTotals.fiber, parsedServings) : '';
      const newSodium = nutritionTotals.sodium !== undefined ? computePerServing(nutritionTotals.sodium, parsedServings, true) : '';

      if (!nutritionDirtyFields.has('calories')) setCalories(newCalories);
      if (!nutritionDirtyFields.has('protein')) setProtein(newProtein);
      if (!nutritionDirtyFields.has('carbs')) setCarbs(newCarbs);
      if (!nutritionDirtyFields.has('fat')) setFat(newFat);
      if (!nutritionDirtyFields.has('fiber')) setFiber(newFiber);
      if (!nutritionDirtyFields.has('sodium')) setSodium(newSodium);
    }
    // Clear dirty fields when servings changes — the user gets fresh computed values.
    // They can edit again if needed.
    if (nutritionDirtyFields.size > 0) {
      setNutritionDirtyFields(new Set());
    }
  }, [servings, nutritionTotals, nutritionDirtyFields]);

  const currentNutritionInput = JSON.stringify([ingredientsText, servings]);
  const nutritionInputRef = useRef(currentNutritionInput);
  nutritionInputRef.current = currentNutritionInput;
  const nutritionEstimateSeq = useRef(0);
  useEffect(() => () => { nutritionEstimateSeq.current += 1; }, []);

  const handleEstimateNutrition = async () => {
    const seq = ++nutritionEstimateSeq.current;
    const inputKey = nutritionInputRef.current;
    setIsEstimatingNutrition(true);
    setNutritionError(null);
    setNutritionSuccess(false);
    setNutritionCoverageNote(null);

    try {
      const lines = ingredientsText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);

      if (lines.length === 0) {
        throw new Error('Please add ingredients before calculating nutrition.');
      }

      // Preserve the authored serving count for disclosure purposes. Calculation
      // falls back to the shared four-serving basis inside the nutrition engine.
      const authoredServings = typeof servings === 'number'
        ? servings
        : (String(servings ?? '').trim() === '' ? undefined : parseFloat(String(servings)));
      const numServings = Number.isFinite(authoredServings) && (authoredServings as number) > 0
        ? (authoredServings as number)
        : undefined;

      // ONE shared Basic Nutrition engine (the SAME service the main recipe page
      // uses). Deterministic, local, no provider call: the pinned USDA
      // catalog, shared parsing, applicable portions, and disclosed quantity
      // estimates. Values populate the EDITABLE fields only — nothing is written
      // to the Vault until the user explicitly saves the recipe.
      const estimate = await calculateProductionBasicNutrition({ ingredients: lines, servings: numServings });
      if (seq !== nutritionEstimateSeq.current || inputKey !== nutritionInputRef.current) return;
      if (!estimate.ok) {
        setNutritionTotals({});
        setCalories(''); setProtein(''); setCarbs('');
        setFat(''); setFiber(''); setSodium('');
        setNutritionDirtyFields(new Set());
        setNutritionFromEstimate(false);
        setNutritionPartial(false);
        setNutritionDirty(true);
        setNutritionProvenance({});
        setNutritionError(estimate.message ?? `Partial nutrition: ${estimate.coverage.resolved}/${estimate.coverage.total} lines resolved. Recipe totals are unknown. Review unresolved quantities in Advanced Nutrition.`);
        return;
      }

      const partial = !estimate.coverage.complete;
      const values = partial ? estimate.knownSubtotal : estimate.totals;
      if (!values || !Object.values(values).some(value => typeof value === 'number' && Number.isFinite(value))) {
        setNutritionError(estimate.message ?? 'No supported nutrition contribution could be calculated. Existing values were kept.');
        return;
      }

      // Store WHOLE-RECIPE totals as the source of truth.
      // Per-serving display values are set from estimate.perServing.
      const totals: Partial<RecipeNutrition> = {
        ...(values.calories !== null ? { calories: values.calories } : {}),
        ...(values.protein !== null ? { protein: values.protein } : {}),
        ...(values.carbohydrates !== null ? { carbohydrates: values.carbohydrates } : {}),
        ...(values.fat !== null ? { fat: values.fat } : {}),
        ...(values.fiber !== null ? { fiber: values.fiber } : {}),
        ...(values.sodium !== null ? { sodium: values.sodium } : {}),
      };
      setNutritionTotals(totals);
      legacyNutritionNeedsServingBasis.current = false;
      setNutritionDirtyFields(new Set()); // Clear dirty flags on new calculation

      // Set per-serving editor fields from the estimate
      const perServingBasis = estimate.baseServings > 0 ? estimate.baseServings : 4;
      const perServing = (value: number | null | undefined, whole = false) => value == null ? '' : String(whole ? Math.round(value / perServingBasis) : Math.round((value / perServingBasis) * 10) / 10);
      setCalories(perServing(values.calories, true));
      setProtein(perServing(values.protein));
      setCarbs(perServing(values.carbohydrates));
      setFat(perServing(values.fat));
      setFiber(perServing(values.fiber));
      setSodium(perServing(values.sodium, true));
      setNutritionIngredientKey(ingredientsText);
      setNutritionFromEstimate(true);
      setNutritionPartial(partial);
      setPartialOverwriteApproved(false);
      setNutritionDirty(false);
      setNutritionProvenance({
        source: estimate.source,
        confidence: estimate.confidence === 'unknown' ? 'low' : estimate.confidence,
        confidenceNote: estimate.confidenceNote,
      });
      if (Object.values(values).some(value => value === null)) setNutritionCoverageNote('Some nutrients have incomplete source coverage and remain unknown.');
      if (partial) {
        setNutritionCoverageNote(
          `Partial estimate: ${estimate.coverage.resolved} of ${estimate.coverage.total} ingredient lines ` +
            `matched the local food reference; unresolved lines contribute nothing.` +
            (estimate.lines.filter((line) => line.status === 'unresolved').length > 0
              ? ` Unresolved: ${estimate.lines
                  .filter((line) => line.status === 'unresolved')
                  .slice(0, 4)
                  .map((line) => line.ingredient)
                  .join('; ')}.`
              : ''),
        );
      }
      setNutritionSuccess(true);
      setTimeout(() => setNutritionSuccess(false), 3000);
    } catch (err: any) {
      setNutritionError(err.message || 'Error calculating nutrition.');
    } finally {
      setIsEstimatingNutrition(false);
    }
  };

  const handleNutritionChange = useCallback(
    (fieldName: string, setter: (value: string) => void, value: string) => {
      setter(value);
      setNutritionDirty(true);
      // Mark this field as manually edited so it won't be overwritten by servings change
      setNutritionDirtyFields((prev) => new Set(prev).add(fieldName));
      // Update whole-recipe totals from the edited per-serving value
      const parsedServings = typeof servings === 'number' ? servings : parseFloat(String(servings));
      if (!isNaN(parsedServings) && parsedServings > 0) {
        const numValue = value.trim() ? parseFloat(value.trim()) : undefined;
        if (numValue !== undefined && Number.isFinite(numValue)) {
          setNutritionTotals((prev) => ({ ...prev, [fieldName === 'carbs' ? 'carbohydrates' : fieldName]: numValue * parsedServings }));
        } else if (value.trim() === '') {
          // User cleared the field - remove from totals
          setNutritionTotals((prev) => {
            const next = { ...prev };
            delete next[fieldName === 'carbs' ? 'carbohydrates' : fieldName];
            return next;
          });
        }
      } else if (legacyNutritionNeedsServingBasis.current) {
        // With no known serving count, retain the edited field as legacy
        // per-serving data until the first serving count establishes a batch.
        const numValue = value.trim() ? parseFloat(value.trim()) : undefined;
        const key = fieldName === 'carbs' ? 'carbohydrates' : fieldName;
        if (numValue !== undefined && Number.isFinite(numValue)) {
          setNutritionTotals((prev) => ({ ...prev, [key]: numValue }));
        } else if (value.trim() === '') {
          setNutritionTotals((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      } else {
        // A manual per-serving value entered before the recipe has a serving
        // denominator is retained as a legacy per-serving value. The first
        // later serving count will establish whole-recipe totals exactly once.
        const numValue = value.trim() ? parseFloat(value.trim()) : undefined;
        const key = fieldName === 'carbs' ? 'carbohydrates' : fieldName;
        if (numValue !== undefined && Number.isFinite(numValue)) {
          legacyNutritionNeedsServingBasis.current = true;
          setNutritionTotals((prev) => ({ ...prev, [key]: numValue }));
        } else if (value.trim() === '') {
          setNutritionTotals((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }
      }
    },
    [servings],
  );

  const [isRecoveringMetadata, setIsRecoveringMetadata] = useState(false);
  const [metadataRecoverySuccess, setMetadataRecoverySuccess] = useState<string | null>(null);

  const handleAutoRecoverMetadata = async () => {
    setIsRecoveringMetadata(true);
    setMetadataRecoverySuccess(null);
    setNutritionError(null);

    try {
      const ingList = ingredientsText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .map((raw) => ({
          original: raw,
          item: raw.replace(/^[-*•\d.]+\s*/, ''),
          amount: 1,
          unit: '',
        }));

      const stepList = instructionsText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .map((text, idx) => ({
          stepNumber: idx + 1,
          instruction: text.replace(/^\d+[.)]\s*/, ''),
        }));

      const payload = {
        title: title || 'Untitled Recipe',
        rawMarkdown: activeTab === 'markdown' ? rawMarkdown : generateCurrentMarkdown(),
        ingredients: ingList,
        instructions: stepList,
        existingMetadata: {
          prepTime,
          cookTime,
          servings: servings !== '' ? Number(servings) : undefined,
          calories: calories ? Number(calories) : undefined,
          category,
          cuisine,
          difficulty,
        },
      };

      const res = await network.post<{ recovered?: any; error?: string }>(
        '/api/recover-metadata',
        payload,
        await buildAiSelectionRequestOptions()
      );

      if (!res.ok) {
        const d = res.data as { error?: string } | undefined;
        throw new Error(d?.error || `Server error (${res.status})`);
      }

      const data = res.data;
      if (data?.recovered) {
        const rec = data.recovered;
        const recoverBaseServings =
          typeof servings === 'number' ? servings : parseFloat(String(servings)) || 4;

        // The planner routes recovered nutrition through the SAME centralized
        // applicability contract used by the estimator. Non-nutrition metadata
        // is planned normally; generated nutrition is omitted entirely (never
        // partially written) when the contract does not authorize it.
        const plan = planRecoveredMetadataApplication(
          rec,
          { prepTime, cookTime, servings, calories, category, cuisine, difficulty },
          recoverBaseServings
        );

        if (plan.updates.prepTime !== undefined) setPrepTime(plan.updates.prepTime);
        if (plan.updates.cookTime !== undefined) setCookTime(plan.updates.cookTime);
        // A descriptive/range yield label is authored truth and is never
        // replaced by a recovered numeric person-serving count.
        if (plan.updates.servings !== undefined && !yieldLabel.trim()) {
          handleServingsChange(plan.updates.servings);
        }
        if (plan.updates.category !== undefined) setCategory(plan.updates.category);
        if (plan.updates.cuisine !== undefined) setCuisine(plan.updates.cuisine);
        if (plan.updates.difficulty !== undefined) setDifficulty(plan.updates.difficulty);

        // Only a contract-authorized nutrition block may touch nutrition state.
        if (plan.nutritionApplicable && plan.nutrition) {
          if (plan.nutrition.calories !== undefined) setCalories(plan.nutrition.calories.toString());
          if (plan.nutrition.protein !== undefined) setProtein(plan.nutrition.protein.toString());
          if (plan.nutrition.carbohydrates !== undefined) setCarbs(plan.nutrition.carbohydrates.toString());
          if (plan.nutrition.fat !== undefined) setFat(plan.nutrition.fat.toString());
          if (plan.nutrition.fiber !== undefined) setFiber(plan.nutrition.fiber.toString());
          if (plan.nutrition.sodium !== undefined) setSodium(plan.nutrition.sodium.toString());
          setNutritionFromEstimate(true);
          setNutritionDirty(false);
          setNutritionProvenance({
            source: plan.nutrition.source,
            confidence: plan.nutrition.confidence,
            confidenceNote: plan.nutrition.confidenceNote,
          });
        }

        const omittedNote = plan.nutritionOmitted
          ? ' Generated nutrition was omitted (automatic application disabled).'
          : '';
        setMetadataRecoverySuccess(
          `Recovered ${plan.recoveredCount} metadata fields from recipe text!${omittedNote}`
        );
        setTimeout(() => setMetadataRecoverySuccess(null), 4000);
      }
    } catch (err: any) {
      console.error('Editor metadata recovery error:', err);
      setNutritionError(`Metadata recovery error: ${err.message}`);
    } finally {
      setIsRecoveringMetadata(false);
    }
  };

  /**
   * Runs exactly ONE explicit search for the given terms (server re-sanitizes).
   * Never called on keystroke; only from the initial action or the Search
   * button/Enter in the chooser.
   */
  const runRepresentativeSearch = async (terms: string) => {
    // New generation: immediately drop the OLD result set + any prior selection
    // authority, so nothing from a previous search remains confirmable while
    // this one is in flight (success, no-results, unsafe, or failure alike).
    const generation = representativeSearchGenRef.current + 1;
    representativeSearchGenRef.current = generation;
    setRepresentativeSearchGeneration(generation);
    setRepresentativeCandidates([]);
    setRepresentativeBusy(true);
    setRepresentativeError(null);
    setRepresentativeMessage(null);
    try {
      const result = await findRepresentativeImages(network, { query: terms });
      // A slow OLDER response must never overwrite a NEWER search.
      if (generation !== representativeSearchGenRef.current) return;
      setRepresentativeCandidates(result.candidates);
      setRepresentativeQuery(result.query);
      // Reflect the server-sanitized terms in the editable input.
      setRepresentativeSearchTerms(result.query || terms);
    } catch (err) {
      if (generation !== representativeSearchGenRef.current) return;
      // A failure is NOT a no-results state; keep the user's terms for retry.
      setRepresentativeError(mapRepresentativeImageError(err));
    } finally {
      if (generation === representativeSearchGenRef.current) setRepresentativeBusy(false);
    }
  };

  const handleFindRepresentativeImage = async () => {
    const ingredientLines = ingredientsText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const input = buildRepresentativeSearchInput({
      ...(initialRecipe ?? {}),
      title: title || initialRecipe?.title || '',
      cuisine,
      category,
      ingredients: ingredientLines.map((original) => ({ original, name: original })),
    } as ObsidianRecipe);
    if (!input.title) {
      setRepresentativeError('Add a recipe title before searching for a representative image.');
      return;
    }
    // Concise, deterministic, dish-first default query (e.g. "blue cheese
    // smashburger") plus bounded broader suggestions (display only).
    const defaultQuery = buildRepresentativeImageQuery(input);
    setRepresentativeCandidates([]);
    setRepresentativeQuery(defaultQuery);
    setRepresentativeSearchTerms(defaultQuery);
    setRepresentativeSuggestions(buildRepresentativeImageSuggestions(input));
    setRepresentativeError(null);
    setRepresentativeMessage(null);
    setImageChooserMode('licensed');
    setRepresentativeOpen(true);
    await runRepresentativeSearch(defaultQuery);
  };

  /**
   * Opens the chooser in AI mode. Makes ZERO provider calls: the only work is a
   * read-only provider-catalog check (to show the truthful "not configured"
   * state), never an inference request.
   */
  const handleOpenAiImageMode = async () => {
    setImageChooserMode('ai');
    setRepresentativeOpen(true);
    setAiMessage(null);
    if (!aiProviderCheckedRef.current) {
      aiProviderCheckedRef.current = true;
      try {
        const catalog = await fetchProviderCatalog(network);
        const usable = catalog.imageProviders.some(
          (p) => p.selectable || (p.sessionKeySupported && catalog.sessionByokSupported === true)
        );
        setAiProviderConfigured(usable);
      } catch {
        // Unknown -> leave undefined (the server still fails closed).
        setAiProviderConfigured(undefined);
      }
    }
  };

  const handleUseRepresentativeImage = async (candidate: RepresentativeImageCandidate) => {
    // Liveness-guarded (I2): a close/replace during the awaits drops the late
    // result instead of creating an untracked object URL or touching state.
    const run = ++previewRunRef.current;
    setRepresentativeBusy(true);
    setRepresentativeError(null);
    try {
      const selected = await selectRepresentativeImage(network, candidate.id);
      if (run !== previewRunRef.current || !mountedRef.current) return;
      // Capture the pre-selection image/provenance so a failed Save can restore
      // the original recipe/image state.
      preRepresentativeRef.current = { image, provenance: representativeProvenance, cleared: imageProvenanceCleared };
      // The selected representative preview travels the SAME authenticated
      // application binary transport as AI previews (`network.getBytes` with the
      // current in-memory endpoint-access header). An adapter without a binary
      // path FAILS CLOSED with IMAGE_PREVIEW_UNAVAILABLE — there is NO
      // unauthenticated direct-fetch fallback. The vault Asset write is DEFERRED
      // until the user explicitly Saves.
      const viaAdapter = await fetchGeneratedPreviewBytes(network, selected.token);
      if (run !== previewRunRef.current || !mountedRef.current) return;
      if (!viaAdapter) {
        throw new RecipeImageProviderClientError(
          0,
          'The image preview could not be loaded.',
          'IMAGE_PREVIEW_UNAVAILABLE'
        );
      }
      const validated = validateGeneratedImage({ bytes: viaAdapter.bytes, contentType: viaAdapter.contentType });
      if (!validated.valid || !validated.detectedMime) {
        throw new RecipeImageProviderClientError(0, 'The image preview is not a usable image.');
      }
      const blob = new Blob([viaAdapter.bytes.slice()], { type: validated.detectedMime });
      const ext = validated.detectedMime.includes('png')
        ? 'png'
        : selected.contentType.includes('webp')
        ? 'webp'
        : selected.contentType.includes('avif')
        ? 'avif'
        : 'jpg';
      // Local preview only; NO vault write happens here. Track the object URL so
      // it can be revoked after React stops using it (or on unmount). A late
      // (cancelled/unmounted) completion revokes its URL immediately instead of
      // leaking an untracked one.
      const previewUrl = createTemporaryPreviewUrl(blob, 'recipe-editor-representative');
      if (run !== previewRunRef.current || !mountedRef.current) {
        releaseTemporaryPreviewUrl(previewUrl);
        return;
      }
      setPendingImage({ kind: 'representative', blob, ext, provenance: selected.provenance });
      setRepresentativeProvenance(selected.provenance);
      // A representative image replaces any prior image/provenance on save.
      setImageProvenanceCleared(true);
      representativePreviewUrlsRef.current.add(previewUrl);
      setImage(previewUrl);
      setRepresentativeOpen(false);
      setRepresentativeMessage('Representative image selected. It will be saved when you save the recipe.');
    } catch (err) {
      if (run !== previewRunRef.current || !mountedRef.current) return;
      // Failure preserves the current image; no asset/Markdown change.
      setRepresentativeError(mapRepresentativeImageError(err));
    } finally {
      if (run === previewRunRef.current && mountedRef.current) setRepresentativeBusy(false);
    }
  };

  // ---- Generate with AI handlers (Phase 2) --------------------------------
  const buildAiImageRequest = (): Record<string, unknown> => {
    const ingredientLines = ingredientsText.split('\n').map((l) => l.trim()).filter(Boolean);
    const clean = (value: string, max: number): string => value.trim().slice(0, max);
    const titleValue = clean(title || initialRecipe?.title || 'Recipe', 200);
    const cuisineValue = clean(cuisine, 60);
    const categoryValue = clean(category, 60);
    return {
      title: titleValue,
      ...(ingredientLines.length
        ? { ingredients: ingredientLines.map((l) => l.slice(0, 80)).slice(0, 60) }
        : {}),
      ...(cuisineValue ? { cuisine: cuisineValue } : {}),
      ...(categoryValue ? { course: categoryValue } : {}),
    };
  };

  const extFromContentType = (contentType: string): string =>
    contentType.includes('png')
      ? 'png'
      : contentType.includes('webp')
        ? 'webp'
        : contentType.includes('avif')
          ? 'avif'
          : 'jpg';

  const fetchAiPreviewBlob = async (token: string): Promise<{ blob: Blob; ext: string } | null> => {
    // The generated preview MUST travel the authenticated application binary
    // transport. An adapter without a binary path FAILS CLOSED — there is NO
    // unauthenticated direct-fetch fallback (which would 401 on protected
    // deployments and leak an unauthenticated request otherwise).
    const viaAdapter = await fetchGeneratedPreviewBytes(network, token);
    if (!viaAdapter) return null;
    // Defense-in-depth: revalidate MIME/signature/size before creating an
    // object URL or writing the Asset.
    const validation = validateGeneratedImage({ bytes: viaAdapter.bytes, contentType: viaAdapter.contentType });
    if (!validation.valid || !validation.detectedMime) {
      throw new RecipeImageProviderClientError(0, 'The image preview is not a usable image.');
    }
    return {
      // Copy into a fresh ArrayBuffer-backed view (BlobPart typing).
      blob: new Blob([viaAdapter.bytes.slice()], { type: validation.detectedMime }),
      ext: extFromContentType(validation.detectedMime),
    };
  };

  /** Revokes the transient preview object URL + invalidates its server token. */
  const invalidateAiPreview = (): void => {
    const current = aiPreviewRef.current;
    aiPreviewRef.current = null;
    if (!current) return;
    if (representativePreviewUrlsRef.current.has(current.previewUrl)) {
      releaseTemporaryPreviewUrl(current.previewUrl);
      representativePreviewUrlsRef.current.delete(current.previewUrl);
    }
    void network
      .request({ method: 'DELETE', path: recipeImagePreviewPath(current.token) })
      .catch(() => {
        /* best-effort: the token still expires by TTL */
      });
  };

  const runAiGeneration = async (quote: RecipeImageGenerationQuote, run: number): Promise<void> => {
    setAiPhase('generating');
    setAiMessage(null);
    try {
      const body = buildAiImageRequest();
      const generated = await requestGeneratedRecipeImage(
        network,
        body,
        quote.requiresConfirmation ? quote.confirmationToken : undefined
      );
      if (run !== aiRunRef.current || !mountedRef.current) return; // dialog dismissed: drop late result
      const fetched = await fetchAiPreviewBlob(generated.token);
      if (run !== aiRunRef.current || !mountedRef.current) return;
      if (!fetched) {
        throw new RecipeImageProviderClientError(
          0,
          'The image preview could not be loaded.',
          'IMAGE_PREVIEW_UNAVAILABLE'
        );
      }
      const previewUrl = createTemporaryPreviewUrl(fetched.blob, 'recipe-editor-ai');
      if (run !== aiRunRef.current || !mountedRef.current) {
        // Late (cancelled/unmounted) completion: never leak an untracked URL.
        releaseTemporaryPreviewUrl(previewUrl);
        return;
      }
      representativePreviewUrlsRef.current.add(previewUrl);
      aiPreviewRef.current = {
        token: generated.token,
        blob: fetched.blob,
        ext: fetched.ext,
        provider: generated.provider,
        model: generated.model,
        previewUrl,
      };
      setAiPreview({ provider: generated.provider, model: generated.model, previewUrl });
      setAiPhase('preview');
      setAiBusy(false);
    } catch (err) {
      if (run !== aiRunRef.current || !mountedRef.current) return;
      setAiBusy(false);
      const mapped = mapRecipeImageRecoveryError(err);
      setAiMessage(mapped.message);
      setAiMessageKind('error');
      setAiPhase('error');
      // A consumed/forged token can never authorize a retry: clear the quote.
      setAiQuote(null);
    }
  };

  const handleAiGenerate = async (): Promise<void> => {
    if (aiBusy) return;
    const run = ++aiRunRef.current;
    setAiBusy(true);
    setAiMessage(null);
    setAiPhase('quoting');
    try {
      // The quote carries the SAME canonical generation inputs the generate
      // call will send, so the server can bind the authorization to this exact
      // recipe request (I4). Draft flow: no vault session (explicit no-vault
      // scope server-side).
      const quote = await requestImageGenerationQuote(network, buildAiImageRequest());
      if (run !== aiRunRef.current || !mountedRef.current) return; // dialog dismissed: drop late quote
      setAiQuote(quote);
      if (quote.requiresConfirmation) {
        setAiPhase('confirming');
        setAiBusy(false);
        return;
      }
      await runAiGeneration(quote, run);
    } catch (err) {
      if (run !== aiRunRef.current || !mountedRef.current) return;
      setAiBusy(false);
      const mapped = mapRecipeImageRecoveryError(err);
      setAiMessage(mapped.message);
      setAiMessageKind('error');
      setAiPhase('error');
      if (err instanceof RecipeImageProviderClientError && err.code === 'IMAGE_PROVIDER_NOT_CONFIGURED') {
        setAiProviderConfigured(false);
      }
    }
  };

  const handleAiConfirm = async (): Promise<void> => {
    if (aiBusy || !aiQuote) return;
    const run = ++aiRunRef.current;
    setAiBusy(true);
    await runAiGeneration(aiQuote, run);
  };

  const handleAiRegenerate = async (): Promise<void> => {
    if (aiBusy) return;
    invalidateAiPreview();
    await handleAiGenerate();
  };

  const handleAiCancelPreview = (): void => {
    invalidateAiRun();
    invalidateAiPreview();
    setAiQuote(null);
    setAiMessage(null);
    setAiPhase('idle');
  };

  const handleAiAccept = (): void => {
    const current = aiPreviewRef.current;
    if (!current) return;
    preRepresentativeRef.current = {
      image,
      provenance: representativeProvenance,
      cleared: imageProvenanceCleared,
    };
    setPendingImage({
      kind: 'generated',
      blob: current.blob,
      ext: current.ext,
      provider: current.provider,
      model: current.model,
    });
    setRepresentativeProvenance(null);
    setImageProvenanceCleared(true);
    // The object URL becomes the editor's ACTIVE image; it must NOT be revoked
    // while displayed. It stays tracked so replace/unmount/Save revokes it.
    setImage(current.previewUrl);
    // The server preview token is no longer needed (bytes are local); free it.
    void network
      .request({ method: 'DELETE', path: recipeImagePreviewPath(current.token) })
      .catch(() => {
        /* best-effort */
      });
    aiPreviewRef.current = null;
    setAiPreview(null);
    setAiQuote(null);
    setAiPhase('idle');
    setRepresentativeOpen(false);
  };
  // -------------------------------------------------------------------------

  /** True for a transient preview reference that must never be persisted. */
  const isTransientImageRef = (value: unknown): boolean => {
    if (typeof value !== 'string' || !value) return false;
    const scheme = getReferenceScheme(value);
    return (
      scheme === 'blob' ||
      scheme === 'data' ||
      value.includes('/api/recipes/image/preview/')
    );
  };

  // Modal-level close (I2): invalidate every in-flight image run BEFORE the
  // parent unmounts, so late quote/generation/selection results cannot change
  // UI state. Object-URL revocation happens in the unmount cleanup; server
  // preview tokens remain TTL-backed.
  const handleCloseModal = (): void => {
    invalidateAiRun();
    previewRunRef.current += 1;
    representativeSearchGenRef.current += 1;
    onClose();
  };

  const sessionAssetErrorMessage = (err: any, fallback: string): string =>
    err?.name === 'VaultSessionSupersededError'
      ? 'The Vault changed before the image could be saved. No asset was written to the new Vault.'
      : err?.message || fallback;

  /**
   * Immediate image-picker writes (upload / save-remote) also run under the
   * originating session lease. They are not allowed to resolve a destination
   * from a newer rendered imageService.
   */
  const saveImmediateAsset = async (source: string | Blob, preferredExtension?: string) => {
    if (runSessionAsset) {
      return runSessionAsset((deps) =>
        saveImageToVaultAssetsCollisionSafe(deps, title || 'Recipe', source, preferredExtension)
      );
    }
    return saveImageToVaultAssetsCollisionSafe(
      imageService ?? { folderHandle },
      title || 'Recipe',
      source,
      preferredExtension
    );
  };

  const handleSave = async () => {
    if (nutritionFromEstimate && nutritionPartial && priorCompleteNutrition && !partialOverwriteApproved) {
      setSaveError('This calculation is partial. Review the coverage notice and confirm that you want to replace the existing complete nutrition with a labeled subtotal.');
      return;
    }
    if (nutritionFromEstimate && nutritionIngredientKey !== ingredientsText) {
      setSaveError('Ingredients changed after the nutrition calculation. Recalculate nutrition before saving this estimate.');
      return;
    }
    // Synchronous transaction lock (I1): two clicks can never enter the Asset
    // writer twice. Retry stays available: the lock releases on every path.
    if (saveTransactionRef.current) return;
    saveTransactionRef.current = true;
    setIsSaving(true);
    try {
      if (onBeforeSave) {
        try {
          await onBeforeSave();
        } catch (error: any) {
          setSaveError(error?.message || 'The desktop Recipe Vault could not be prepared. Your draft was kept.');
          return;
        }
      }
      if (runSessionAsset) {
        return await runSessionAsset((deps) => handleSaveTransaction(deps));
      }
      return await handleSaveTransaction(imageService ?? { folderHandle });
    } finally {
      saveTransactionRef.current = false;
      if (mountedRef.current) setIsSaving(false);
    }
  };

  const handleSaveTransaction = async (deps: SaveImageDeps) => {
    let finalRecipe: ObsidianRecipe;
    let imagePathOverride: string | undefined;
    // Set ONLY when THIS transaction created a new asset (B1 ownership proof).
    // Rollback deletes nothing else — a pre-existing user asset is never
    // modified or removed.
    let createdAssetPath: string | undefined;
    let provenanceOverride: RepresentativeImageProvenance | null = representativeProvenance;
    let generatedOverride: Record<string, unknown> | null = generatedProvenance;

    // Complete pre-save snapshot (B3): restored verbatim if the Asset or recipe
    // Save fails, so a later successful retry can never label the restored
    // original image as newly generated.
    const preSaveSnapshot = {
      image,
      generatedProvenance,
      representativeProvenance,
      imageProvenanceCleared,
      pendingImage,
    };

    // Fail closed BEFORE any write: a transient preview reference must never
    // reach saved Markdown when no pending image will resolve it.
    if (!pendingImage && isTransientImageRef(image)) {
      setSaveError('The image preview is not ready to be saved. Please accept or regenerate the image first.');
      return;
    }

    // Parse + validate the Raw Markdown branch BEFORE writing any Asset: an
    // unparseable raw buffer fails closed with no recipe or Asset write.
    let rawParsed: ObsidianRecipe | null = null;
    if (activeTab === 'markdown') {
      try {
        rawParsed = parseObsidianRecipeMarkdown(
          rawMarkdown,
          fileName.endsWith('.md') ? fileName : `${fileName}.md`,
          // Existing recipe: keep authoritative filePath. New recipe: connected root.
          initialRecipe?.filePath || resolveNewRecipeVaultPath(fileName)
        );
      } catch {
        rawParsed = null;
      }
      if (!rawParsed) {
        setSaveError('The Raw Markdown could not be parsed. Nothing was saved.');
        return;
      }
    }

    // DEFERRED asset write (representative OR AI-generated): only during explicit
    // Save, through the collision-safe writer (B1: never overwrites an existing
    // vault Asset — a deterministic ` (n)` suffix is used instead). The SAME
    // writer and rules apply to AI-generated and representative images.
    if (pendingImage) {
      try {
        // Defense in depth (FLAG): revalidate the exact bytes about to be
        // written before the vault Asset write, even though they were validated
        // at selection time.
        const pendingBytes = new Uint8Array(await pendingImage.blob.arrayBuffer());
        const revalidation = validateGeneratedImage({
          bytes: pendingBytes,
          contentType: pendingImage.blob.type || 'image/jpeg',
        });
        if (!revalidation.valid || !revalidation.detectedMime) {
          throw new Error('invalid-preview-bytes');
        }
        const saved = await saveImageToVaultAssetsCollisionSafe(
          deps,
          title || 'Recipe',
          pendingImage.blob,
          pendingImage.ext
        );
        if (!saved.success) throw new Error(saved.error || 'save');
        imagePathOverride = saved.relativePath;
        if (saved.createdNew) createdAssetPath = saved.relativePath;
        if (pendingImage.kind === 'representative') {
          provenanceOverride = { ...pendingImage.provenance, localAssetPath: saved.relativePath };
          generatedOverride = null;
          setRepresentativeProvenance(provenanceOverride);
          setGeneratedProvenance(null);
        } else {
          generatedOverride = {
            generated: true,
            provider: pendingImage.provider,
            model: pendingImage.model,
            generated_at: new Date().toISOString(),
          };
          provenanceOverride = null;
          setGeneratedProvenance(generatedOverride);
          setRepresentativeProvenance(null);
        }
        setImage(saved.relativePath);
        setPendingImage(null);
      } catch {
        setSaveError(
          pendingImage.kind === 'representative'
            ? 'The representative image could not be saved. Your current image was kept.'
            : 'The AI-generated image could not be saved. Your current image was kept.'
        );
        return;
      }
    }

    if (activeTab === 'markdown') {
      // Raw `.md` save (B2): the pre-validated parse receives the SAME final
      // image/provenance resolution as the visual path — no blob:/data:/
      // preview-token reference and no stale provenance may enter Markdown.
      const parsed = rawParsed as ObsidianRecipe;
      if (imagePathOverride !== undefined) parsed.image = imagePathOverride;
      const fm: Record<string, unknown> = { ...(parsed.frontmatter || {}) };
      if (generatedOverride) {
        delete fm['codex_representative_image'];
        fm['codex_generated_image'] = generatedOverride;
      } else if (provenanceOverride) {
        delete fm['codex_generated_image'];
        fm['codex_representative_image'] = provenanceOverride;
      } else if (imageProvenanceCleared) {
        delete fm['codex_representative_image'];
        delete fm['codex_generated_image'];
      }
      parsed.frontmatter = fm;
      // Preserve the user's exact raw body; the canonical writer merges managed
      // frontmatter fields without regenerating custom sections.
      parsed.rawMarkdown = rawMarkdown;
      finalRecipe = parsed;
    } else {
      // Existing recipes retain their authored body and unknown frontmatter so
      // unknown/custom sections survive unrelated structured edits. The Raw
      // Markdown tab remains authoritative for explicit text edits.
      finalRecipe = buildVisualRecipeBase({
        imagePathOverride,
        provenanceOverride,
        generatedOverride,
      });
    }

    if (initialRecipe?.id) {
      finalRecipe.id = initialRecipe.id;
    }
    if (initialRecipe?.fileHandle) {
      finalRecipe.fileHandle = initialRecipe.fileHandle;
    }

    // Production session-bound save: a Vault-local image must exist in the
    // DESTINATION adapter. This blocks a stale A-only path from entering B.
    if (runSessionAsset) {
      const assetValidation = await validateRecipeAssetReferences(deps, finalRecipe);
      if (!assetValidation.ok) {
        setSaveError(assetValidation.reason || 'The active Vault could not verify this recipe image reference.');
        return;
      }
    }

    // Give downstream state the exact canonical text that the writer will
    // persist (including the finalized Vault image path and preserved body).
    finalRecipe.rawMarkdown = serializeRecipePreservingContent(finalRecipe);

    setSaveError(null);
    try {
      await onSave(finalRecipe);
      // Success: release any preview URL that is no longer the active image.
      for (const url of [...representativePreviewUrlsRef.current]) {
        if (url !== finalRecipe.image) {
          releaseTemporaryPreviewUrl(url);
          representativePreviewUrlsRef.current.delete(url);
        }
      }
    } catch (err: any) {
      let message: string = err?.name === 'VaultSessionSupersededError'
        ? 'The Vault changed before this recipe was saved. The recipe was not added to the new Vault.'
        : err?.message || 'Failed to save recipe to the vault.';
      if (createdAssetPath) {
        // Roll back ONLY the asset proven to be created by THIS Save transaction
        // (B1). A pre-existing user asset is never deleted or modified.
        const del = deps.asset?.delete;
        let deleted = false;
        if (typeof del === 'function') {
          try {
            await del.call(deps.asset, createdAssetPath);
            deleted = true;
          } catch {
            message =
              'Recipe save failed. A newly created image asset may remain in Assets and may need to be removed manually.';
          }
        } else {
          message =
            'Recipe save failed. A newly created image asset may remain in Assets and may need to be removed manually.';
        }
        if (deleted && deps.assetScope) {
          deps.assetScope.removeAsset(createdAssetPath);
        }
      }
      // Restore the COMPLETE pre-save snapshot (B3): image, both provenances,
      // cleared flags, and the pending preview. The vault was not changed, and
      // a later successful retry serializes the restored original — never a
      // false generated label on it.
      setImage(preSaveSnapshot.image);
      setGeneratedProvenance(preSaveSnapshot.generatedProvenance);
      setRepresentativeProvenance(preSaveSnapshot.representativeProvenance);
      setImageProvenanceCleared(preSaveSnapshot.imageProvenanceCleared);
      setPendingImage(preSaveSnapshot.pendingImage);
      preRepresentativeRef.current = null;
      setSaveError(message);
    }
  };

  const resolvedBackLabel =
    backLabel ?? (initialRecipe ? 'Back to Recipe' : 'Back to Vault');
  const assetCount = assetScope?.getAll() ?? [];

  const updateCallout = (index: number, patch: Partial<ObsidianCallout>) => {
    setCallouts((current) =>
      current.map((callout, i) => (i === index ? { ...callout, ...patch } : callout))
    );
  };
  const addCallout = () => {
    setCallouts((current) => [...current, { type: 'tip', title: "Chef's Tip", content: '' }]);
  };
  const removeCallout = (index: number) => {
    setCallouts((current) => {
      if (current.length <= 1) return [{ type: 'tip', title: "Chef's Tip", content: '' }];
      return current.filter((_, i) => i !== index);
    });
  };

  return (
    <div
      id="recipe-editor-workspace"
      data-testid="recipe-editor-workspace"
      data-mode={activeTab}
      data-context={initialRecipe ? 'edit' : 'create'}
      className="kc-ed-workspace mx-auto w-full max-w-7xl"
    >
      {/* Editorial workspace masthead */}
      <header className="kc-ed-hero">
        <div className="kc-ed-hero-copy">
          <p className="kc-ed-eyebrow">The Kitchen Codex · Signature Edition</p>
          <h1 className="kc-ed-title font-serif">
            {initialRecipe ? 'Edit Recipe' : 'Create New Recipe'}
          </h1>
          <p className="kc-ed-deck">
            {initialRecipe ? (
              <>
                Refine <span className="kc-ed-deck-em">{initialRecipe.title || title || 'this recipe'}</span>{' '}
                in your cookbook. Your Vault stays untouched until you save.
              </>
            ) : (
              'Author a new note for My Recipe Vault, from the first ingredient to the final plated detail.'
            )}
          </p>
        </div>
        <div className="kc-ed-hero-actions">
          <span className="kc-ed-draft-note" role="note">
            <PenLine className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Local draft · nothing is written until you save.</span>
          </span>
          <button
            id="recipe-editor-back-btn"
            type="button"
            onClick={handleCloseModal}
            className="kc-ed-back-btn"
            title={`Leave the editor and return without saving (${resolvedBackLabel})`}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>{resolvedBackLabel}</span>
          </button>
        </div>
      </header>

      {/* Mode and authoring utilities */}
      <div className="kc-ed-toolbar">
        <div className="kc-ed-mode-tabs" role="tablist" aria-label="Recipe editor mode">
          <button
            id="editor-visual-tab"
            type="button"
            role="tab"
            aria-selected={activeTab === 'visual'}
            aria-controls="editor-visual-panel"
            tabIndex={activeTab === 'visual' ? 0 : -1}
            onClick={() => handleSelectMode('visual')}
            onKeyDown={(event) => handleModeTabKeyDown(event, 'visual')}
            className="kc-ed-mode-tab"
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Visual Editor</span>
          </button>
          <button
            id="editor-markdown-tab"
            type="button"
            role="tab"
            aria-selected={activeTab === 'markdown'}
            aria-controls="editor-markdown-panel"
            tabIndex={activeTab === 'markdown' ? 0 : -1}
            onClick={() => handleSelectMode('markdown')}
            onKeyDown={(event) => handleModeTabKeyDown(event, 'markdown')}
            className="kc-ed-mode-tab"
          >
            <FileCode className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Recipe Markdown</span>
          </button>
        </div>
        <div className="kc-ed-toolbar-meta">
          <span className="kc-ed-file-pill" title={initialRecipe?.filePath || fileName}>
            <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{fileName || 'New Recipe.md'}</span>
          </span>
          <button
            type="button"
            onClick={handleAutoRecoverMetadata}
            disabled={isRecoveringMetadata || (!ingredientsText && !instructionsText)}
            className="kc-ed-assist-btn"
            title="Auto-estimate prep/cook times, yield and details from the recipe text"
          >
            <BrainCircuit className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{isRecoveringMetadata ? 'Analyzing...' : 'Auto-Fill Missing Fields'}</span>
          </button>
        </div>
      </div>

      {metadataRecoverySuccess && (
        <div className="kc-ed-notice kc-ed-notice--success kc-ed-toolbar-notice" role="status">
          <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{metadataRecoverySuccess}</span>
        </div>
      )}

      {activeTab === 'markdown' ? (
        <section
          id="editor-markdown-panel"
          role="tabpanel"
          aria-labelledby="editor-markdown-tab"
          className="kc-ed-markdown-panel"
        >
          <div className="kc-ed-markdown-head">
            <div>
              <p className="kc-ed-section-eyebrow">Recipe source</p>
              <h2 className="kc-ed-section-title font-serif">Recipe Markdown</h2>
              <p className="kc-ed-markdown-sub">Direct Obsidian Markdown &amp; frontmatter</p>
            </div>
            <span className="kc-ed-mono-hint">YAML + Wikilinks [[...]]</span>
          </div>
          <label htmlFor="raw-markdown-editor" className="kc-ed-visually-hidden">
            Recipe Markdown editor
          </label>
          <textarea
            id="raw-markdown-editor"
            value={rawMarkdown}
            onChange={(e) => {
              setRawMarkdown(e.target.value);
              rawMarkdownTouchedRef.current = true;
            }}
            rows={26}
            spellCheck={false}
            className="kc-ed-markdown-textarea"
            placeholder={'---\ntitle: ...\n---\n# Recipe Title...'}
          />
        </section>
      ) : (
        <div
          id="editor-visual-panel"
          role="tabpanel"
          aria-labelledby="editor-visual-tab"
          className="kc-ed-visual-panel"
        >
          {/* 01 — Recipe information -------------------------------------- */}
          <section className="kc-ed-section kc-ed-info-section" aria-labelledby="editor-info-heading">
            <div className="kc-ed-section-head">
              <div>
                <p className="kc-ed-section-eyebrow">01 · Overture</p>
                <h2 id="editor-info-heading" className="kc-ed-section-title font-serif">
                  Recipe information
                </h2>
              </div>
            </div>

            <div className="kc-ed-title-row">
              <div className="kc-ed-field">
                <label htmlFor="recipe-title-input" className="kc-ed-label">
                  Recipe Title
                </label>
                <input
                  id="recipe-title-input"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (!initialRecipe) {
                      setFileName(`${e.target.value.replace(/[\/\\?%*:|"<>]/g, '-')}.md`);
                    }
                  }}
                  placeholder="e.g. Sourdough Rosemary Focaccia"
                  className="kc-ed-input kc-ed-input--title font-serif"
                />
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-file-name-input" className="kc-ed-label">
                  Recipe File Name
                </label>
                <input
                  id="recipe-file-name-input"
                  type="text"
                  value={fileName}
                  onChange={(e) => setFileName(e.target.value)}
                  placeholder="e.g. Sourdough Focaccia.md"
                  className="kc-ed-input kc-ed-input--mono"
                />
              </div>
            </div>

            <div className="kc-ed-info-grid">
              <div className="kc-ed-field kc-ed-field--span2">
                <label htmlFor="recipe-tags-input" className="kc-ed-label">
                  Tags (comma separated)
                </label>
                <input
                  id="recipe-tags-input"
                  type="text"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="food/recipes, dinner, italian"
                  className="kc-ed-input kc-ed-input--mono"
                />
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-cuisine-input" className="kc-ed-label">
                  Cuisine
                </label>
                <input
                  id="recipe-cuisine-input"
                  type="text"
                  value={cuisine}
                  onChange={(e) => setCuisine(e.target.value)}
                  placeholder="Italian, Japanese, etc."
                  className="kc-ed-input"
                />
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-category-input" className="kc-ed-label">
                  Category
                </label>
                <input
                  id="recipe-category-input"
                  type="text"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Main Course, Baking, Soup"
                  className="kc-ed-input"
                />
              </div>

              <div className="kc-ed-field">
                <label htmlFor="recipe-prep-time-input" className="kc-ed-label">
                  Prep Time
                </label>
                <input
                  id="recipe-prep-time-input"
                  type="text"
                  value={prepTime}
                  onChange={(e) => setPrepTime(e.target.value)}
                  placeholder="e.g. 15 mins"
                  className="kc-ed-input kc-ed-input--mono"
                />
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-cook-time-input" className="kc-ed-label">
                  Cook Time
                </label>
                <input
                  id="recipe-cook-time-input"
                  type="text"
                  value={cookTime}
                  onChange={(e) => setCookTime(e.target.value)}
                  placeholder="e.g. 30 mins"
                  className="kc-ed-input kc-ed-input--mono"
                />
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-total-time-input" className="kc-ed-label">
                  Total Time
                </label>
                <input
                  id="recipe-total-time-input"
                  type="text"
                  value={totalTime}
                  onChange={(e) => setTotalTime(e.target.value)}
                  placeholder="e.g. 40 mins"
                  className="kc-ed-input kc-ed-input--mono"
                />
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-yield-input" className="kc-ed-label">
                  Yield
                </label>
                <input
                  id="recipe-yield-input"
                  type="text"
                  inputMode="text"
                  value={yieldText}
                  onChange={(e) => handleYieldInputChange(e.target.value)}
                  placeholder="e.g. 4"
                  aria-describedby="recipe-yield-hint"
                  className="kc-ed-input kc-ed-input--mono"
                />
                <span id="recipe-yield-hint" className="kc-ed-hint">
                  Servings or descriptive yield (e.g. 12 cheese balls)
                </span>
              </div>

              <div className="kc-ed-field">
                <label htmlFor="recipe-difficulty-select" className="kc-ed-label">
                  Difficulty
                </label>
                <select
                  id="recipe-difficulty-select"
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as 'Easy' | 'Medium' | 'Hard')}
                  className="kc-ed-select"
                >
                  <option value="Easy">Easy</option>
                  <option value="Medium">Medium</option>
                  <option value="Hard">Hard</option>
                </select>
              </div>
              <div className="kc-ed-field">
                <label htmlFor="recipe-rating-select" className="kc-ed-label">
                  Rating
                </label>
                <select
                  id="recipe-rating-select"
                  value={rating}
                  onChange={(e) => {
                    setRating(Number(e.target.value));
                    setRatingExplicit(true);
                  }}
                  className="kc-ed-select"
                >
                  <option value={0}>Unrated</option>
                  {[1, 2, 3, 4, 5].map((value) => (
                    <option key={value} value={value}>
                      {value} {value === 1 ? 'star' : 'stars'}
                    </option>
                  ))}
                </select>
              </div>
              <div className="kc-ed-field kc-ed-field--span2">
                <label htmlFor="recipe-source-input" className="kc-ed-label">
                  Source attribution
                </label>
                <input
                  id="recipe-source-input"
                  type="text"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                  placeholder="Publication, cookbook, family note or URL"
                  className="kc-ed-input"
                />
              </div>
              <div className="kc-ed-field kc-ed-field--span4">
                <label htmlFor="recipe-description-input" className="kc-ed-label">
                  Introduction
                </label>
                <textarea
                  id="recipe-description-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  placeholder="A short introductory note for the recipe page…"
                  className="kc-ed-textarea kc-ed-textarea--intro"
                />
              </div>
            </div>
          </section>

          <div className="kc-ed-columns">
            <div className="kc-ed-main-column">
              {/* 02 — Ingredients --------------------------------------- */}
              <section className="kc-ed-section" aria-labelledby="editor-ingredients-heading">
                <div className="kc-ed-section-head">
                  <div>
                    <p className="kc-ed-section-eyebrow">02 · The market</p>
                    <h2 id="editor-ingredients-heading" className="kc-ed-section-title font-serif">
                      Ingredients
                    </h2>
                    <p className="kc-ed-section-sub">
                      One ingredient per line. Supports [[Wikilinks]] and checklists.
                    </p>
                  </div>
                  <span className="kc-ed-mono-hint">- [ ] 2 tbsp [[Olive Oil]]</span>
                </div>
                <label htmlFor="editor-ingredients-input" className="kc-ed-visually-hidden">
                  Ingredients (one per line, supports [[Wikilinks]])
                </label>
                <textarea
                  id="editor-ingredients-input"
                  value={ingredientsText}
                  onChange={(e) => setIngredientsText(e.target.value)}
                  rows={10}
                  className="kc-ed-textarea kc-ed-textarea--ingredients"
                  placeholder={'- [ ] 2 tbsp [[Olive Oil]]\n- [ ] 3 cloves [[Garlic]]'}
                />
              </section>

              {/* 03 — Method -------------------------------------------- */}
              <section className="kc-ed-section" aria-labelledby="editor-instructions-heading">
                <div className="kc-ed-section-head">
                  <div>
                    <p className="kc-ed-section-eyebrow">03 · The method</p>
                    <h2 id="editor-instructions-heading" className="kc-ed-section-title font-serif">
                      Instructions
                    </h2>
                    <p className="kc-ed-section-sub">
                      One step per line. Durations such as &ldquo;bake for 20 mins&rdquo; become timers.
                    </p>
                  </div>
                </div>
                <label htmlFor="editor-instructions-input" className="kc-ed-visually-hidden">
                  Instructions (one step per line)
                </label>
                <textarea
                  id="editor-instructions-input"
                  value={instructionsText}
                  onChange={(e) => setInstructionsText(e.target.value)}
                  rows={10}
                  className="kc-ed-textarea kc-ed-textarea--method"
                  placeholder={'1. Prep ingredients.\n2. Sauté for 5 minutes.'}
                />
              </section>

              {/* 04 — Notes & callouts ---------------------------------- */}
              <section className="kc-ed-section kc-ed-section--last" aria-labelledby="editor-notes-heading">
                <div className="kc-ed-section-head">
                  <div>
                    <p className="kc-ed-section-eyebrow">04 · Cook&apos;s notes</p>
                    <h2 id="editor-notes-heading" className="kc-ed-section-title font-serif">
                      Notes &amp; callouts
                    </h2>
                  </div>
                  <button type="button" onClick={addCallout} className="kc-ed-quiet-btn">
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add callout</span>
                  </button>
                </div>
                <div className="kc-ed-field">
                  <label htmlFor="editor-notes-input" className="kc-ed-label">
                    Notes, Pairings &amp; Variations
                  </label>
                  <textarea
                    id="editor-notes-input"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={4}
                    className="kc-ed-textarea"
                    placeholder="Storage tips, wine pairings..."
                  />
                </div>
                <div className="kc-ed-callouts">
                  {callouts.map((callout, index) => (
                    <div className="kc-ed-callout" key={index}>
                      <div className="kc-ed-callout-head">
                        <span className="kc-ed-callout-label">
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                          Obsidian callout · [!{callout.type || 'tip'}]
                        </span>
                        <button
                          type="button"
                          onClick={() => removeCallout(index)}
                          className="kc-ed-icon-btn"
                          aria-label={`Remove callout ${index + 1}`}
                          title="Remove callout"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                      <div className="kc-ed-callout-grid">
                        <input
                          type="text"
                          value={callout.title || ''}
                          onChange={(e) => updateCallout(index, { title: e.target.value })}
                          placeholder="Callout Title (e.g. Chef's Tip)"
                          aria-label={`Callout ${index + 1} title`}
                          className="kc-ed-input kc-ed-input--callout-title"
                        />
                        <input
                          type="text"
                          value={callout.content}
                          onChange={(e) => updateCallout(index, { content: e.target.value })}
                          placeholder="Callout content or secret..."
                          aria-label={`Callout ${index + 1} content`}
                          className="kc-ed-input"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </div>

            <aside className="kc-ed-side-column" aria-label="Photography and nutrition">
              {/* Photography ------------------------------------------------- */}
              <section className="kc-ed-section" aria-labelledby="editor-photo-heading">
                <div className="kc-ed-section-head">
                  <div>
                    <p className="kc-ed-section-eyebrow">Photography</p>
                    <h2 id="editor-photo-heading" className="kc-ed-section-title font-serif">
                      Recipe image
                    </h2>
                  </div>
                </div>

                <div className="kc-ed-photo-frame">
                  {safePreviewImageUrl ? (
                    <img
                      src={safePreviewImageUrl}
                      alt="Preview"
                      referrerPolicy="no-referrer"
                      className="kc-ed-photo-image"
                    />
                  ) : (
                    <div className="kc-ed-photo-empty">
                      <ImageIcon className="h-6 w-6" aria-hidden="true" />
                      <p className="font-serif">No photograph yet</p>
                      <span>Add an image URL or choose a Vault asset.</span>
                    </div>
                  )}
                </div>

                <div className="kc-ed-photo-toolbar">
                  <button
                    type="button"
                    onClick={() => setIsAssetPickerOpen(!isAssetPickerOpen)}
                    className="kc-ed-tool-btn"
                    aria-expanded={isAssetPickerOpen}
                  >
                    <Folder className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Vault Assets ({assetCount.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isSavingImageAsset}
                    className="kc-ed-tool-btn"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{isSavingImageAsset ? 'Saving…' : 'Upload to Assets/'}</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        try {
                          setIsSavingImageAsset(true);
                          const saved = await saveImmediateAsset(file);
                          if (!saved.success) throw new Error(saved.error || 'Could not save image.');
                          setImageManually(saved.relativePath);
                        } catch (err: any) {
                          setSaveError(
                            sessionAssetErrorMessage(err, 'Failed to upload image to vault Assets/.')
                          );
                        } finally {
                          setIsSavingImageAsset(false);
                          if (fileInputRef.current) fileInputRef.current.value = '';
                        }
                      }
                    }}
                  />
                </div>

                {isAssetPickerOpen && (
                  <div className="kc-ed-asset-picker">
                    <div className="kc-ed-asset-picker-head">
                      <span>Select Image from Vault Assets</span>
                      <button
                        type="button"
                        onClick={() => setIsAssetPickerOpen(false)}
                        className="kc-ed-quiet-btn"
                      >
                        Close
                      </button>
                    </div>
                    {assetCount.length === 0 ? (
                      <p className="kc-ed-empty-note">
                        No image assets currently cached in vault. Upload an image or add files to your
                        vault&apos;s Assets/ folder.
                      </p>
                    ) : (
                      <div className="kc-ed-asset-grid">
                        {assetCount.map((item) => (
                          <button
                            key={item.path}
                            type="button"
                            onClick={() => {
                              setImageManually(item.path);
                              setIsAssetPickerOpen(false);
                            }}
                            data-selected={image === item.path ? 'true' : 'false'}
                            className="kc-ed-asset-item"
                          >
                            <span className="kc-ed-asset-thumb">
                              <img src={item.blobUrl} alt={item.fileName} />
                            </span>
                            <span className="kc-ed-asset-name">{item.fileName}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="kc-ed-field kc-ed-image-field">
                  <label htmlFor="editor-image-input" className="kc-ed-label">
                    Image URL or Vault asset
                  </label>
                  <div className="kc-ed-image-row">
                    <input
                      id="editor-image-input"
                      type="text"
                      value={image}
                      onChange={(e) => setImageManually(e.target.value)}
                      placeholder="Assets/filename.jpg or https://... food photo URL"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                    {safeRemoteImage && (
                      <button
                        type="button"
                        disabled={isSavingImageAsset}
                        onClick={async () => {
                          try {
                            setIsSavingImageAsset(true);
                            const saved = await saveImmediateAsset(safeRemoteImage);
                            if (!saved.success) throw new Error(saved.error || 'Could not save image.');
                            setImageManually(saved.relativePath);
                          } catch (err: any) {
                            setSaveError(
                              sessionAssetErrorMessage(err, 'Failed to download image to Assets/.')
                            );
                          } finally {
                            setIsSavingImageAsset(false);
                          }
                        }}
                        className="kc-ed-tool-btn kc-ed-tool-btn--accent"
                        title="Save remote image permanently to vault Assets/ folder"
                      >
                        <FolderDown className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isSavingImageAsset ? 'Saving...' : 'Save to Assets/'}</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Explicit image-source actions (Phase 2): licensed search is the
                    free default; Generate with AI is an explicit opt-in. Opening
                    either makes ZERO provider calls. */}
                <div className="kc-ed-photo-tools">
                  <button
                    type="button"
                    data-testid="find-representative-image"
                    onClick={handleFindRepresentativeImage}
                    disabled={representativeBusy}
                    className="kc-ed-tool-btn kc-ed-tool-btn--accent"
                  >
                    <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{representativeBusy ? 'Searching…' : 'Find Representative Image'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="generate-image-ai"
                    onClick={handleOpenAiImageMode}
                    className="kc-ed-tool-btn"
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Generate with AI</span>
                  </button>
                </div>

                {representativeMessage && (
                  <p className="kc-ed-inline-message">{representativeMessage}</p>
                )}

                {/* Truthful image provenance (never a copyright/accuracy claim). */}
                {generatedProvenance && !imageProvenanceCleared && (
                  <p
                    className="kc-ed-provenance kc-ed-provenance--generated"
                    data-testid="generated-image-provenance"
                  >
                    AI-generated · {String(generatedProvenance['provider'] ?? 'unknown')} ·{' '}
                    {String(generatedProvenance['model'] ?? 'unknown')}
                    {generatedProvenance['generated_at']
                      ? ` · ${String(generatedProvenance['generated_at'])}`
                      : ''}
                  </p>
                )}
                {representativeProvenance && !imageProvenanceCleared && (
                  <p
                    className="kc-ed-provenance kc-ed-provenance--representative"
                    data-testid="representative-image-provenance"
                  >
                    Representative image · {representativeProvenance.source}
                    {representativeProvenance.creator ? ` · ${representativeProvenance.creator}` : ''} ·{' '}
                    {representativeProvenance.license}
                  </p>
                )}
              </section>

              {/* Nutrition --------------------------------------------------- */}
              <section className="kc-ed-section kc-ed-section--last" aria-labelledby="editor-nutrition-heading">
                <div className="kc-ed-section-head">
                  <div>
                    <p className="kc-ed-section-eyebrow">Nutrition</p>
                    <h2 id="editor-nutrition-heading" className="kc-ed-section-title font-serif">
                      Nutrition &amp; macros
                    </h2>
                    <p className="kc-ed-section-sub">Basic nutrition per serving</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleEstimateNutrition}
                    disabled={isEstimatingNutrition}
                    className="kc-ed-action-btn"
                  >
                    <Sparkles
                      className={`h-3.5 w-3.5 ${isEstimatingNutrition ? 'kc-ed-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{isEstimatingNutrition ? 'Calculating…' : 'Calculate Basic Nutrition'}</span>
                  </button>
                </div>

                {initialRecipe && hasPreferredAdvancedNutrition(initialRecipe) && (
                  <p className="kc-ed-inline-message kc-ed-inline-message--accent">
                    These are Basic nutrition fields. The recipe page uses the separately saved Advanced
                    report. Review and recalculate Advanced Nutrition to update that report; saving these
                    fields does not replace it.
                  </p>
                )}
                {nutritionError && (
                  <p className="kc-ed-notice kc-ed-notice--error" role="alert">
                    {nutritionError}
                  </p>
                )}
                {nutritionSuccess && (
                  <p className="kc-ed-notice kc-ed-notice--success" role="status">
                    Basic nutrition calculated and populated — these are estimates. Review or edit them;
                    nothing is saved until you save the recipe.
                  </p>
                )}
                {nutritionCoverageNote && (
                  <p className="kc-ed-notice kc-ed-notice--warning">{nutritionCoverageNote}</p>
                )}
                {nutritionFromEstimate && nutritionPartial && (
                  <div
                    data-testid="editor-basic-partial"
                    className="kc-ed-notice kc-ed-notice--warning kc-ed-partial"
                  >
                    <p>
                      Partial subtotal: unresolved ingredients are excluded. These values are not full
                      recipe totals.
                    </p>
                    {priorCompleteNutrition && (
                      <label className="kc-ed-checkbox-row">
                        <input
                          type="checkbox"
                          checked={partialOverwriteApproved}
                          onChange={(event) => setPartialOverwriteApproved(event.target.checked)}
                        />
                        <span>
                          I understand this will replace the existing complete nutrition with the labeled
                          partial subtotal.
                        </span>
                      </label>
                    )}
                  </div>
                )}

                <div className="kc-ed-nutrition-grid">
                  <div className="kc-ed-field kc-ed-nutrition-field kc-ed-nutrition-field--wide">
                    <label htmlFor="editor-calories-input" className="kc-ed-label">
                      {nutritionPartial ? 'Calories (kcal) · subtotal' : 'Calories (kcal)'}
                    </label>
                    <input
                      id="editor-calories-input"
                      type="text"
                      value={calories}
                      onChange={(e) => handleNutritionChange('calories', setCalories, e.target.value)}
                      placeholder="e.g. 520"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                  </div>
                  <div className="kc-ed-field kc-ed-nutrition-field">
                    <label htmlFor="editor-protein-input" className="kc-ed-label">
                      {nutritionPartial ? 'Protein (g) · subtotal' : 'Protein (g)'}
                    </label>
                    <input
                      id="editor-protein-input"
                      type="number"
                      step="0.1"
                      value={protein}
                      onChange={(e) => handleNutritionChange('protein', setProtein, e.target.value)}
                      placeholder="e.g. 32"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                  </div>
                  <div className="kc-ed-field kc-ed-nutrition-field">
                    <label htmlFor="editor-carbs-input" className="kc-ed-label">
                      {nutritionPartial ? 'Carbs (g) · subtotal' : 'Carbs (g)'}
                    </label>
                    <input
                      id="editor-carbs-input"
                      type="number"
                      step="0.1"
                      value={carbs}
                      onChange={(e) => handleNutritionChange('carbohydrates', setCarbs, e.target.value)}
                      placeholder="e.g. 45"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                  </div>
                  <div className="kc-ed-field kc-ed-nutrition-field">
                    <label htmlFor="editor-fat-input" className="kc-ed-label">
                      {nutritionPartial ? 'Fat (g) · subtotal' : 'Fat (g)'}
                    </label>
                    <input
                      id="editor-fat-input"
                      type="number"
                      step="0.1"
                      value={fat}
                      onChange={(e) => handleNutritionChange('fat', setFat, e.target.value)}
                      placeholder="e.g. 18"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                  </div>
                  <div className="kc-ed-field kc-ed-nutrition-field">
                    <label htmlFor="editor-fiber-input" className="kc-ed-label">
                      {nutritionPartial ? 'Fiber (g) · subtotal' : 'Fiber (g)'}
                    </label>
                    <input
                      id="editor-fiber-input"
                      type="number"
                      step="0.1"
                      value={fiber}
                      onChange={(e) => handleNutritionChange('fiber', setFiber, e.target.value)}
                      placeholder="e.g. 6"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                  </div>
                  <div className="kc-ed-field kc-ed-nutrition-field">
                    <label htmlFor="editor-sodium-input" className="kc-ed-label">
                      {nutritionPartial ? 'Sodium (mg) · subtotal' : 'Sodium (mg)'}
                    </label>
                    <input
                      id="editor-sodium-input"
                      type="number"
                      value={sodium}
                      onChange={(e) => handleNutritionChange('sodium', setSodium, e.target.value)}
                      placeholder="e.g. 580"
                      className="kc-ed-input kc-ed-input--mono"
                    />
                  </div>
                </div>
              </section>
            </aside>
          </div>
        </div>
      )}

      <footer className="kc-ed-footer">
        {saveError && (
          <div className="kc-ed-save-error" role="alert">
            <span className="kc-ed-save-error-copy">{saveError}</span>
            <button
              type="button"
              onClick={() => setSaveError(null)}
              className="kc-ed-save-error-dismiss"
            >
              Dismiss
            </button>
          </div>
        )}
        <div className="kc-ed-footer-row">
          <button
            type="button"
            id="editor-cancel-btn"
            onClick={handleCloseModal}
            className="kc-ed-cancel-btn"
          >
            Cancel
          </button>
          <button
            type="button"
            id="save-recipe-modal-btn"
            onClick={handleSave}
            disabled={isSaving}
            className="kc-ed-save-btn"
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            <span>{isSaving ? 'Saving…' : 'Save Note to Vault'}</span>
          </button>
        </div>
      </footer>

      {representativeOpen && (
        <RecipeImageChooser
          defaultMode={imageChooserMode}
          licensed={{
            candidates: representativeCandidates,
            query: representativeQuery,
            searchTerms: representativeSearchTerms,
            suggestions: representativeSuggestions,
            searchGeneration: representativeSearchGeneration,
            busy: representativeBusy,
            message: representativeError ?? representativeMessage,
            messageKind: representativeError ? 'error' : 'info',
            onSearch: runRepresentativeSearch,
            onSelect: handleUseRepresentativeImage,
            network,
            onCancel: () => {
              setRepresentativeOpen(false);
              setRepresentativeError(null);
            },
          }}
          ai={{
            phase: aiPhase,
            quote: aiQuote,
            preview: aiPreview,
            message: aiMessage,
            messageKind: aiMessageKind,
            providerConfigured: aiProviderConfigured,
          }}
          onAiGenerate={handleAiGenerate}
          onAiConfirm={handleAiConfirm}
          onAiAccept={handleAiAccept}
          onAiRegenerate={handleAiRegenerate}
          onAiCancelPreview={handleAiCancelPreview}
          onOpenAiSettings={onOpenAiSettings}
          onCancel={() => {
            invalidateAiRun();
            invalidateAiPreview();
            setAiQuote(null);
            setAiMessage(null);
            setAiPhase('idle');
            setRepresentativeOpen(false);
            setRepresentativeError(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * Backwards-compatible modal entry point for legacy callers and direct tests.
 * Inside the App shell the real route is `RecipeEditorWorkspace` rendered
 * directly inside <main>; this wrapper renders that same full workspace inline
 * when mounted rather than a fixed overlay.
 */
export function RecipeEditorModal(props: RecipeEditorModalProps) {
  return (
    <div id="recipe-editor-modal" data-testid="recipe-editor-modal">
      <RecipeEditorWorkspace {...props} />
    </div>
  );
}
